// WebGPU capability check and model recommendation. Pure logic is separated so it can be unit-tested.
import { ON_DEVICE_MODELS, vramFor, type OnDeviceModelId } from "./catalog";

export interface DeviceReport {
  webgpu: boolean;
  adapter: boolean;
  shaderF16: boolean;
  maxBufferMb: number;
  deviceMemoryGb?: number;   // navigator.deviceMemory (Chromium only, capped at 8)
  mobile: boolean;
  software: boolean;         // a CPU-emulated adapter (e.g. SwiftShader): works, but very slowly
  adapterName: string;
  reason?: string;           // why on-device AI isn't available
}

type GpuAdapterLike = { features: { has(f: string): boolean }; limits: { maxBufferSize: number }; info?: { vendor?: string; architecture?: string; description?: string } };
type NavLike = { gpu?: { requestAdapter(o?: unknown): Promise<GpuAdapterLike | null> }; deviceMemory?: number; userAgent?: string; userAgentData?: { mobile?: boolean } };

export async function detectDevice(nav: NavLike = navigator as unknown as NavLike, secure = typeof window === "undefined" || window.isSecureContext): Promise<DeviceReport> {
  const mobile = !!nav.userAgentData?.mobile || /Android|iPhone|iPad|Mobile/i.test(nav.userAgent ?? "");
  const base: DeviceReport = { webgpu: false, adapter: false, shaderF16: false, maxBufferMb: 0, deviceMemoryGb: nav.deviceMemory, mobile, software: false, adapterName: "" };
  if (!secure) return { ...base, reason: "WebGPU needs a secure (https) page." };
  if (!nav.gpu) return { ...base, reason: "This browser doesn't support WebGPU. Recent Chrome or Edge on desktop works best; Safari and Firefox support depends on version and platform." };
  let a: GpuAdapterLike | null = null;
  try { a = await nav.gpu.requestAdapter({ powerPreference: "high-performance" }); } catch { a = null; }
  if (!a) return { ...base, webgpu: true, reason: "WebGPU is present but no graphics adapter is available (blocked GPU, remote desktop or disabled hardware acceleration)." };
  const info = a.info ?? {};
  const software = /swiftshader|llvmpipe|software/i.test(`${info.vendor} ${info.architecture} ${info.description}`);
  return { ...base, webgpu: true, adapter: true, shaderF16: a.features.has("shader-f16"), maxBufferMb: Math.round(a.limits.maxBufferSize / 2 ** 20), software,
    adapterName: [info.vendor, info.architecture, info.description].filter(Boolean).join(" ") || "Unknown GPU" };
}

export function recommend(d: DeviceReport): { id: OnDeviceModelId | null; why: string } {
  if (!d.adapter) return { id: null, why: d.reason ?? "No WebGPU adapter." };
  if (d.software) return { id: "qwen3-0.6b", why: "Your browser is emulating the GPU in software, so only the smallest model is usable, and slowly." };
  const mem = d.deviceMemoryGb;
  if (d.mobile || (mem !== undefined && mem < 8)) return { id: d.mobile && mem !== undefined && mem < 6 ? "qwen3-0.6b" : "qwen3-1.7b", why: "Phones, tablets and devices with less than 8 GB of memory rarely fit Qwen3-4B; this smaller Qwen3 is the closest practical model." };
  return { id: "qwen3-4b", why: `Your device reports a WebGPU adapter${d.shaderF16 ? " with 16-bit shaders" : ""}. Qwen3-4B needs about ${(vramFor(ON_DEVICE_MODELS[0], d.shaderF16) / 1024).toFixed(1)} GB of graphics memory.` };
}
