// On-device Qwen3 models that run in the browser through WebGPU (WebLLM / MLC prebuilt builds).
// Sizes were read from the Hugging Face file listings and WebLLM 0.2.89's prebuilt config on 2026-12-06.
// Every model is Apache-2.0 (Qwen3 base licence) and public: no account or token is needed to download it.
export type OnDeviceModelId = "qwen3-4b" | "qwen3-1.7b" | "qwen3-0.6b";
export interface OnDeviceModel {
  id: OnDeviceModelId;
  label: string;
  params: string;
  /** WebLLM model ids: f16 needs the WebGPU "shader-f16" feature; f32 works without it but needs more GPU memory. */
  build: { f16: string; f32: string };
  downloadGb: number;               // one-time download, same for both builds (verified file listing)
  vramMb: { f16: number; f32: number }; // WebLLM's stated GPU memory requirement
  contextTokens: number;            // context window of the prebuilt WebGPU build
  note: string;
}
export const ON_DEVICE_MODELS: OnDeviceModel[] = [
  { id: "qwen3-4b", label: "Qwen3-4B", params: "4.0B", build: { f16: "Qwen3-4B-q4f16_1-MLC", f32: "Qwen3-4B-q4f32_1-MLC" }, downloadGb: 2.28, vramMb: { f16: 3432, f32: 4328 }, contextTokens: 4096,
    note: "Best quality. Needs a desktop or laptop GPU with roughly 4 GB of free graphics memory." },
  { id: "qwen3-1.7b", label: "Qwen3-1.7B", params: "1.7B", build: { f16: "Qwen3-1.7B-q4f16_1-MLC", f32: "Qwen3-1.7B-q4f32_1-MLC" }, downloadGb: 0.98, vramMb: { f16: 2037, f32: 2635 }, contextTokens: 4096,
    note: "Closest practical alternative when Qwen3-4B doesn't fit: integrated GPUs, 8 GB laptops, some tablets." },
  { id: "qwen3-0.6b", label: "Qwen3-0.6B", params: "0.6B", build: { f16: "Qwen3-0.6B-q4f16_1-MLC", f32: "Qwen3-0.6B-q4f32_1-MLC" }, downloadGb: 0.35, vramMb: { f16: 1403, f32: 1925 }, contextTokens: 4096,
    note: "Smallest and fastest; noticeably weaker writing. For low-memory devices and quick tests." },
];
export const modelById = (id: string) => ON_DEVICE_MODELS.find((m) => m.id === id) ?? ON_DEVICE_MODELS[0];
export const buildFor = (m: OnDeviceModel, f16: boolean) => (f16 ? m.build.f16 : m.build.f32);
export const vramFor = (m: OnDeviceModel, f16: boolean) => (f16 ? m.vramMb.f16 : m.vramMb.f32);
/** Hosts the browser contacts to download model files. Conversations are never sent anywhere. */
export const MODEL_HOSTS = ["huggingface.co (model weights)", "raw.githubusercontent.com (WebGPU kernels)"];
