// Browser side of the Epic sandbox connector. Talks only to the FEMORA backend (never to Epic's FHIR API, never to a
// local model). Tokens stay on the server; the browser holds an opaque, tab-scoped session handle in sessionStorage.
// Available only in builds configured with a backend URL (the public GitHub Pages build has none by policy).
import { BACKEND_URL } from "../../muse/providers/backendProvider";
import { isProfile, type HealthProfile } from "./types";

export const CONSENT_VERSION = "epic-sandbox-2026-12";
const K_PENDING = "femora.epic.pending";
const K_SESSION = "femora.epic.session";
const H = "X-Femora-Epic-Session";

export interface EpicStatus {
  enabled: boolean; ready: boolean; suspended: boolean; problems: string[]; synthetic_only: boolean;
  production_mychart: string; resources: string[]; scope: string; redirect_uri: string | null; session_ttl_s: number;
}

export class EpicApiError extends Error {
  constructor(public code: string, message: string, public status = 0) { super(message); }
}

export const epicBackendConfigured = () => !!BACKEND_URL;

async function call<T>(path: string, init: RequestInit = {}, timeoutMs = 30_000): Promise<T> {
  if (!BACKEND_URL) throw new EpicApiError("NO_BACKEND", "This build of FEMORA is not connected to a FEMORA server.");
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(`${BACKEND_URL}${path}`, { ...init, signal: ctl.signal, credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", redirect: "error" });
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

export const epicStatus = () => call<EpicStatus>("/v1/epic/status");

/** Starts the SMART standalone launch. The caller then navigates to the returned Epic URL. */
export async function startConnect(): Promise<string> {
  const r = await call<{ authorize_url: string; pending_id: string }>("/v1/epic/connect", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ consent: { version: CONSENT_VERSION, sandbox_synthetic_only: true, read_only_resources: true } }),
  });
  const u = new URL(r.authorize_url);
  if (u.protocol !== "https:" || u.hostname !== "fhir.epic.com") throw new EpicApiError("UNTRUSTED_REDIRECT", "Unexpected sign-in address; not opened.");
  sessionStorage.setItem(K_PENDING, r.pending_id);
  return r.authorize_url;
}

/** Reads and clears the callback fragment (#epic=connected&handoff=… or #epic_error=…). */
export function readCallbackFragment(hash: string): { handoff?: string; error?: string } | null {
  const p = new URLSearchParams(hash.replace(/^#/, ""));
  if (p.get("epic") === "connected" && p.get("handoff")) return { handoff: p.get("handoff")! };
  if (p.get("epic_error")) return { error: p.get("epic_error")!.slice(0, 40) };
  return null;
}

export async function finishConnect(handoff: string): Promise<void> {
  const pending = sessionStorage.getItem(K_PENDING) ?? "";
  sessionStorage.removeItem(K_PENDING);
  const r = await call<{ session: string; expires_at: number }>("/v1/epic/session", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ handoff, pending_id: pending }),
  });
  sessionStorage.setItem(K_SESSION, r.session);
}

export const hasEpicSession = () => !!session();

export async function fetchProfile(refresh = false): Promise<HealthProfile> {
  const p = await call<unknown>(`/v1/epic/profile${refresh ? "?refresh=true" : ""}`, { headers: { [H]: session() } }, 90_000)
    .catch((e: EpicApiError) => { if (e.status === 401) sessionStorage.removeItem(K_SESSION); throw e; });
  if (!isProfile(p)) throw new EpicApiError("BAD_PROFILE", "The server's answer wasn't a FEMORA health profile, so it isn't shown.");
  return p;
}

export async function disconnect(): Promise<string> {
  const s = session();
  sessionStorage.removeItem(K_SESSION);
  sessionStorage.removeItem(K_PENDING);
  if (!s) return "Disconnected.";
  const r = await call<{ revoke: string }>("/v1/epic/disconnect", { method: "POST", headers: { [H]: s } }).catch(() => null);
  return r?.revoke ?? "Disconnected on this device. The server copy expires within an hour.";
}

export const CALLBACK_MESSAGES: Record<string, string> = {
  access_denied: "You chose not to share records. Nothing was retrieved.",
  STATE_INVALID: "That sign-in link expired or was already used. Please connect again.",
  EXCHANGE_FAILED: "Epic's sandbox didn't complete the sign-in. Please try again.",
  temporarily_unavailable: "The Epic connector is unavailable right now.",
  CAPACITY: "Too many connections right now. Try again in a few minutes.",
};
