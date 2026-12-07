# FEMORA on GCP: security checklist and dependency review

This checklist covers engineering controls only. **It is not a compliance attestation.** FEMORA is a prototype that is not compliant with HIPAA, PHIPA or PIPEDA, and it is not clinically validated.

✅ = implemented and tested in this PR · ⏳ = depends on the owner's manual setup · ➖ = deferred (out of scope)

## Identity and access

- ✅ No service-account keys. GitHub Actions authenticates with Workload Identity Federation (OIDC).
- ✅ The WIF provider condition pins the **numeric** repository ID (`1464812377`) and owner ID (`53514195`), so a renamed or re-registered account can't match. It also requires `environment` ∈ {`gcp-staging`, `gcp-production`}.
- ✅ Impersonation is granted per environment (`principalSet …/attribute.environment/gcp-staging`). Production is bound only when `enable_production=true`.
- ✅ The runtime SA has **no roles**. The deployer has `artifactregistry.writer` on one repo, `run.developer` on each service and `serviceAccountUser` on the runtime SA only. There are no project-level grants; policy tests reject owner/editor/run.admin.
- ✅ `allUsers` appears only as `run.invoker` on staging (policy-tested).
- ✅ Operator endpoints require a Google-signed ID token with an exact audience, `email_verified`, and an email on the allow-list. When unconfigured they return 503 (fail closed).
- ⏳ GitHub environments `gcp-staging` / `gcp-production` with required reviewers (owner creates; see deployment doc §5 Step 3).
- ➖ End-user authentication (Identity Platform), deferred until there is a user store.

## Application

- ✅ CORS allow-list with exact origins. Production has no localhost (tested).
- ✅ A request body above 16 KB is rejected with 413. Both Content-Length and chunked bodies are checked (tested).
- ✅ Strict schemas: unknown fields are rejected, and each field has a length cap. Validation errors list field locations, **never the submitted values** (tested).
- ✅ Per-client sliding-window rate limit (60/min, in memory). Health probes are exempt (tested). It is per instance, so it limits abuse but isn't a hard global quota.
- ✅ Security headers: nosniff, `no-referrer`, frame DENY, `no-store`, a restrictive CSP and HSTS (tested).
- ✅ OpenAPI and docs UIs are disabled in all environments.
- ✅ Hosted inference is **hard-wired off**. No environment variable can enable it (tested). `/v1/muse/respond` never forwards text.
- ✅ Unhandled errors return a generic 500 with a request ID and no stack trace.

## Data and logging

- ✅ Synthetic and public aggregate data only (`menopause_population.json`, `not_individual: true`).
- ✅ No database, bucket or persistent disk; the read-only container filesystem works (tested in CI).
- ✅ Logs are JSON with route **templates** only. They contain no bodies, query strings, tokens or raw IPs; IPs are reduced to a SHA-256 bucket (tested).
- ✅ The uvicorn access log is disabled because it would record full paths with query strings (tested in the container job).
- ➖ Regional log storage (Canada). The default log bucket is global.

## Supply chain

- ✅ Python dependencies are locked with **hashes** (`requirements.lock`, 24 packages) and installed with `--require-hashes --no-deps`.
- ✅ `pip-audit --strict` found no known vulnerabilities (run locally and in CI on every PR).
- ✅ The base image `python:3.13-slim` is pinned by **digest** (pulled through `mirror.gcr.io`).
- ✅ All GitHub Actions are pinned by commit SHA. The workflow has `contents: read` by default; `id-token: write` is set only on the deploy job.
- ✅ The deploy job runs only on manual `workflow_dispatch` in `florina787/Bea`, behind an environment approval, with a no-traffic candidate and smoke tests before any traffic moves.
- ✅ The container runs as non-root (uid 10001) and contains no secrets, model weights, tests or `.env` files (`.dockerignore`). The build-time proxy CA is an optional BuildKit secret and is verified absent from the image.
- ✅ Terraform policy tests block paid or stateful resources, SA keys and secrets in config.
- ⏳ `actionlint` hasn't been run on `femora-gcp.yml`. The YAML parses and the logic was reviewed by hand, but the linter download was blocked in the build environment.

## Dependency review

| Package | Version | Licence | Why it's needed |
|---|---|---|---|
| fastapi | 0.165.2 | MIT | HTTP framework |
| starlette | 1.10.0 | BSD-3-Clause | ASGI toolkit (FastAPI dependency) |
| pydantic / pydantic-core | 2.14.4 / 2.50.5 | MIT | Request validation |
| uvicorn | 0.56.0 | BSD-3-Clause | ASGI server |
| h11, click | 0.16.0, 8.5.1 | MIT, BSD-3-Clause | uvicorn dependencies |
| anyio | 4.16.0 | MIT | Async I/O (Starlette) |
| google-auth | 2.63.3 | Apache-2.0 | Verifies Google ID tokens for operator endpoints |
| requests, urllib3, idna, certifi, charset-normalizer | 2.34.2, 2.8.0, 3.21, 2026.11.20, 3.5.3 | Apache-2.0, MIT, BSD-3, MPL-2.0, MIT | Fetch Google's public signing certificates (google-auth transport) |
| cryptography, cffi, pycparser | 51.0.1, 2.1.1, 3.12 | Apache-2.0 OR BSD-3, MIT-0, BSD-3 | Signature verification (google-auth) |
| pyasn1, pyasn1-modules | 0.6.5, 0.4.2 | BSD-2, BSD | Key parsing (google-auth) |
| opentelemetry-api | 1.46.1 | Apache-2.0 | Transitive dependency of google-auth (no exporter configured, so no telemetry leaves the container) |
| typing-extensions, typing-inspection, annotated-types, annotated-doc | various | PSF-2.0, MIT | Typing helpers |

All licences are permissive. certifi is MPL-2.0 (file-level copyleft, and it is used unmodified). Dev-only dependencies are pytest and httpx; they are not in the image.

## Owner actions that keep this secure

1. Never create a service-account key for `femora-deployer` or `femora-api-runtime`.
2. Keep required reviewers on both GitHub environments.
3. Keep `terraform.tfstate` private. It holds no secrets here, but it does map your infrastructure.
4. Review Dependabot or `pip-audit` output before you bump `requirements.lock` or the base image digest.
