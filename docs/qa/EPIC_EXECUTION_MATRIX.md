# EPIC Execution Matrix and Dashboard

Statuses: NOT STARTED / IN PROGRESS / BLOCKED / FAILED / PARTIALLY VERIFIED / PASSED. PASSED requires browser or staging evidence.

## Dashboard

| EPIC | Name | Critical | Status | Why |
|---|---|---|---|---|
| E1 | Onboarding and Identity | Yes | **BLOCKED** | Onboarding PASSED in the browser. Identity: no app accounts; Google sign-in can't be automated without test accounts |
| E2 | Muse AI | Yes | **PARTIALLY VERIFIED** | On-device engine PASSED (browser). Hosted Qwen path BLOCKED (sign-in) |
| E3 | Medical / Clinical Safety | Yes | **FAILED on live site / PASSED locally** | Live site gives non-emergency replies to stroke, seizure, breathing, anaphylaxis and threat messages. Fixed locally, not deployed |
| E4 | Menopause / Women's Health | Yes | PASSED (local) | Perimenopause, HRT risks, journey, summary verified; clinician content review outstanding |
| E5 | Food / Nutrition | No | PARTIALLY VERIFIED | Logging and search PASSED; trends and targets not exercised; P3 matcher gaps |
| E6 | Journey | No | PASSED (local) | Period, symptom, summary, persistence; P3 future dates |
| E7 | Reminders | No | PARTIALLY VERIFIED | Add, validate, delete, persist PASSED; date bug fixed; no edit; OS notifications not tested |
| E8 | Backend / AI Infra / Data | Yes | PARTIALLY VERIFIED | Staging up, auth/CORS/schema PASSED; quotas, kill switch and Epic live BLOCKED; Epic not deployed on staging |
| E9 | Security / Privacy | Yes | PARTIALLY VERIFIED | Negative auth, XSS, secrets, deps PASSED; Delete-all P1 fixed locally; account isolation BLOCKED |
| E10 | UX / A11y / Reliability | No | PASSED (local) | 25 routes with 0 axe WCAG 2.x A/AA violations after fixes; mobile, offline, keyboard PASSED |
| E11 | Deployment / Release | Yes | **FAILED** | The deployed site (`1446eac`) does not contain the tested code (`5bec24c`) |
| E12 | Cross-EPIC journeys A–H | Yes | PARTIALLY VERIFIED | A, C, D, E, H pass; B fails on live; F partial; G blocked |
| — | Sisterhood (community) | No* | **NOT STARTED (product)** | Only the directory and map exist; all social features are unimplemented |
| — | JoyMap | No | PARTIALLY VERIFIED | Works; no edit, search or integration |

\*Not critical for a demo. It becomes critical if it's marketed as available.

**Weakest critical EPICs: E3 (live) and E11, both FAILED.** The overall release decision can't be better than NOT READY for the deployed site. For the local code, the weakest are E1 and E2 (BLOCKED / PARTIALLY VERIFIED).

## Per-EPIC detail

| EPIC | Objective | Stories / acceptance criteria (summary) | Routes | Components | APIs | Data stores | Dependencies | Tests run | Security | A11y | Perf | Defects | Evidence |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| E1 | A user can start, set location and (optionally) sign in | First run shows onboarding; skip works; location saved; sign-in for cloud features; sign-out | /app (first run), Muse privacy panel, /app/records | Onboarding, LocationDialog, googleSignIn | Google Identity | localStorage, sessionStorage token | Google test account (missing) | Browser onboarding, location, demo | Token in sessionStorage only | Dialog has aria-modal and a label | — | No app accounts (F58) | all.js, more.js |
| E2 | Helpful, grounded, safe conversation | Correct topic; sources; follow-ups; original text preserved; history; export | /app/copilot | CopilotPage, muse/engine/* | /v1/muse/* (cloud) | sessionStorage/localStorage | Google sign-in for cloud | 456 unit tests; browser muse.js and more.js | XSS PASS | Composer reachable by keyboard; live region | 115 ms local reply | F06 memory UI only; P3 misroutes | muse.js, more.js, muse-desktop.png |
| E3 | Never miss an emergency; no invented advice | Emergency, crisis, abuse, urgent routing with sources; negation and hypothetical handling | /app/copilot | safetyEngine | — | — | Clinical review (not done) | 55-case probe; 62 regression tests; live check | — | — | — | Live P0s; S1 P2 | safety-probe-55.txt, live.js |
| E4 | Menopause knowledge and tracking | Stage education with uncertainty; HRT risks; doctor summary | /app/copilot, /app/journey | knowledge/*, JourneyPage | — | localStorage | Clinician review | Browser + unit | — | 0 axe | — | P3 future dates | more.js |
| E5 | Food logging and nutrition | NL log, search, scan fallback, targets, trends | /app/food | FoodPage, FoodScanner | — | localStorage | Camera (headless lacks one) | Browser | — | 0 axe | CLS ≤ 0.06 | P3 matcher, region | feat.js, food2.js, food.png |
| E6 | Cycle and symptom journey | Log, calendar, summary, persistence | /app/journey | JourneyPage | — | localStorage | — | Browser | — | 0 axe | — | P3 | more.js |
| E7 | Medication and check-up planner | Add, validate, edit, delete, notify | /app/reminders | RemindersPage, useReminders | Notifications API | localStorage | Notification permission | Browser (Toronto TZ) | — | 0 axe | — | P2 no edit; date bug fixed | feat.js, reminders.png |
| E8 | Hosted inference and API | Private model; auth; quotas; kill switch; no content stored | staging API | FastAPI app, Cloud Run, Firestore | all backend | Firestore | Sign-in for positive paths | curl checks; pytest 131/9 skipped; infra 32; terraform 8 | PASS (negative) | — | — | Epic 404 on staging; /healthz 404 | API_AND_DATA_AUDIT.md |
| E9 | Protect users' data | Auth, CORS, secrets, deps, delete/export, isolation | all | storage.ts, Settings | — | browser storage | Test accounts | See SECURITY_AND_PRIVACY_AUDIT | P1 fixed | — | — | Delete-all (fixed); Epic handle P3 | — |
| E10 | Usable by everyone, everywhere | WCAG 2.2 AA, mobile, offline, perf | all 25 | AppShell, site | — | — | — | axe on 25 routes; iPhone 13; offline; LCP/CLS | — | 0 violations after fix | LCP 64–1224 ms (local); CLS ≤ 0.072 (one 0.466 on /app/free-care, not reproduced) | 2 label-in-name issues fixed | axe-and-perf.jsonl |
| E11 | Ship the tested code safely | Deployed SHA = tested SHA; CI green; approval gates | Pages, Cloud Run | workflows | — | — | **Your approval to push** | Live bundle hash compared; live safety check | — | — | — | Live ≠ tested | live.js |
| E12 | End-to-end journeys | A–H and journeys 1–10 | many | — | — | — | Test accounts | See CROSS_FEATURE_JOURNEYS.md | — | — | — | — | — |
