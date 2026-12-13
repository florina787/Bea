#!/bin/sh
# Verifies the pulled model against models.lock: exact set of layers, sizes and SHA-256 of every blob.
set -eu
LOCK="$1"; MODELS="$2"
MANIFEST="$MODELS/manifests/registry.ollama.ai/library/qwen3-vl/2b-instruct"
[ -f "$MANIFEST" ] || { echo "manifest missing"; exit 1; }
echo "manifest sha256: $(sha256sum "$MANIFEST" | cut -d' ' -f1) (pinned $(grep '^MANIFEST_SHA256=' "$LOCK" | cut -d= -f2))"
# Digests listed in the stored manifest must equal the pinned set exactly.
jq -r '[.config.digest] + [.layers[].digest] | sort | .[]' "$MANIFEST" > /tmp/have.txt
# Ollama also records the registry manifest itself (by its digest) in the stored manifest, which pins it too.
{ grep '^BLOB ' "$LOCK" | awk '{print $2}'; echo "sha256:$(grep '^MANIFEST_SHA256=' "$LOCK" | cut -d= -f2)"; } | sort > /tmp/want.txt
diff /tmp/want.txt /tmp/have.txt || { echo "layer set differs from models.lock"; exit 1; }
grep '^BLOB ' "$LOCK" | while read -r _ digest size; do
  f="$MODELS/blobs/$(echo "$digest" | tr ':' '-')"
  [ "$(stat -c %s "$f")" = "$size" ] || { echo "size mismatch $digest"; exit 1; }
  [ "sha256:$(sha256sum "$f" | cut -d' ' -f1)" = "$digest" ] || { echo "hash mismatch $digest"; exit 1; }
  echo "ok $digest $size"
done
m="$MODELS/blobs/sha256-$(grep '^MANIFEST_SHA256=' "$LOCK" | cut -d= -f2)"
if [ -f "$m" ]; then [ "sha256-$(sha256sum "$m" | cut -d' ' -f1)" = "$(basename "$m")" ] || { echo "manifest blob hash mismatch"; exit 1; }; echo "ok registry manifest blob"; fi
echo "model verified"
