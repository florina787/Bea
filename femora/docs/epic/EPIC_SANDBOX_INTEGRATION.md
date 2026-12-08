# FEMORA × Epic — sandbox integration, registration, architecture, security and cost

Status (2026-12-08): **code complete and tested against a mock Epic; live Epic sandbox sign-in blocked on app
registration (owner action).** Nothing has been deployed, no Terraform has been applied, no paid resource exists,
and no real patient data has been touched.

## 1. What works today, and where

| Capability | Where it works now | Evidence |
|---|---|---|
| "My Health Records" page, synthetic sample (FEMORA-authored, offline) | Any browser, including the public GitHub Pages build | Playwright walkthrough: 18 requests, all same-origin; screenshots 01–07 |
| Lab results dashboard + trends, medications, diagnoses, allergies, procedures, reports, timeline, provenance | Same | Screenshots 02–06; `health-records.test.tsx` |
| Ask Muse about my records (deterministic facts, each cited to its FHIR resource; safety rules first; general evidence labelled as general) | Same | 12 web tests incl. "every number in an answer exists in the record" |
| AI explanation | **Pending** — shown as pending, nothing generated, no record data sent to any model | Screenshot 05b |
| Backend SMART connector: discovery, PKCE S256, state, nonce, id_token signature (Epic JWKS), code exchange, pagination, normalisation, per-session isolation, disconnect, kill switch | Local + CI tests against a mock Epic | 18 tests in `backend/tests/test_epic.py` |
| Live discovery against Epic's real sandbox | Verified from the connector code | `/.well-known/smart-configuration` read live; PKCE S256 detected; authorize URL built |
| Live sign-in at Epic's sandbox | **Blocked**: needs FEMORA's non-production client ID | Epic answered "OAuth2 Error" for a placeholder client (screenshot `epic-unregistered-client.png`) |
| Real MyChart | Disabled by design (no environment switch exists) | Screenshot 07; `test_disabled_by_default_and_never_in_production` |

## 2. Architecture

```
 Leadership browser (GitHub Pages, React)                FEMORA API (Cloud Run staging, Montréal, max 1 instance)
 ┌───────────────────────────────────────┐   HTTPS      ┌───────────────────────────────────────────────────────────┐
 │ My Health Records                      │──────────────▶ /v1/epic/connect   consent check → PKCE + state + nonce     │
 │  • sandbox tab / real MyChart (off)    │              │ /v1/epic/callback  state (1-use) → code exchange → id_token │
 │  • session handle in sessionStorage    │◀─ 303 #frag ─│                    verify (Epic JWKS) → tokens sealed AES-GCM│
 │    (opaque; never a token)             │              │ /v1/epic/session   hand-off + pending-id binding → handle   │
 │  • facts engine (deterministic)        │──────────────▶ /v1/epic/profile   FHIR R4 read/search, pagination,          │
 │  • safety rules, reviewed library      │              │                    same-host next links only → normalise     │
 │  • AI explanation: pending             │              │ /v1/epic/disconnect erase   /v1/epic/kill (operator)         │
 └───────────────────────────────────────┘              │ in-memory only, ≤ 1 h, logs = event names + outcome codes   │
          │ 1. browser goes to Epic                      └───────────────┬───────────────────────────────────────────┘
          ▼                                                              │ Bearer access token (server-side only)
 ┌───────────────────────────────────────┐                               ▼
 │ fhir.epic.com sandbox: MyChart login   │──── 2. redirect with code ──▶ API callback
 │ (Epic's synthetic test patients)       │◀───────────────────────────── FHIR R4 /interconnect-fhir-oauth/api/FHIR/R4
 └───────────────────────────────────────┘
```

* **No token ever reaches the browser.** The browser holds an opaque 256-bit handle; the server stores only its SHA-256.
* **Isolation:** one handle → one connection → one Epic patient context (from the token response's `patient`). No
  endpoint accepts a patient ID from the browser.
* **Login-CSRF / code injection:** `state` is single-use and expires in 10 min; the hand-off code is single-use, expires
  in 2 min, and must be redeemed together with the pending ID that only the initiating tab holds.
* **Same engine for local and cloud:** the profile is consumed by the browser-side facts engine, which uses Muse's
  existing safety engine and reviewed library. When the Phase 3 evidence engine lands it replaces the library lookup.

## 3. Epic sandbox registration — owner checklist

Facts below were read from Epic's own documentation and live sandbox on 2026-12-08.

| Item | Value |
|---|---|
| FHIR base (R4) | `https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4` (CapabilityStatement: Epic November 2026, FHIR 4.0.1, 60 resource types) |
| SMART configuration | `…/api/FHIR/R4/.well-known/smart-configuration` |
| Authorize / token | `https://fhir.epic.com/interconnect-fhir-oauth/oauth2/authorize` · `…/oauth2/token` |
| PKCE | `S256` only (`code_challenge_methods_supported`) |
| Capabilities | launch-standalone, client-public, client-confidential-symmetric/asymmetric, context-standalone-patient, permission-patient, permission-offline, permission-v1/v2, sso-openid-connect |
| `aud` | required (the FHIR base) |
| Scopes | Epic grants the APIs selected on the client registration; the authorize `scope` must include `openid` in the sandbox. FEMORA sends `openid fhirUser launch/patient patient/<Resource>.read …` |
| Refresh tokens | only for confidential clients ("required for refresh tokens") — **not used** |
| Revocation | no programmatic revocation for patient apps documented; patients revoke in MyChart. FEMORA erases its copy on Disconnect |
| Sync delay | "may take up to 1 hour" after saving / marking Ready for Sandbox |
| Synthetic MyChart users | fhircamila, fhirderrick, fhirdesiree (password `epicepic1`, published by Epic for sandbox testing). Camila Lopez (F, 1987) has DiagnosticReport, Medication, MedicationRequest, MedicationStatement, Observation (Labs), Procedure |

**Steps (owner, ~15 minutes + up to 1 hour sync):**
1. Sign in at https://fhir.epic.com → **Build Apps** → **Create**.
2. Application audience: **Patients**. Name: FEMORA (sandbox demo).
3. **Is confidential client: No** (public client with PKCE; no secret to store anywhere).
4. Redirect URI: `https://femora-api-staging-191446371903.northamerica-northeast1.run.app/v1/epic/callback`
5. FHIR version R4. Select only these APIs (IDs from the extracted catalogue; all list Patients as an audience):
   Patient.Read (Demographics) (R4) 931 · Observation.Search (Labs) (R4) 999 ·
   Observation.Search (Vital Signs) 973 · Observation.Search (Social History) 972 · Condition.Search (Problems) 953 ·
   Condition.Search (Encounter Diagnosis) 952 · Condition.Search (Health Concerns) 985 ·
   MedicationRequest.Search (Signed Medication Order) 997 ·
   AllergyIntolerance.Search (Patient Chart) 947 · Procedure.Search (Orders) 976 · Procedure.Search (Surgeries) 10042 ·
   DiagnosticReport.Search (Results) 989 · Encounter.Search (Patient Chart) 909 · DocumentReference.Search (Clinical Notes) 1048.
   *Gap:* Epic publishes **no R4 MedicationStatement** specification (DSTU2/STU3 only); the connector asks anyway and
   reports "forbidden/empty" honestly if Epic refuses.
6. Save → **Mark Ready for Sandbox**. Copy the **Non-Production Client ID** (public identifier, not a secret).
7. Give it to the deployment through Terraform (`epic_client_id`, §5) — no need to paste it into chat.

## 4. Turning on the leadership demonstration (each step needs your approval)

1. Merge/deploy this branch's backend image to **staging** with the existing protected workflow (`femora-gcp.yml`).
2. `terraform plan` with `-var epic_mode=sandbox -var epic_client_id=<non-prod id>`; review; apply (§5).
3. **Public site link-up (CI rule change, needs explicit approval):** the Pages build deliberately contains no backend
   URL and CI fails if one appears (`femora-web-ci.yml`, "Pages build contains no backend URL"). For leadership to use
   the live Epic sandbox from https://florina787.github.io/Bea/app/records, that rule must be changed to allow exactly
   the staging URL in the Pages build. This PR does **not** change it. Until then the public site shows the synthetic
   sample and states that the live connection awaits approval.
4. Remote Muse AI explanations stay "pending" until the Phase C inference gates (Google sign-in, allow-list, limits,
   kill switch) are approved and deployed. No record data is sent to any model in this PR.

## 5. Terraform plan (written, not applied; `terraform` is not installed in this session, so fmt/validate/plan were not run)

Changes in `femora/infra/gcp`:

| Change | Detail | Cost |
|---|---|---|
| `variables.tf` | `epic_mode` ("off"\|"sandbox", default **off**, validated), `epic_client_id` (default ""), `epic_app_return_url` | $0 |
| `run.tf` (existing `google_cloud_run_v2_service.api`) | 4 env vars: `FEMORA_EPIC_MODE` (= var on staging, **always "off" on production**), `FEMORA_EPIC_CLIENT_ID`, `FEMORA_EPIC_REDIRECT_URI` (deterministic service URL + `/v1/epic/callback`), `FEMORA_EPIC_APP_RETURN_URL` | $0 |
| New resources | **none** (no Secret Manager: public client, no secret; no database) | $0 |
| IAM | **unchanged** | — |
| Policy test | `test_epic_connector_is_off_by_default_staging_only_and_secretless` | — |

Expected plan with defaults: `0 to add, 1 to change, 0 to destroy` (env vars added to the staging service; the
connector stays off). With `epic_mode=sandbox`: same shape, one env value differs.

## 6. Storage options for health records

| Option | Isolation | Persistence / risk | Cost (Montréal) | Recommendation |
|---|---|---|---|---|
| **No persistent storage (chosen)**: tokens + profile in instance memory, ≤ 1 h, erased on disconnect / kill / restart | per-session handle | nothing at rest; data lost on restart (acceptable for a demo) | $0 incremental | **Use now** |
| Firestore (Native) with per-user documents, Cloud KMS envelope encryption, TTL | per-user paths + security rules | data at rest → HIPAA/BAA scope, retention and deletion obligations | free daily quota (1 GiB stored, 50k reads, 20k writes, 20k deletes); KMS key ≈ $0.06/month + ops; paid rates to be confirmed on the pricing page before enabling | Later, only for real-user persistence, after approval |
| Cloud SQL (smallest shared-core Postgres) | row-level, app-enforced | always-on instance, backups, patching | roughly $9–12/month minimum even when idle (not scale-to-zero) — estimate, verify before use | Not recommended for this stage |

Refresh tokens (needed for persistent connections) require a confidential client and therefore Secret Manager
(free tier: 6 active secret versions, 10,000 access operations/month). Not needed for the sandbox demo.

## 7. Cost estimate

* Cloud Run request time for a profile sync: ~20 FHIR calls, a few seconds of 1 vCPU / 512 MiB → well under $0.001
  per sync; demo volumes stay inside the existing free tier. **Incremental cost: ≈ $0/month.**
* No new GCP resources. Epic's sandbox is free.
* Free-trial credit: **not verified from this session** (no billing access here). Check Console → Billing → Overview → Credits.

## 8. Security assessment

| Area | Control | Residual risk / note |
|---|---|---|
| Tokens | server-side only; AES-GCM sealed in memory under a per-process key; never logged, never returned | process memory dump would expose them (mitigated by ≤ 1 h lifetime) |
| Browser session | opaque handle in `sessionStorage` (tab-scoped), custom header (no cookies → no CSRF) | an XSS could read it; the app ships a strict CSP and no third-party scripts |
| OAuth | PKCE S256, single-use state, nonce + id_token signature/issuer/audience/expiry checks, hand-off bound to initiating tab | **Cloud Run platform request logs record the callback URL query (code, state).** The code is single-use, expires in minutes and is useless without the server-held PKCE verifier. Recorded as accepted risk |
| SSRF / token leakage | discovery endpoints must be https on fhir.epic.com; pagination follows `next` only on the same FHIR base; FHIR base not configurable | — |
| Isolation | no patient ID accepted from the browser; tested with two concurrent synthetic patients | multi-instance would need shared storage (max 1 instance today) |
| Logs | event names + outcome codes only; test asserts no tokens, patient IDs, names or clinical terms appear | — |
| Rate limiting | existing per-IP limiter (60/min); refresh limited to once per 30 s per session; memory caps on connections | — |
| Kill switch | `POST /v1/epic/kill` (operator ID token) erases all connections and suspends; `epic_mode=off` + redeploy disables permanently | in-memory flag resets on restart; use the env switch for a durable stop |
| Consent | versioned consent required on connect; sandbox-only, read-only, synthetic-only acknowledgement in UI | — |
| Production | no code path or env var enables real MyChart; production environment forces the connector off | — |
| Pre-existing | `tests/test_contract.py::test_credentials_include_is_supported_by_cors` fails on `main` (frontend now uses `credentials: "omit"`) | unrelated to this PR; reported, not changed |

## 9. Tests run (2026-12-08)

* Backend: `pytest` → 53 passed, 1 failed (the pre-existing contract test above). Epic tests: 18/18.
* Web: `vitest run` → 278 passed (includes 12 new My Health Records tests). `tsc -b` clean.
* Pages-style build: no backend URL; secrets scan clean.
* Infra policy tests: 18 passed.
* Live Epic sandbox: discovery ✔; authorize with unregistered placeholder client → Epic OAuth2 error (expected).
  **Not yet tested live: sign-in, token exchange, FHIR retrieval with real Epic tokens** — blocked on registration.
