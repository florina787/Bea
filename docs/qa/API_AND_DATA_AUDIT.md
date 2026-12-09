# API and Data Audit

## Backend endpoints (from `femora/backend/app`)

| Endpoint | Auth | Used by frontend | Staging result (read-only, 2026-12-09) |
|---|---|---|---|
| GET /readyz | none | CI / ops | 200 |
| GET /healthz | none | — | 404 from Google Front End (path reserved on Cloud Run). Use /readyz or /v1/health. P3 |
| GET /v1/health | none | status panel | 200 `{"environment":"staging","inference":"cloud","budget_usd":10,"stores_personal_data":false}` |
| GET /v1/muse/status | none | Muse privacy panel | 200 `mode=cloud, sign_in_required=true` |
| POST /v1/muse/respond | Google ID token | cloud Muse | no token → **401 SIGN_IN_REQUIRED**; bad token → **401**; unknown field → **422** (strict schema); malformed body → 422 |
| GET /v1/ops/whoami, POST /v1/ops/benchmark | operator token | ops workflow | 401 without token |
| kill switch / budget | operator / scheduler | — | not called (no live changes allowed) |
| GET /v1/population/menopause-timing | none | **no frontend caller** | 200 |
| /v1/epic/status, connect, callback, profile, … | Google ID token + sealed session | /app/records | **404: Epic router not mounted on staging** (not deployed or flag off) |

**CORS:**
- preflight from `https://florina787.github.io` → 200 with that exact `Access-Control-Allow-Origin`;
- preflight from `https://evil.example.com` → 400, no ACAO header.

**Security headers on staging:**
- `Strict-Transport-Security: max-age=31536000`
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`

**Live positive paths not verified (BLOCKED, needs Google sign-in):**
- an authenticated Muse reply;
- quota counting (10 per user per day, 200 per day, monthly cap);
- kill-switch tripping;
- Epic OAuth.

These are covered by backend unit tests: 131 passed, 9 skipped (emulator-dependent). Unit and emulator tests do **not** prove live GCP safeguards.

## Data stores

| Data | Where | Persistence | Cleared by "Delete all my data" |
|---|---|---|---|
| All module records: Joy, journey, symptoms, meds, check-ups, food, body, guardians, contacts, Discover, profile edits, preferences | Browser `localStorage`, prefix `femora:v1:` (27 keys observed) | Until the user clears it | Yes |
| Muse conversations (history off, the default) | `sessionStorage` `femora:v1:muse:conversations:<profile>` | Until the tab closes | **Yes, after fix `5bec24c`** (was No) |
| Muse conversations (history on) | `localStorage` same key | Until cleared | Yes |
| Demo data | `localStorage` prefix `femora:demo:` | Until cleared | Only when deleting from inside the demo |
| Google ID token | `sessionStorage` `femora.google.idtoken` | Tab lifetime | No (separate Sign out control) |
| Epic session handle | `sessionStorage` `femora.epic.session` | Tab lifetime; server-side TTL | **No. P3: should be cleared too** |
| Quotas and Epic tokens (server) | Firestore (staging), KMS-sealed Epic tokens | TTL policies in Terraform | n/a |
| Conversation content on the server | Not stored; `logging_setup.py` logs only allow-listed fields (verified by unit tests) | — | — |

**Integrity checks performed in the browser:**
- reload persistence for Joy, Reminders, Guardian, Body, Journey, MedScan, Discover, theme and quiet hours;
- export JSON includes module data;
- Delete all removes it.

There's no server database for user health data, so there is nothing to verify server-side for those modules.
