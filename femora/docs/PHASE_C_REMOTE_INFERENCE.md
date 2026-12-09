# Phase C: private Qwen3-VL 2B inference on Cloud Run (CPU, Montréal), public access with Google sign-in

Status: **implemented on branch `feature/femora-remote-inference` and tested locally; awaiting approval.** Nothing has been
applied, deployed or provisioned, and no Terraform plan has been run against the live project. Staging only: production hosted
inference stays off and has no code or Terraform path. Prices re-verified on the live Google Cloud pricing pages on 2026-12-08
(section 5). Local evidence: `docs/phase-c/LOCAL_E2E_EVIDENCE.md`. **Remote hosting is not complete until the GCP deployment
and an end-to-end browser test from another computer succeed (section 7).**

**Public access (2026-12-09):** anyone with a Google account whose e-mail Google has verified can use Muse's cloud replies.
There is no invitation list: the allow-list, its Secret Manager secret, its IAM grant and the Secret Manager API were removed.
Anonymous or unauthenticated inference is still impossible. Cost and abuse are bounded by usage limits (10 replies per person
per day, 200 per day in total), the monthly compute meter and the budget kill switch (section 5).

## 1. What gets built

```
Browser (https://florina787.github.io/Bea/ or local dev)
  └─ Sign in with Google (Google Identity Services; ID token in this tab's sessionStorage, ≤ 1 hour)
  └─ Muse engine in the browser: safety → evidence retrieval → reviewed draft → model rewrite → number check
        │ HTTPS  Authorization: Bearer <Google ID token>   (text/event-stream reply; credentials: omit)
        ▼
femora-api-staging  (existing Cloud Run service, 1 vCPU / 512 MiB, max 1, timeout raised 30 s → 300 s)
  ├─ kill switch: FEMORA_HOSTED_INFERENCE must be "on" (checked first, on every request)
  ├─ verifies the token: RS256 signature against Google's certificates, issuer accounts.google.com,
  │  audience = FEMORA's OAuth client ID, expiry (30 s skew), subject present, email_verified == true
  ├─ any verified Google account is accepted; no allow-list
  ├─ limits (persistent, Firestore): 10 replies per person per day, 200 per day in total, monthly compute meter (≤ $10)
  ├─ limits (per instance): 6 per person per minute, one reply at a time per person, 60 requests per minute per IP
  ├─ strict request schema, 16 KB body limit, output capped at 384 tokens
  ├─ holds back each sentence until its numbers are found in the supplied evidence
  ├─ logs metadata only: request id, status, timings, token counts, a salted hash of the user. Never text, tokens or e-mails.
  └─ streams from femora-llm with a Google-signed service-to-service ID token
        ▼
femora-llm-staging  (NEW private Cloud Run service: no public access, only femora-api-runtime may invoke)
  └─ Ollama 0.40.21 (CPU build) + qwen3-vl:2b-instruct baked into the image, 8 vCPU / 16 GiB,
     min 0 / max 1 instances, concurrency 4, request-based billing, timeout 300 s

Kill switch, automatic: budget ($10/month) → Pub/Sub → femora-killswitch (NEW, private) → removes
femora-api-runtime's permission to invoke femora-llm. Restored only by `terraform apply`.
Kill switch, manual (seconds): set FEMORA_HOSTED_INFERENCE=off on femora-api-staging.
```

Local Ollama development is unchanged. The browser engine, including the evidence engine, is the same for local and cloud:
only the provider differs. Epic OAuth, `/v1/epic/callback` and the Epic connector are not on this branch and are unchanged.

### How a member of the public uses it

1. Open the site → **Settings** → turn on the FEMORA staging server (status checks only; sends no messages).
2. The "FEMORA private cloud model (public preview)" panel appears. It explains public access, the 10-a-day limit, what
   is sent and where, and that this is not medical advice.
3. **Sign in with Google**, then tick **Send my Muse conversation to FEMORA's private cloud model**. Both opt-ins are
   required on every request; either can be undone at any time. Without them, or whenever a limit is reached or the cloud
   is unavailable, Muse answers on the device.

### Google sign-in and key rotation

Google rotates its signing keys regularly. The API caches Google's certificates for one hour. A token whose key ID (`kid`)
is not in the cache triggers **one** refresh, at most once a minute per instance, so made-up key IDs cannot make the API
flood Google. A token is only ever checked against the certificate named by its own key ID; an unknown key ID after the
refresh is rejected (401). If Google's certificate endpoint is unreachable, sign-in fails closed (401; Muse answers on the
device). Code: `backend/app/leaders.py`. Tests use real RSA keys and X.509 certificates: `backend/tests/test_google_signin.py`.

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
configuration creates **29 resources and changes 1, destroying none**. That count comes from the configuration (every
`for_each` in `inference.tf`, counted and pinned by `tests/test_plan_summary.py::test_public_access_plan_is_29_to_add_and_1_to_change`).
**It is not yet confirmed by a real `terraform plan`, which has not been run.** `scripts/phase-c-plan.sh` produces the real
plan; `scripts/plan-summary.py` refuses it (exit 1) if anything is destroyed or replaced, or if any address outside this exact list
appears, including an allow-list secret or the Secret Manager API.

| # | Resource (address) | Purpose |
|---|---|---|
| 1–3 | `google_project_service.inference_apis["pubsub…" / "billingbudgets…" / "firestore…"]` | Enable three APIs (free; never disabled on destroy). Secret Manager is no longer needed. |
| 4 | `google_storage_bucket.tfstate["staging"]` | `femora-516922-tfstate`: Montréal, versioning, uniform access, public access prevention enforced, `prevent_destroy` |
| 5 | `google_firestore_database.default["staging"]` | `(default)` Firestore database in Montréal: daily counters and the monthly compute meter. No conversation content. |
| 6–7 | `google_firestore_field.quota_ttl["inference_quota" / "inference_spend"]` | TTL on `expire_at`: daily counters deleted after 3 days, monthly meter after 62 |
| 8 | `google_project_iam_member.runtime_firestore["staging"]` | `roles/datastore.user` for the API runtime, IAM-conditioned to the `(default)` database |
| 9 | `google_artifact_registry_repository.llm["staging"]` | `femora-llm` images; keeps the newest **2**, deletes older than 1 day |
| 10–11 | `google_artifact_registry_repository_iam_member.llm_deployer_push` / `.llm_run_agent_pull` | Deployer writes, Cloud Run service agent reads, this repository only |
| 12–14 | `google_service_account.llm_runtime` / `.killswitch` / `.killswitch_push` | `femora-llm-runtime` (no roles), `femora-killswitch`, `femora-killswitch-push` |
| 15 | `google_project_iam_custom_role.killswitch["staging"]` | `femoraKillSwitch`: exactly `run.services.getIamPolicy`, `run.services.setIamPolicy` (a definition, not a grant) |
| 16–17 | `google_service_account_iam_member.deployer_acts_as["llm" / "killswitch"]` | Deployer may deploy revisions running as those two accounts |
| 18 | `google_cloud_run_v2_service.llm["staging"]` | `femora-llm-staging`: 8 vCPU / 16 GiB, min 0 / max 1, concurrency 4, `cpu_idle = true`, timeout 300 s, `OLLAMA_NUM_PARALLEL=4` |
| 19–21 | `google_cloud_run_v2_service_iam_member.llm_invoker_api` / `.llm_killswitch` / `.llm_deployer` | API runtime: invoker. Kill switch: the custom role. Deployer: `run.developer`. On this service only |
| 22 | `google_cloud_run_v2_service.killswitch["staging"]` | `femora-killswitch`: 1 vCPU / 512 MiB, min 0 / max 1, the backend image with `FEMORA_ROLE=killswitch` |
| 23–24 | `google_cloud_run_v2_service_iam_member.killswitch_push_invoker` / `.killswitch_deployer` | Only the push identity may invoke it; the deployer may deploy it |
| 25–26 | `google_pubsub_topic.budget` + `google_pubsub_topic_iam_member.budget_publisher` | `femora-budget`; only Google's budget service may publish |
| 27 | `google_service_account_iam_member.pubsub_token_creator` | Pub/Sub's service agent may mint the push identity's OIDC token |
| 28 | `google_pubsub_subscription.killswitch` | Pushes to `femora-killswitch/v1/killswitch/budget` with an OIDC token; never expires |
| 29 | `google_billing_budget.inference` | 10/month **in the billing account's currency** (Google rejects a currency that differs from the account's; for a CAD account that is ≈ 7 USD, stricter) (variable capped at 10), thresholds 50/90/100% actual and 100% forecast, e-mails to billing admins, all updates to Pub/Sub |
| ~ | `google_cloud_run_v2_service.api["staging"]` (update in place) | Timeout 30 s → 300 s; adds `FEMORA_HOSTED_INFERENCE=off`, `FEMORA_LLM_URL`, `FEMORA_GOOGLE_CLIENT_IDS`, `FEMORA_PER_USER_DAILY=10`, `FEMORA_GLOBAL_DAILY=200`, `FEMORA_PER_USER_PER_MINUTE=6`, `FEMORA_MAX_OUTPUT_TOKENS=384`, `FEMORA_QUOTA_STORE=firestore`, `FEMORA_FIRESTORE_PROJECT`, `FEMORA_MONTHLY_COMPUTE_CAP_USD`. No secret references. |

Preconditions stop the plan if `billing_account_id` or `google_client_id` is missing. The staging API's `allUsers` invoker
binding stays (the browser calls it; every inference request still needs a verified Google token). Production stays disabled
(`enable_production = false`).

## 4. IAM changes (all resource-scoped; one conditioned project grant)

| Principal | Role | On |
|---|---|---|
| `femora-api-runtime` | `roles/run.invoker` | `femora-llm-staging` only |
| `femora-api-runtime` | `roles/datastore.user` | project, **conditioned** to the `(default)` Firestore database |
| `femora-killswitch` | custom kill-switch role (2 permissions) | `femora-llm-staging` only |
| `femora-killswitch-push` | `roles/run.invoker` | `femora-killswitch` only |
| `billing-budget-alert@system.gserviceaccount.com` | `roles/pubsub.publisher` | the budget topic only |
| Pub/Sub service agent | `roles/iam.serviceAccountTokenCreator` | `femora-killswitch-push` only |
| `femora-deployer` (GitHub Actions) | `roles/run.developer` | `femora-llm-staging` and `femora-killswitch` |
| `femora-deployer` | `roles/artifactregistry.writer` | `femora-llm` repository |
| `femora-deployer` | `roles/iam.serviceAccountUser` | `femora-llm-runtime` and `femora-killswitch` service accounts |
| Cloud Run service agent | `roles/artifactregistry.reader` | `femora-llm` repository |

Removed by public access: `femora-api-runtime`'s `roles/secretmanager.secretAccessor` on the allow-list secret. No principal gets
`allUsers` access to `femora-llm-staging` or `femora-killswitch` (`tests/test_policy.py`). Admin actions are recorded by
Cloud Audit Logs (Admin Activity, always on, free).

## 5. Cost model

Rates, **verified on https://cloud.google.com/run/pricing and https://cloud.google.com/artifact-registry/pricing on 2026-12-08**:

- Montréal (`northamerica-northeast1`) is **Tier 2**. Request-based billing: $0.0000336 per vCPU-second, $0.0000035 per
  GiB-second, $0.40 per million requests; no idle charge with min instances 0.
- Free tier "based on us-central1 active pricing": 180,000 vCPU-s, 360,000 GiB-s and 2 million requests per month per billing
  account, **shared with the existing API**. Treated here as a credit of about **$5.22** a month ($0.000024 and $0.0000025 per second).
- Artifact Registry: 0.5 GiB-month free, then $0.000136986 per GiB-hour (≈ $0.10 per GiB-month).
- Firestore (Montréal): free quota of 50,000 reads, 20,000 writes and 20,000 deletes per day and 1 GiB stored, per project.
  Each reply uses one commit (2 counter writes) plus a read-back and one meter write: about 3–4 operations.
- Networking: replies are a few KB of SSE text; Cloud Run's internet egress allowance covers it. Logging: metadata only, far
  inside the 50 GiB/month free allotment. Monitoring: built-in Cloud Run metrics, no paid alert policies. Pub/Sub and the
  budget: a few messages a month, free.

femora-llm costs **$0.0003248 per second** while serving (8 × $0.0000336 + 16 × $0.0000035); the API relay adds $0.0000354.
The compute meter charges replies at the sum, $0.00036015 per second. Measured locally on 4 vCPU (Cloud Run has 8): a typical
reply takes 4.6–6.1 s; the model loads in 3.3 s. **The Cloud Run figures are not measured yet** (section 7, step 7). The
table uses both 6 s (measured locally) and 15 s (conservative). Cold start: 45 s assumed (≈ $0.015).

| Scenario (per month) | Replies | Cold starts | Gross compute (6 s / 15 s) | After the ≈ $5.22 free tier | Images (AR) | Firestore, network, logs, Pub/Sub | **Total** |
|---|---|---|---|---|---|---|---|
| **Light**: a handful of people trying it | 300 | 30 | $1.09 / $2.06 | $0 | $0.37 | $0 | **≈ $0.40** |
| **Moderate**: ~30 people, a few replies on most weekdays | 3,300 | 60 | $8.01 / **$10 (meter cap)** | $2.79 / $4.78 | $0.37 | ≈ $0 | **≈ $3.20–5.20** |
| **Heavy**: global limit (200) reached every day | 6,000 | 90 | **$10 (meter cap)**; would be $14.30 / $33.70 | $4.78 | $0.37 | ≈ $0.01 | **≈ $5.20**, and cloud replies stop for the rest of the month |

The monthly compute meter (`FEMORA_MONTHLY_COMPUTE_CAP_USD`, ≤ $10, gross, before the free tier) is what bounds the heavy case:
when the recorded compute for the month reaches the cap, the API refuses new cloud replies (`MONTHLY_BUDGET_REACHED`) and
Muse answers on the device. At 15 s per reply the meter allows about **1,850 replies a month**; at 6 s about 4,600.

### Worst-case exposure

| What fails | What bounds spending | Maximum |
|---|---|---|
| Nothing | Monthly compute meter (gross $10) + replies already running when it trips (≤ 4 × 300 s ≈ $0.43) + images | **≈ $10.80 gross, ≈ $5.60 net a month** |
| The meter (bug, or Firestore writes lost) | Daily limits (200 replies × ≤ 300 s ≈ 60,000 instance-seconds ≈ **$21.60/day** at most; ≈ $1.10/day typical). The budget kill switch fires once **net** spend reaches $10, after Google's billing-data delay (hours, up to about a day). | **≈ $10 net + 1–2 days ≈ $32–54** |
| The meter and the daily limits | `max_instance_count = 1` on both services: ≤ $31/day for femora-llm + ≤ $3/day for the API. Budget kill switch as above. | **≈ $10 + 1–2 days ≈ $44–78** |
| All application limits **and** the kill switch (e.g. Pub/Sub push broken) | Infrastructure only: two instances busy 24/7 | **≈ $934/month** — the budget e-mails (50/90/100%) still go to billing admins; the manual kill switch stops it in seconds |

Fail-closed behaviour: if Firestore cannot be reached, reserving a reply fails and the API answers `QUOTA_UNAVAILABLE` (503);
if a finished reply's cost cannot be recorded, no new reply starts until it is. The emulator tests (section 10) prove this
logic locally; **they do not prove the live GCP safeguards work**, which is only shown after deployment.

### The budget kill switch: delay, mechanism, failure behaviour

- **Detection delay.** Cloud Billing cost data arrives with a delay (typically hours, up to about a day), and budgets are
  evaluated on that data. **A budget is not a hard cap.** That is why the meter and daily limits exist.
- **Enforcement.** Budget notification (JSON) → Pub/Sub topic `femora-budget` → push subscription with an OIDC token for
  `femora-killswitch-push` → `femora-killswitch` checks the token's identity and audience, and if `costAmount ≥ budgetAmount`
  (or an alert threshold ≥ 100% was crossed) removes `femora-api-runtime`'s `roles/run.invoker` binding on `femora-llm-staging`
  (`getIamPolicy` / `setIamPolicy` with an etag retry). Calls to the model then fail with 403; the API returns
  `MODEL_HTTP_ERROR` with `fallback: local`, so Muse answers on the device.
- **Failure behaviour.** A failed push is retried by Pub/Sub (retry policy, messages kept 24 h); Google re-sends budget
  notifications several times a day while the budget is exceeded. Repeat notifications are idempotent. If the kill switch
  itself is broken, inference keeps running until the meter, the daily limits or the owner stops it (manual kill switch,
  seconds). Restoring access after a trip needs `terraform apply` (deliberate).
- **Evidence.** The chain was run end to end against the **Pub/Sub emulator** (`backend/tests/e2e/killswitch_chain.py`:
  50% → no change; 100% → binding removed in 0.12 s; next reply → `MODEL_HTTP_ERROR` fallback; repeats are idempotent).
  The OIDC token and the IAM API were stand-ins. **Not verified in GCP.**
- **If it cannot be guaranteed:** the defaults keep inference OFF (`hosted_inference = "off"`, `enable_inference = false`), and
  the meter and daily limits work without it.

### Recommended extra ceiling (Console only, optional)

Lower the Cloud Run "CPU allocation per region" quota for Montréal to about 10 vCPU: a project-level ceiling that no
application bug can exceed.

## 5a. Security recheck (public access)

| Area | Finding | Evidence |
|---|---|---|
| Google ID-token validation | RS256 signature checked only against the Google certificate named by the token's `kid`; issuer must be `accounts.google.com`; audience must be FEMORA's client ID; expiry with 30 s skew; `sub` required; `email_verified` must be the boolean `true`; header ≤ 4 KB. `alg: none`, forged, tampered, expired, wrong-audience and wrong-issuer tokens → 401. Unverified e-mail → 403. | `test_google_signin.py` (real RSA keys and X.509 certificates) |
| Key rotation | Unknown `kid` → one certificate refresh, at most once a minute; TTL one hour; Google unreachable → 401 (fail closed) | same |
| Allow-list | Removed. Any verified Google account may use cloud replies; the cost of that is bounded by the limits in section 5. Anonymous requests: 401 before any model work. | `test_inference.py::test_any_verified_google_user_gets_a_reply_without_invitation`, `test_sign_in_is_required` |
| Token handling | Browser: `sessionStorage` (this tab, ≤ 1 h), sent only to the configured backend origin, `credentials: "omit"`, `referrerPolicy: "no-referrer"`. Server: never logged or echoed; logs use an allow-list of fields. | `test_logs_hold_metadata_only`, web tests |
| User isolation | No conversation is stored. Each request is independent. Quotas are keyed by a hash of Google's `sub` (`sha256("femora-inference-quota/v1:"+sub)`), never by e-mail. Logs carry a per-instance salted hash. | `test_quota.py` |
| Rate limits | 60 requests/min per IP; 6/min and one at a time per person; 10/day per person; 200/day overall; monthly meter; 4 concurrent at the model; 16 KB body; 384 output tokens; 300 s timeout | `test_inference.py`, `test_quota.py`, `test_google_signin.py::test_oversized_body_is_refused_before_sign_in` |
| CORS | Explicit origins only: `https://florina787.github.io` and three localhost dev origins on staging; production: the Pages origin only. Methods GET/POST/OPTIONS; headers Content-Type, Authorization, X-Request-ID. `allow_credentials` is `true` although nothing on this branch uses cookies: left unchanged because the separate Epic branch may rely on it; **review at the Epic merge and set it to false if unused.** | `test_api.py`, `test_cors_preflight_allows_authorization_header` |
| Streaming cancellation | Client disconnect cancels the model request; the per-person slot is released in `finally`; the measured compute is still charged. | `test_model_errors_fall_back_and_release_the_slot`; `docs/phase-c/LOCAL_E2E_EVIDENCE.md` ("Cancellation through the API", benchmark `cancel` 0.79 s) |
| Logging | Metadata only (event, code, timings, token counts, hashed user). **Gap:** Cloud Run's own request logs record client IP and user agent (section 5b). | `test_logs_hold_metadata_only` |
| Private inference service | `femora-llm-staging` has no `allUsers` binding; only `femora-api-runtime` may invoke it. The deploy workflow checks there is no public binding and that the service answers 403 without a token. | `tests/test_policy.py`; deploy-time check (not yet run) |
| Public site | No secrets. The OAuth **client ID** is public by design; the client **secret** is never used by the site, and CI fails on anything that looks like one (`GOCSPX-…`). CSP allows exactly the approved backend origin and Google Identity Services. | `public-config.test.mjs`, `check:public`, `check:dist` |

## 5b. Privacy notice, consent and compliance gaps

What users are told (the panel in Settings, before they can opt in): anyone with a Google account can use it; 10 replies a
day per person, a shared daily limit and a monthly cap; the model runs in FEMORA's Google Cloud project in Montréal; recent
Muse messages are sent there to write the reply and are not stored or logged by FEMORA; Google sign-in gives the server the
account ID and e-mail to verify the person and count replies, and FEMORA keeps only an anonymous daily count; the model only
rephrases reviewed answers; it is general information, not medical advice; do not include names, contact details or record
numbers. Consent is an explicit, revocable opt-in (two switches), required on every request, stored only on the device.

**Gaps to close before a public launch** (none are code defects in this branch; most need the owner's or counsel's decision):

1. **Privacy policy.** No published privacy policy covers cloud replies. Google's Production consent screen requires a
   privacy-policy URL and a homepage on an authorized domain. Health information is sensitive under PIPEDA and Québec's
   Law 25: a published policy, a named person responsible for personal information, and a privacy impact assessment are
   expected before collecting it from the public.
2. **Terms of use and age.** No terms of use, and no age gate. Google accounts can belong to teenagers. Decide on an 18+
   requirement and state it.
3. **Cloud Run request logs.** Google's platform request logs (not FEMORA's) record client IP addresses and user agents for
   30 days in the `_Default` log bucket. Consider an exclusion filter or a shorter retention, and mention them in the policy.
4. **Pseudonymous counters.** Firestore holds a hash of each user's Google ID with a daily count, deleted by TTL after 3 days.
   This is personal information in pseudonymous form: disclose it.
5. **Cross-border processing.** Model, API and Firestore are in Montréal. Google Identity Services and GitHub Pages are
   served from outside Canada (Law 25 requires assessing transfers outside Québec).
6. **Clinical safety for a public audience.** The model rewrites reviewed answers and numbers are checked, but there has been
   no clinical review of free-text rephrasing for the general public. Keep the "not medical advice" notice and the safety
   layer; consider an evaluation run on Cloud Run outputs before launch.
7. **Abuse.** Anyone can create Google accounts, so one person can use more than 10 replies a day; the global 200/day and the
   meter still bound cost, but a determined user can exhaust the shared daily quota (denial of the demo, not a cost risk).
   Options: lower the global limit, or add App Check / reCAPTCHA (separate cost review).
8. **OAuth consent screen verification.** In Production with only `openid`, `email` and `profile`, Google may still require
   brand verification to show the app name and logo; `florina787.github.io` must be verified as an authorized domain
   (Search Console). Timing is outside our control.
9. **Consent record.** Consent is recorded only on the device. That is enough for the opt-in to work, but there is no
   server-side consent record; decide whether one is needed.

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

## 7. Approval and deployment steps (staging only)

Each step needs the owner's explicit approval; nothing below has been done.

1. **Approve and push this branch** (PR #10 stays a draft until the end-to-end test passes).
2. **Owner, Console, Google Auth Platform ($0):**
   1. OAuth client (Clients → Create → Web application) with JavaScript origins `https://florina787.github.io`,
      `http://localhost:5174` and `http://127.0.0.1:5174`. No redirect URIs are needed (Google Identity Services, ID token only).
   2. Branding: app name "FEMORA", support e-mail, homepage `https://florina787.github.io/Bea/`, privacy policy URL (gap 1,
      section 5b), authorized domain `florina787.github.io` (verify ownership in Search Console if asked).
   3. Data access: only `openid`, `email`, `profile` (non-sensitive).
   4. Audience: **Publish app → In production**, so any Google account can sign in (Testing mode limits sign-in to 100
      listed test users). If Google asks for brand verification, submit it; sign-in for basic scopes keeps working meanwhile.
   5. The client ID is a public identifier; the client secret is not used anywhere and must not be shared or committed.
3. **Owner, Cloud Shell:** state backup and migration (section 6), then `scripts/phase-c-plan.sh` → paste the summary →
   approval of that exact plan → `terraform apply <plan file>`. Expected: 29 to add, 1 to change, 0 to destroy.
4. **Owner, GitHub:** set the repository variable `GCP_INFERENCE_ENABLED=true` (the deploy job refuses without it).
5. **GitHub Actions**, each run approved in the `gcp-staging` environment:
   1. `FEMORA inference (GCP)`, action `deploy`: builds and verifies the image (checksums), pushes it, deploys
      `femora-llm-staging` and `femora-killswitch`, checks there is no public binding and that both answer 403 without a token;
   2. `FEMORA API (GCP Cloud Run)`: redeploys `femora-api-staging`; its smoke test checks `/respond` is refused (503 while
      off; 401 without sign-in when on) before traffic moves.
6. **Benchmark** (action `benchmark`; operator token through Workload Identity Federation; synthetic prompts only; ≤ 6 runs
   a day): cold start, warm time to first token, tokens per second, total time, model memory, 1/2/4 concurrent, cancellation.
   **If warm first-token time is above 8 s or a typical reply takes more than 30 s, I stop and report the GPU options.**
7. **Switch on:** `hosted_inference = "on"` in `terraform.tfvars` and apply, or `gcloud run services update femora-api-staging
   --region=northamerica-northeast1 --update-env-vars=FEMORA_HOSTED_INFERENCE=on`.
8. **Public website (reviewed CI change, in this branch):** set two repository **variables** (Settings → Secrets and
   variables → Actions → Variables; not secrets): `FEMORA_PUBLIC_BACKEND_URL =
   https://femora-api-staging-191446371903.northamerica-northeast1.run.app` and `FEMORA_GOOGLE_CLIENT_ID = <client ID>`. Then
   run `FEMORA deploy to GitHub Pages`. The workflow refuses any other backend URL, a malformed client ID, a client secret, or
   only one of the two values, and verifies the built site and its CSP (`npm run public:config`, `npm run check:public`).
   With both variables unset the site is built disconnected, exactly as today.
9. **End-to-end browser test from another computer** (not the owner's laptop, no local Ollama): sign in with a Google
   account that was never listed anywhere, opt in, get a streamed cloud reply; check the 11th reply of the day falls back
   to the device; sign out. **Only then is remote hosting complete.**
10. **Kill-switch drill in GCP (recommended):** publish a synthetic over-budget message to `femora-budget` and confirm the
    binding is removed and replies fall back; restore with `terraform apply`.

## 8. Rollback

| What | How |
|---|---|
| Stop inference now | `gcloud run services update femora-api-staging --region=northamerica-northeast1 --update-env-vars=FEMORA_HOSTED_INFERENCE=off` (then `hosted_inference = "off"` in `terraform.tfvars`, so the next apply doesn't switch it back on) |
| Hard stop | `gcloud run services remove-iam-policy-binding femora-llm-staging --region=northamerica-northeast1 --member=serviceAccount:femora-api-runtime@femora-516922.iam.gserviceaccount.com --role=roles/run.invoker` |
| Disconnect the public website | Delete the two repository variables and re-run `FEMORA deploy to GitHub Pages` (the site is rebuilt with no backend and no sign-in) |
| Stop new sign-ins | Google Auth Platform → Audience → back to Testing (only listed test users can sign in), or delete the OAuth client |
| Previous backend | The deploy workflow's `rollback_to_revision` input |
| Remove the new resources | `terraform destroy -target=…` on the new resources (the existing API, registry and WIF are untouched; the state bucket has `prevent_destroy`) |
| State | Section 6, step 5 |

## 9. Not in this phase

- Production hosted inference. Needs separate approval.
- GPUs.
- Fine-tuning (see `docs/LORA_FEASIBILITY.md` when written).
- Any server-side storage of conversations.
- Epic OAuth and the Epic connector (separate branch, unchanged).

## 10. Implementation and test evidence

| Part | Where | Tests |
|---|---|---|
| Streaming `POST /v1/muse/respond` (SSE): kill switch → configuration → Google sign-in → limits, in that order | `backend/app/routers/muse.py` | `backend/tests/test_inference.py` |
| Public Google sign-in, key rotation, no allow-list | `backend/app/leaders.py`, `config.py` | `backend/tests/test_google_signin.py` (real RSA signatures), `test_inference.py` |
| Persistent limits (10/day per person, 200/day overall) and monthly compute meter, fail closed | `backend/app/quota.py` | `backend/tests/test_quota.py` (memory and Firestore emulator: restart persistence, concurrency, meter) |
| Number check | `backend/app/inference.py` | `test_inference.py` |
| Operator benchmark | `backend/app/routers/ops.py` | `test_inference.py` |
| Budget kill switch | `backend/app/killswitch.py` | `test_inference.py`; `tests/e2e/killswitch_chain.py` (Pub/Sub emulator) |
| Terraform (gated; no allow-list, no Secret Manager; 10/200 limits) | `infra/gcp/inference.tf`, `run.tf` | `tests/test_policy.py`, `tests/inference.tftest.hcl` (4 runs, mocked provider), `tests/test_plan_summary.py` |
| Browser: sign-in, streaming provider, public-access consent panel | `web/src/lib/googleSignIn.ts`, `muse/providers/backendProvider.ts`, `muse/ui/CloudReplies.tsx` | `cloud-replies-ui.test.tsx`, `staging-backend.test.ts`, `cloud-provider.test.ts` |
| Public website configuration (backend URL + client ID from repository variables, validated; CSP verified) | `web/scripts/public-config.mjs`, `.github/workflows/femora-pages.yml`, `femora-web-ci.yml` | `web/src/__tests__/public-config.test.mjs`; both builds verified locally |

Results on 2026-12-09 (local, this container):
- Backend: **101 passed**, including 15 quota tests against the Firestore emulator and 17 Google-token tests with real RSA keys.
- Kill-switch chain against the Pub/Sub emulator: **CHAIN OK**.
- Infra: policy and plan-summary tests **29 passed**; `terraform fmt -check`, `terraform validate`, `terraform test` (4/4) pass.
- Web: **291 passed**, `tsc` clean, Muse evaluation passed; disconnected Pages build and public-access build both built and verified.

Local end to end with the real image and model: `docs/phase-c/LOCAL_E2E_EVIDENCE.md`.

**Not verified, because it needs the approved deployment:** the real `terraform plan`; Cloud Run cold start with image pull,
throughput on 8 vCPU, memory; Google's real ID tokens from a real OAuth client; Firestore in GCP; the budget → Pub/Sub →
kill-switch path in GCP; the public website calling the hosted backend. Emulator results do not prove the live safeguards.
