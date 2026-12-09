# FEMORA × Epic — sandbox integration: architecture, security, GCP changes, cost and registration

Status (2026-12-08, revision 2): **hardened and verified end to end against a mock Epic, the Firestore emulator,
two API instances and a real browser. Not deployed, no Terraform applied, no paid resource created, no real patient
data touched.** Live sign-in at Epic's sandbox still needs FEMORA's non-production client ID (owner registration, §9).

Revision 2 answers the review of revision 1. In particular, the OAuth logging risk that revision 1 recorded as
"accepted" was **not accepted**; the callback has been redesigned so the API never receives the authorisation code
or state in a URL (§3).

| # | Review item | Outcome | Where |
|---|---|---|---|
| 1 | Code/state never in Cloud Run request URLs or logs | Done, verified in a real browser (36/36 checks) | §3 |
| 2 | Storage that survives restarts and supports several instances; cost before provisioning | Firestore + Cloud KMS, written in Terraform behind a default-off flag; cost §11 | §4, §10, §11 |
| 3 | Persistent kill switch, default OFF | Firestore document; absent or unreadable = OFF | §5 |
| 4 | Pages ↔ Cloud Run boundary, authentication, CORS, rate limiting, per-user isolation | Reviewed; Google sign-in + allow-list added | §6 |
| 5 | A patient session cannot reach another user's records | Verified (unit, emulator and browser) | §7 |
| 6 | Disconnect deletes FEMORA-held data; MyChart revocation explained | Verified; explained | §8 |
| 7 | No credentials or patient data in screenshots, fixtures, logs, committed files | Sandbox test-patient credentials removed from UI, docs and screenshots | §13 |
| 8 | Full test suites and Terraform validation with real tooling | Done: Terraform 1.17.3, Firestore emulator, Chromium | §12 |
| 9 | Catalogue and sandbox integration in separate PRs | Unchanged: florina787/Bea#9 and florina787/Bea#8 | — |
| 10 | Full Epic specification copy out of the public repository | Unchanged: only the public index is committed (florina787/Bea#9) | — |

## 1. What works, and where

| Capability | Where | Evidence |
|---|---|---|
| My Health Records with FEMORA's synthetic sample (offline) | Any browser, including the public Pages build | `health-records.test.tsx` (public-build tests make zero network requests) |
| Live Epic sandbox connection | Builds configured with a backend URL **and** a Google client ID (not the public Pages build) | E2E run, screenshots `e2e-01…05`, `evidence/` |
| Real MyChart | Disabled by design; no environment switch exists | `test_disabled_by_default_and_never_in_production` |
| AI explanation of records | **Pending** (no record data is sent to any model) | unchanged |

## 2. Architecture

```
 Browser (web app)                         Web host (GitHub Pages or       FEMORA API (Cloud Run staging, Montréal)
                                           the staging web host)
 1 Sign in with Google (allow-list) ───────────────────────────────────▶ every /v1/epic/* call except /status carries
                                                                         the Google ID token; owner = SHA-256(sub)
 2 POST /v1/epic/connect {consent} ────────────────────────────────────▶ PKCE + state + nonce; pending doc (owner,
   ◀── authorize URL + pending_id (tab sessionStorage)                    SHA-256(pending_id), KMS-sealed verifier)
 3 → fhir.epic.com: patient signs in, approves
 4 Epic → GET epic-callback.html?code&state ──▶ static page: strips the
                                                query from address bar +
                                                history, stores it in tab
                                                sessionStorage, goes to
                                                /app/records (no Referer)
 5 POST /v1/epic/callback {code,state,pending_id} (BODY) ──────────────▶ take pending (atomic, single use) → owner AND
   ◀── opaque session handle                                             pending_id must match → code exchange (PKCE)
                                                                         → id_token verified → tokens KMS-sealed →
                                                                         epic_connections/{SHA-256(handle)}
 6 GET /v1/epic/profile (handle + ID token) ───────────────────────────▶ owner check → FHIR R4 reads → normalised
   ◀── profile (kept in page memory only)                                profile returned, never stored
 7 POST /v1/epic/disconnect ───────────────────────────────────────────▶ deletes every connection + pending sign-in
                                                                         of this person
                                              Firestore (default, Montréal): pending, connections, switch, counters
                                              Cloud KMS key epic-tokens: seals tokens and PKCE verifiers
```

## 3. OAuth callback: redesign and verified behaviour

**Constraint found in Epic's own material (2026-12-08):** the sandbox's SMART configuration has no
`response_mode`/`form_post` support and no `revocation_endpoint`; Epic always returns the code in the redirect URI's
query string. So the code must arrive in *some* URL. The redesign makes sure that URL is never the API's.

* **Redirect URI = the web app's static page** `…/epic-callback.html` (`femora/web/public/`), not the API.
  Its script runs first, calls `history.replaceState` to remove `?code&state`, keeps them only in the tab's
  `sessionStorage`, and leaves with `location.replace` (so the callback URL is not kept in history either).
  The page loads nothing from third parties, has `Referrer-Policy: no-referrer`, a `default-src 'none'` CSP and no
  inline script.
* **The app POSTs `{code, state, pending_id}` in the request body** to `POST /v1/epic/callback`. Request bodies are
  not recorded by Cloud Run's request log, and FEMORA's application log records only route templates, status and
  timing.
* **`GET /v1/epic/callback` no longer exists** (404/405). A mis-registered redirect URI pointing at the API would
  fail instead of quietly logging codes.
* **What a leaked code would be worth:** it is single-use, expires in minutes, and can be redeemed only together with
  (a) the PKCE verifier, which exists only KMS-sealed in Firestore, (b) the state, which must match a pending record
  owned by (c) the same signed-in Google account and (d) the pending ID held only by the starting tab.

**Verified behaviour** (`femora/web/e2e/epic-connector.e2e.mjs` + `femora/backend/tests/e2e/epic_harness.py`,
Chromium; evidence in `docs/epic/evidence/`):

| Check | Result |
|---|---|
| The browser really received `code` and `state` at the web host (`GET /epic-callback.html?code=…&state=…`, twice) | ✔ (`e2e-web-host-callback-requests.txt`, values redacted) |
| Every request the API received, as Cloud Run's request log would record it (method, full URL with query, Referer): no code, state, access token, session handle or pending ID anywhere | ✔ 24 requests (`e2e-api-request-log.txt`) |
| The same for each instance's own access log | ✔ 24 lines (`e2e-instance-access-log.txt`) |
| The callback arrived as `POST /v1/epic/callback` with an empty query and no Referer | ✔ |
| No `GET /v1/epic/callback` reached the API | ✔ |
| No browser request to the API carried a Referer; no Referer anywhere contained a code or state | ✔ |
| After landing, the address bar holds no code/state; the callback, pending ID are removed from `sessionStorage` | ✔ |

Unit tests repeat this without a browser: `test_code_and_state_never_appear_in_any_request_url_this_api_receives`
wraps the app in an ASGI recorder that captures exactly the fields Cloud Run logs.

**Residual risk (outside Cloud Run, stated plainly):** the web host serving `epic-callback.html` receives the query
string. On GitHub Pages that is GitHub's (Fastly's) edge, whose request logging FEMORA does not control. Epic, as the
authorisation server, also sees the state in the authorize request. Mitigations: single-use, short-lived, PKCE-bound,
person-bound and tab-bound code (above). Eliminating even this would need a host whose logs FEMORA controls and
disables (e.g. Firebase Hosting / Cloud Storage without access logs), which is a separate decision.

## 4. Storage that survives restarts and supports several instances

**Firestore (Native mode, the project's `(default)` database, Montréal) + Cloud KMS**, accessed over their REST APIs
with the runtime service account (no keys). Chosen over Cloud SQL (always-on instance, ~US$9–12/month minimum) and
Memorystore (always-on, paid) because it is serverless, scales to zero, offers atomic preconditions and increments, and
has TTL deletion.

| Collection / document | Contents (nothing else) | Lifetime |
|---|---|---|
| `epic_pending/{SHA-256(state)}` | owner (SHA-256 of Google `sub`), SHA-256(pending_id), KMS-sealed {PKCE verifier, nonce}, created | 10 min, single use |
| `epic_connections/{SHA-256(handle)}` | owner, KMS-sealed Epic token set (access token, expiry, scope, patient ID), created, synced_at | ≤ 1 h (Epic access-token lifetime; no refresh token) |
| `epic_control/connector` | enabled, changed_at, SHA-256 prefix of the operator identity | until changed |
| `epic_quota/{kind:owner:day}` | a counter | 2 days |

* **No health record content is stored anywhere.** Profiles are built per request and returned; the browser keeps
  them in page memory only.
* State, pending ID and session handle are stored only as hashes; a database reader cannot replay them.
* KMS seals each token blob with the document path as additional authenticated data, so ciphertext copied into
  another person's document does not decrypt (tested).
* Single use across instances: `take` = read, then delete with an `updateTime` precondition in one commit; of
  concurrent takers exactly one wins (tested with 4 concurrent takers on the emulator).
* Sync throttling across instances: compare-and-set on `synced_at`.
* Quotas: atomic server-side increments.
* TTL policies delete expired documents (typically within 24 h of expiry); reads treat expired documents as absent
  immediately.
* `memory` storage remains for local/test only; outside local/test the connector reports itself **not ready**
  unless Firestore and a KMS key are configured.

**Verified:** the whole connector suite (27 tests) and the storage suite (18 tests) run against both the in-memory
backend and the **Firestore emulator**. The browser run used two API instances behind a round-robin front end: each
sign-in was started on one instance and completed on the other, and after **both instances were restarted** (all
in-memory state discarded) the connection kept working.

Firestore emulator gotcha found and handled: the emulator ignores `currentDocument.updateTime` when it is sent as a URL
parameter, so preconditions are sent inside `:commit` request bodies (the documented write API), which both the
emulator and Firestore honour.

## 5. Persistent kill switch, default OFF

* Two keys must both be turned: the **deployment ceiling** `FEMORA_EPIC_MODE=sandbox` (Terraform; staging only;
  production is forced off in code) and the **runtime switch** document `epic_control/connector`.
* The switch is **OFF when the document is absent** (a new project or a new deployment), **OFF when Firestore cannot
  be read** (fail closed), and survives restarts and redeployments.
* `POST /v1/epic/control {"enabled": true|false}` (operator Google ID token on the existing operator allow-list);
  `GET /v1/epic/control` shows state and counts. **Turning it off erases every connection and pending sign-in.**
* Each instance caches the switch for at most 5 s, to bound reads from the public `/status` endpoint; "off" takes
  effect immediately on the instance that received it and within 5 s on every other instance (tested).
* Verified in the browser run: fresh deployment shows "switched off"; a non-operator is refused; switching off erased
  the remaining connection; after a restart the switch was still off.

## 6. Public Pages ↔ Cloud Run boundary review

| Area | Finding | Control |
|---|---|---|
| Public Pages build | Contains no backend URL and no Google client ID (CI rule "Pages build contains no backend URL" unchanged and passing). Its Content-Security-Policy is byte-for-byte unchanged | The live connector is not reachable from the public site. Enabling it there needs the **reviewed CI change** you reserved, plus a Google client ID |
| Builds that do set them (staging) | CSP adds exactly the backend origin and Google Identity Services (`accounts.google.com/gsi/…`) | `scripts/postbuild.mjs` |
| Cloud Run ingress | Staging is publicly invocable (needed for a browser); operator endpoints already need a Google ID token | Epic endpoints now need **Google sign-in + an allow-list** (`FEMORA_EPIC_ALLOWLIST`); `/status` is public and personal-data free |
| Authentication | ID token checked by google-auth: Google signature, audience = FEMORA's OAuth web client ID, issuer, expiry, verified e-mail, allow-list | `app/signin.py`; 401/403 tested for no token, forged token, unverified e-mail, not on list |
| CORS | Exact origin list (Pages + localhost for staging); headers `Authorization`, `X-Femora-Epic-Session`; no cookies are used (`credentials: "omit"`), so CSRF via ambient credentials is not possible | unchanged origins. `allow_credentials=true` is not needed by the Epic flow; left as is because a separate pre-existing contract test concerns it (§12) |
| Rate limiting | per-IP 60/min (per instance), body ≤ 16 KiB, Cloud Run max 1 instance | plus Firestore-backed **per-person daily quotas** (10 connects, 60 syncs), a **global** cap of 200 connects/day, and ≥ 30 s between syncs per connection (all shared across instances) |
| Per-user isolation | connection documents carry the owner hash; every read checks it | §7 |
| Browser storage | Session handle, pending ID and Google ID token in tab-scoped `sessionStorage` (≤ 1 h) | An XSS could read them; mitigated by the strict CSP, no third-party scripts beyond Google Identity Services, and the owner check (a stolen handle is useless without the same Google account's token) |
| Request timeout | Cloud Run's 30 s timeout could cut off a slow record retrieval for a large chart (pagination is capped at 10 pages × 500 entries per resource) | acceptable for synthetic sandbox data; revisit before real records |

## 7. Isolation: one person cannot reach another's records

* No endpoint accepts a patient ID; the patient context comes only from Epic's token response.
* Every connection is bound to SHA-256 of the Google account's `sub`; presenting another person's session handle
  gives exactly the same answer as a guessed handle (401 `EPIC_NOT_CONNECTED`), and is audited as `OWNER_MISMATCH`.
* The OAuth state is bound to the person and the starting tab: Bob presenting Alice's code + state + pending ID is
  refused, the state is consumed, and Epic is never asked to exchange the code.
* One connection per person; disconnect removes only the caller's documents.
* **Verified:** `test_a_person_cannot_read_or_erase_another_persons_records`,
  `test_state_is_bound_to_the_person_and_the_browser_that_started`, `test_no_endpoint_accepts_a_patient_id` (memory
  and Firestore emulator); browser run: Bob holding Alice's handle → 401; not on the allow-list → 403; no sign-in → 401;
  every Epic FHIR request carried the token of the patient it asked about.

## 8. Disconnect, deletion and revoking access in MyChart

**What Disconnect deletes (verified):** every `epic_connections` document of the signed-in person (the sealed access
token is the only Epic data FEMORA holds) and every unfinished sign-in (`epic_pending`). The response reports the
counts and `stored_records: 0`. The browser removes its handle, pending ID and any callback. What remains for that
person: a daily counter (`n`, `expire_at`, keyed by the owner hash) that expires after 2 days — no health data, no
token, no e-mail. Tests: `test_disconnect_deletes_everything_femora_holds_for_the_person`; browser run: after Alice
disconnected only Bob's connection remained, and Alice's old handle was refused.

**What Disconnect cannot do:** revoke the authorisation at Epic. Epic's sandbox publishes no revocation endpoint.
FEMORA requests no refresh token, so the deleted access token stops working at Epic within an hour at most.

**How the patient revokes access at Epic.** Epic's documentation states that patients "can revoke that access at
any time". It does not document the exact menu path, and the wording varies between healthcare organisations' MyChart.
In most MyChart installations it is under account settings, "Linked Apps and Devices" (or "Manage My Linked Apps and
Devices"): select FEMORA, then remove its access. This exact path has **not** been verified in the sandbox, because
Epic's public sandbox does not expose a MyChart account-settings UI to developers. The app shows this guidance after
Disconnect.

## 9. Epic sandbox registration — owner checklist (changed: redirect URI)

| Item | Value (from Epic's documentation and live sandbox, 2026-12-08) |
|---|---|
| FHIR base (R4) | `https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4` |
| Authorize / token | `https://fhir.epic.com/interconnect-fhir-oauth/oauth2/authorize` · `…/oauth2/token` |
| PKCE | `S256` only |
| Response modes | query only (no `form_post`); no revocation endpoint |
| `aud` / scopes | `aud` required; Epic grants the APIs selected on the registration; `openid` required in the sandbox |
| Refresh tokens | confidential clients only — **not used** |
| Sync delay | up to 1 hour after "Ready for Sandbox" |
| Test patients | Use Epic's published synthetic test patients (fhir.epic.com → Documentation → Test Patients). Their logins are **not** copied into FEMORA's code, docs or screenshots |

Steps (owner):
1. fhir.epic.com → **Build Apps** → **Create**. Audience: **Patients**. Name: FEMORA (sandbox demo).
2. **Is confidential client: No** (public client + PKCE: no secret exists).
3. **Redirect URI (changed):** the web app's callback page, e.g. `https://florina787.github.io/Bea/epic-callback.html`
   for the Pages site, or the staging web host's `…/epic-callback.html`. **Do not register the API's URL.**
   (Several redirect URIs may be registered; each must be an `…/epic-callback.html` page.)
4. FHIR R4; select only: 931, 999, 973, 972, 953, 952, 985, 997, 947, 976, 10042, 989, 909, 1048 (names in revision 1;
   all list Patients as an audience). Gap: no R4 MedicationStatement specification exists; the connector reports it honestly.
5. Save → **Mark Ready for Sandbox** → copy the **Non-Production Client ID** (a public identifier) into
   `terraform.tfvars` as `epic_client_id`. No need to paste it into chat.

Also needed (owner, Google Cloud console, free):
6. **OAuth consent screen** (External, *Testing* status, the leaders as test users) and an **OAuth 2.0 Web client**
   with the web origin(s) as authorised JavaScript origins → `epic_google_client_id`.
7. `epic_allowlist` = the leaders' Google e-mails (in `terraform.tfvars`, which is not committed).

## 10. Exact GCP changes (Terraform written, NOT applied)

All in `femora/infra/gcp`. Nothing new is created unless `epic_storage_enabled = true`.

| File | Change |
|---|---|
| `epic.tf` (new) | `google_project_service` firestore.googleapis.com, cloudkms.googleapis.com · `google_firestore_database` `(default)`, Native, `northamerica-northeast1`, optimistic concurrency, **PITR off**, **delete protection on**, `deletion_policy = ABANDON` · 3 × `google_firestore_field` TTL on `expire_at` (epic_pending, epic_connections, epic_quota; single-field index removed) · `google_kms_key_ring` `femora` · `google_kms_crypto_key` `epic-tokens` (SOFTWARE, symmetric, rotation 90 days, `prevent_destroy`) · `google_kms_crypto_key_iam_member` runtime → `roles/cloudkms.cryptoKeyEncrypterDecrypter` on that key only · `google_project_iam_member` runtime → `roles/datastore.user` **conditioned** to `projects/femora-516922/databases/(default)` (Firestore has no per-database IAM resource) |
| `variables.tf` | `epic_storage_enabled` (default **false**), `epic_redirect_uri` (default the Pages callback page), `epic_google_client_id`, `epic_allowlist`; removed `epic_app_return_url` |
| `run.tf` | staging env: `FEMORA_EPIC_REDIRECT_URI`, `FEMORA_EPIC_STORE`, `FEMORA_EPIC_FIRESTORE_PROJECT`, `FEMORA_EPIC_KMS_KEY`, `FEMORA_GOOGLE_CLIENT_IDS`, `FEMORA_EPIC_ALLOWLIST` (production gets none of them and `FEMORA_EPIC_MODE=off`); removed `FEMORA_EPIC_APP_RETURN_URL` |
| `tests/test_policy.py` | allows the new resource types; exactly one project-level grant, which must be the conditioned Firestore one; every Epic resource must be behind the flag; PITR off, delete protection, software key, `prevent_destroy`, TTL; the API must never be the redirect URI |
| `tests/epic_storage.tftest.hcl` (new) | `terraform test` with a mock Google provider: default plan creates no Epic storage and keeps the connector off; enabled plan creates exactly the reviewed set; production never gets the connector |
| `.github/workflows/femora-gcp.yml` | adds the offline `terraform test` step (no credentials) |

Expected `terraform plan` (not run against the project: this session has no GCP credentials):
* defaults: `0 to add, 1 to change, 0 to destroy` — env vars on the staging service only; connector stays off.
* `epic_storage_enabled = true`: `+ 2 APIs, 1 database, 3 TTL fields, 1 key ring, 1 key, 2 IAM members` = **10 to add,
  1 to change, 0 to destroy**.

**Points to check before approving:**
* If the project already has a `(default)` Firestore database (Native or Datastore mode), creating it fails; it would
  have to be imported or a named database used instead. Named databases have **no free tier**. Not verifiable from
  this session.
* KMS key rings and keys **cannot be deleted** in GCP (only key versions can be destroyed); the key costs
  US$0.06/month per active version while it exists.
* TTL deletion requires a billing-enabled project (the project already runs Cloud Run).
* The Firestore free tier applies to one database per project.

## 11. Cost estimate (prices read from cloud.google.com on 2026-12-08, USD, Montréal)

| Item | Unit price | Free allowance | Demo use (10 leaders, ~5 connects + 30 syncs each/day) | Monthly |
|---|---|---|---|---|
| Firestore reads | $0.033 / 100k | 50,000/day | ~2,000/day | $0.00 |
| Firestore writes | $0.099 / 100k | 20,000/day | ~900/day | $0.00 |
| Firestore deletes | $0.011 / 100k | 20,000/day | ~150/day | $0.00 |
| Firestore TTL deletes | $0.011 / 100k | none | ~150/day | < $0.01 |
| Firestore storage | $0.099 / GiB-month | 1 GiB | < 1 MiB | $0.00 |
| KMS key version (software) | $0.06 / month | — | 1 version (4 after a year of 90-day rotation) | $0.06 → $0.24 |
| KMS operations | $0.03 / 10k | 10,000/month (as listed on the pricing page) | ~13,500/month | ≈ $0.01 |
| Cloud Run | unchanged (max 1 instance, scale to zero) | existing free tier | a few seconds per sync | ≈ $0.00 |
| **Total** | | | | **≈ $0.07/month, rising to ≈ $0.25 after a year** |

Upper bound under the built-in limits: with an allow-list of 20 and every limit exhausted daily (200 connects,
1,200 syncs), Firestore stays inside the free tier (≈ 8k reads, ≈ 4k writes/day); KMS ≈ 1,600 ops/day ≈ $0.11/month.
Abuse of the public `/status` endpoint is bounded by the 5 s switch cache (≤ 17,280 reads/day per instance, inside
the free tier). **Worst case under the limits: under US$1/month.** A billing budget alert remains advisable.
Free-trial credits: **not verified** from this session (no billing access). Epic's sandbox is free.

## 12. Tests run (2026-12-08)

| Suite | Result |
|---|---|
| Backend `pytest` (memory) | 71 passed, 9 skipped (emulator-only), **1 failed: pre-existing** `test_contract.py::test_credentials_include_is_supported_by_cors` (fails on `main`; asserts `credentials: "include"` but the frontend deliberately uses `"omit"`; not changed here) |
| Backend `pytest` with `FIRESTORE_EMULATOR_HOST` (Cloud Firestore emulator via gcloud 570) | 80 passed, same 1 pre-existing failure |
| Web `vitest run` | 286 passed (19 files), incl. 16 My Health Records and 4 callback-page tests; `tsc` clean |
| Pages-style build (`FEMORA_BASE=/Bea/ npm run build`) | no backend URL; secrets scan clean (173 files); CSP identical to `main` |
| Browser E2E (Chromium, 2 instances, Firestore emulator, mock Epic) | **36/36 checks** (`evidence/e2e-checks.json`) |
| Terraform 1.17.3 + hashicorp/google provider | `fmt -check` ✔, `init -backend=false` ✔, `validate` ✔, `terraform test` 3/3 ✔ |
| Infra policy tests | 19 passed |
| Live Epic sandbox | discovery ✔ (revision 1). **Sign-in, token exchange and FHIR retrieval with real Epic tokens: not yet tested — blocked on registration (§9).** |

CI: the backend job does not start the Firestore emulator, so the 9 emulator cases are skipped there. Adding it to CI
(Java + the gcloud emulator component) is a small follow-up.

## 13. Credentials and patient data hygiene

* Removed: the Epic test-patient username/password text from the UI, this document, and the screenshots that showed it
  (`01-records-landing.png`, and `08-staging-awaiting-registration.png`, which also showed the old callback design).
  New screenshots `e2e-01…05` show only `alice@example.test` test identities and FEMORA's synthetic patient.
* Those sandbox logins (published by Epic for public testing; not real credentials) **remain in earlier commits** of
  this draft branch and of florina787/Bea#9. A squash merge keeps them out of `main`; rewriting the draft branches'
  history is possible if you prefer — say so.
* Fixtures: only FEMORA-authored synthetic records (`synthetic.py`, "Ava Synthetic — not a real person").
* Logs: event names and outcome codes only; tests assert that no token, code, state, handle, pending ID, patient ID,
  e-mail, Google `sub`, name or clinical term appears in application logs or in anything persisted.
* Evidence files contain no secrets: the request logs contain none by construction (that is what was tested), the
  web-host callback lines are redacted, and the check details that named secrets were withheld.

## 14. Security assessment (revision 2)

| Area | Control | Residual risk |
|---|---|---|
| Authorisation code / state in logs | Redirect to a static web page; code/state POSTed in the body; no GET callback on the API | Web host (GitHub Pages/Fastly) and Epic see them; mitigated by single use, PKCE, person + tab binding (§3) |
| Tokens at rest | Firestore, sealed by Cloud KMS with per-document AAD; ≤ 1 h; no refresh token | Anyone with both Firestore read and KMS decrypt on the project could decrypt live tokens; limited to the runtime account and project owners |
| Tokens in transit | TLS to Epic, Firestore, KMS; tokens only sent to the fixed Epic FHIR base; `next` links followed only on that base | — |
| Who can use it | Google sign-in, allow-list, verified e-mail | Allow-list is configuration; keep it small |
| Isolation | owner hash on every document; no patient ID from the browser | — |
| Login CSRF / code injection | state single use, owner- and tab-bound; nonce; id_token signature, issuer, audience, expiry | — |
| Kill switch | persistent, default off, fail closed, erases on off | ≤ 5 s propagation to other instances |
| Abuse / cost | per-IP limiter, per-person and global daily quotas, sync interval, max 1 instance, body limit | per-IP limiter is per instance |
| Health data at rest | none stored server-side; page memory only in the browser | screenshots taken by a user are outside FEMORA's control |
| Production | no code path or env var enables real MyChart; production forced off in code and Terraform | — |
