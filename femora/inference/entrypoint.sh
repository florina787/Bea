#!/bin/sh
# femora-llm: Ollama on :11434 (internal only), model loaded into memory, THEN the Cloud Run port ($PORT) opens.
# Cloud Run's TCP startup probe therefore passes only when the model is ready (readiness = model loaded).
# Logs are JSON lines with timings only; Ollama's own access log has method, path, status and duration, never content.
set -eu
PORT="${PORT:-8080}"
MODEL="${FEMORA_MODEL:-qwen3-vl:2b-instruct}"
ms() { date +%s%3N; }
t0=$(ms)
/opt/ollama/bin/ollama serve &
OLLAMA_PID=$!
PROXY_PID=""
shutdown() {
  echo '{"event":"shutdown"}'
  [ -n "$PROXY_PID" ] && kill -TERM "$PROXY_PID" 2>/dev/null || true
  kill -TERM "$OLLAMA_PID" 2>/dev/null || true
  wait "$OLLAMA_PID" 2>/dev/null || true
  exit 0
}
trap shutdown TERM INT
i=0
until curl -sf http://127.0.0.1:11434/api/version >/dev/null; do
  i=$((i+1)); [ "$i" -gt 240 ] && { echo '{"event":"error","stage":"ollama-start"}'; exit 1; }
  sleep 0.25
done
t1=$(ms)
# Empty request = load the model and keep it loaded for the life of the instance.
curl -sf -X POST http://127.0.0.1:11434/api/generate -H 'Content-Type: application/json' \
  -d "{\"model\":\"$MODEL\",\"keep_alive\":-1}" >/dev/null || { echo '{"event":"error","stage":"model-load"}'; exit 1; }
t2=$(ms)
echo "{\"event\":\"model_ready\",\"model\":\"$MODEL\",\"ollama_start_ms\":$((t1-t0)),\"model_load_ms\":$((t2-t1)),\"total_ms\":$((t2-t0))}"
socat TCP-LISTEN:"$PORT",fork,reuseaddr,backlog=64 TCP:127.0.0.1:11434 &
PROXY_PID=$!
wait "$OLLAMA_PID"
