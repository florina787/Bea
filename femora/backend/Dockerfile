# FEMORA API for Cloud Run. Small, non-root, no secrets, no model weights.
# Base pinned by digest (python:3.13-slim via Google's Docker Hub mirror). Update deliberately with Dependabot or by hand.
FROM mirror.gcr.io/library/python:3.13-slim@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7 AS base
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
WORKDIR /srv
COPY requirements.lock .
# Optional extra CA for builds behind a TLS-inspecting proxy (local development only). Passed as a build secret,
# so it never lands in an image layer; CI and Cloud Build don't need it.
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -f /run/secrets/extra_ca ]; then export PIP_CERT=/run/secrets/extra_ca; fi; \
    pip install --require-hashes --no-deps -r requirements.lock
COPY app ./app
RUN useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin femora && chown -R femora /srv
USER 10001
ENV PORT=8080 FEMORA_ENV=local
EXPOSE 8080
# --no-access-log: uvicorn would log full paths incl. query strings; the app logs route templates only.
# Cloud Run sends SIGTERM and allows 10 s; uvicorn shuts down gracefully. One process: Cloud Run scales instances.
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT} --proxy-headers --forwarded-allow-ips='*' --no-server-header --no-access-log --timeout-graceful-shutdown 8"]
