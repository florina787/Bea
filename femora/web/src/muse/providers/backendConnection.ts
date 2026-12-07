// Connection to a configured FEMORA backend (staging). Two things are kept strictly apart:
//   availability: is the server up? (GET /v1/health, GET /v1/muse/status; never a body, never chat content)
//   permission:   may conversation content be sent? Only if a fresh, well-formed /v1/muse/status says
//                 hosted_request_permitted === true AND hosted_inference_enabled === true. Anything else fails closed.
// A healthy server is never, by itself, a reason to send anything.

export type ConnectionState = "not-configured" | "off" | "checking" | "online" | "unreachable" | "timeout" | "rate-limited" | "unexpected";

/** Fields of the backend's InferenceStatus (femora/backend/app/schemas.py) that the browser relies on. */
export interface InferenceStatus {
  mode: string;
  hosted_inference_enabled: boolean;
  hosted_request_permitted: boolean;
  local_fallback_recommended: boolean;
}

export interface ConnectionSnapshot {
  state: ConnectionState;
  message: string;          // plain language, safe to show; never contains user content
  checkedAt?: number;       // epoch ms of the last completed check
  version?: string;         // backend build, from /v1/health
  inferencePermitted: boolean;
}

export const MESSAGES: Record<ConnectionState, string> = {
  "not-configured": "No FEMORA server is configured for this build. Muse runs entirely on this device.",
  off: "Staging connection is off. Muse runs entirely on this device.",
  checking: "Checking the FEMORA staging server…",
  online: "FEMORA staging server is online. Hosted replies are off, so your messages stay on this device.",
  unreachable: "Can't reach the FEMORA staging server. Muse keeps working on this device.",
  timeout: "The FEMORA staging server didn't answer in time. Muse keeps working on this device.",
  "rate-limited": "The FEMORA staging server is busy. Muse keeps working on this device; try again in a minute.",
  unexpected: "The FEMORA staging server sent an answer Muse couldn't verify, so it isn't used. Muse keeps working on this device.",
};

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Returns a normalised origin+path for a backend URL, or undefined if it isn't safe to use. */
export function parseBackendUrl(raw: string | undefined | null): string | undefined {
  if (!raw || typeof raw !== "string") return undefined;
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return undefined; }
  const localHttp = u.protocol === "http:" && LOCAL_HOSTS.has(u.hostname);
  if (u.protocol !== "https:" && !localHttp) return undefined;
  if (u.username || u.password || u.search || u.hash) return undefined;   // no credentials or parameters in the URL
  return (u.origin + u.pathname).replace(/\/+$/, "");
}

/** Strictly validates /v1/muse/status. Returns null for anything missing or malformed. */
export function parseStatus(body: unknown): InferenceStatus | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (typeof b.mode !== "string") return null;
  for (const k of ["hosted_inference_enabled", "hosted_request_permitted", "local_fallback_recommended"] as const) if (typeof b[k] !== "boolean") return null;
  return { mode: b.mode, hosted_inference_enabled: b.hosted_inference_enabled as boolean, hosted_request_permitted: b.hosted_request_permitted as boolean, local_fallback_recommended: b.local_fallback_recommended as boolean };
}

/** Permission to send conversation content. Both server flags must be explicitly true. */
export const statusPermits = (s: InferenceStatus | null | undefined) => !!s && s.hosted_request_permitted === true && s.hosted_inference_enabled === true;

/** The only request options used for staging checks: no cookies, no referrer, no custom headers, no body. */
export const CHECK_INIT: RequestInit = { method: "GET", credentials: "omit", cache: "no-store", mode: "cors", redirect: "error", referrerPolicy: "no-referrer", headers: { Accept: "application/json" } };

export interface ConnectionOptions {
  url: string | undefined;
  fetcher?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;       // per request
  backoffMs?: number[];     // one entry per retry
  maxRetryAfterMs?: number;
  freshMs?: number;         // a status older than this is stale: no permission, and a new check is allowed
  breakerMs?: number;       // after a failure, automatic checks are skipped for this long
}

class HttpError extends Error { constructor(public status: number, public retryAfterMs?: number) { super(`http-${status}`); } }
class TimeoutError extends Error { constructor() { super("timeout"); } }
class InvalidError extends Error { constructor() { super("invalid"); } }

export interface BackendConnection {
  readonly url: string | undefined;
  snapshot(): ConnectionSnapshot;
  /** Runs one check (two GETs). `force` bypasses the cache and the circuit breaker (manual button). */
  check(opts?: { force?: boolean; signal?: AbortSignal }): Promise<ConnectionSnapshot>;
  /** True only while a fresh, verified status explicitly permits hosted requests. */
  inferencePermitted(): boolean;
  /** Forgets any cached status and circuit-breaker state (used when the person turns staging checks off). */
  reset(): void;
  subscribe(fn: (s: ConnectionSnapshot) => void): () => void;
}

export function createBackendConnection(o: ConnectionOptions): BackendConnection {
  const url = parseBackendUrl(o.url);
  const fetcher = o.fetcher ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const now = o.now ?? (() => Date.now());
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const timeoutMs = o.timeoutMs ?? 5000, backoff = o.backoffMs ?? [500, 1500], maxRetryAfter = o.maxRetryAfterMs ?? 5000;
  const freshMs = o.freshMs ?? 5 * 60_000, breakerMs = o.breakerMs ?? 60_000;

  let snap: ConnectionSnapshot = { state: url ? "off" : "not-configured", message: MESSAGES[url ? "off" : "not-configured"], inferencePermitted: false };
  let status: InferenceStatus | null = null; let statusAt = 0; let failedAt = 0;
  let inflight: Promise<ConnectionSnapshot> | null = null;
  const subs = new Set<(s: ConnectionSnapshot) => void>();
  const set = (s: ConnectionSnapshot) => { snap = s; subs.forEach((f) => f(s)); return s; };

  async function getJson(path: string, signal?: AbortSignal): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      const c = new AbortController();
      const t = setTimeout(() => c.abort(), timeoutMs);
      const onAbort = () => c.abort();
      signal?.addEventListener("abort", onAbort);
      try {
        let r: Response;
        try { r = await fetcher(`${url}${path}`, { ...CHECK_INIT, signal: c.signal }); }
        catch (e) { if (signal?.aborted) throw e; throw c.signal.aborted ? new TimeoutError() : e; }
        if (!r.ok) {
          const ra = Number(r.headers.get("Retry-After"));
          throw new HttpError(r.status, Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, maxRetryAfter) : undefined);
        }
        try { return await r.json(); } catch { throw new InvalidError(); }
      } catch (e) {
        const retryable = e instanceof TimeoutError || e instanceof TypeError || (e instanceof HttpError && (e.status >= 500 || e.status === 429));
        if (!retryable || attempt >= backoff.length || signal?.aborted) throw e;
        await sleep(e instanceof HttpError && e.retryAfterMs ? e.retryAfterMs : backoff[attempt]);
      } finally { clearTimeout(t); signal?.removeEventListener("abort", onAbort); }
    }
  }

  async function run(signal?: AbortSignal): Promise<ConnectionSnapshot> {
    const before = snap;
    set({ ...snap, state: "checking", message: MESSAGES.checking, inferencePermitted: false });
    try {
      const health = await getJson("/v1/health", signal) as { status?: unknown; version?: unknown } | null;
      if (!health || typeof health !== "object" || health.status !== "ok") throw new InvalidError();
      const parsed = parseStatus(await getJson("/v1/muse/status", signal));
      if (!parsed) throw new InvalidError();
      status = parsed; statusAt = now(); failedAt = 0;
      return set({ state: "online", message: statusPermits(parsed) ? "FEMORA staging server is online." : MESSAGES.online, checkedAt: statusAt,
        version: typeof health.version === "string" ? health.version.slice(0, 40) : undefined, inferencePermitted: statusPermits(parsed) });
    } catch (e) {
      status = null; statusAt = 0;
      if (signal?.aborted) return set({ ...before, inferencePermitted: false });   // cancelled by the caller: not a server failure
      failedAt = now();
      const state: ConnectionState = e instanceof TimeoutError ? "timeout" : e instanceof HttpError && e.status === 429 ? "rate-limited" : e instanceof InvalidError || e instanceof HttpError ? "unexpected" : "unreachable";
      return set({ state, message: MESSAGES[state], checkedAt: failedAt, inferencePermitted: false });
    }
  }

  return {
    url,
    snapshot: () => ({ ...snap, inferencePermitted: snap.inferencePermitted && statusPermits(status) && now() - statusAt < freshMs }),
    inferencePermitted: () => statusPermits(status) && statusAt > 0 && now() - statusAt < freshMs,
    reset() { status = null; statusAt = 0; failedAt = 0; set({ state: url ? "off" : "not-configured", message: MESSAGES[url ? "off" : "not-configured"], inferencePermitted: false }); },
    subscribe(fn) { subs.add(fn); return () => { subs.delete(fn); }; },
    check(opts = {}) {
      if (!url) return Promise.resolve(snap);
      if (inflight) return inflight;
      if (!opts.force) {
        if (status && now() - statusAt < freshMs) return Promise.resolve(snap);   // fresh: no network
        if (failedAt && now() - failedAt < breakerMs) return Promise.resolve(snap); // circuit open: no network
      }
      inflight = run(opts.signal).finally(() => { inflight = null; });
      return inflight;
    },
  };
}
