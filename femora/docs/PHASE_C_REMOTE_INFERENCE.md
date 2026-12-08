# Phase C: private Qwen3-VL 2B inference on Cloud Run (CPU, Montréal)

Status: **implemented on branch `feature/femora-remote-inference`, tested locally end to end, awaiting approval.** Nothing has
been applied, deployed or provisioned. Staging only: production hosted inference stays off and has no code or Terraform path.
Prices re-verified on the live Google Cloud pricing pages on 2026-12-08 (section 5). Local evidence: `docs/phase-c/LOCAL_E2E_EVIDENCE.md`.

## 1. What gets built

```
Browser (https://florina787.github.io/Bea/ or local dev)
  └─ Sign in with Google (Google Identity Services, ID token kept in memory)
  └─ Muse engine in the browser: safety → evidence retrieval → reviewed draft → model rewrite → number check
        │ HTTPS  Authorization: Bearer <Google ID token>   (text/event-stream reply)
        ▼
femora-api-staging  (existing Cloud Run service, 1 vCPU / 512 MiB, max 1, timeout raised 30 s → 300 s)
  ├─ verifies the token (signature, audience = OAuth client ID, issuer, expiry, verified e-mail)
  ├─ e-mail must be on the allow-list (Secret Manager secret, never in Git)
  ├─ kill switch: FEMORA_HOSTED_INFERENCE must be "on"
  ├─ limits: 60 replies per person per day, 500 per day in total, 6 per minute, one reply at a time per person
  ├─ strict request schema (existing), 16 KB body limit (existing), output capped at 384 tokens
  ├─ holds back each sentence until its numbers are found in the supplied evidence
  ├─ logs metadata only: request id, status, timings, token counts, a hashed user id. Never text.
  └─ streams from femora-llm with a Google-signed service-to-service ID token
        ▼
femora-llm-staging  (NEW private Cloud Run service: no public access, only femora-api-runtime may invoke)
  └─ Ollama 0.40.21 (CPU build) + qwen3-vl:2b-instruct baked into the image, 8 vCPU / 16 GiB,
     min 0 / max 1 instances, concurrency 4, request-based billing, timeout 300 s

Kill switch, automatic: budget ($10/month) → Pub/Sub → femora-killswitch (NEW, private) → removes
femora-api-runtime's permission to invoke femora-llm. Restored only by `terraform apply`.
Kill switch, manual (seconds): set FEMORA_HOSTED_INFERENCE=off on femora-api-staging.
```

Local Ollama development is unchanged. The browser engine, including the evidence engine, is the same for local and cloud: only the provider differs.

## 2. Model and image

| Item | Value |
|---|---|
| Model | `qwen3-vl:2b-instruct` from the official Ollama registry (Apache-2.0) |
| Manifest | `sha256:afc393e3572c07db0bc84aa460d928a16c75f3fbb9ca9e0dccc4fbd2dafb573e` |
| Weights | `sha256:bd2179e37645d5435e0214e5399e5997408a7e9685ba527cbb60726e6a32fd99` (1,108,016,576 bytes) |
| Vision projector | `sha256:4dc7bc5863d7fc3ad784acf677f72f009ab5fd3758855f1996b678b621817190` (822,540,352 bytes) |
| License / params / config | `sha256:7339fa41…` (11,355 B) / `sha256:f6417cb1…` (42 B) / `sha256:2288b043…` (206 B) |
| Model total | **1.93 GB** |
| Ollama | `ollama-linux-amd64.tar.zst` v0.40.21, SHA-256 `cd138f8e33433ad7d5c227859e7dc04f6333e69fb1ad1729da5d972602064d7b` (1.68 GB download, of which GPU libraries are discarded) |
| Final image | debian:bookworm-slim + Ollama CPU runtime + model. **Estimated 2.0–2.2 GB.** The exact size is reported by the CI build before anything is deployed. |

The official `ollama/ollama:0.40.21` image is 3.47 GB compressed because it bundles CUDA libraries. Building a CPU-only image saves about 1.4 GB of storage and pull time per cold start.

The build fails if any blob's SHA-256 differs from the pinned digests above, or if the Ollama archive's checksum differs.

## 3. Terraform changes (exact)

All new resources are in `infra/gcp/inference.tf`, behind `enable_inference = false`. With the defaults, `terraform plan`
shows **no changes** (verified by `terraform test`, run `default_creates_no_phase_c_resources`). Applied by the owner in
Cloud Shell after reviewing the real plan output.

With `enable_inference = true`, `google_client_id` and `billing_account_id` set in `terraform.tfvars` (not committed), the
expected plan is **32 to add, 1 to change, 0 to destroy** (the 27 below plus the Firestore API, the `(default)` database, two TTL fields and one conditioned Firestore grant for the persistent limits; see `docs/phase-c/OPERATOR_RUNBOOK.md`). Run `scripts/phase-c-plan.sh` for the real plan; it refuses anything else:

| # | Resource (address) | Purpose |
|---|---|---|
| 1–3 | `google_project_service.inference_apis["secretmanager…" / "pubsub…" / "billingbudgets…"]` | Enable three APIs (free; never disabled on destroy) |
| 4 | `google_storage_bucket.tfstate["staging"]` | `femora-516922-tfstate`: Montréal, versioning, uniform access, public access prevention enforced, `prevent_destroy` |
| 5 | `google_artifact_registry_repository.llm["staging"]` | `femora-llm` images; keeps the newest **2**, deletes older than 1 day |
| 6–7 | `google_artifact_registry_repository_iam_member.llm_deployer_push` / `.llm_run_agent_pull` | Deployer writes, Cloud Run service agent reads, this repository only |
| 8–10 | `google_service_account.llm_runtime` / `.killswitch` / `.killswitch_push` | `femora-llm-runtime` (no roles), `femora-killswitch`, `femora-killswitch-push` |
| 11 | `google_project_iam_custom_role.killswitch["staging"]` | `femoraKillSwitch`: exactly `run.services.getIamPolicy`, `run.services.setIamPolicy` (a definition, not a grant) |
| 12–13 | `google_service_account_iam_member.deployer_acts_as["llm" / "killswitch"]` | Deployer may deploy revisions running as those two accounts |
| 14 | `google_cloud_run_v2_service.llm["staging"]` | `femora-llm-staging`: 8 vCPU / 16 GiB, min 0 / max 1, concurrency 4, `cpu_idle = true`, timeout 300 s, `OLLAMA_NUM_PARALLEL=4` |
| 15–17 | `google_cloud_run_v2_service_iam_member.llm_invoker_api` / `.llm_killswitch` / `.llm_deployer` | API runtime: invoker. Kill switch: the custom role. Deployer: `run.developer`. On this service only |
| 18 | `google_cloud_run_v2_service.killswitch["staging"]` | `femora-killswitch`: 1 vCPU / 512 MiB, min 0 / max 1, the backend image with `FEMORA_ROLE=killswitch` |
| 19–20 | `google_cloud_run_v2_service_iam_member.killswitch_push_invoker` / `.killswitch_deployer` | Only the push identity may invoke it; the deployer may deploy it |
| 21–22 | `google_secret_manager_secret.leader_allowlist` + `_iam_member.allowlist_reader` | `femora-leader-allowlist` (Montréal replica); only the API runtime reads it. The value is added in the Console |
| 23–24 | `google_pubsub_topic.budget` + `google_pubsub_topic_iam_member.budget_publisher` | `femora-budget`; only Google's budget service may publish |
| 25 | `google_service_account_iam_member.pubsub_token_creator` | Pub/Sub's service agent may mint the push identity's OIDC token |
| 26 | `google_pubsub_subscription.killswitch` | Pushes to `femora-killswitch/v1/killswitch/budget` with an OIDC token; never expires |
| 27 | `google_billing_budget.inference` | $10/month (variable capped at 10), thresholds 50/90/100% actual and 100% forecast, e-mails to billing admins, all updates to Pub/Sub |
| ~ | `google_cloud_run_v2_service.api["staging"]` (update in place) | Timeout 30 s → 300 s; adds `FEMORA_HOSTED_INFERENCE=off`, `FEMORA_LLM_URL`, `FEMORA_GOOGLE_CLIENT_IDS`, limits, and `FEMORA_LEADER_ALLOWLIST` from the secret |

Preconditions stop the plan if `billing_account_id` or `google_client_id` is missing. The staging API's `allUsers` invoker
binding stays (the browser calls it). Production stays disabled (`enable_production = false`).

## 4. IAM changes (all resource-scoped, nothing project-wide)

| Principal | Role | On |
|---|---|---|
| `femora-api-runtime` | `roles/run.invoker` | `femora-llm-staging` only |
| `femora-api-runtime` | `roles/secretmanager.secretAccessor` | the allow-list secret only |
| `femora-killswitch` | custom kill-switch role (2 permissions) | `femora-llm-staging` only |
| `femora-killswitch-push` | `roles/run.invoker` | `femora-killswitch` only |
| `billing-budget-alert@system.gserviceaccount.com` | `roles/pubsub.publisher` | the budget topic only |
| `femora-deployer` (GitHub Actions) | `roles/run.developer` | `femora-llm-staging` and `femora-killswitch` |
| `femora-deployer` | `roles/artifactregistry.writer` | `femora-llm` repository |
| `femora-deployer` | `roles/iam.serviceAccountUser` | `femora-llm-runtime` and `femora-killswitch` service accounts |
| Cloud Run service agent | `roles/artifactregistry.reader` | `femora-llm` repository |

No principal gets `allUsers` access to `femora-llm-staging` or `femora-killswitch`. Admin actions are recorded by Cloud Audit Logs (Admin Activity, always on, free).

## 5. Cost estimate

Rates, **verified on https://cloud.google.com/run/pricing and https://cloud.google.com/artifact-registry/pricing on 2026-12-08**:

- Montréal (`northamerica-northeast1`) is listed under **Tier 2**.
- Cloud Run services, request-based billing, Montréal:
  - $0.0000336 per vCPU-second (active);
  - $0.0000035 per GiB-second (active);
  - $0.40 per million requests;
  - no idle charge with min instances 0.
- The free tier is "based on us-central1 active pricing": 180,000 vCPU-seconds, 360,000 GiB-seconds and 2 million requests per month, per billing account, shared with the existing API. That is about $5.22 per month ($0.000024 and $0.0000025 per second).
- Artifact Registry: the first 0.5 GiB-month per account is free, then $0.000136986 per GiB-hour (≈ $0.10 per GiB-month).

femora-llm costs $0.0003248 per second while handling requests (8 × $0.0000336 + 16 × $0.0000035). The API relay costs $0.0000354 per second.

Measured locally on **4** vCPU (Cloud Run will have 8): a typical reply takes 4.6–6.1 s, and the model loads in 3.3 s. The table below keeps the more conservative 15 s per reply. At the measured 6 s, a reply costs **$0.0022**.

Per item:

| Item | Assumption | Cost |
|---|---|---|
| One reply (femora-llm) | 15 s at 8 vCPU / 16 GiB | $0.0049 |
| One reply (femora-api relay) | 15 s at 1 vCPU / 0.5 GiB | $0.0005 |
| **One reply, total** | | **≈ $0.0054** |
| Slow reply (worst per request) | 60 s | ≈ $0.022 |
| Cold start | 45 s start-up and model load at 8 vCPU / 16 GiB | ≈ $0.015 |
| Image storage | 2 versions × 2.12 GB (measured), 0.5 GiB free | ≈ $0.36/month |
| State bucket, secret, Pub/Sub, budget, logs, network | tiny volumes, all inside free tiers | ≈ $0.00–0.02/month |
| Authentication | Google Identity Services, OAuth consent screen in Testing mode | $0 |
| Monitoring | built-in Cloud Run metrics, no paid alert policies | $0 |
| GitHub Actions build | public repository | $0 |

Monthly scenarios:

| Scenario | Replies | Cold starts | Compute | **Total** |
|---|---|---|---|---|
| Light demo | 200 | 30 | $1.52, covered by the free tier | **≈ $0.40** |
| Active demo | 1,000 | 60 | $6.28 − $5.22 free (at the measured 6 s: inside the free tier) | **≈ $0.40–1.45** |
| Every day at the 500 cap, normal replies | 15,000 | 90 | ≈ $82 − $5 | ≈ $77 (the kill switch fires first) |
| Every day at the 500 cap, all slow | 15,000 | 90 | ≈ $325 | ≈ $325 (the kill switch fires first) |
| No app limits, instance busy 24/7 | — | — | ≈ $934 | infrastructure ceiling (max instances) |

**Maximum per day under the app limits: 500 × $0.022 ≈ $11.** With the $10 budget kill switch, realistic monthly exposure is about **$10 plus up to 1–2 days of lag (≈ $11–22), so ≈ $32 at most**, and in practice the light-demo figure.

### What actually stops spending

| Control | Stops spend? |
|---|---|
| `max_instance_count = 1`, concurrency 4, 300 s timeout, 384-token output cap | **Yes, hard limits** |
| Scale to zero with request-based billing (no idle charges) | **Yes** |
| Allow-list sign-in (strangers cannot start the model) | **Yes** |
| Daily caps (500 total, 60 per person, 6 per minute, one reply at a time) in the backend | **Yes**, while the single backend instance is running. Counters are in memory, so a restart or a new revision resets them (worst case: one extra day's quota). The backend is capped at one instance. If you want them to survive restarts, the Firestore counter built for the Epic connector (PR #8) can hold them for under $0.01/month; that needs your approval and is not in this plan. |
| Automatic kill switch (budget → Pub/Sub → IAM removal) | **Yes, but delayed** by billing data lag (hours, up to about a day) |
| Manual kill switch (`FEMORA_HOSTED_INFERENCE=off`) | **Yes**, within seconds |
| Budget e-mails | **No**, warning only |
| Optional: lower the Cloud Run "CPU allocation per region" quota to 10 vCPU in the Console | **Yes**, a project-level ceiling (recommended; Console only) |

Billing requirements: the existing billing account (already linked). No GPU, no new paid product. Budget creation needs Billing Account Administrator or Costs Manager, which the owner has.

## 6. Remote Terraform state migration

1. **Back up** in Cloud Shell, before any change:

   ```bash
   cd ~/Bea/femora/infra/gcp
   cp terraform.tfstate ~/tfstate-backup-$(date +%Y%m%d-%H%M%S).json
   sha256sum terraform.tfstate ~/tfstate-backup-*.json
   terraform state list | sort > ~/state-list-before.txt; wc -l ~/state-list-before.txt
   ```

   Also download the backup (Cloud Shell menu → Download) so a copy exists outside Cloud Shell.
2. **Create the bucket** with local state: `terraform apply -target=google_storage_bucket.tfstate` (shown and approved first).
3. **Migrate:** copy `backend.tf.example` to `backend.tf`, then `terraform init -migrate-state` and answer `yes`.
4. **Verify:**

   ```bash
   terraform state list | sort > ~/state-list-after.txt && diff ~/state-list-before.txt ~/state-list-after.txt && echo "same resources"
   terraform plan -target=google_storage_bucket.tfstate   # expect: No changes
   gsutil ls -a gs://femora-516922-tfstate/femora/        # versioned state object exists
   ```

5. **Rollback:** delete `backend.tf`, then `terraform init -migrate-state` (copies state back to local), or restore the backup with `cp ~/tfstate-backup-<time>.json terraform.tfstate` and `terraform init -reconfigure`. The bucket keeps every state version, so any earlier state can also be restored with `gsutil cp gs://…#<generation>`.

## 7. Deployment steps (staging only)

1. **Owner, Console (one time, $0):** create an OAuth client (APIs & Services → Credentials → OAuth client ID → Web application) with JavaScript origins `https://florina787.github.io`, `http://localhost:5174` and `http://127.0.0.1:5174`. Put the OAuth consent screen in **Testing** mode and add each leader as a test user (a second allow-list layer). The client ID is public by design; share it with me.
2. **Owner, Cloud Shell:** state backup and migration (section 6), then `terraform plan` → paste the output → approval → `terraform apply`.
3. **Owner, Console:** add the allow-list as a secret version: Secret Manager → `femora-leader-allowlist` → New version, one e-mail per line.
4. **Owner, GitHub:** set the repository variable `GCP_INFERENCE_ENABLED=true` (the deploy job refuses without it).
5. **GitHub Actions**, each run approved in the `gcp-staging` environment:
   1. `FEMORA inference (GCP)`, action `deploy`: builds and verifies the image (checksums), pushes it, deploys `femora-llm-staging` and `femora-killswitch`, then checks there is no public binding and that both answer 403 without a token;
   2. `FEMORA API (GCP Cloud Run)`: redeploys `femora-api-staging`. Its smoke test checks that `/respond` is refused (503 while off; 401 without a leader's sign-in when on) before traffic moves.
6. **Benchmark** (`FEMORA inference (GCP)`, action `benchmark`; operator token through Workload Identity Federation; synthetic prompts only; at most 6 runs a day). It measures:
   - cold start;
   - warm time to first token;
   - tokens per second;
   - total time;
   - model memory (Ollama `/api/ps`);
   - 1, 2 and 4 concurrent requests;
   - cancellation.

   **If warm first-token time is above 8 s or a typical reply takes more than 30 s, I stop and report the GPU options. Nothing is provisioned automatically.**
7. Hosted inference on staging is switched on only for the leadership trial, by setting `hosted_inference = "on"` in `terraform.tfvars` and applying (or with `gcloud … --update-env-vars FEMORA_HOSTED_INFERENCE=on`). It can be switched off at any time. The benchmark does not need it on: it uses the operator endpoint.
8. **Live Pages build:** the public site has no backend URL and no sign-in client, so it cannot use cloud inference. Enabling that is a separate, reviewed CI change (the existing rule), not part of this plan. Leaders use a staging build (`VITE_MUSE_BACKEND_URL` and `VITE_GOOGLE_CLIENT_ID` set) or local development.

## 8. Rollback

| What | How |
|---|---|
| Stop inference now | `gcloud run services update femora-api-staging --region=northamerica-northeast1 --update-env-vars=FEMORA_HOSTED_INFERENCE=off` (then set `hosted_inference = "off"` in `terraform.tfvars`, so the next apply doesn't switch it back on) |
| Hard stop | `gcloud run services remove-iam-policy-binding femora-llm-staging --region=northamerica-northeast1 --member=serviceAccount:femora-api-runtime@femora-516922.iam.gserviceaccount.com --role=roles/run.invoker` |
| Previous backend | The deploy workflow's `rollback_to_revision` input |
| Remove the new resources | `terraform destroy -target=…` on the new resources (the existing API, registry and WIF are untouched) |
| State | Section 6, step 5 |

## 9. Not in this phase

- Production hosted inference and changes to the live Pages build. Both need separate approval.
- GPUs.
- Fine-tuning (see `docs/LORA_FEASIBILITY.md` when written).
- Any server-side storage of conversations.

## 10. Implementation and test evidence

| Part | Where | Tests |
|---|---|---|
| Streaming `POST /v1/muse/respond` (SSE), kill switch → configuration → sign-in → allow-list → limits, in that order | `backend/app/routers/muse.py` | `backend/tests/test_inference.py` |
| Number check: each sentence is released only if every number in it appears in the text the browser supplied | `backend/app/inference.py` | same |
| Server rules placed before the browser's persona; output capped at 384 tokens; model and temperature fixed on the server | `backend/app/inference.py`, `llm.py` | same |
| Operator benchmark (`POST /v1/ops/benchmark`, synthetic prompts, 1/2/4 concurrent, cancel, 6 per day) | `backend/app/routers/ops.py` | same |
| Budget kill switch (`FEMORA_ROLE=killswitch`): verifies the push identity, removes only the API's invoker binding, idempotent | `backend/app/killswitch.py` | same |
| Metadata-only logs (allow-listed fields) | `backend/app/logging_setup.py` | same, plus the local run (0 content matches) |
| Terraform (gated) | `infra/gcp/inference.tf`, `run.tf`, `variables.tf` | `tests/test_policy.py` (24), `tests/inference.tftest.hcl` (4 plan runs, mocked provider) |
| Browser: Google sign-in, streaming provider, consent panel, attribution | `web/src/lib/googleSignIn.ts`, `web/src/muse/providers/backendProvider.ts`, `web/src/muse/ui/CloudReplies.tsx` | `cloud-provider.test.ts`, `cloud-replies-ui.test.tsx`, updated `staging-backend.test.ts` |
| CI | `.github/workflows/femora-inference.yml`, `femora-gcp.yml` | — |

Results on this branch: backend 65 passed and 1 pre-existing failure (`test_contract.py::test_credentials_include_is_supported_by_cors`, unchanged from `main`). Web: 279 passed, `tsc` clean. Infra policy: 24 passed. `terraform fmt`, `terraform validate` and `terraform test` (4/4) pass. Local end to end with the real image and model: `docs/phase-c/LOCAL_E2E_EVIDENCE.md`.

Not verified, because it needs the approved deployment: Cloud Run cold-start time with image pull, Cloud Run throughput on 8 vCPU, the budget → Pub/Sub → kill switch path in Google Cloud, and Google's real ID-token verification against a real OAuth client.
