# FEMORA on Google Cloud: deployment plan

Status: **not deployed.** Nothing in this document has been provisioned. Every command below is for the project owner to run in Cloud Shell after approving it. This document doesn't show any URL, revision or test result from a live GCP service, because none exists yet.

| | |
|---|---|
| Project | `femora` · ID `femora-516922` · number `191446371903` |
| Region | `northamerica-northeast1` (Montréal, Cloud Run Tier 2 pricing) |
| Budget | **$0 / month** target. See [GCP_COST_ANALYSIS.md](GCP_COST_ANALYSIS.md). |
| Frontend | GitHub Pages. Unchanged; `femora-pages.yml` is not touched. |
| AI | Qwen3-4B in the browser with WebGPU (PR #1). No hosted inference, tokens or paid endpoints. |
| Data | Synthetic and public aggregate data only. No personal health information is stored or logged. |

Related: [GCP_COST_ANALYSIS.md](GCP_COST_ANALYSIS.md) · [GCP_SECURITY_CHECKLIST.md](GCP_SECURITY_CHECKLIST.md) · [backend README](../backend/README.md) · [gcp-reference-architecture.md](gcp-reference-architecture.md) (the source architecture)

---

## 1. Architecture-to-implementation mapping

| Architecture component | Existing implementation | GCP service (this PR) | Status | Depends on | Est. cost | Security requirements |
|---|---|---|---|---|---|---|
| Web client (React + Vite + TS) | `femora/web`, deployed by `femora-pages.yml` | none (GitHub Pages) | Live, unchanged | none | $0 | CSP, no secrets in the bundle |
| API gateway / backend | `src/muse/providers/backendProvider.ts` (contract only) | Cloud Run v2 `femora-api-staging` | Code ready; **not deployed** | Artifact Registry, runtime SA | $0 within the free tier (estimate) | CORS allow-list, body limit, rate limit, structured errors, no PHI in logs |
| Muse inference | On-device WebLLM Qwen3-4B (PR #1) + local deterministic draft | **none.** `/v1/muse/respond` validates and returns `503 FREE_INFERENCE_UNAVAILABLE` → client falls back to local | Implemented, by design | none | $0 | Never forwards text anywhere; can't be enabled by env var |
| Population statistics | `femora/ml/reports/metrics.json` (NHANES aggregates) | Bundled JSON served by `/v1/population/menopause-timing` | Ready | none | $0 | Aggregates only, `not_individual: true` |
| Operator access | none | Google-signed ID tokens, checked in-app (`/v1/ops/*`) | Ready | Deployer SA identity | $0 | Verified email, exact audience, allow-list |
| End-user auth (Identity Platform) | none | **Deferred** | Not in scope | Needs a user store | n/a | Phase 6 decision |
| Relational DB (Cloud SQL Postgres) | none | **Deferred, forbidden by the $0 limit** | Not in scope | n/a | Cloud SQL has no free tier | n/a |
| Object storage / BigQuery / Pub/Sub / Secret Manager | none | **Not created.** Nothing needs them yet | Not in scope | n/a | n/a | n/a |
| Container registry | none | Artifact Registry `femora` (Docker) | Terraform ready | API enabled | $0 up to 0.5 GB (cleanup policy keeps three images) | Deployer can write to this repo only |
| CI/CD | `femora-pages.yml` | New `femora-gcp.yml` (separate) | Ready; deploy job inert until variables are set | WIF pool | $0 (GitHub-hosted runner) | Workload Identity Federation, no keys, protected environments |
| Observability | none | Cloud Run built-in logs and metrics | Automatic on deploy | none | $0 within the Cloud Logging free allotment | JSON logs with route templates only |

### Discrepancies with the source architecture (resolved in favour of the $0 brief)

1. **Managed PostgreSQL and Identity Platform** appear in the early stage of `gcp-reference-architecture.md`. Cloud SQL has no free tier, so the backend is **stateless** and end-user accounts are deferred. Operator auth uses Google ID tokens.
2. **Cloud Storage, BigQuery, Pub/Sub and Secret Manager** are listed in the architecture but have no consumer yet. Creating them would add surface area and possible charges, so they are omitted.
3. **Qwen serving.** The architecture's hosted-model path is replaced by on-device inference. Qwen3-4B on Cloud Run CPU was rejected: multi-GB memory, slow cold starts, and it would exhaust the free tier quickly.
4. **Region.** Montréal is Cloud Run Tier 2, which costs more per second than Tier 1. It was kept because the brief specifies it. `us-central1` would stretch the free allowance further.
5. **Log location.** Cloud Logging's default `_Default` bucket is global. Pinning logs to Canada would need a regional bucket or a sink change. That is free to configure, but it is not done here; logs contain no personal data.

## 2. Deployment diagram

```mermaid
flowchart LR
  U[Browser] -->|HTTPS| P[GitHub Pages<br/>React + Vite app]
  U -->|WebGPU, on device| Q[Qwen3-4B<br/>WebLLM, cached in browser]
  U -->|CORS: florina787.github.io only| R[Cloud Run<br/>femora-api-staging<br/>min 0 · max 1]
  R -->|503 FREE_INFERENCE_UNAVAILABLE| U
  subgraph GCP femora-516922 · northamerica-northeast1
    R
    AR[(Artifact Registry<br/>femora)]
    L[Cloud Logging<br/>JSON, no PHI]
    R --> L
    AR -->|pull| R
  end
  subgraph GitHub
    W[femora-gcp.yml] -->|OIDC| WIF[Workload Identity<br/>pool github / femora-bea]
  end
  WIF -->|impersonate| D[femora-deployer SA]
  D -->|push image| AR
  D -->|deploy revision| R
```

## 3. Proposed GCP resources

All resources are defined in [`femora/infra/gcp`](../infra/gcp). Policy tests in `femora/infra/gcp/tests/test_policy.py` fail the build if a paid or stateful resource type is added.

| Resource | Purpose | Free-tier eligible | Possible charges | Removal |
|---|---|---|---|---|
| APIs: `run`, `artifactregistry`, `iam`, `iamcredentials`, `sts` | Required by the services below | Enabling an API is free | none by itself | `terraform destroy` leaves them enabled (`disable_on_destroy=false`). Disable them manually with `gcloud services disable …` if you want. |
| Artifact Registry repo `femora` (Docker, Montréal) | Stores the API image | Yes: 0.5 GB storage/month | $0.10/GB-month above 0.5 GB (estimate). Image is ~237 MB uncompressed (~80 MB compressed); cleanup keeps three images and deletes those older than 7 days. | `terraform destroy`, or `gcloud artifacts repositories delete femora --location=northamerica-northeast1` |
| Service account `femora-api-runtime` | Identity of the running container. **No roles.** | IAM is free | none | `terraform destroy` |
| Service account `femora-deployer` | Used by CI through WIF only | Free | none | `terraform destroy` |
| IAM: deployer → `artifactregistry.writer` (repo only), `run.developer` (each service only), `iam.serviceAccountUser` (runtime SA only) | Least-privilege deploy | Free | none | `terraform destroy` |
| IAM: Cloud Run service agent → `artifactregistry.reader` (repo) | Pull images | Free | none | `terraform destroy` |
| Workload Identity pool `github` + provider `femora-bea` | Keyless GitHub → GCP auth, pinned to the repository ID, owner ID and environments `gcp-staging` / `gcp-production` | Free | none | `terraform destroy` (pools are soft-deleted for 30 days; the ID can't be reused during that time) |
| Cloud Run service `femora-api-staging` | Stateless API. 1 vCPU / 512 MiB, request-based billing, **min 0 / max 1 instances**, 30 s timeout, concurrency 40 | Yes: 180k vCPU-s, 360k GiB-s and 2M requests per month per billing account (Tier 1 rates; see cost doc) | Above the free tier: per-second CPU and memory while handling requests, plus requests. **Worst case is about $80–90/month** if hammered 24/7 (see cost doc). Mitigated by rate limit, max 1 instance and the spend cap. | `terraform destroy`, or `gcloud run services delete femora-api-staging --region=northamerica-northeast1` |
| IAM: `allUsers` → `run.invoker` on staging | Lets the browser call the API (`staging_public=true`) | Free | Exposes the URL to the public, which drives the worst case above | Set `staging_public=false` and apply, or `gcloud run services remove-iam-policy-binding … --member=allUsers --role=roles/run.invoker` |
| Cloud Run service `femora-api` (production) | **Off** (`enable_production=false`) | n/a | n/a | n/a |

**Not created:** GPU, Compute Engine, GKE, Cloud SQL, Memorystore, load balancers, Cloud Storage buckets, Secret Manager, Vertex AI, BigQuery, Pub/Sub, NAT, VPC connectors, Cloud Build triggers, and remote Terraform state buckets.

## 4. Required permissions (one-time, for the owner)

- To run Terraform: **Owner** on `femora-516922` is simplest. With finer roles you need Service Usage Admin, Artifact Registry Admin, Service Account Admin, Project IAM Admin (for the service-agent binding on the repo), Workload Identity Pool Admin and Cloud Run Admin.
- To link billing and create the budget / spend cap: **Billing Account Administrator** (or Billing Account Costs Manager for budgets) on the billing account.
- GitHub: repository **admin** on `florina787/Bea`, to create environments and variables.

CI never gets project-level roles (see §3).

## 5. Exact Cloud Shell commands

Open <https://shell.cloud.google.com/?project=femora-516922>. Cloud Shell is already signed in as you, so you don't need to paste keys or tokens anywhere. Cloud Shell is free.

### Step 0: read-only discovery (creates nothing)

```bash
gcloud config set project femora-516922
gcloud billing projects describe femora-516922
gcloud services list --enabled
gcloud run services list --region=northamerica-northeast1
gcloud artifacts repositories list --location=northamerica-northeast1
gcloud iam service-accounts list
gcloud iam workload-identity-pools list --location=global
```

Check the output:

- `billingEnabled: true` is **required**. Cloud Run can't be enabled on a project without a billing account, even when usage stays inside the free tier. If it is `false`, stop: linking a billing account is a decision for you to make.
- No existing `femora` / `github` resources. If they exist, tell me before you apply.

### Step 1: spend cap and budget (console, before any resource exists)

1. Console → **Billing → Budgets & alerts → Create budget**.
2. Scope: project `femora-516922`. Amount: **$1**. Base it on **gross cost**, before credits, so free-tier credits don't hide spend.
3. Alert thresholds: 50%, 90% and 100% to billing admins by email.
4. If your billing account offers **Cloud Run spend caps** (a budget action that stops Cloud Run services when the budget is reached), turn it on for this budget.

Budget alerts on their own **are not hard limits**. Spend caps also act with a delay, and any usage before they trigger is still billed. The emergency stop is in §7.

### Step 2: Terraform plan, then apply (you run this; CI never applies)

```bash
git clone https://github.com/florina787/Bea.git && cd Bea
git checkout feature/femora-gcp-deployment
cd femora/infra/gcp
terraform -version   # Cloud Shell ships Terraform; the code needs >= 1.9
# Terraform's google provider needs these two APIs to enable the others. Both are free.
gcloud services enable cloudresourcemanager.googleapis.com serviceusage.googleapis.com
terraform init
terraform plan -out=femora.tfplan
```

Cloud Shell's built-in `terraform` may be a placeholder that only prints install instructions. If so, install the official binary into `~/bin` and verify it against HashiCorp's `SHA256SUMS` file.

Review the plan. Expect **17 to add, 0 to change, 0 to destroy**: 5 APIs, 1 registry, 2 SAs, 3 IAM bindings (registry writer, SA user, service-agent reader), 1 pool, 1 provider, 1 WIF binding, 1 Cloud Run service, 1 `run.developer` binding and 1 `allUsers` invoker binding. Nothing else should appear.

Then apply:

```bash
terraform apply femora.tfplan
terraform output
```

State is stored locally in Cloud Shell's home directory (`terraform.tfstate`). Keep that directory, or copy the file somewhere private. **Do not commit it**; it is gitignored.

The staging service starts on Google's public `hello` sample image until CI deploys FEMORA.

### Step 3: connect GitHub (no secrets involved)

Both values below are identifiers, not credentials. GitHub → **Bea → Settings**:

1. **Environments → New environment `gcp-staging`** → Required reviewers: yourself → Deployment branches: `main` and `feature/femora-gcp-deployment`.
2. **Environments → New environment `gcp-production`** → Required reviewers: yourself → Deployment branches: `main` only. (It stays unused while production is off.)
3. **Secrets and variables → Actions → Variables → New repository variable**:
   - `GCP_WIF_PROVIDER` = value of `terraform output -raw workload_identity_provider`
   - `GCP_DEPLOYER_SA` = value of `terraform output -raw deployer_service_account`
   - (do **not** set `GCP_PRODUCTION_ENABLED`)

### Step 4: first staging deploy

GitHub → Actions → **FEMORA GCP** → Run workflow → branch `feature/femora-gcp-deployment`, target `staging` → approve the `gcp-staging` environment prompt.

The job tests, builds and pushes `…/femora/femora-api:<sha12>`. It then deploys a revision with **no traffic** under the tag `candidate` and runs smoke tests against it: health, budget 0, CORS allow/deny, operator 401/200, 413. Only if those pass does it shift 100% of traffic. If any check fails, the old revision keeps serving.

### Step 5: verify yourself

```bash
URL=$(gcloud run services describe femora-api-staging --region=northamerica-northeast1 --format='value(status.url)')
curl -s "$URL/v1/health"
curl -s -o /dev/null -w '%{http_code}\n' -X POST "$URL/v1/muse/respond" -H 'Content-Type: application/json' -d '{}'   # 422
```

## 6. Deployment sequence (summary)

0. Discovery (read-only) → you confirm billing status.
1. Budget + spend cap (console).
2. `terraform plan` → you review → `terraform apply`.
3. GitHub environments + two variables.
4. Manual workflow run → environment approval → candidate smoke test → traffic shift.
5. Manual verification.
6. Pointing the web app at the backend (`VITE_MUSE_BACKEND_URL` or equivalent) is a **separate, later change** that needs your approval. Until then the live site doesn't call Cloud Run at all.

## 7. Rollback, emergency stop and teardown

- **Roll back a revision:** Actions → FEMORA GCP → Run workflow with `rollback_to_revision=<revision name>`. Or in Cloud Shell:
  ```bash
  gcloud run revisions list --service=femora-api-staging --region=northamerica-northeast1
  gcloud run services update-traffic femora-api-staging --region=northamerica-northeast1 --to-revisions=REVISION=100
  ```
- **Emergency stop (unexpected cost):** remove public access, then delete the service if needed:
  ```bash
  gcloud run services remove-iam-policy-binding femora-api-staging --region=northamerica-northeast1 --member=allUsers --role=roles/run.invoker
  gcloud run services delete femora-api-staging --region=northamerica-northeast1
  ```
- **Full teardown:** `cd femora/infra/gcp && terraform destroy`. APIs stay enabled; they are free while unused.
- **Frontend:** unaffected by any of the above. The app falls back to on-device / local Muse whenever the backend fails or is unreachable.

## 8. Monitoring and backup

- **Monitoring:** Cloud Run metrics (request count, latency, instance count) and logs are on the service page. Logs are JSON with `request_id`, the route template, status and latency only, never bodies, query strings or IPs (IPs are hashed into a coarse bucket). No paid alerting policies are created. The budget email is the cost alarm.
- **Backup:** there is no stateful data. The recoverable state is the Git repository, the image tags in Artifact Registry (three are kept) and the Terraform state file in Cloud Shell. Back up `terraform.tfstate` privately; losing it means importing resources or recreating them.

## 9. Phase 6: production readiness (not started; needs your approval)

1. Set `enable_production=true`, then `plan` / `apply` (adds the `femora-api` service, its developer binding and the production WIF binding).
2. Set the repo variable `GCP_PRODUCTION_ENABLED=true`. Deploy production from `main` only, through the `gcp-production` environment approval.
3. Migration: none needed (stateless). Cut-over means changing the frontend's backend URL in a reviewed PR.
4. Rollback: the same traffic-split procedure as §7. The frontend fallback means a backend outage degrades to local Muse instead of breaking the app.
5. Before real users: end-user auth, a data-retention policy, a privacy review, regional log storage, uptime checks, and a decision on clinical claims. None of these exist today, so **this prototype is not compliant or clinically validated**.

Cost by user tier: see [GCP_COST_ANALYSIS.md §4](GCP_COST_ANALYSIS.md#4-cost-by-user-tier).
