// One on-device model per tab. A small observable state machine the Settings card and the Muse header subscribe to.
// The WebLLM runtime is loaded lazily, only after the person explicitly activates on-device AI.
import type { MLCEngineInterface } from "@mlc-ai/web-llm";
import { buildFor, modelById, type OnDeviceModelId } from "./catalog";
import { detectDevice, type DeviceReport } from "./device";

export type Phase = "idle" | "checking" | "unsupported" | "downloading" | "initialising" | "ready" | "generating" | "error";
export interface EngineState { phase: Phase; model?: OnDeviceModelId; build?: string; progress: number; detail: string; device?: DeviceReport; cached?: boolean; tokensPerSecond?: number; error?: string }

let state: EngineState = { phase: "idle", progress: 0, detail: "Not loaded" };
const listeners = new Set<(s: EngineState) => void>();
let engine: MLCEngineInterface | null = null;
let loading: Promise<void> | null = null;
const set = (p: Partial<EngineState>) => { state = { ...state, ...p }; listeners.forEach((l) => l(state)); };
export const getState = () => state;
export function subscribe(l: (s: EngineState) => void) { listeners.add(l); return () => { listeners.delete(l); }; }
export const isReady = () => !!engine && (state.phase === "ready" || state.phase === "generating");

const webllm = () => import("@mlc-ai/web-llm");

export async function checkDevice(): Promise<DeviceReport> {
  if (state.device) return state.device;
  set({ phase: state.phase === "idle" ? "checking" : state.phase, detail: "Checking WebGPU support…" });
  const device = await detectDevice();
  set({ device, phase: device.adapter ? (engine ? state.phase : "idle") : "unsupported", detail: device.adapter ? (engine ? state.detail : "Not loaded") : device.reason ?? "Unsupported" });
  return device;
}

export async function isCached(id: OnDeviceModelId): Promise<boolean> {
  const d = await checkDevice(); if (!d.adapter) return false;
  try { const { hasModelInCache } = await webllm(); return await hasModelInCache(buildFor(modelById(id), d.shaderF16)); } catch { return false; }
}

/** Download (or read from the browser cache) and initialise a model. Only called after an explicit user action,
 *  or on page load when the person already activated a model that is fully cached on this device. */
export function load(id: OnDeviceModelId): Promise<void> {
  if (engine && state.model === id) return Promise.resolve();
  if (loading) return loading;
  loading = (async () => {
    const d = await checkDevice();
    if (!d.adapter) { set({ phase: "unsupported", detail: d.reason ?? "WebGPU unavailable" }); throw new Error("webgpu-unavailable"); }
    await unload();
    const build = buildFor(modelById(id), d.shaderF16);
    set({ phase: "downloading", model: id, build, progress: 0, detail: "Starting…", error: undefined });
    try {
      const { CreateWebWorkerMLCEngine, CreateMLCEngine } = await webllm();
      const initProgressCallback = (r: { progress: number; text: string }) => set({ phase: /fetch|download|cache\[/i.test(r.text) && r.progress < 1 ? "downloading" : "initialising", progress: r.progress, detail: r.text });
      engine = typeof Worker !== "undefined"
        ? await CreateWebWorkerMLCEngine(new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }), build, { initProgressCallback })
        : await CreateMLCEngine(build, { initProgressCallback });
      set({ phase: "ready", progress: 1, detail: `${modelById(id).label} is running on this device.`, cached: true });
    } catch (e) {
      engine = null;
      const msg = errorText(e);
      set({ phase: "error", progress: 0, error: msg, detail: /memory|OOM|allocate/i.test(msg) || DEVICE_LOST.test(msg) ? "Not enough graphics memory for this model. Try a smaller Qwen3 model." : `Couldn't start the model: ${msg}` });
      throw e;
    } finally { loading = null; }
  })();
  return loading;
}

export async function unload() {
  if (engine) { try { await engine.unload(); } catch { /* already gone */ } engine = null; }
  set({ phase: state.device?.adapter === false ? "unsupported" : "idle", progress: 0, detail: "Not loaded", tokensPerSecond: undefined });
}

export async function removeFromCache(id: OnDeviceModelId) {
  const d = await checkDevice(); const { deleteModelAllInfoInCache } = await webllm();
  if (state.model === id) await unload();
  await deleteModelAllInfoInCache(buildFor(modelById(id), d.shaderF16));
  set({ cached: false });
}

export const errorText = (e: unknown) => (e instanceof Error || e instanceof DOMException ? e.message : typeof e === "string" ? e : (e as { message?: string })?.message ?? JSON.stringify(e) ?? "unknown error");
const DEVICE_LOST = /device (was )?lost|instance reference no longer exists|instance dropped|out of memory|OOM/i;

export const stripThinking = (t: string) => t.replace(/<think>[\s\S]*?(<\/think>|$)/g, "").trim();

export async function chat(messages: { role: "system" | "user" | "assistant"; content: string }[], opts: { maxTokens: number; signal?: AbortSignal; timeoutMs: number }): Promise<string> {
  if (!engine || !isReady()) throw new Error("on-device-not-ready");
  const e = engine; set({ phase: "generating", detail: "Writing a reply on this device…" });
  const timer = setTimeout(() => e.interruptGenerate(), opts.timeoutMs);
  const onAbort = () => e.interruptGenerate(); opts.signal?.addEventListener("abort", onAbort);
  const t0 = performance.now();
  try {
    const r = await e.chat.completions.create({ messages, max_tokens: opts.maxTokens, temperature: 0.4, top_p: 0.9, extra_body: { enable_thinking: false } });
    const ms = performance.now() - t0; const n = r.usage?.completion_tokens ?? 0;
    if (r.choices[0]?.finish_reason === "abort") throw new Error(opts.signal?.aborted ? "aborted" : "on-device-timeout");
    set({ tokensPerSecond: n && ms ? Math.round((n / ms) * 10000) / 10 : undefined });
    return stripThinking(r.choices[0]?.message?.content ?? "");
  } catch (err) {
    const msg = errorText(err);
    if (DEVICE_LOST.test(msg)) {
      // The GPU dropped the model (memory pressure, driver reset, sleep). Stop using it this session; Muse falls back.
      engine = null;
      set({ phase: "error", error: msg, detail: "The graphics device stopped the model (often low GPU memory). Muse is using its local knowledge engine. Try a smaller Qwen3 model or reload." });
    }
    throw new Error(msg);
  } finally {
    clearTimeout(timer); opts.signal?.removeEventListener("abort", onAbort);
    if (engine && state.phase === "generating") set({ phase: "ready", detail: `${modelById(state.model!).label} is running on this device.` });
  }
}
