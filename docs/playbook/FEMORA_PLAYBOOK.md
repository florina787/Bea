---
title: "FEMORA Architecture & Delivery Playbook"
subtitle: "What was built, how it runs on Google Cloud, what it costs, Epic, challenges, and the road to iPhone, Apple Watch and wearables"
date: "11 December 2026"
---

# 1. Summary

FEMORA is a women's-health companion for perimenopause, menopause and the years around them. Its assistant, **Muse**, answers questions, tracks symptoms and cycles, logs food, manages medication and check-up reminders, and routes emergencies to real help.

Where it stands on 11 December 2026:

| Item | Status |
|---|---|
| Public website and app | Live at **https://florina787.github.io/Bea/** (GitHub Pages, free) |
| Muse on the device | Works for everyone, offline, with no AI model: a reviewed knowledge engine plus safety rules |
| Muse in the cloud | **Qwen3-VL 2B** runs privately on **Google Cloud Run** in Montréal. Anyone with a Google account can use it after signing in (10 replies per person per day) |
| Backend API | `femora-api-staging` on Cloud Run: sign-in checks, usage limits, the model relay, a budget kill switch |
| Epic (MyChart) records | Sandbox connector built and tested against a mock Epic. Not yet switched on in Google Cloud; the app shows a labelled synthetic sample |
| Spending target | **$0 out of pocket**. Free tiers, a $10/month hard ceiling in the app and an automatic kill switch |
| Quality | 627 automated tests passing; full browser QA on 11 Dec 2026; live emergency-safety checks passing after the 11 Dec deploy |
| Code | Repository `florina787/Bea`, branch `feature/femora-remote-inference`, pull request #10 (not merged) |

# 2. Architecture (the main focus)

## 2.1 Architecture at a glance

FEMORA has four layers. Each one works without the layers below it: if the cloud is off, the app and Muse still work on the device.

| Layer | Runs on | Responsibility | Stores personal data? |
|---|---|---|---|
| **1. Client** | The user's browser (phone or desktop), GitHub Pages hosting | User interface, all trackers, Muse's safety rules and knowledge engine, the user's records | Yes, **only in that browser** (local storage / session storage) |
| **2. Edge API** | Google Cloud Run `femora-api-staging` (Montréal) | Google sign-in checks, usage limits, the compute meter, the model relay, the number check, the Epic connector | No conversation content. Only hashed daily counters |
| **3. Inference** | Google Cloud Run `femora-llm-staging` (private) | Qwen3-VL 2B on Ollama (CPU): rewrites Muse's reviewed answer | Nothing |
| **4. Control and operations** | Firestore, Pub/Sub, Billing Budgets, `femora-killswitch`, IAM, Workload Identity Federation, Artifact Registry, Cloud Logging, GitHub Actions | Limits, budget enforcement, keyless deployment, images, metadata-only logs | Counters (deleted after 3 days) and the monthly meter (62 days) |

## 2.2 System context

```
                         +-------------------------------+
                         |     User (phone / laptop)     |
                         +---------------+---------------+
                                         |
                    HTTPS (static files) |  Google sign-in (Google Identity Services)
                                         v
+-------------------------+    +---------+--------------------------------------------+
| GitHub (florina787/Bea) |    |  BROWSER APP (React + Vite + TypeScript)             |
|  - source code          |--->|  - Trackers: Journey, Food, Planner, Body, Joy Map,  |
|  - GitHub Actions CI/CD |    |    Guardian, MedScan, Discover, Sisterhood map       |
|  - GitHub Pages hosting |    |  - Muse engine: spelling -> SAFETY RULES -> retrieval|
+-----------+-------------+    |    -> reviewed draft -> (optional) model rewrite     |
            |                  |  - Records: browser local storage only               |
            | keyless deploy   +---------+--------------------------------------------+
            | (Workload                  | HTTPS + Google ID token (only if the user
            |  Identity                  | signed in AND opted in)
            |  Federation)               v
            |        +-------------------+--------------------- Google Cloud, femora-516922, Montréal --+
            +------->|  Cloud Run: femora-api-staging (FastAPI)                                         |
                     |   kill switch -> verify Google token -> limits (Firestore) -> relay -> number    |
                     |   check -> stream reply (Server-Sent Events)                                     |
                     |        |  Google-signed service-to-service token                                 |
                     |        v                                                                         |
                     |  Cloud Run: femora-llm-staging (PRIVATE)  Ollama + Qwen3-VL 2B, 8 vCPU/16 GiB     |
                     |                                                                                  |
                     |  Firestore: daily counters + monthly meter   Artifact Registry: images           |
                     |  Billing Budget -> Pub/Sub -> Cloud Run: femora-killswitch (removes model access) |
                     |  Cloud Logging: metadata only   Cloud Storage: Terraform state                   |
                     +----------------------------------------------------------------------------------+
                                         |
                                         | (Epic connector, built, not yet switched on)
                                         v
                     Epic sandbox (fhir.epic.com): SMART on FHIR OAuth + FHIR R4 APIs
```

## 2.3 Life of a Muse message (cloud reply)

| # | Where | What happens | If it fails |
|---|---|---|---|
| 1 | Browser | The user types. The **original text stays on screen**; a corrected copy is used internally | — |
| 2 | Browser | **Safety rules** run first. An emergency, crisis or abuse message is answered immediately with real-help steps and sources, and is **never sent to a model** | — |
| 3 | Browser | Retrieval from reviewed knowledge and MedlinePlus builds a **reviewed draft** with sources | — |
| 4 | Browser | If signed in **and** opted in, the draft plus recent turns are sent over HTTPS with the Google ID token (no cookies, no referrer) | Not signed in or not opted in: the draft is shown as is |
| 5 | API | **Kill switch** checked (`FEMORA_HOSTED_INFERENCE=on`) | Off → refused; the browser shows the draft |
| 6 | API | **Google token verified**: signature, issuer, audience, expiry, verified e-mail | 401 → the draft is shown |
| 7 | API | **Limits** reserved atomically in Firestore: 10 per person per day, 200 in total, the monthly meter | Limit reached → the draft is shown |
| 8 | API → model | Calls the private model service with a Google-signed service token; streams tokens back | Model down or access removed → the draft is shown |
| 9 | API | **Number check**: a sentence containing a number not found in the evidence is held back | The sentence is dropped |
| 10 | Browser | The reply streams in, labelled with its sources and "made by"; nothing is stored on the server | — |

The result: the **worst case is the reviewed on-device answer**, never a raw, unchecked model output.

## 2.4 Data architecture and privacy boundaries

| Data | Location | Who can read it | Lifetime |
|---|---|---|---|
| Health records (journey, symptoms, food, meds, body, Joy Map, Guardian contacts) | Browser `localStorage` (prefix `femora:v1:`) | Only that browser profile | Until the user deletes it (Settings → Delete all my data) |
| Muse conversations | Browser `sessionStorage` (default) or `localStorage` (if history is on) | Only that browser | Tab lifetime, or until deleted |
| Google sign-in token | Browser `sessionStorage` | Sent only to the FEMORA API | ≤ 1 hour |
| Usage counters | Firestore (Montréal), keyed by a SHA-256 hash of the Google ID | API service account only | 3 days (TTL) |
| Monthly compute meter | Firestore | API service account | 62 days (TTL) |
| Conversation text on the server | **Never stored**; only passed through to the model in memory | — | Request duration |
| Logs | Cloud Logging: request ID, status, timings, token counts, hashed user | Project owners | 30 days (default bucket) |
| Epic tokens *(when switched on)* | Firestore, **encrypted with Cloud KMS** | API service account | Session TTL; deleted on Disconnect |

## 2.5 Security architecture

| Control | Implementation |
|---|---|
| Identity | Google Identity Services. The API verifies RS256 signatures against Google's certificates; key rotation is handled; it fails closed |
| Least privilege | Separate service accounts per service. The API is the only caller of the model. The kill switch has a custom role with exactly 2 permissions |
| No keys | GitHub → Google Cloud through Workload Identity Federation (OIDC); no JSON keys exist |
| Network | The model and kill-switch services are not public (no `allUsers`); the deploy job checks they answer 403 without a token |
| Browser | Strict Content Security Policy (only the FEMORA API and Google sign-in); no `dangerouslySetInnerHTML`; external links `noreferrer` |
| API | CORS allow-list (the GitHub Pages origin only); strict request schema; 16 KB body limit; 384-token output cap; rate limits |
| Supply chain | Pinned SHA-256 for every model file and the Ollama archive; dependency audits (`npm audit`, `pip-audit`) clean; CI scans the build for secrets |
| Infrastructure as code | Terraform with policy tests (no public model, every grant scoped); the owner approves every plan |
| Cost safety | Daily limits → monthly meter → budget alerts → automatic kill switch → one-instance ceiling → manual switch |

## 2.6 Delivery architecture (CI/CD)

| Workflow | Trigger | What it does |
|---|---|---|
| `femora-web-ci.yml` | Every push / pull request | Type check, 456 web tests, build, secret scan |
| `femora-gcp.yml` "FEMORA API (GCP Cloud Run)" | Owner-approved run | Tests, Terraform tests, builds and deploys the API with a smoke test before traffic moves |
| `femora-inference.yml` "FEMORA inference (GCP)" | Manual, owner-approved | Builds and verifies the model image, deploys the model and kill switch, checks they're private, benchmarks |
| `femora-pages.yml` "FEMORA deploy to GitHub Pages" | Manual, owner-approved | Builds the website with the public backend URL and client ID, verifies the CSP, publishes |

Every production-affecting step needs the owner's approval in the `gcp-staging` GitHub environment.

## 2.7 Architecture decisions and why

| Decision | Alternatives considered | Why this one |
|---|---|---|
| **Local-first** (records in the browser) | Server database (Cloud SQL) | $0 (Cloud SQL has no free tier), maximum privacy, works offline. Trade-off: no sync between devices yet |
| **Deterministic engine + safety rules before any model** | Let the LLM answer everything | Predictable, sourced, safe answers; the model can only rephrase |
| **Qwen3-VL 2B on Cloud Run CPU** | Paid AI APIs; GPU instances; a bigger Qwen | Open licence, no per-token fees, no GPU quota, measured fast enough (2.9 s replies) |
| **Scale to zero, max 1 instance** | Always-on servers | No idle cost; hard ceiling on spend |
| **Firestore for counters only** | No persistence; Cloud SQL | Free tier, survives restarts, TTL cleanup |
| **Montréal region** | us-central1 (cheaper Tier 1) | Keeps data in Canada (PIPEDA, Québec Law 25) |
| **Terraform + keyless CI** | Console clicks; service-account keys | Reviewable, repeatable, no leaked keys |

## 2.8 Target architecture (next): accounts, iPhone, Apple Watch, wearables

```
 iPhone app (Capacitor or SwiftUI) <--> Apple Watch app (watchOS)
   |  HealthKit (cycle, sleep, HR, HRV, wrist temperature, steps, BP)
   |  On-device Muse engine (+ optional small Qwen via MLX / Core ML)
   |
   +--> Sign in (Google / Sign in with Apple) --> Firebase Auth / Identity Platform
   +--> Encrypted per-user sync ---------------> Firestore (security rules: owner-only)
   +--> Push (reminders, Guardian check-ins) <-- Firebase Cloud Messaging / APNs
   +--> Cloud replies --------------------------> femora-api (Cloud Run) --> femora-llm (Qwen)
   +--> Health records -------------------------> Epic connector (SMART on FHIR, KMS-encrypted tokens)

 Android app + Wear OS --> Health Connect ----> same backend
 Oura / Fitbit / Garmin / Whoop / Withings --> OAuth --> Cloud Run "ingest" service --> Firestore
```

# 3. What has been built, step by step

## Step 1: The web app, local-first

- React, Vite and TypeScript, published by GitHub Pages through a manual, owner-approved workflow (`femora-pages.yml`).
- Every user's records stay in **their own browser** (local storage): journey, symptoms, food, reminders, Joy Map, Guardian contacts. Nothing goes to a server unless the user turns on a cloud feature.
- Modules:

| Module | What it does |
|---|---|
| Talk to Muse | Conversation, history, export |
| Menopause Journey | Cycle calendar, symptoms, doctor-ready summary |
| MedScan | Lab results checked against the report's own range; symptom checker |
| Food & nutrition | Meals from many cuisines, natural-language logging |
| Body, movement & mind | Health dashboard with 14 measures |
| Health planner | Medications, supplements, check-ups |
| Guardian | Emergency call, SOS drafts, check-ins |
| Global Sisterhood | Map of 15 verified organisations |
| Others | Discover, Connections, Joy Map, Help centre, Settings with data export and deletion |

- Responsive on phones. Works offline. 0 automated WCAG 2.x A/AA accessibility violations across 25 pages.

## Step 2: Muse's engine, safe by design

Every message goes through the same steps in the browser:

1. **Spelling tolerance**: typos are corrected internally; the user's own words stay on screen unchanged.
2. **Safety rules first**: emergencies (stroke, heart attack, breathing, anaphylaxis, seizure, heavy bleeding), suicide and self-harm, abuse, overdose and pregnancy warning signs go straight to real-help instructions, with NHS and helpline sources. They never reach a model.
3. **Retrieval** from FEMORA's reviewed menopause knowledge and a MedlinePlus library of more than 1,000 health topics.
4. **A reviewed draft answer**, with its sources.
5. **Optional model rewrite** (cloud Qwen, a local llama.cpp server, or on-device Qwen3). The model only rephrases the reviewed draft. Any sentence with a number not found in the evidence is held back.

## Step 3: The Google Cloud foundation

- One Google Cloud project, **`femora-516922`**, region **`northamerica-northeast1` (Montréal)**. Data and processing stay in Canada.
- Everything is written as **Terraform** code (`femora/infra/gcp`). The owner applies it in Cloud Shell after reviewing the plan; nothing is changed by hand.
- **Keyless deployment.** GitHub Actions signs in to Google Cloud with **Workload Identity Federation**, so no service-account keys exist anywhere.
- The FastAPI backend (`femora/backend`) was deployed to **Cloud Run** as `femora-api-staging`. It scales to zero, runs at most one instance and costs nothing while idle.

## Step 4: How the LLM was brought up on Google Cloud

| Decision | Choice and reason |
|---|---|
| Model | **Qwen3-VL 2B Instruct** (`qwen3-vl:2b-instruct`), Apache-2.0 licence: free to use commercially, small enough for CPU |
| Runtime | **Ollama 0.40.21** (CPU build) |
| Hardware | **Cloud Run CPU**: 8 vCPU and 16 GiB memory. No GPU, so no GPU cost or quota request |
| Image | Custom slim image: Debian + Ollama CPU runtime + the model baked in (about 2 GB, instead of the 3.47 GB official image with GPU libraries). Every file is checked against pinned SHA-256 digests at build time |
| Scaling | Minimum 0 instances (no idle cost), maximum 1, 4 requests at a time, 300-second timeout |
| Privacy | The model service is **private**: no public access. Only the FEMORA API's own service account may call it, using Google-signed service-to-service tokens |

**How it was deployed** (GitHub Actions workflow "FEMORA inference (GCP)", each run approved by the owner):

1. Build the image on GitHub's free runner and verify the checksums.
2. Push it to **Artifact Registry** (`femora-llm` repository; only the 2 newest images are kept).
3. Deploy `femora-llm-staging` and `femora-killswitch` to Cloud Run.
4. Check that neither service is public: both must answer 403 without a token.
5. Run a benchmark with synthetic prompts only.

**Measured on Cloud Run (benchmark, 9 December 2026):**

| Measure | Result |
|---|---|
| First reply after scaling up | First word in 1.1 s, full reply in 4.0 s |
| Warm reply | First word in **0.05 s**, full reply (about 90 words) in **2.9 s** |
| Speed | About **31 tokens per second** |
| 2 people at once | Both answered within 5.6 s |
| 4 people at once | All answered within 11.6 s |
| Cancelling a reply | Works (stopped after 2.0 s) |
| Model memory | 3.5 GB, CPU only |

The workflow's own gate (first word ≤ 8 s, typical reply ≤ 30 s) passed, so no GPU is needed at this scale.

## Step 5: Sign-in, limits and the kill switch

- **Google sign-in** (Google Identity Services). The API checks every token's signature, issuer, audience, expiry and that Google has verified the e-mail. Anonymous requests are refused (401). This was checked live.
- **Usage limits**, kept in **Firestore** so they survive restarts:
  - 10 cloud replies per person per day;
  - 200 per day for everyone together;
  - 6 per person per minute, one at a time;
  - 60 requests per minute per IP address;
  - a **monthly compute meter capped at $10**.
- **Kill switch.** A Cloud Billing **budget** sends alerts through **Pub/Sub** to a private `femora-killswitch` service. That service removes the API's permission to call the model, so replies fall back to the device. A manual switch (`FEMORA_HOSTED_INFERENCE=off`) works in seconds.
- **No conversation is stored.** Logs hold only metadata: timings, token counts and a hashed user ID. Never message text, tokens or e-mails.

## Step 6: Connecting the public website to the cloud

- Two **public** repository variables (not secrets) tell the website where the API is: `FEMORA_PUBLIC_BACKEND_URL` and `FEMORA_GOOGLE_CLIENT_ID`. The build checks them and refuses anything that looks like a secret.
- The site's Content Security Policy allows only the FEMORA API and Google sign-in.
- **How a user turns it on:**
  1. Settings → Muse model.
  2. Tick "Check the staging server's status".
  3. Sign in with Google.
  4. Tick "Send my Muse conversation to FEMORA's private cloud model".

## Step 7: Quality assurance and the 11 December release

- Complete QA of all 64 features discovered in the code. Reports are in `docs/qa/` in the repository.
- Problems found and fixed:
  - 10 serious safety misses (for example, a stroke message answered with depression information);
  - "Delete all my data" leaving the current conversation behind;
  - a reminder date shown one day early in Toronto;
  - two accessibility labels.
- Deployed on 11 December 2026. The live site was re-checked afterwards: all 7 emergency and abuse checks pass.

# 4. Google Cloud services in use

| Service | What FEMORA uses it for | Cost at FEMORA's scale |
|---|---|---|
| **Cloud Run** | 3 services: `femora-api-staging` (API), `femora-llm-staging` (Qwen), `femora-killswitch` | Free tier first; then billed per second only while answering |
| **Artifact Registry** | Container images (`femora`, `femora-llm`), with clean-up policies | 0.5 GB free, then about $0.10 per GB-month (≈ $0.37/month for the model image) |
| **Firestore** | Daily usage counters and the monthly compute meter (no conversations); deleted automatically after 3 or 62 days | Free quota: 50k reads, 20k writes per day |
| **Pub/Sub** | Carries budget alerts to the kill switch | Free at this volume |
| **Cloud Billing Budgets** | $10/month budget (in the account's currency) with 50/90/100% alerts | Free |
| **IAM and service accounts** | Least-privilege accounts; a custom 2-permission kill-switch role | Free |
| **Workload Identity Federation** | Keyless GitHub → Google Cloud deployment | Free |
| **Cloud Storage** | Versioned Terraform state bucket, public access blocked | Within the free tier |
| **Cloud Logging and Monitoring** | Metadata-only logs and built-in metrics | 50 GiB/month free |
| **Google Auth Platform** | OAuth client for "Sign in with Google" | Free |
| **Cloud KMS** *(Epic, not yet applied)* | Encrypts Epic tokens | About $0.06/month |

# 5. Money: how it runs at $0

## Why it costs nothing today

| Part | Why it's free |
|---|---|
| Website hosting | GitHub Pages: free for public repositories |
| Builds and deployments | GitHub Actions: free for public repositories. Images are built there, not on paid Cloud Build |
| The model | Qwen3-VL 2B is open source (Apache-2.0). No per-token API fees, unlike paid AI APIs |
| Cloud Run | The monthly free tier per billing account covers 180,000 vCPU-seconds, 360,000 GiB-seconds and 2 million requests. FEMORA scales to zero, so idle time costs nothing |
| Firestore, Pub/Sub, Logging, IAM, Workload Identity Federation, Budgets | Inside their free quotas, or free services |
| On-device Muse | Runs in the user's browser: zero cloud cost |

**Free credits.** New Google Cloud accounts usually get a promotional Welcome credit (historically USD 300 for 90 days). While a credit is active, charges above the free tier are taken from the credit, not your card. This playbook cannot see your billing account. Check **Billing → Credits** and **Billing → Reports** in the Google Cloud console to see which credits apply and what has been used. The design does not depend on credits: it is built to stay near $0 on free tiers alone.

## Expected monthly cost (prices checked on Google's pricing pages, 8 Dec 2026)

| Use per month | Cloud replies | Estimated bill |
|---|---|---|
| Light: a handful of people trying it | about 300 | **≈ $0.40** (mainly image storage) |
| Moderate: about 30 regular users | about 3,300 | **≈ $3–5** |
| Heavy: the 200-a-day limit reached every day | about 6,000 | **≈ $5.20, then cloud replies pause until next month** |

With credits active, these amounts come out of the credit.

## The spending guard-rails (layered)

1. **Per-person and global daily limits** (10 per person, 200 in total).
2. **Monthly compute meter**: the app itself stops cloud replies at $10 of compute (before free-tier discounts).
3. **Budget alerts by e-mail** at 50%, 90% and 100%.
4. **Automatic kill switch**: budget → Pub/Sub → the model's access is removed.
5. **Infrastructure ceiling**: at most 1 instance of each service.
6. **Manual off switch** in seconds.

A Google Cloud budget is **not** a hard cap: billing data can lag by hours. That's why the app's own meter and daily limits exist.

# 6. Epic (MyChart) integration

## What has been done

1. **Epic API catalogue.** All **719** of Epic's published APIs were catalogued (from fhir.epic.com, 8 Dec 2026) and mapped to FEMORA's women's-health needs. Only facts and links are public, respecting Epic's terms. Files are in `femora/docs/epic/`. Pull request #9.
2. **Sandbox connector** (pull request #8, merged into this branch):
   - The patient signs in at Epic and approves access with **SMART on FHIR, OAuth 2.0 with PKCE**, as a public client with no secret.
   - It reads **FHIR R4** data: patient, conditions, medications, lab results, vital signs, allergies, immunisations and more (14 APIs selected).
   - Records are turned into a readable health profile with a timeline and the source of every item. The profile is kept only in page memory, never stored.
   - "Disconnect" deletes everything FEMORA holds for that person.
3. **Security hardening:**
   - Epic returns the sign-in code in a web address, so a static page on the website receives it. It strips the code from the address bar and history and passes it to the API in a request body. The code therefore never appears in server addresses or logs.
   - Epic tokens are **encrypted with Cloud KMS** and stored in **Firestore**.
   - Each connection is tied to the person's Google account, so one person can never reach another's records (tested).
   - A persistent **Epic kill switch** is **off by default**.
4. **Verified** end to end against a mock Epic, the Firestore emulator, two API instances and a real browser (36/36 checks).
5. **Today in the app:** My Health Records shows a clearly labelled **synthetic sample**. Real MyChart (production) is disabled by design.

## What's left to switch Epic on (sandbox)

1. Register FEMORA at **fhir.epic.com → Build Apps**:
   - Audience: Patients.
   - Public client (not confidential).
   - Redirect URI: `https://florina787.github.io/Bea/epic-callback.html`.
   - Select the 14 R4 APIs.
   - Mark "Ready for Sandbox".

   This gives you a non-production client ID, which is a public identifier.
2. Set `epic_storage_enabled = true`, `epic_mode = "sandbox"` and the client ID in `terraform.tfvars`, review the plan, then apply. This adds about 10 resources: Firestore TTL fields, a KMS key ring and key, and 2 IAM grants.
3. Redeploy the API. Today staging answers 404 for `/v1/epic/*`, because these steps haven't been done.
4. Test with Epic's published synthetic test patients only.

**Cost:** about **$0.07/month**, rising to about $0.25 after a year of key rotation (Firestore within its free tier). Note: Cloud KMS keys can't be deleted once created; they only stop costing money when their versions are destroyed.

**Real patients (production MyChart)** would need separate work: Epic's production review, health systems agreeing to connect, a published privacy policy, terms of use, and legal review under PIPEDA and Québec's Law 25.

# 7. Challenges we faced, and how we solved them

| # | Challenge | What we did |
|---|---|---|
| 1 | **Running an LLM for $0 without a GPU.** GPUs cost money and need quota approval | Chose a small open model (Qwen3-VL 2B) on Cloud Run CPU with scale-to-zero. Measured about 31 tokens/s and 2.9 s replies, inside the speed gate |
| 2 | **The official Ollama image was 3.47 GB** because of GPU libraries, making cold starts slow and storage dearer | Built a slim CPU-only image (about 2 GB) with the model baked in and every file checksum-verified |
| 3 | **Budgets aren't hard caps.** Google's billing data lags by hours | Added an in-app compute meter, daily limits, an automatic Pub/Sub kill switch, a one-instance ceiling and a manual off switch |
| 4 | **The budget failed to apply in USD.** The billing account uses another currency (CAD) | Set the budget in the account's own currency (stricter: CAD 10 ≈ USD 7) |
| 5 | **Cloud Run deploy errors**: a revision-name clash, and Ollama rejecting Cloud Run's Host header | Fixed the Terraform revision naming; configured Ollama to accept Cloud Run's host |
| 6 | **Service-to-service tokens rejected.** Token audiences differed between the API, Pub/Sub and the kill switch | Aligned each service's expected audience with what Google actually signs; added tests with real RSA keys |
| 7 | **Public access without abuse.** Anyone can make a Google account | Verified-e-mail sign-in, per-person and global daily limits, per-IP rate limits, the monthly meter |
| 8 | **Privacy.** Health conversations are sensitive | No server storage of messages; metadata-only logs; hashed user IDs; Canadian region; explicit two-step opt-in |
| 9 | **Epic sends the sign-in code in a web address**, which would end up in server logs | Redesigned the callback through a static web page that hides the code and sends it in a request body |
| 10 | **Epic has no token revocation and no form-post sign-in**, and KMS keys can't be deleted | Documented in the code; disconnect deletes FEMORA's copy; costs and limits stated before switching on |
| 11 | **Safety misses found in QA.** Some emergencies were treated as general health questions, and typos broke detection | Rebuilt emergency detection (typo-tolerant, third-person, negation-aware); 62 regression tests; re-checked live after the deploy |
| 12 | **Spelling correction changed real words** (for example "painting" → "fainting") | Protected a list of about 4,000 common real words; corrected only true typos |
| 13 | **The live site lagged behind the tested code.** Pages deploys are manual by design | Deployed on 11 Dec after QA; re-checked the live site |
| 14 | **Signed-in flows can't be tested automatically** without test Google accounts | The owner tests by hand; synthetic test accounts are recommended |
| 15 | **Scope versus reality.** Community features (circles, lounge, Sister Match) and app accounts aren't built yet | Labelled honestly as "coming soon"; listed in the QA reports |

# 8. Next steps: iPhone, Apple Watch and wearables

## Phase A: foundations needed for any app (2–4 weeks)

1. **User accounts and sync.** Use **Firebase Authentication or Identity Platform** with Google and **Sign in with Apple**. Apple requires an equivalent private sign-in option when an iOS app offers Google sign-in. Store each user's records in **Firestore**, with security rules so each person can read only their own data.
2. **Encryption and consent.** Encrypt health data at rest. Keep a server-side consent record. Publish the privacy policy and terms of use, set an age rule (18+), and complete a privacy impact assessment (PIPEDA and Québec Law 25).
3. **Push notifications** with **Firebase Cloud Messaging and Apple Push Notification service**. This also fixes Guardian check-ins and reminders that today only work while the app is open.
4. **Clinical review** of Muse's safety and menopause wording by a qualified clinician.

## Phase B: iPhone app (4–8 weeks)

| Option | How | Pros | Cons |
|---|---|---|---|
| **B1. Wrap the web app** (recommended first) | **Capacitor**: the existing React app inside a native iOS shell, plus native plugins | Reuses about 90% of the code; fastest | Less native feel; HealthKit and notifications need plugins |
| **B2. Native SwiftUI** | Rewrite the screens in Swift | Best performance and feel; full Apple features | Longest; two code bases |

Either way:

- **Apple HealthKit** (with the user's permission): cycle tracking, sleep, heart rate, heart-rate variability, wrist temperature (Apple Watch Series 8 and later), steps, weight and blood pressure. These feed the Journey and Body dashboards.
- **Muse on the device:** keep the deterministic engine. Optionally run a small model on the iPhone (Qwen3 0.6B–1.7B through **MLX or Core ML**, or Apple's on-device foundation model framework where available) so answers work privately and offline. The cloud Qwen remains a fallback.
- **App Store:**
  - Apple Developer Program, **USD 99 per year**;
  - privacy "nutrition labels" and HealthKit usage descriptions;
  - no diagnosis claims, so it stays a wellness app and not a regulated medical device;
  - TestFlight for beta testers.

## Phase C: Apple Watch (3–6 weeks after the iPhone app)

- A **watchOS companion app**:
  - one-tap logging ("hot flush now", mood, sleep quality);
  - medication reminders with a haptic tap;
  - a complication showing today's plan;
  - a Guardian "I'm OK" check-in;
  - an SOS shortcut that opens the iPhone's emergency flow.
- Reads watch sensors through HealthKit: heart rate, HRV, wrist temperature trends and sleep stages.
- **Hot-flush detection research.** A heart-rate and skin-temperature spike could suggest a hot flush and ask "Was that a hot flush?" It is user-confirmed, never diagnostic.

## Phase D: Android, Wear OS and other wearables

- **Android app** (the same Capacitor app) with **Health Connect**. Google Play developer fee: USD 25, one time.
- **Wearable vendors**: Oura, Fitbit, Garmin, Whoop, Withings. Each has an OAuth API.
  - Data comes in through a small Cloud Run "ingest" service into Firestore, with the user's consent.
  - FEMORA's `/architecture/wearables` page already maps this design.
- **Cost:** still mostly free tiers at small scale. Wearable data storage is the first thing to budget once users grow.

## Phase E: production on Google Cloud

1. Create a separate **production** environment (today only staging exists) with its own project or settings, budgets and monitoring alerts.
2. Raise or relax limits as users grow. If replies slow down, consider GPU Cloud Run in a region that offers GPUs (needs a cost review).
3. Switch on Epic in the sandbox, then pursue production MyChart agreements.
4. Load-test safely, and run an independent security review and penetration test.

# 9. Where everything lives

| What | Where |
|---|---|
| Website and app | https://florina787.github.io/Bea/ |
| Staging API | https://femora-api-staging-191446371903.northamerica-northeast1.run.app (`/readyz`, `/v1/health`, `/v1/muse/status`) |
| Code | GitHub `florina787/Bea`, branch `feature/femora-remote-inference`, pull request #10 |
| Terraform (Google Cloud) | `femora/infra/gcp/` |
| Backend (FastAPI) | `femora/backend/` |
| Web app | `femora/web/` |
| Cloud LLM plan and costs | `femora/docs/PHASE_C_REMOTE_INFERENCE.md`, `femora/docs/phase-c/OPERATOR_RUNBOOK.md` |
| Epic | `femora/docs/epic/` |
| QA reports | `docs/qa/` (start with `RELEASE_READINESS.md`) |

## Emergency off switches

Stop cloud replies now:

```
gcloud run services update femora-api-staging --region=northamerica-northeast1 --update-env-vars=FEMORA_HOSTED_INFERENCE=off
```

Disconnect the website from the cloud: delete the two repository variables, then re-run "FEMORA deploy to GitHub Pages".

*Prepared 11 December 2026. Figures marked "measured" come from the Cloud Run benchmark (9 Dec 2026) or browser tests. Prices are Google's list prices as checked on 8 Dec 2026. Check your own billing console for actual charges and credits.*
