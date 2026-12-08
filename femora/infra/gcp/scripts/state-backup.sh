#!/usr/bin/env bash
# Backs up the local Terraform state before anything else touches it. Prints checksums and a resource COUNT only:
# never the state's contents (it can hold sensitive values). Run in Cloud Shell from femora/infra/gcp.
set -euo pipefail
cd "$(dirname "$0")/.."
test -f terraform.tfstate || { echo "No terraform.tfstate here. Run from the folder that holds the live state."; exit 1; }
umask 077
DIR="$HOME/femora-tfstate-backups"; mkdir -p "$DIR"; chmod 700 "$DIR"
TS=$(date -u +%Y%m%dT%H%M%SZ)
cp -p terraform.tfstate "$DIR/terraform.tfstate.$TS"
[ -f terraform.tfstate.backup ] && cp -p terraform.tfstate.backup "$DIR/terraform.tfstate.backup.$TS"
chmod 600 "$DIR"/*
A=$(sha256sum terraform.tfstate | cut -d' ' -f1); B=$(sha256sum "$DIR/terraform.tfstate.$TS" | cut -d' ' -f1)
[ "$A" = "$B" ] || { echo "Backup checksum mismatch"; exit 1; }
terraform state list | sort > "$DIR/state-list.$TS.txt"
echo "backup:    $DIR/terraform.tfstate.$TS (mode 600)"
echo "sha256:    $A"
echo "resources: $(wc -l < "$DIR/state-list.$TS.txt") (addresses saved to $DIR/state-list.$TS.txt)"
echo "Also download a copy: Cloud Shell menu → Download → $DIR/terraform.tfstate.$TS"
