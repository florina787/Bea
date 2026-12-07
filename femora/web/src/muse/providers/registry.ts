// Chooses the provider for this session. In order:
//   1. the person's own model server on this computer (llama.cpp or Ollama), if they enabled it in Settings. If that
//      saved setting isn't valid, Muse uses the local engine: it never moves on to another model or server;
//   2. an on-device model, if one has been registered (extension point for WebGPU Qwen; nothing registers yet);
//   3. the FEMORA backend, only if configured at build time AND the person turned on staging checks AND consented to
//      hosted replies AND a fresh, verified /v1/muse/status permits it (never true today: hosted inference is disabled);
//   4. the local knowledge engine.
import { load } from "../../lib/storage";
import { DEFAULT_LLAMA, configUsable, type LlamaConfig } from "../../modules/conversation/llamaProvider";
import { localProvider } from "./localProvider";
import { userServerProvider } from "./userServerProvider";
import { backendProvider, BACKEND_URL } from "./backendProvider";
import { createBackendConnection, type BackendConnection } from "./backendConnection";
import { loadPrivacy } from "../storage/privacy";
import type { MuseProvider } from "./types";

/** One connection per page: shares the cached status, the circuit breaker and in-flight checks. */
export const stagingConnection: BackendConnection = createBackendConnection({ url: BACKEND_URL });

let onDevice: MuseProvider | undefined;
/** Extension point for an in-browser model (e.g. WebGPU Qwen3). Pass undefined to remove it. */
export function registerOnDeviceProvider(p: MuseProvider | undefined) { onDevice = p; }

export function activeMuseProvider(connection: BackendConnection = stagingConnection): MuseProvider {
  const llama = load<LlamaConfig>("llama", DEFAULT_LLAMA);
  if (llama.enabled) return configUsable(llama) ? userServerProvider(llama) : localProvider;
  if (onDevice?.available()) return onDevice;
  const consent = () => { const p = loadPrivacy(); return p.stagingChecks && p.hostedModel; };   // both, every time
  const backend = backendProvider(connection.url, consent, undefined, () => connection.inferencePermitted());
  return backend.available() ? backend : localProvider;
}
