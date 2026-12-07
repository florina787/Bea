// Chooses the provider for this session. Local by default. In order of precedence, and each only when the person
// turned it on in Settings: their own llama.cpp server; a Qwen3 model running in this browser (WebGPU); a FEMORA
// backend (only if configured at build time AND hosted replies are allowed). Nothing switches to cloud inference silently.
import { load } from "../../lib/storage";
import { DEFAULT_LLAMA, type LlamaConfig } from "../../modules/conversation/llamaProvider";
import { localProvider } from "./localProvider";
import { userServerProvider } from "./userServerProvider";
import { backendProvider, BACKEND_URL } from "./backendProvider";
import { onDeviceProvider } from "./onDevice/provider";
import { getState, isCached, load as loadModel } from "./onDevice/engine";
import { loadPrivacy } from "../storage/privacy";
import type { MuseProvider } from "./types";

/** Re-start an activated on-device model after a page reload, but only from the browser cache (no new download). */
export async function resumeOnDevice(): Promise<boolean> {
  const p = loadPrivacy();
  if (!p.onDeviceModel || getState().phase !== "idle") return false;
  if (!(await isCached(p.onDeviceModelId))) return false;
  try { await loadModel(p.onDeviceModelId); return true; } catch { return false; }
}

export function activeMuseProvider(): MuseProvider {
  const llama = load<LlamaConfig>("llama", DEFAULT_LLAMA);
  if (llama.enabled) return userServerProvider(llama);
  const privacy = loadPrivacy();
  if (privacy.onDeviceModel) { void resumeOnDevice(); return onDeviceProvider(privacy.onDeviceModelId, () => loadPrivacy().onDeviceModel); }
  const backend = backendProvider(BACKEND_URL, () => loadPrivacy().hostedModel);
  return backend.available() ? backend : localProvider;
}
