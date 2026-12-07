#!/usr/bin/env bash
# Prints the URL of the traffic entry tagged "candidate" from `gcloud run services describe --format=json` on stdin.
# Exits non-zero with a clear message if there is no such entry, so a deploy can never smoke-test an empty URL.
set -euo pipefail
url=$(jq -r '[.status.traffic[]? | select(.tag == "candidate") | .url // empty] | first // empty')
if [ -z "$url" ]; then
  echo "candidate-url: no traffic entry tagged 'candidate' with a URL in the service description" >&2
  exit 1
fi
case "$url" in
  https://candidate---*.run.app) printf '%s\n' "$url" ;;
  *) echo "candidate-url: unexpected candidate URL '$url'" >&2; exit 1 ;;
esac
