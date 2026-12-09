# Qwen3 WebGPU hardware test (Phase 6B, disposable)

This is a local-only page for checking whether this computer can run Qwen3-4B in the browser with WebGPU, using
[Transformers.js 4.3.2](https://www.npmjs.com/package/@huggingface/transformers) and the public, ungated
[`onnx-community/Qwen3-4B-ONNX`](https://huggingface.co/onnx-community/Qwen3-4B-ONNX) weights (q4f16).

- It is **not** part of the FEMORA app and is not published: GitHub Pages only serves `femora/web/dist`.
- It needs no account, no `HF_TOKEN`, no paid API and no GPU server.
- **Privacy:** prompts and replies stay on the page.
  - The page contacts `cdn.jsdelivr.net` for the library and ONNX Runtime. The library is pinned to 4.3.2 and checked against a SHA-384 hash.
  - It contacts **Hugging Face** (`huggingface.co`, `*.hf.co`) for the model files. Both see your IP address and browser.
  - A Content-Security-Policy restricts the page to those hosts.

## Run it

You need a recent desktop browser with WebGPU. Chrome or Edge 121 or later works best; Safari and Firefox WebGPU are newer, so test them separately. The page has to be served from `localhost` (WebGPU and the Cache API need a secure context):

```bash
cd femora/tools/gpu-test
```

```bash
python3 -m http.server 8000 --bind 127.0.0.1
```

Then open <http://localhost:8000> and follow the steps:

1. **Check:** the page reports WebGPU, the GPU adapter, `shader-f16` (required for q4f16) and the storage quota. It never downloads anything by itself.
2. **Choose a model and consent:**
   - Qwen3-4B is about **2.83 GB**.
   - The 1.7B (1.43 GB) and 0.6B (0.57 GB) fallbacks are separate choices, and each needs its own consent.
   - The page never switches models by itself.
3. **Download and load:** progress bars show each file. Load time is recorded, and whether it came from the cache.
4. **Run the synthetic test:** two non-personal prompts with Qwen3's chat template and `enable_thinking: false`. It measures first-token latency, decode tokens per second and total time, and checks that no `<think>` content leaks.
5. **Copy results JSON** and send it back. The JSON includes GPU vendor and architecture, limits and timings, but no personal data.
6. **Clear cached model files** deletes the Transformers.js cache and reports what was removed.

Run it once, reload the page, and run it again to see the cached load time.

## Limits

- Browsers do not expose GPU memory use, so the page does not report it.
- `navigator.deviceMemory` is rounded and capped by the browser.
- First-token latency includes shader compilation on the first prompt.
