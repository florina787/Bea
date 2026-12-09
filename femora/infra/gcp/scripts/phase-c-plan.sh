#!/usr/bin/env bash
# Phase C plan, read-only. Backs up the state, then writes a plan file outside the repository and prints only a
# summary (addresses and actions, names of changed attributes). Applies nothing. Run in Cloud Shell from
# femora/infra/gcp, where the live state is. Needs terraform.tfvars (not committed) with:
#   enable_inference = true, google_client_id = "...apps.googleusercontent.com", billing_account_id = "XXXXXX-XXXXXX-XXXXXX"
set -euo pipefail
cd "$(dirname "$0")/.."
grep -q '^enable_inference *= *true' terraform.tfvars 2>/dev/null || { echo "Set enable_inference = true in terraform.tfvars first."; exit 1; }
bash scripts/state-backup.sh
umask 077
OUT="$HOME/femora-plans"; mkdir -p "$OUT"; chmod 700 "$OUT"
TS=$(date -u +%Y%m%dT%H%M%SZ)
terraform init -input=false -backend=false >/dev/null 2>&1 || terraform init -input=false >/dev/null
terraform validate >/dev/null
terraform plan -input=false -lock=true -out="$OUT/phase-c.$TS.tfplan" -no-color > "$OUT/phase-c.$TS.log" 2>&1 || { tail -20 "$OUT/phase-c.$TS.log"; exit 1; }
terraform show -json "$OUT/phase-c.$TS.tfplan" > "$OUT/phase-c.$TS.json"
chmod 600 "$OUT"/*
echo "plan file: $OUT/phase-c.$TS.tfplan  sha256 $(sha256sum "$OUT/phase-c.$TS.tfplan" | cut -d' ' -f1)"
python3 scripts/plan-summary.py "$OUT/phase-c.$TS.json"
echo
echo "Nothing was applied. To apply THIS exact plan after approval: terraform apply \"$OUT/phase-c.$TS.tfplan\""
