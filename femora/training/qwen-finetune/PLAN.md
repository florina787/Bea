# Plan: fine-tune Qwen for FEMORA on Google Cloud

Status: **ready to run, not run yet.** Dataset: 1,510 examples (1,415 train, 95 eval), including 61 safety cases. Run with `bash run_on_gcp.sh` in Cloud Shell. Nothing here has touched Google Cloud. Each step marked 🔒 needs your explicit approval.

## What fine-tuning will and won't do

- **Will:** make answers more articulate, warmer and more consistently in Muse's style; teach it to refuse doses and diagnoses and to send urgent symptoms to care.
- **Won't:** make it "know everything", or make it a reliable source of medical facts. A 2-billion-parameter model still makes mistakes. That is why Muse keeps its safety rules first, prefers reviewed answers, and labels the model's own answers "AI-written · not reviewed".

## Data (only what we're allowed to train on)

| Source | Examples | Licence | Status |
|---|---|---|---|
| MedlinePlus health topic summaries (US National Library of Medicine) | 1,012 | Public domain | Built (`build_dataset.py`) |
| FEMORA synthetic companion dialogues | 11 | Project-owned | Built (1 dropped: contains an "mg a day" figure) |
| FEMORA safety refusals (doses, diagnosis, emergency, crisis) | 6, in both splits | Project-owned | Built |
| Muse's own reviewed replies: 221 test conversations, 184 topic questions, 55 safety probes | 460 | Project-owned (cites NHS, MedlinePlus, WHO) | Built (`export-training.test.ts`) |
| MedQuAD (NIH consumer-health Q&A) | ≈16,000 with answers | **To confirm.** 31,034 answers were removed upstream for MedlinePlus copyright, and the licence isn't stated clearly in the sources checked | Not downloaded |
| OpenAssistant oasst2, English replies | ≈10,000 | Apache-2.0 | Not downloaded |

Excluded: anything with real patient conversations, scraped doctor-forum data with unclear licences, and any example containing a medicine dose.
"All the medical datasets in the world" isn't possible: most medical data is private patient data, and many public sets don't allow reuse.

## Model

Recommended: **Qwen3-1.7B** (Apache-2.0, text). It converts cleanly to the format Ollama serves. The model served today is Qwen3-VL-2B (vision + text). Fine-tuned vision-language models don't yet convert reliably to Ollama's format, and Muse only sends text.
Alternative: keep Qwen3-VL-2B and train it, accepting the conversion risk.

## Where and how much

- **GPU:** one NVIDIA L4. In Canada it's offered in **Toronto (northamerica-northeast2)**, not Montréal, so the data stays in Canada. The Montréal region offers only older T4/P4 GPUs.
- **Machine:** g2-standard-8 Spot VM. Spot price is about **US$0.34/hour** (on-demand ≈ US$0.85/hour). Check the live pricing page before running.
- **Time:** about 1 hour for the 1,000-example set; about 3–4 hours with MedQuAD and OpenAssistant.
- **Estimated cost:** **≈ US$1–3** for training, plus a few cents of storage. Allow up to US$8 for retries and evaluation.
- **Budget:** the kill switch removes access to the model when spending reaches the full $10 (CAD) monthly budget. Training (≈ CAD 1.50–4) plus normal use should fit, but a retry could push the project over and switch Muse's cloud model off for the rest of the month. I recommend raising the budget to CAD 20 for that month. 🔒

## Steps

1. ✅ Build the dataset from licensed sources (`python3 build_dataset.py`).
2. Expand the safety refusals to ≥200 and confirm MedQuAD's licence; then add `--medquad` and `--oasst`.
3. 🔒 Request a GPU quota of 1 × L4 in northamerica-northeast2. New projects start at 0, and Google reviews the request.
4. 🔒 Grant the deploy identity permission to start one training VM (IAM change), or run it from Cloud Shell yourself.
5. 🔒 Run `train_lora.py` on a Spot g2-standard-8 that deletes itself when finished. The adapter is saved to a private Cloud Storage bucket.
6. Evaluate offline: the 230 Muse conversation scenarios, the 55 safety probes, and a side-by-side comparison of 50 answers with the current model. The new model must not fail any safety probe.
7. 🔒 Convert to GGUF and build a new femora-llm image. Deploy it to **staging only** and benchmark speed. A 1.7B model should be faster than today's.
8. 🔒 Switch over, keeping the old image ready for an instant rollback.

## Files

- `build_dataset.py`: builds `data/train.jsonl` and `data/eval.jsonl`, with the source and licence of every example.
- `train_lora.py`: LoRA fine-tune; writes `out/adapter`, `out/merged` and `out/eval_metrics.json`.
- `data/` and `out/` are not committed; they're rebuilt from the scripts.
