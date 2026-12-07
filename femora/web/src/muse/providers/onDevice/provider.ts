// MuseProvider backed by a Qwen3 model running in this browser (WebGPU). Nothing leaves the device.
// Grounded like the llama.cpp provider: the model rewrites the local engine's answer using only the supplied knowledge.
// If the model isn't loaded, the engine skips it (available() is false) and Muse uses its local knowledge engine.
import type { MuseProvider } from "../types";
import { messagesFor } from "../userServerProvider";
import { chat, getState, isReady } from "./engine";
import { modelById, type OnDeviceModelId } from "./catalog";

export const ON_DEVICE_TIMEOUT_MS = 120_000;
export interface OnDeviceDeps { ready: () => boolean; chat: typeof chat }

export function onDeviceProvider(modelId: OnDeviceModelId, enabled: () => boolean, deps: OnDeviceDeps = { ready: isReady, chat }): MuseProvider {
  const m = modelById(modelId);
  return {
    meta: { id: `on-device:${m.id}`, kind: "on-device", label: `${m.label} on this device (WebGPU)`, model: m.label },
    available: () => enabled() && deps.ready(),
    async health() {
      const s = getState();
      return { ok: deps.ready(), detail: deps.ready() ? `${m.label} is loaded on this device.` : s.detail };
    },
    async generate(req, signal) {
      const text = await deps.chat(messagesFor(req) as never, { maxTokens: 400, signal, timeoutMs: ON_DEVICE_TIMEOUT_MS });
      if (!text.trim()) throw new Error("empty");
      return text.trim();
    },
  };
}
