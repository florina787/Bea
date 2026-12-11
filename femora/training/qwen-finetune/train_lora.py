"""LoRA fine-tune of a small Qwen model on data/train.jsonl, evaluated on data/eval.jsonl.

Runs on one NVIDIA L4 (24 GB). NOT run from this repository's CI: it runs only as the approved GCP job described in
PLAN.md. Output: a LoRA adapter plus a merged model in out/, ready for GGUF conversion and the safety gate.

  pip install "torch>=2.4" "transformers>=4.57" "peft>=0.13" "datasets>=3" "accelerate>=1"
  python3 train_lora.py --model Qwen/Qwen3-1.7B --epochs 2
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent


def load(name: str) -> list[dict]:
    return [json.loads(line) for line in (HERE / "data" / f"{name}.jsonl").read_text(encoding="utf-8").splitlines()]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default="Qwen/Qwen3-1.7B")
    ap.add_argument("--epochs", type=float, default=2)
    ap.add_argument("--lr", type=float, default=2e-4)
    ap.add_argument("--rank", type=int, default=16)
    ap.add_argument("--max-len", type=int, default=1024)
    ap.add_argument("--out", default=str(HERE / "out"))
    a = ap.parse_args()

    import torch
    from datasets import Dataset
    from peft import LoraConfig, get_peft_model
    from transformers import AutoModelForCausalLM, AutoTokenizer, DataCollatorForLanguageModeling, Trainer, TrainingArguments

    tok = AutoTokenizer.from_pretrained(a.model)
    tok.pad_token = tok.pad_token or tok.eos_token

    def encode(row: dict) -> dict:
        # Loss only on the assistant's reply: the model learns how to answer, not to repeat questions.
        prompt = tok.apply_chat_template(row["messages"][:-1], tokenize=False, add_generation_prompt=True)
        full = prompt + row["messages"][-1]["content"] + tok.eos_token
        ids = tok(full, truncation=True, max_length=a.max_len)["input_ids"]
        n_prompt = len(tok(prompt, truncation=True, max_length=a.max_len)["input_ids"])
        return {"input_ids": ids, "labels": [-100] * n_prompt + ids[n_prompt:]}

    train = Dataset.from_list(load("train")).map(encode, remove_columns=["messages", "source", "licence"])
    evals = Dataset.from_list(load("eval")).map(encode, remove_columns=["messages", "source", "licence"])

    model = AutoModelForCausalLM.from_pretrained(a.model, torch_dtype=torch.bfloat16, device_map="auto")
    model = get_peft_model(model, LoraConfig(r=a.rank, lora_alpha=2 * a.rank, lora_dropout=0.05, task_type="CAUSAL_LM",
                                             target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"]))
    model.print_trainable_parameters()

    def collate(batch):
        m = max(len(b["input_ids"]) for b in batch)
        pad = lambda xs, v: xs + [v] * (m - len(xs))  # noqa: E731
        return {"input_ids": torch.tensor([pad(b["input_ids"], tok.pad_token_id) for b in batch]),
                "labels": torch.tensor([pad(b["labels"], -100) for b in batch]),
                "attention_mask": torch.tensor([pad([1] * len(b["input_ids"]), 0) for b in batch])}

    args = TrainingArguments(output_dir=a.out, num_train_epochs=a.epochs, learning_rate=a.lr, per_device_train_batch_size=4,
                             gradient_accumulation_steps=4, bf16=True, logging_steps=10, eval_strategy="epoch", save_strategy="epoch",
                             save_total_limit=1, report_to=[], lr_scheduler_type="cosine", warmup_ratio=0.03)
    trainer = Trainer(model=model, args=args, train_dataset=train, eval_dataset=evals, data_collator=collate)
    trainer.train()
    metrics = trainer.evaluate()
    Path(a.out).mkdir(parents=True, exist_ok=True)
    (Path(a.out) / "eval_metrics.json").write_text(json.dumps(metrics, indent=2))
    model.save_pretrained(Path(a.out) / "adapter")
    model.merge_and_unload().save_pretrained(Path(a.out) / "merged", safe_serialization=True)
    tok.save_pretrained(Path(a.out) / "merged")
    print(json.dumps(metrics))


if __name__ == "__main__":
    main()
