// Adapter for the FEMORA backend (FastAPI on Cloud Run), which relays FEMORA's private cloud model (Phase C, staging).
// Disabled unless VITE_MUSE_BACKEND_URL is set at build time; the public GitHub Pages build sets none. No key ever reaches
// the browser. Conversation content is sent ONLY if every condition holds at the moment of the call (re-checked
// immediately before the POST):
//   1. a valid backend URL is configured;
//   2. `allowed()` is true. As wired in registry.ts this requires BOTH the staging opt-in (privacy.stagingChecks) AND
//      consent to cloud replies (privacy.hostedModel; off by default), re-read each time;
//   3. `permitted()` is true: a /v1/muse/status checked within the last 5 minutes, strictly validated, with
//      hosted_request_permitted === true AND hosted_inference_enabled === true (see backendConnection.ts);
//   4. the person is signed in with Google (`idToken()` returns an unexpired token). The server verifies the token (signature, audience, expiry, verified e-mail) and applies usage limits.
// Otherwise generate() throws before any network request, and the engine uses the local answer.
// The reply streams as server-sent events. The server releases a sentence only when every number in it appears in the
// reviewed knowledge it was given; if not, it sends an error and Muse uses its own grounded answer.
import type { MuseProvider, ProviderRequest } from "./types";
import { CHECK_INIT, parseBackendUrl } from "./backendConnection";
import { currentUser } from "../../lib/googleSignIn";

export const BACKEND_URL = parseBackendUrl(import.meta.env?.VITE_MUSE_BACKEND_URL as string | undefined);
/** A cold start loads a 2 GB model before the first word; after the first word, the reply has its own budget. */
export const FIRST_EVENT_TIMEOUT_MS = 150_000;
export const TOTAL_TIMEOUT_MS = 280_000;

export class BackendError extends Error {
  constructor(public code: string, public retryAfterS?: number) { super(code); }
}

function deadlines(signal?: AbortSignal) {
  const c = new AbortController();
  let first: ReturnType<typeof setTimeout> | undefined = setTimeout(() => c.abort(new BackendError("timeout")), FIRST_EVENT_TIMEOUT_MS);
  const total = setTimeout(() => c.abort(new BackendError("timeout")), TOTAL_TIMEOUT_MS);
  const onAbort = () => c.abort(signal?.reason);
  signal?.addEventListener("abort", onAbort);
  return {
    signal: c.signal,
    started: () => { if (first) { clearTimeout(first); first = undefined; } },
    done: () => { if (first) clearTimeout(first); clearTimeout(total); signal?.removeEventListener("abort", onAbort); },
  };
}

/** Parses a text/event-stream body into {event, data} pairs. Unknown or malformed events are dropped. */
export async function* sseEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<{ event: string; data: Record<string, unknown> }> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        let event = "message"; let data = "";
        for (const line of block.split("\n")) {
          if (line.startsWith("event: ")) event = line.slice(7).trim();
          else if (line.startsWith("data: ")) data += line.slice(6);
        }
        try { const d = JSON.parse(data); if (d && typeof d === "object" && !Array.isArray(d)) yield { event, data: d }; } catch { /* drop */ }
      }
    }
  } finally { reader.releaseLock(); }
}

/**
 * @param allowed   the person's consent to send conversation content
 * @param fetcher   injectable for tests
 * @param permitted the server's verified permission (backendConnection.inferencePermitted). Defaults to "no".
 * @param idToken   the signed-in person's Google ID token, or null. Defaults to the current sign-in.
 */
export function backendProvider(url = BACKEND_URL, allowed: () => boolean = () => false, fetcher: typeof fetch = (...a) => fetch(...a),
  permitted: () => boolean = () => false, idToken: () => string | null = () => currentUser()?.token ?? null): MuseProvider {
  const gate = () => !!url && allowed() && permitted() && !!idToken();

  async function* stream(req: ProviderRequest, signal?: AbortSignal): AsyncGenerator<string> {
    if (!url) throw new BackendError("not-configured");
    const token = idToken();
    if (!(url && allowed() && permitted())) throw new BackendError("hosted-disabled");   // checked again, immediately before sending
    if (!token) throw new BackendError("sign-in-required");
    const d = deadlines(signal);
    try {
      const r = await fetcher(`${url}/v1/muse/respond`, { method: "POST", credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream", Authorization: `Bearer ${token}` }, body: JSON.stringify(req), signal: d.signal });
      if (!r.ok) {
        let code = r.status === 503 ? "hosted-disabled" : `backend-${r.status}`;
        try { const j = (await r.json()) as { error?: { code?: unknown } }; if (typeof j.error?.code === "string" && /^[A-Z_]{3,40}$/.test(j.error.code)) code = j.error.code; } catch { /* keep */ }
        throw new BackendError(code, Number(r.headers.get("retry-after")) || undefined);
      }
      if (!r.body || !(r.headers.get("content-type") ?? "").startsWith("text/event-stream")) throw new BackendError("bad-stream");
      let finished = false;
      for await (const { event, data } of sseEvents(r.body)) {
        d.started();
        if (event === "delta" && typeof data.text === "string") yield data.text;
        else if (event === "error") throw new BackendError(typeof data.code === "string" && /^[A-Z_]{3,40}$/.test(data.code) ? data.code : "MODEL_ERROR");
        else if (event === "done") { finished = true; break; }
      }
      if (!finished) throw new BackendError("stream-ended");
    } finally { d.done(); }
  }

  return {
    meta: { id: "femora-backend", kind: "hosted", label: url ? `FEMORA private cloud model (${new URL(url).host})` : "FEMORA backend (not configured)", model: "Qwen3-VL 2B" },
    available: gate,
    async health(signal) {
      if (!url) return { ok: false, detail: "No FEMORA backend is configured for this site." };
      const r = await fetcher(`${url}/v1/health`, { ...CHECK_INIT, signal });
      return { ok: r.ok, detail: r.ok ? "Backend reachable." : `Backend answered ${r.status}.` };
    },
    stream,
    /** Wakes the private model while she types. Sends only her sign-in, no conversation text. Errors are ignored. */
    async warm() {
      const token = idToken();
      if (!gate() || !token) return;
      try {
        await fetcher(`${url}/v1/muse/warm`, { method: "POST", credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
          headers: { Authorization: `Bearer ${token}` } });
      } catch { /* a missed wake-up only means a slower first reply */ }
    },
    async generate(req, signal) {
      let text = "";
      for await (const piece of stream(req, signal)) text += piece;
      if (!text.trim()) throw new BackendError("empty");
      return text.trim();
    },
  };
}
