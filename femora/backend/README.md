# femora-api

A stateless FastAPI backend for FEMORA, designed for Cloud Run scale-to-zero. **Not deployed yet**; see [../docs/GCP_DEPLOYMENT.md](../docs/GCP_DEPLOYMENT.md).

It implements the contract already used by the web app's `src/muse/providers/backendProvider.ts`. The contract tests parse that file and `types.ts`, so the backend can't drift from the frontend.

| Method | Path | Behaviour |
|---|---|---|
| GET | `/v1/health` | Status, version and `inference: on-device`, `budget_usd: 0`, `stores_personal_data: false` |
| GET | `/v1/muse/status` | The on-device model list; hosted inference is always off |
| POST | `/v1/muse/respond` | Validates the `ProviderRequest`, discards it and returns `503 FREE_INFERENCE_UNAVAILABLE` with `fallback: "local"`. The engine then uses on-device Qwen or the local draft. |
| GET | `/v1/population/menopause-timing` | NHANES aggregate statistics (public domain, not individual) |
| GET | `/v1/ops/whoami` | Operators only (Google ID token on the allow-list) |
| GET | `/healthz`, `/readyz` | Cloud Run probes (internal) |

## Run locally

```bash
cd femora/backend
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt
pytest -q
uvicorn app.main:app --port 8080
```

## Container

```bash
docker build -t femora-api:local .
docker run --rm --read-only --tmpfs /tmp -p 8080:8080 -e FEMORA_ENV=staging femora-api:local
curl -s localhost:8080/v1/health
```

Configuration is non-secret only; see `.env.example`. Hosted inference can't be enabled by configuration.
