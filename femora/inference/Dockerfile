# syntax=docker/dockerfile:1.7
# femora-llm: private CPU inference for Muse. Ollama (CPU runtime only) + qwen3-vl:2b-instruct, both pinned.
# No credentials, no keys and no GPU libraries in the final image. See docs/PHASE_C_REMOTE_INFERENCE.md.
ARG DEBIAN=mirror.gcr.io/library/debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e

# ---- 1. Ollama runtime, checksum-verified; GPU back ends removed ----
FROM ${DEBIAN} AS runtime
ARG OLLAMA_VERSION=0.40.21
ARG OLLAMA_SHA256=cd138f8e33433ad7d5c227859e7dc04f6333e69fb1ad1729da5d972602064d7b
# Optional extra CA for builds behind a TLS-inspecting proxy (local development only). Build stages are not shipped.
RUN --mount=type=secret,id=extra_ca,required=false \
    apt-get update && apt-get install -y --no-install-recommends ca-certificates curl zstd jq && rm -rf /var/lib/apt/lists/* \
 && if [ -f /run/secrets/extra_ca ]; then cat /run/secrets/extra_ca >> /etc/ssl/certs/ca-certificates.crt; fi \
 && curl -fsSL --retry 3 -o /tmp/ollama.tar.zst "https://github.com/ollama/ollama/releases/download/v${OLLAMA_VERSION}/ollama-linux-amd64.tar.zst" \
 && echo "${OLLAMA_SHA256}  /tmp/ollama.tar.zst" | sha256sum -c - \
 && mkdir -p /opt/ollama && tar --zstd -xf /tmp/ollama.tar.zst -C /opt/ollama && rm /tmp/ollama.tar.zst \
 && find /opt/ollama/lib/ollama -mindepth 1 -maxdepth 1 -type d ! -name 'cpu*' -exec rm -rf {} + \
 && /opt/ollama/bin/ollama --version || true \
 && du -sh /opt/ollama

# ---- 2. Model from the official Ollama registry, verified against models.lock ----
FROM runtime AS model
COPY models.lock verify-model.sh /build/
ENV OLLAMA_MODELS=/models OLLAMA_HOST=127.0.0.1:11434 OLLAMA_NOPRUNE=1 HOME=/tmp
RUN MODEL="$(grep '^MODEL=' /build/models.lock | cut -d= -f2)" \
 && (/opt/ollama/bin/ollama serve >/tmp/serve.log 2>&1 &) \
 && for i in $(seq 120); do curl -sf http://127.0.0.1:11434/api/version >/dev/null && break; sleep 0.5; done \
 && /opt/ollama/bin/ollama pull "$MODEL" \
 && sh /build/verify-model.sh /build/models.lock /models \
 && du -sh /models

# ---- 3. Final image ----
FROM ${DEBIAN}
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl socat tini \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin femora
COPY --from=runtime /opt/ollama /opt/ollama
COPY --from=model /models /models
COPY --chmod=0755 entrypoint.sh /entrypoint.sh
USER 10001
# KEEP_ALIVE=-1: the model stays loaded for the life of the instance (Cloud Run scales the instance to zero).
# NUM_PARALLEL / MAX_QUEUE bound work per instance; the backend also allows one active reply per person.
# OLLAMA_HOST=0.0.0.0: Ollama refuses (403) any Host header but localhost when it listens on loopback only, and
# socat passes Cloud Run's Host (…run.app) through. Port 11434 is still unreachable from outside: Cloud Run routes
# only to $PORT, which opens after the model has loaded.
ENV OLLAMA_MODELS=/models OLLAMA_HOST=0.0.0.0:11434 OLLAMA_KEEP_ALIVE=-1 OLLAMA_NUM_PARALLEL=2 OLLAMA_MAX_QUEUE=8 \
    OLLAMA_MAX_LOADED_MODELS=1 OLLAMA_CONTEXT_LENGTH=4096 OLLAMA_NOPRUNE=1 OLLAMA_NO_CLOUD=1 HOME=/tmp \
    FEMORA_MODEL=qwen3-vl:2b-instruct PORT=8080
EXPOSE 8080
ENTRYPOINT ["/usr/bin/tini", "--", "/entrypoint.sh"]
