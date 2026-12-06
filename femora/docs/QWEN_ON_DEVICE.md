# FEMORA Muse: on-device Qwen3 (WebGPU)

Muse can write its replies with a **Qwen3 language model that runs inside the person's browser** through WebGPU. There's no server, no API key, no Hugging Face account and no inference bill. Conversations never leave the device.

This replaces the earlier hosted-inference plan (FastAPI + Hugging Face Inference Providers + `HF_TOKEN`). The owner chose not to create or maintain any tokens or third-party inference credentials, so no backend or token is part of this implementation.

## Architecture

```text
 FEMORA (React/Vite on GitHub Pages, /Bea/)
        │
 Muse conversation engine (unchanged, deterministic)
   1. safety rules ──────────────► urgent? answer + escalate (no model)
   2. extraction, retrieval, intent, library, interview
   3. calculations, cycle forecast, baselines (tested code, never the model)
   4. grounded draft answer + the single follow-up question
        │
 MuseProvider registry ── only what the person switched on in Settings:
   • their own llama.cpp server        (existing)
   • on-device Qwen3 (WebGPU)          (new: explicit opt-in)
   • FEMORA backend                    (existing; only if configured AND allowed; none is configured)
   • local knowledge engine            (default and fallback)
        │
 On-device provider ── Web Worker ── WebLLM runtime ── WebGPU ── your GPU
        │                                   ▲
        │                 model files, once: huggingface.co (weights)
        │                                    raw.githubusercontent.com (WebGPU kernels)
        ▼                 cached in the browser (Cache Storage)
 Quality gate: any number not in the reviewed draft → reply rejected → local answer
```

The model only rephrases Muse's reviewed draft in a conversational voice, using the supplied knowledge (the same grounded prompt as the llama.cpp provider). It can't add a follow-up question, change a number, or run before the safety rules.

## Can Qwen3-4B run in the browser? (checked 2026-12-06)

| Runtime | Qwen3-4B support | Notes |
|---|---|---|
| **WebLLM 0.2.89** (MLC, Apache-2.0) | **Yes**: prebuilt `Qwen3-4B-q4f16_1-MLC` and `q4f32_1` | WebGPU kernels compiled per model; OpenAI-style chat API; `enable_thinking:false` supported; Web Worker engine; Cache Storage |
| Transformers.js (ONNX) | `onnx-community/Qwen3-4B-ONNX` exists | Larger graphs in the browser, less tuned for 4B decoder-only models on WebGPU; not used |

**Chosen runtime: WebLLM.** It has an official prebuilt WebGPU build of Qwen3-4B, so nothing is converted or hosted by FEMORA.

Qwen3-4B here is the original **Qwen3-4B** (hybrid thinking model, Apache-2.0). WebLLM has no browser build of **Qwen3-4B-Instruct-2507**, the model used for the local llama.cpp path. Thinking is switched off for Muse (`enable_thinking: false`), and any `<think>` block is stripped.

### Sizes and memory

| Model | Download (once) | GPU memory, 16-bit shaders | GPU memory, 32-bit build | Context |
|---|---|---|---|---|
| **Qwen3-4B** | 2.28 GB | ≈ 3.4 GB | ≈ 4.3 GB | 4,096 tokens |
| Qwen3-1.7B | 0.98 GB | ≈ 2.0 GB | ≈ 2.6 GB | 4,096 tokens |
| Qwen3-0.6B | 0.35 GB | ≈ 1.4 GB | ≈ 1.9 GB | 4,096 tokens |

Download sizes come from the Hugging Face file listings of `mlc-ai/<model>`. GPU memory figures are WebLLM's stated `vram_required_MB`. The 16-bit builds need the WebGPU `shader-f16` feature; FEMORA picks the 32-bit build automatically when it's missing.

### Recommendation
- **Desktop or laptop with a discrete GPU, or Apple Silicon with 16 GB+:** Qwen3-4B (the default).
- **Integrated GPU, 8 GB machines, recent tablets:** **Qwen3-1.7B**, the closest practical alternative.
- **Phones and low-memory devices:** Qwen3-0.6B, or stay with the local knowledge engine.

Settings shows a recommendation based on the detected adapter, `shader-f16`, `navigator.deviceMemory` and whether the device is mobile. The person can still choose any model. If it doesn't fit, loading fails cleanly and Muse keeps using the local engine.

### Compatibility
- **Works best:** Chrome or Edge 113+ on Windows, macOS and ChromeOS with hardware acceleration on.
- **Varies:** Chrome on Android (newer devices), Safari (WebGPU in recent versions), Firefox (WebGPU rolling out by platform). Linux Chrome may need GPU flags.
- **Not supported:** no WebGPU, no adapter (blocked GPU, remote desktop, hardware acceleration off), non-https pages. Settings explains the reason and Muse uses its local engine.
- A **software adapter** (SwiftShader/llvmpipe) is detected and labelled; it works but is very slow.

## Using it
1. Open **Settings → On-device AI model (WebGPU)**. Compatibility is checked automatically; nothing is downloaded.
2. Choose a model and press **Download … and activate**. The card shows the download size, a progress bar, the loading stage, and an error if it fails.
3. When it's ready, **Use … to write Muse's replies** is switched on. **Run a quick test** generates a real sentence and shows how long it took.
4. Muse's header shows the live state: "Qwen3-4B on this device", "loading N%, local engine meanwhile", or "not loaded".
5. On later visits the model restarts **from the browser cache only** (no new download) if it was activated. Otherwise Muse uses the local engine until the person loads it again.
6. **Unload from memory** frees GPU memory. **Remove downloaded files** deletes the cached model. Unticking the box stops using it at once.

## Privacy
- Conversations, symptoms, records and profile data are processed **only on the device**. The provider has no network code: it calls the in-browser engine.
- The **only** network traffic is the one-time download of public model files from `huggingface.co` and `raw.githubusercontent.com`. Those services can see the IP address and which public model was downloaded, never conversation content.
- No account, token or API key exists anywhere in the code, build or Pages artefact (`npm run check:dist` scans for keys).
- Muse **never switches to cloud inference on its own**. The FEMORA backend provider stays disabled unless a backend URL is configured at build time *and* the person allows hosted replies; none is configured.
- Local storage isn't encrypted (existing FEMORA limitation). The public site uses example data; don't enter real identifiable health information.

## Safety
- Deterministic safety rules, the symptom interview, cycle calculations, forecasts and baselines run **before and outside** the model.
- The model receives only Muse's reviewed draft, the knowledge entries used to write it, a rolling summary and recent turns. It never receives the full history, local storage or profile.
- If a reply contains any number that isn't in the grounding, it's rejected and the reviewed draft is shown instead. Errors, out-of-memory, a lost GPU device and the 120-second timeout all fall back the same way.
- Replies are labelled as AI-generated, on-device, in the "Made by" details.

## Limitations
- First download: 0.35–2.28 GB, which can be slow on mobile data. The browser may evict the cache when storage is low.
- Speed depends entirely on the GPU. Weak GPUs give a slow first reply, and loading weights into GPU memory takes time even from cache.
- The 4,096-token context window is ample for Muse's grounded prompt, but long conversations are summarised.
- Small models write less fluently and can still be wrong; the grounding gate limits but doesn't eliminate this.
- Cost: $0. No infrastructure was created. GitHub Pages serves the app; the model files come from public repositories.

## Verification (what was actually tested, 2026-12-06)

**Unit tests** (`src/__tests__/on-device.test.ts`, 19 tests) cover logic only, not the model:
- opt-in is off by default; gating on consent and readiness;
- fallback on error, timeout, a lost GPU device and invented numbers;
- safety rules run before the model;
- device detection, recommendation and build selection;
- thinking-block removal and error text.

**Real browser test, no mocks** (Playwright, production build, Chromium with WebGPU). The test machine has **no physical GPU**, so Chromium used its software adapter (SwiftShader, CPU-emulated, no `shader-f16`).

| Step | Result |
|---|---|
| WebGPU detection | ✅ adapter found, labelled "google swiftshader"; recommendation Qwen3-0.6B with the software-GPU warning |
| Download real weights from Hugging Face (Qwen3-0.6B-q4f32_1-MLC, 0.35 GB) and kernels from GitHub | ✅ |
| Initialise the model on WebGPU | ✅ ready in 6 s |
| Reload page → resume from browser cache | ✅ ready in 2 s, **0 external requests** |
| Generate text | ❌ **not verified here**: the emulated GPU process dropped the device after 305 s on the first forward pass ("Device was lost"), with and without the GPU watchdog |
| Muse fallback when the device is lost | ✅ Muse answered with its local knowledge engine; the app now shows a clear "graphics device stopped the model" message |

**Not yet proven:** that Qwen3 generates text in FEMORA on real hardware. Qwen3-4B speed is also unmeasured. Verify on a device with a real GPU:
1. Open `/Bea/app/settings` in Chrome or Edge with hardware acceleration on.
2. In **On-device AI model (WebGPU)**, download Qwen3-0.6B or Qwen3-4B.
3. Press **Run a quick test**. It shows the model's real answer and how long it took.
4. Open Muse and ask "What is perimenopause?". The header should show the model "on this device", and the reply's "Made by" line names it.

## Switching models later
Add an entry to `src/muse/providers/onDevice/catalog.ts` with the WebLLM model ids (any model in WebLLM's prebuilt list, e.g. Qwen3-8B or a newer Qwen), its download size and memory figures. No other code changes are needed.

## Files
- `src/muse/providers/onDevice/catalog.ts`: models, sizes, memory
- `src/muse/providers/onDevice/device.ts`: WebGPU detection and recommendation
- `src/muse/providers/onDevice/engine.ts`: lazy WebLLM loading, progress, cache, generation, timeout
- `src/muse/providers/onDevice/worker.ts`: Web Worker host
- `src/muse/providers/onDevice/provider.ts`: `MuseProvider` implementation
- `src/muse/providers/registry.ts`: opt-in precedence; resume from cache
- `src/muse/storage/privacy.ts`: `onDeviceModel` (default off) and `onDeviceModelId`
- `src/muse/ui/OnDeviceModelCard.tsx`, `ProviderBadge.tsx`, `useOnDeviceState.ts`: UI
