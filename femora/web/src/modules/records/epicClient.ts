// Browser side of the Epic sandbox connector. Talks only to the FEMORA backend (never to Epic's FHIR API, never to a
// local model). Tokens stay on the server; the browser holds an opaque, tab-scoped session handle in sessionStorage.
// Every personal call carries the Google ID token of the signed-in, allow-listed person; the server binds the
// connection to that person. Available only in builds configured with a backend URL and a Google client ID (the
// public GitHub Pages build has neither, by policy).
//
// Epic sends the browser back to /epic-callback.html?code&state (public/epic-callback.js), which strips them from the
// address bar and leaves them here in sessionStorage. finishConnect() POSTs them in a request BODY, so they never
// appear in a URL the FEMORA server (Cloud Run) receives or logs.
import { BACKEND_URL } from "../../muse/providers/backendProvider";
import { currentUser, signInConfigured } from "../../lib/googleSignIn";
import { isProfile, type HealthProfile } from "./types";

export const CONSENT_VERSION = "epic-sandbox-2026-12";
const K_PENDING = "femora.epic.pending";
const K_SESSION = "femora.epic.session";
export const K_CALLBACK = "femora.epic.callback";
const H = "X-Femora-Epic-Session";
const CALLBACK_MAX_AGE_MS = 10 * 60_000;

export interface EpicStatus {
  enabled: boolean; ready: boolean; switched_on: boolean; available: boolean; problems: string[]; synthetic_only: boolean;
  production_mychart: string; resources: string[]; scope: string; redirect_uri: string | null; session_ttl_s: number;
}

export class EpicApiError extends Error {
  constructor(public code: string, message: string, public status = 0) { super(message); }
}

export const epicBackendConfigured = () => !!BACKEND_URL && signInConfigured();

async function call<T>(path: string, init: RequestInit & { auth?: boolean } = {}, timeoutMs = 30_000): Promise<T> {
  if (!BACKEND_URL) throw new EpicApiError("NO_BACKEND", "This build of FEMORA is not connected to a FEMORA server.");
  const headers = new Headers(init.headers);
  if (init.auth) {
    const u = currentUser();
    if (!u) throw new EpicApiError("SIGN_IN_REQUIRED", "Please sign in with Google first.", 401);
    headers.set("Authorization", `Bearer ${u.token}`);
  }
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(`${BACKEND_URL}${path}`, { ...init, headers, signal: ctl.signal, credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", redirect: "error" });
    const body = await r.json().catch(() => null) as Record<string, unknown> | null;
    if (!r.ok) {
      const e = (body?.error ?? {}) as { code?: string; message?: string };
      throw new EpicApiError(e.code || `HTTP_${r.status}`, e.message || "The FEMORA server could not complete this request.", r.status);
    }
    return body as T;
  } catch (e) {
    if (e instanceof EpicApiError) throw e;
    throw new EpicApiError(ctl.signal.aborted ? "TIMEOUT" : "UNREACHABLE", "Couldn't reach the FEMORA server.");
  } finally { clearTimeout(t); }
}

const session = () => sessionStorage.getItem(K_SESSION) ?? "";
const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export const epicStatus = () => call<EpicStatus>("/v1/epic/status");

/** Starts the SMART standalone launch. The caller then navigates to the returned Epic URL. */
export async function startConnect(): Promise<string> {
  const r = await call<{ authorize_url: string; pending_id: string }>("/v1/epic/connect", {
    ...json({ consent: { version: CONSENT_VERSION, sandbox_synthetic_only: true, read_only_resources: true } }), auth: true,
  });
  const u = new URL(r.authorize_url);
  if (u.protocol !== "https:" || u.hostname !== "fhir.epic.com") throw new EpicApiError("UNTRUSTED_REDIRECT", "Unexpected sign-in address; not opened.");
  sessionStorage.setItem(K_PENDING, r.pending_id);
  return r.authorize_url;
}

export interface EpicCallback { code?: string; state?: string; error?: string }

/** What epic-callback.html left behind, if anything recent. Not removed until finishConnect uses it. */
export function pendingCallback(now = Date.now()): EpicCallback | null {
  try {
    const raw = JSON.parse(sessionStorage.getItem(K_CALLBACK) ?? "null") as (EpicCallback & { at?: number }) | null;
    if (!raw || typeof raw.at !== "number" || now - raw.at > CALLBACK_MAX_AGE_MS) { sessionStorage.removeItem(K_CALLBACK); return null; }
    if (raw.error) { sessionStorage.removeItem(K_CALLBACK); return { error: String(raw.error).slice(0, 60) }; }
    return raw.code && raw.state ? { code: raw.code, state: raw.state } : (sessionStorage.removeItem(K_CALLBACK), null);
  } catch { sessionStorage.removeItem(K_CALLBACK); return null; }
}

/** Completes the sign-in: code + state + this browser's pending ID go in the POST body (single use either way). */
export async function finishConnect(cb: EpicCallback): Promise<void> {
  const pending = sessionStorage.getItem(K_PENDING) ?? "";
  sessionStorage.removeItem(K_CALLBACK);
  sessionStorage.removeItem(K_PENDING);
  const r = await call<{ session: string; expires_at: number }>("/v1/epic/callback", {
    ...json({ code: cb.code, state: cb.state, pending_id: pending }), auth: true,
  });
  sessionStorage.setItem(K_SESSION, r.session);
}

export const hasEpicSession = () => !!session();

export async function fetchProfile(): Promise<HealthProfile> {
  const p = await call<unknown>("/v1/epic/profile", { headers: { [H]: session() }, auth: true }, 90_000)
    .catch((e: EpicApiError) => { if (e.status === 401 && e.code !== "SIGN_IN_REQUIRED") sessionStorage.removeItem(K_SESSION); throw e; });
  if (!isProfile(p)) throw new EpicApiError("BAD_PROFILE", "The server's answer wasn't a FEMORA health profile, so it isn't shown.");
  return p;
}

/** Erases everything FEMORA holds for the signed-in person (server) and this tab's handles (browser). */
export async function disconnect(): Promise<string> {
  sessionStorage.removeItem(K_SESSION);
  sessionStorage.removeItem(K_PENDING);
  sessionStorage.removeItem(K_CALLBACK);
  const r = await call<{ revoke: string }>("/v1/epic/disconnect", { method: "POST", auth: true }).catch(() => null);
  return r?.revoke ?? "Disconnected on this device. Sign in and disconnect again to erase the server copy now; otherwise it is erased automatically within an hour.";
}

export const CALLBACK_MESSAGES: Record<string, string> = {
  access_denied: "You chose not to share records. Nothing was retrieved.",
  STATE_INVALID: "That sign-in link expired or was already used. Please connect again.",
  EXCHANGE_FAILED: "Epic's sandbox didn't complete the sign-in. Please try again.",
  temporarily_unavailable: "The Epic connector is unavailable right now.",
};
