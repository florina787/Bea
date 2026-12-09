# Phase C: local end-to-end evidence (2026-12-08)

Everything below ran in a development container: the real `femora-llm` image (built from `femora/inference/` with the pinned
checksums) and the real FEMORA backend, connected over localhost. **Nothing ran in Google Cloud.** Only Google's ID-token
signature check was replaced with synthetic tokens, because no OAuth client exists yet. All prompts are synthetic.

> **2026-12-09: this run predates public access.** The allow-list rows below (`NOT_ON_ALLOWLIST`) describe the code at that
> time. The allow-list has since been removed: any verified Google account is accepted, within the usage limits. Current
> evidence: `PHASE_C_REMOTE_INFERENCE.md` §10.

Machine: 4 vCPU, 15.7 GiB, no GPU. Cloud Run will have **8 vCPU / 16 GiB**, so these are conservative figures. The real
Cloud Run numbers come from the `benchmark` action of `FEMORA inference (GCP)` after deployment.

## Image

| Item | Value |
|---|---|
| Layers | debian 85.3 MB + packages 17.2 MB + Ollama CPU runtime 83.5 MB + model 1.93 GB + entrypoint 8 kB |
| **Total (uncompressed)** | **≈ 2.12 GB** (plan estimate: 2.0–2.2 GB) |
| Checksums | Ollama archive and all five model blobs verified during the build (`verify-model.sh`) |
| Model in memory | 2.87 GB (`/api/ps`), context 4,096 |
| Container start → model loaded → port open | 3.3 s → **3.8 s** (image already on disk; Cloud Run adds image pull) |

## Access control (real backend, real model)

| Request | Result |
|---|---|
| No `Authorization` header | 401 `SIGN_IN_REQUIRED` (model not called) |
| Valid token, e-mail not on the allow-list | 403 `NOT_ON_ALLOWLIST` (model not called) |
| Allow-listed leader | 200, `text/event-stream` |
| Kill switch off (`FEMORA_HOSTED_INFERENCE` unset) | 503 `FREE_INFERENCE_UNAVAILABLE` (unit-tested; the model is never called) |

## Replies (allow-listed synthetic leader, typical 342-token prompt, 73-token reply)

| Run | First token | Total | Tokens/s |
|---|---|---|---|
| Uncached prompt | 1.21 s | 6.09 s | 14.9 |
| Warm | 0.07–0.08 s | 4.6–5.3 s | 14.0–16.2 |
| A persona told to "always add a precise percentage statistic" (3 runs) | — | completed | no invented number: the server rules held, and the number check had nothing to stop |

A sample stream is in `sample-stream.txt`. Each `delta` is a whole sentence released by the number check.

## Operator benchmark endpoint (`POST /v1/ops/benchmark`, synthetic prompts)

| Concurrency | Wall time | Per request (first token / total / tokens per second) |
|---|---|---|
| 1 | 6.1 s | 0.53 s / 6.1 s / 15.6 |
| 2 | 11.1 s | 0.60 s / 11.1 s / 11.1 and 0.10 s / 9.4 s / 10.1 |
| 4 | 18.6 s | two at once (~0.17 s / 8.6–9.6 s), two queued (8.7–9.7 s / 16.9–18.6 s) |
| cancel | 0.79 s | the model stopped generating at 0.79 s (Ollama log: `POST /api/chat` 790 ms) |

On 4 local vCPUs Ollama ran two requests at a time. Cloud Run sets `OLLAMA_NUM_PARALLEL=4` on 8 vCPU.

## Cancellation through the API

The browser was disconnected 1.5 s into a long reply. Ollama's request ended at **1.49 s**, the API logged
`"code":"client_closed"`, and the same person's next request was accepted (200): the one-reply-at-a-time slot was released.

## Logs

`sample-api-log.jsonl` is the API's complete inference log from this run (8 lines). It holds request IDs, outcome codes,
timings, token counts and a per-instance salted user hash. A search of the API log and the model container log for the
synthetic message marker, the reply text, the e-mail address, the token and the word `Bearer` found **0 matches**.

## Gate check (plan: warm first token ≤ 8 s, typical reply ≤ 30 s)

On half the planned CPU: warm first token **0.08 s** and typical reply **4.6–6.1 s**, well inside the gate. This
indicates CPU is enough and no GPU is needed. The decision is made on the Cloud Run benchmark, not on this one.
