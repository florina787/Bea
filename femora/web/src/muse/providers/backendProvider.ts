// Adapter for the FEMORA backend (FastAPI on Cloud Run). Disabled unless VITE_MUSE_BACKEND_URL is set at build time.
// No key ever reaches the browser. Conversation content is sent ONLY if every condition holds at the moment of the call
// (generate() re-checks them immediately before the POST):
//   1. a valid backend URL is configured;
//   2. `allowed()` is true. As wired in registry.ts this requires BOTH the staging opt-in (privacy.stagingChecks) AND
//      consent to hosted replies (privacy.hostedModel; off by default, and not offered in the UI yet), re-read each time;
//   3. `permitted()` is true: a /v1/muse/status checked within the last 5 minutes, strictly validated, with
//      hosted_request_permitted === true AND hosted_inference_enabled === true (see backendConnection.ts).
// Otherwise generate() throws "hosted-disabled" before any network request, and the engine uses the local answer.
import type { MuseProvider, ProviderRequest } from "./types";
import { CHECK_INIT, parseBackendUrl } from "./backendConnection";

export const BACKEND_URL = parseBackendUrl(import.meta.env?.VITE_MUSE_BACKEND_URL as string | undefined);
export const TIMEOUT_MS = 15000;

function withTimeout(signal?: AbortSignal) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(new Error("timeout")), TIMEOUT_MS);
  signal?.addEventListener("abort", () => c.abort(signal.reason));
  return { signal: c.signal, done: () => clearTimeout(t) };
}

/**
 * @param allowed   the person's consent to send conversation content
 * @param fetcher   injectable for tests
 * @param permitted the server's verified permission (backendConnection.inferencePermitted). Defaults to "no".
 */
export function backendProvider(url = BACKEND_URL, allowed: () => boolean = () => false, fetcher: typeof fetch = (...a) => fetch(...a), permitted: () => boolean = () => false): MuseProvider {
  const gate = () => !!url && allowed() && permitted();
  return {
    meta: { id: "femora-backend", kind: "hosted", label: url ? `FEMORA backend (${new URL(url).host})` : "FEMORA backend (not configured)" },
    available: gate,
    async health(signal) {
      if (!url) return { ok: false, detail: "No FEMORA backend is configured for this site." };
      const r = await fetcher(`${url}/v1/health`, { ...CHECK_INIT, signal });
      return { ok: r.ok, detail: r.ok ? "Backend reachable." : `Backend answered ${r.status}.` };
    },
    async generate(req: ProviderRequest, signal?: AbortSignal) {
      if (!url) throw new Error("not-configured");
      if (!gate()) throw new Error("hosted-disabled");   // checked again here, immediately before sending
      const w = withTimeout(signal);
      try {
        const r = await fetcher(`${url}/v1/muse/respond`, { method: "POST", credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer", headers: { "Content-Type": "application/json" }, body: JSON.stringify(req), signal: w.signal });
        if (r.status === 503) throw new Error("hosted-disabled");
        if (!r.ok) throw new Error(`backend-${r.status}`);
        const j = (await r.json()) as { text?: string };
        if (!j.text?.trim()) throw new Error("empty");
        return j.text.trim();
      } finally { w.done(); }
    },
  };
}
