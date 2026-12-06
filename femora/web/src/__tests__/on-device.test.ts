// Logic tests for the on-device (WebGPU) Qwen3 provider. These check gating, fallback and privacy rules.
// They are NOT proof that the model runs: that is verified by a real browser test that downloads the weights
// and generates text (see femora/docs/QWEN_ON_DEVICE.md, "Verification").
import { beforeEach, describe, expect, it, vi } from "vitest";
import { respond } from "../muse/engine/conversationEngine";
import { newState } from "../muse/engine/contextManager";
import { onDeviceProvider } from "../muse/providers/onDevice/provider";
import { detectDevice, recommend, type DeviceReport } from "../muse/providers/onDevice/device";
import { buildFor, modelById, ON_DEVICE_MODELS } from "../muse/providers/onDevice/catalog";
import { getState, stripThinking } from "../muse/providers/onDevice/engine";
import { DEFAULT_PRIVACY, loadPrivacy, savePrivacy } from "../muse/storage/privacy";
import { activeMuseProvider } from "../muse/providers/registry";

const ask = (provider: ReturnType<typeof onDeviceProvider>) => respond({ text: "What is perimenopause?", messageId: "u1", history: [], state: newState(), name: "Test", provider });
const dev = (p: Partial<DeviceReport>): DeviceReport => ({ webgpu: true, adapter: true, shaderF16: true, maxBufferMb: 4096, mobile: false, software: false, adapterName: "gpu", ...p });

beforeEach(() => localStorage.clear());

describe("on-device model: consent and activation", () => {
  it("is off by default", () => {
    expect(DEFAULT_PRIVACY.onDeviceModel).toBe(false);
    expect(loadPrivacy().onDeviceModel).toBe(false);
  });
  it("without opt-in Muse uses the local engine and never touches the model runtime", () => {
    const p = activeMuseProvider();
    expect(p.meta.kind).toBe("local");
    expect(getState().phase).toBe("idle");
  });
  it("with opt-in the registry returns the on-device provider (no cloud provider)", () => {
    savePrivacy({ ...DEFAULT_PRIVACY, onDeviceModel: true, onDeviceModelId: "qwen3-1.7b" });
    const p = activeMuseProvider();
    expect(p.meta.kind).toBe("on-device");
    expect(p.meta.model).toBe("Qwen3-1.7B");
  });
  it("is unavailable when consent is off, even if the model is loaded", () => {
    expect(onDeviceProvider("qwen3-4b", () => false, { ready: () => true, chat: vi.fn() }).available()).toBe(false);
  });
  it("is unavailable until the model has loaded", () => {
    expect(onDeviceProvider("qwen3-4b", () => true, { ready: () => false, chat: vi.fn() }).available()).toBe(false);
  });
});

describe("on-device model: fallback to the local knowledge engine", () => {
  it("not loaded → local engine answers, model never called", async () => {
    const chat = vi.fn();
    const { turn } = await ask(onDeviceProvider("qwen3-4b", () => true, { ready: () => false, chat }));
    expect(chat).not.toHaveBeenCalled();
    expect(turn.provider).toMatch(/^muse-local/);
  });
  it("runtime error or timeout → grounded local answer", async () => {
    for (const err of ["on-device-timeout", "GPU device lost"]) {
      const { turn } = await ask(onDeviceProvider("qwen3-4b", () => true, { ready: () => true, chat: async () => { throw new Error(err); } }));
      expect(turn.provider).toBe("muse-local (fallback)");
      expect(turn.text.length).toBeGreaterThan(20);
    }
  });
  it("invented numbers → grounded local answer", async () => {
    const { turn } = await ask(onDeviceProvider("qwen3-4b", () => true, { ready: () => true, chat: async () => "Studies show 87% of women get this at 41." }));
    expect(turn.provider).toMatch(/grounding fallback/);
    expect(turn.text).not.toContain("87%");
  });
  it("a grounded model reply is used and labelled as on-device", async () => {
    const chat = vi.fn(async () => "Perimenopause is the transition before menopause, when hormone levels change and periods can become irregular.");
    const { turn } = await ask(onDeviceProvider("qwen3-0.6b", () => true, { ready: () => true, chat }));
    expect(turn.provider).toBe("on-device:qwen3-0.6b");
    const [messages, opts] = chat.mock.calls[0] as unknown as [{ role: string; content: string }[], { maxTokens: number; timeoutMs: number }];
    expect(messages[0].role).toBe("system");
    expect(messages[0].content).toContain("Reviewed knowledge");
    expect(opts.maxTokens).toBeLessThanOrEqual(400);
  });
  it("safety rules run before any model", async () => {
    const chat = vi.fn(async () => "x");
    const { turn } = await respond({ text: "I have chest pain and can't breathe", messageId: "u1", history: [], state: newState(), name: "T", provider: onDeviceProvider("qwen3-4b", () => true, { ready: () => true, chat }) });
    expect(turn.provider).toBe("safety-rules");
    expect(chat).not.toHaveBeenCalled();
  });
});

describe("device detection and recommendation", () => {
  it("no WebGPU → unsupported with a reason", async () => {
    const d = await detectDevice({ userAgent: "Firefox" }, true);
    expect(d.adapter).toBe(false); expect(d.reason).toMatch(/WebGPU/);
    expect(recommend(d).id).toBeNull();
  });
  it("insecure page → unsupported", async () => { expect((await detectDevice({}, false)).reason).toMatch(/secure/); });
  it("no adapter → unsupported", async () => {
    const d = await detectDevice({ gpu: { requestAdapter: async () => null } }, true);
    expect(d.webgpu).toBe(true); expect(d.adapter).toBe(false);
  });
  it("reads shader-f16 and software adapters", async () => {
    const d = await detectDevice({ gpu: { requestAdapter: async () => ({ features: new Set(["shader-f16"]), limits: { maxBufferSize: 2 ** 31 }, info: { vendor: "google", architecture: "swiftshader" } }) } }, true);
    expect(d.shaderF16).toBe(true); expect(d.software).toBe(true);
    expect(recommend(d).id).toBe("qwen3-0.6b");
  });
  it("recommends Qwen3-4B on a capable desktop and smaller Qwen3 on phones / low memory", () => {
    expect(recommend(dev({})).id).toBe("qwen3-4b");
    expect(recommend(dev({ mobile: true, deviceMemoryGb: 8 })).id).toBe("qwen3-1.7b");
    expect(recommend(dev({ mobile: true, deviceMemoryGb: 4 })).id).toBe("qwen3-0.6b");
    expect(recommend(dev({ deviceMemoryGb: 4 })).id).toBe("qwen3-1.7b");
  });
  it("chooses the 32-bit build when 16-bit shaders are missing", () => {
    expect(buildFor(modelById("qwen3-4b"), true)).toBe("Qwen3-4B-q4f16_1-MLC");
    expect(buildFor(modelById("qwen3-4b"), false)).toBe("Qwen3-4B-q4f32_1-MLC");
  });
  it("catalogue lists only Qwen3 models with documented sizes", () => {
    for (const m of ON_DEVICE_MODELS) { expect(m.label).toMatch(/^Qwen3-/); expect(m.downloadGb).toBeGreaterThan(0); }
  });
});

describe("output handling", () => {
  it("removes Qwen3 thinking blocks", () => {
    expect(stripThinking("<think>hidden</think>\nAnswer")).toBe("Answer");
    expect(stripThinking("<think>unfinished")).toBe("");
  });
});

describe("error reporting", () => {
  it("never reports 'undefined' for non-Error failures", async () => {
    const { errorText } = await import("../muse/providers/onDevice/engine");
    expect(errorText(new Error("x"))).toBe("x");
    expect(errorText("y")).toBe("y");
    expect(errorText({ message: "z" })).toBe("z");
    expect(errorText({ code: 1 })).toBe('{"code":1}');
  });
});
