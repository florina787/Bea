# Phase C: private Qwen3-VL 2B inference on Cloud Run (CPU, Montréal)

Status: **plan for approval**. Nothing in this document has been applied. Staging only: production hosted inference stays off.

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

## 3. Terraform changes (expected `terraform plan`)

Applied by the owner in Cloud Shell after reviewing the real `terraform plan` output. Expected: **about 24 to add, 1 to change, 0 to destroy.**

| # | Resource | Purpose |
|---|---|---|
| 1 | `google_project_service` × 3 | Enable `secretmanager`, `pubsub`, `billingbudgets` (existing APIs untouched; never disabled on destroy) |
| 2 | `google_storage_bucket.tfstate` | Remote state, Montréal, versioning on, uniform access, public access prevented |
| 3 | `google_artifact_registry_repository.llm` | `femora-llm` images; cleanup keeps the newest **2** |
| 4 | `google_service_account` × 3 | `femora-llm-runtime` (no roles), `femora-killswitch` (one custom role, see below), `femora-killswitch-push` (invokes the kill switch only) |
| 5 | `google_project_iam_custom_role.killswitch` | Exactly `run.services.getIamPolicy` and `run.services.setIamPolicy` |
| 6 | `google_cloud_run_v2_service.llm["staging"]` | `femora-llm-staging`: 8 vCPU / 16 GiB, min 0 / max 1, concurrency 4, `cpu_idle = true`, timeout 300 s, ingress all but **no `allUsers`** |
| 7 | `google_cloud_run_v2_service.killswitch` | `femora-killswitch`: 1 vCPU / 512 MiB, min 0 / max 1, runs the existing backend image in kill-switch mode, private |
| 8 | `google_secret_manager_secret.leader_allowlist` + IAM | Allow-list; the value is added by the owner in the Console (never in Terraform or Git) |
| 9 | `google_pubsub_topic.budget` + `google_pubsub_subscription.killswitch` | Budget notifications pushed to the kill switch with an OIDC token |
| 10 | `google_billing_budget.inference` | $10/month for this project, thresholds 50/90/100% plus 100% forecast, e-mails to billing admins and Pub/Sub |
| ~ | `google_cloud_run_v2_service.api["staging"]` (update) | Timeout 30 s → 300 s; new env: `FEMORA_HOSTED_INFERENCE` (off by default), `FEMORA_LLM_URL`, `FEMORA_GOOGLE_CLIENT_ID`, limits, allow-list from Secret Manager |

The staging API's `allUsers` invoker binding stays (the browser calls it). The production service stays disabled (`enable_production = false`), and production hosted inference has no Terraform path in this phase.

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

Rates: Montréal is **Tier 2** for Cloud Run (see `infra/gcp/variables.tf`). Request-based billing ≈ $0.0000336 per vCPU-second and $0.0000035 per GiB-second; the monthly free tier is worth about $5.22 at Tier 1 prices and is shared with the existing API. **Check these on the live pricing page before applying.**

Per item:

| Item | Assumption | Cost |
|---|---|---|
| One reply (femora-llm) | 15 s at 8 vCPU / 16 GiB | $0.0049 |
| One reply (femora-api relay) | 15 s at 1 vCPU / 0.5 GiB | $0.0005 |
| **One reply, total** | | **≈ $0.0054** |
| Slow reply (worst per request) | 60 s | ≈ $0.022 |
| Cold start | 45 s start-up and model load at 8 vCPU / 16 GiB | ≈ $0.015 |
| Image storage | 2 versions × ~2.1 GB, 0.5 GB free | ≈ $0.37/month |
| State bucket, secret, Pub/Sub, budget, logs, network | tiny volumes, all inside free tiers | ≈ $0.00–0.02/month |
| Authentication | Google Identity Services, OAuth consent screen in Testing mode | $0 |
| Monitoring | built-in Cloud Run metrics, no paid alert policies | $0 |
| GitHub Actions build | public repository | $0 |

Monthly scenarios:

| Scenario | Replies | Cold starts | Compute | **Total** |
|---|---|---|---|---|
| Light demo | 200 | 30 | $1.52, covered by the free tier | **≈ $0.40** |
| Active demo | 1,000 | 60 | $6.28 − $5.22 free | **≈ $1.45** |
| Every day at the 500 cap, normal replies | 15,000 | 90 | ≈ $82 − $5 | ≈ $77 (the kill switch fires first) |
| Every day at the 500 cap, all slow | 15,000 | 90 | ≈ $325 | ≈ $325 (the kill switch fires first) |
| No app limits, instance busy 24/7 | — | — | ≈ $946 | infrastructure ceiling (max instances) |

**Maximum per day under the app limits: 500 × $0.022 ≈ $11.** With the $10 budget kill switch, realistic monthly exposure is about **$10 plus up to 1–2 days of lag (≈ $11–22), so ≈ $32 at most**, and in practice the light-demo figure.

### What actually stops spending

| Control | Stops spend? |
|---|---|
| `max_instance_count = 1`, concurrency 4, 300 s timeout, 384-token output cap | **Yes, hard limits** |
| Scale to zero with request-based billing (no idle charges) | **Yes** |
| Allow-list sign-in (strangers cannot start the model) | **Yes** |
| Daily caps (500 total, 60 per person) in the backend | **Yes**, while the single backend instance is running. Counters are in memory, so a backend restart resets them; the backend is capped at one instance. |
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
4. **GitHub Actions** (`FEMORA inference (GCP)`, approval required):
   1. builds and verifies the image, and reports its size;
   2. pushes it, and deploys `femora-llm-staging` and `femora-killswitch`;
   3. redeploys `femora-api-staging`;
   4. smoke-tests it: a signed-out request is refused, and an operator request succeeds.
5. **Benchmark** (workflow, operator token through Workload Identity Federation, synthetic prompts only). It measures:
   - cold start;
   - warm time to first token;
   - tokens per second;
   - total time;
   - model memory (Ollama `/api/ps`);
   - 1, 2 and 4 concurrent requests;
   - cancellation.

   **If warm first-token time is above 8 s or a typical reply takes more than 30 s, I stop and report the GPU options. Nothing is provisioned automatically.**
6. Hosted inference on staging is switched on (`FEMORA_HOSTED_INFERENCE=on`) only for the benchmark and leadership trial, and can be switched off at any time.

## 8. Rollback

| What | How |
|---|---|
| Stop inference now | `gcloud run services update femora-api-staging --region=northamerica-northeast1 --update-env-vars=FEMORA_HOSTED_INFERENCE=off` |
| Hard stop | `gcloud run services remove-iam-policy-binding femora-llm-staging --region=northamerica-northeast1 --member=serviceAccount:femora-api-runtime@femora-516922.iam.gserviceaccount.com --role=roles/run.invoker` |
| Previous backend | The deploy workflow's `rollback_to_revision` input |
| Remove the new resources | `terraform destroy -target=…` on the new resources (the existing API, registry and WIF are untouched) |
| State | Section 6, step 5 |

## 9. Not in this phase

- Production hosted inference and changes to the live Pages build. Both need separate approval.
- GPUs.
- Fine-tuning (see `docs/LORA_FEASIBILITY.md` when written).
- Any server-side storage of conversations.
