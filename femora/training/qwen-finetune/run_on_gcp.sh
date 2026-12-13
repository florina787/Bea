#!/usr/bin/env bash
# Runs FEMORA's Qwen LoRA fine-tune once on Google Cloud. Paste into Cloud Shell from this folder
# (or: git clone the repo, cd femora/training/qwen-finetune, python3 build_dataset.py, bash run_on_gcp.sh).
#
# What it does, and nothing else:
#   1. Checks you have L4 GPU quota in Toronto (northamerica-northeast2). If not, it stops and says how to request it.
#   2. Creates a private bucket gs://<project>-training (Toronto, files auto-deleted after 30 days) and uploads the
#      dataset and training script.
#   3. Starts ONE Spot g2-standard-8 VM (1 x NVIDIA L4) that trains, uploads the result, then deletes itself.
#      Hard limit: the VM is deleted after 4 hours whatever happens (--max-run-duration).
# Expected cost: about US$0.34/hour for the VM while it runs (1-2 hours), plus cents of storage.
# It does not touch Cloud Run, IAM, billing or any existing resource.
set -euo pipefail
PROJECT="${PROJECT:-femora-516922}"
REGION="northamerica-northeast2"
ZONES=("northamerica-northeast2-a" "northamerica-northeast2-b")
BUCKET="gs://${PROJECT}-training"
VM="femora-train-$(date +%Y%m%d-%H%M)"
MODEL="${MODEL:-Qwen/Qwen3-1.7B}"
HERE="$(cd "$(dirname "$0")" && pwd)"

gcloud config set project "$PROJECT" >/dev/null
[[ -s "$HERE/data/train.jsonl" ]] || { echo "Run: python3 build_dataset.py first"; exit 1; }

echo "== 1. Checking GPU quota =="
gcloud services enable compute.googleapis.com storage.googleapis.com >/dev/null
q=$(gcloud compute regions describe "$REGION" --format=json | python3 -c 'import json,sys; d=json.load(sys.stdin); print(max([int(x["limit"]) for x in d["quotas"] if x["metric"] in ("PREEMPTIBLE_NVIDIA_L4_GPUS","NVIDIA_L4_GPUS")] or [0]))')
g=$(gcloud compute project-info describe --format=json | python3 -c 'import json,sys; d=json.load(sys.stdin); print(next((int(x["limit"]) for x in d["quotas"] if x["metric"]=="GPUS_ALL_REGIONS"), 0))')
echo "L4 quota in $REGION: $q   ·   GPUs (all regions): $g"
if [[ "$q" -lt 1 || "$g" -lt 1 ]]; then
  cat <<MSG
No GPU quota yet. Request it once (usually approved within minutes to 2 days):
  Console → IAM & Admin → Quotas & system limits → filter:
   • "GPUs (all regions)"                                 → request 1
   • "Preemptible NVIDIA L4 GPUs", region $REGION         → request 1
  Reason: "One short fine-tuning run of a small open model for a non-profit health demo."
Then run this script again.
MSG
  exit 2
fi

echo "== 2. Private bucket and upload =="
gcloud storage buckets describe "$BUCKET" >/dev/null 2>&1 || {
  gcloud storage buckets create "$BUCKET" --location="$REGION" --uniform-bucket-level-access --public-access-prevention
  printf '{"rule":[{"action":{"type":"Delete"},"condition":{"age":30}}]}' > /tmp/lc.json
  gcloud storage buckets update "$BUCKET" --lifecycle-file=/tmp/lc.json
}
gcloud storage cp "$HERE/train_lora.py" "$HERE/data/train.jsonl" "$HERE/data/eval.jsonl" "$BUCKET/job/"

echo "== 3. Finding the current Deep Learning VM image (CUDA, Ubuntu) =="
FAMILY=$(gcloud compute images list --project deeplearning-platform-release --no-standard-images \
  --filter="family~^common-cu12[0-9]+-ubuntu-2[24]04-nvidia-[0-9]+$ AND -deprecated.state:*" \
  --format="value(family)" --sort-by=~creationTimestamp | head -1)
[[ -n "$FAMILY" ]] || { echo "No CUDA image family found"; exit 1; }
echo "Image family: $FAMILY"

cat > /tmp/startup.sh <<STARTUP
#!/bin/bash
set -x
exec > >(tee /var/log/femora-train.log) 2>&1
B="$BUCKET"; M="$MODEL"; NAME=\$(curl -s -H Metadata-Flavor:Google http://metadata/computeMetadata/v1/instance/name)
ZONE=\$(curl -s -H Metadata-Flavor:Google http://metadata/computeMetadata/v1/instance/zone | awk -F/ '{print \$NF}')
for i in \$(seq 1 60); do nvidia-smi && break; sleep 10; done
mkdir -p /opt/job/data && cd /opt/job
gcloud storage cp "\$B/job/train_lora.py" . && gcloud storage cp "\$B/job/train.jsonl" "\$B/job/eval.jsonl" data/
python3 -m venv /opt/venv && . /opt/venv/bin/activate
pip install -q "torch>=2.4" "transformers>=4.57" "peft>=0.13" "datasets>=3" "accelerate>=1"
python3 train_lora.py --model "\$M" --epochs 2 --out /opt/job/out && STATUS=ok || STATUS=failed
echo "\$STATUS" > /opt/job/STATUS
gcloud storage cp -r /opt/job/out/adapter /opt/job/out/merged /opt/job/out/eval_metrics.json /opt/job/STATUS /var/log/femora-train.log "\$B/result/\$NAME/" || true
gcloud compute instances delete "\$NAME" --zone "\$ZONE" --quiet || shutdown -h now
STARTUP

echo "== 4. Starting the Spot training VM =="
for Z in "${ZONES[@]}"; do
  if gcloud compute instances create "$VM" --zone "$Z" --machine-type g2-standard-8 \
      --accelerator=type=nvidia-l4,count=1 --maintenance-policy=TERMINATE \
      --provisioning-model=SPOT --instance-termination-action=DELETE --max-run-duration=4h \
      --image-family="$FAMILY" --image-project=deeplearning-platform-release --boot-disk-size=100GB \
      --metadata=install-nvidia-driver=True --metadata-from-file=startup-script=/tmp/startup.sh \
      --scopes=cloud-platform --labels=app=femora,purpose=finetune; then
    echo "Started $VM in $Z."
    echo "Follow progress:  gcloud compute ssh $VM --zone $Z -- tail -f /var/log/femora-train.log"
    echo "Result appears in: $BUCKET/result/$VM/   (STATUS file says ok or failed)"
    exit 0
  fi
  echo "No capacity in $Z, trying the next zone…"
done
echo "No Spot L4 capacity right now in Toronto. Try again later."; exit 3
