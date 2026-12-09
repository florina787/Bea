# FEMORA — Master Feature Inventory

Date: 2026-12-09 · Code tested: branch `feature/femora-remote-inference`, local commits up to `5bec24c` (not pushed) · Test target: local production build served at `http://localhost:4173`, plus read-only checks of the live site and the staging API.

The inventory was built from the code, not from the feature list in the brief. Sources inspected:

- `femora/web/src/App.tsx` (routes)
- `femora/web/src/modules/navigation.ts` (sidebar)
- every module under `femora/web/src/modules/*`, `src/pages`, `src/site/pages`, `src/muse/**`
- `src/lib/app-state.tsx` and `src/lib/storage.ts` (state and persistence)
- `src/modules/billing/entitlements.ts` (planned plan features)
- `femora/backend/app/**` (API)
- `femora/infra/gcp/*.tf` (deployment)
- a search for TODO, FIXME, "coming soon", "sample" and "fictional".

**Architecture facts that shape every result below**

1. **No app accounts.** The app has no sign-up, login or server-side user records. All personal data lives in the browser's `localStorage`, under the `femora:v1:` prefix. The demo uses a separate `femora:demo:` prefix. Muse chats are in `sessionStorage` unless "keep history" is on.
2. **Example profiles, not users.** Settings → "Example configuration" switches between two built-in example profiles (Bea, Nancy). Their data is separated by a `profileId` filter. That is not a security boundary.
3. **Google sign-in is used only for** hosted cloud Muse (Qwen on GCP) and the Epic records connection.
4. **The backend has no community, social or messaging endpoints.** Its routes:
   - health: `/readyz`, `/v1/health`
   - Muse: `/v1/muse/status`, `/v1/muse/respond`
   - ops: `/v1/ops/*`
   - kill switch
   - `/v1/population/menopause-timing`
   - Epic: `/v1/epic/*` (in code; **not present on staging**, which returns 404).

## Routes discovered (28)

**Public site**
- `/` · `/features` · `/demo` · `/club` · `/how-it-works` · `/gallery` · `/pricing` · `/trust` · `/privacy` · `/architecture` · `/architecture/wearables`

**App (`/app/...`)**
- `/app` (Home)
- `copilot` (Muse) · `food` · `joy` · `journey` · `body` · `guardian` · `sisterhood` · `help` · `free-care` (Discover) · `reminders` · `medscan` · `records` · `connections` · `settings`
- `care` (labelled *planned*)

**Fallback**
- `*` redirects to `/`. There is **no `/about` route**.

## Feature inventory (64 features)

Status key: see `FEATURE_COMPLETENESS_MATRIX.md`. "UNVERIFIED" means the feature renders but its workflow was not exercised in this round. It is reported separately rather than counted as working.

| ID | Area | Feature | Route / location | Status |
|---|---|---|---|---|
| F01 | Core | Muse conversation engine (on-device knowledge engine) | /app/copilot | FULLY FUNCTIONAL |
| F02 | Core | Muse safety and crisis routing | engine `safetyEngine.ts` | FULLY FUNCTIONAL |
| F03 | Core | Muse spelling tolerance (original text kept on screen) | engine `spelling.ts` | FULLY FUNCTIONAL |
| F04 | Core | Hosted cloud Muse (Qwen on GCP, Google sign-in) | /app/copilot → Privacy & history | BLOCKED |
| F05 | Core | Conversation history: list, search, archive, export, clear, delete all | /app/copilot | FULLY FUNCTIONAL |
| F06 | Personalisation | Consent-based memory | /app/settings → Memory | UI ONLY |
| F07 | Core | Voice input | /app/copilot | BLOCKED |
| F08 | Core | Menopause Journey: periods, symptoms, calendar, stage education, doctor-ready summary | /app/journey | FULLY FUNCTIONAL (core) |
| F09 | Core | MedScan lab-result interpreter (manual entry vs report range) | /app/medscan | FULLY FUNCTIONAL |
| F10 | Core | MedScan symptom checker | /app/medscan | FULLY FUNCTIONAL |
| F11 | Core | MedScan document upload / OCR | — | NOT IMPLEMENTED |
| F12 | Core | Food natural-language logging | /app/food | FULLY FUNCTIONAL |
| F13 | Core | Food global list and search | /app/food | FULLY FUNCTIONAL |
| F14 | Core | Food scan (photo for record + pick dish; no recognition) | /app/food | PARTIALLY FUNCTIONAL |
| F15 | Core | Nutrient targets and weekly trends | /app/food | UNVERIFIED |
| F16 | Core | Health dashboard (Body, movement & mind): log, trends, CSV | /app/body | FULLY FUNCTIONAL |
| F17 | Core | Guardian: emergency call, trusted contacts, SOS drafts | /app/guardian | FULLY FUNCTIONAL |
| F18 | Core | Guardian check-ins | /app/guardian | PARTIALLY FUNCTIONAL |
| F19 | Core | Guardian emergency card (print / download) | /app/guardian | UNVERIFIED |
| F20 | Core | Health planner: medications and supplements | /app/reminders | PARTIALLY FUNCTIONAL |
| F21 | Core | Health planner: check-ups and appointment questions | /app/reminders | FULLY FUNCTIONAL (after local fix) |
| F22 | Core | Notification centre and notification preferences | header bell, /app/settings | FULLY FUNCTIONAL (in-app) |
| F23 | Core | My Health Records: synthetic Epic sample | /app/records | FULLY FUNCTIONAL (synthetic demo) |
| F24 | Core | My Health Records: real Epic sandbox connection | /app/records | BLOCKED |
| F25 | Core | Healthcare (clinician discovery, appointments) | /app/care | NOT IMPLEMENTED (honestly labelled) |
| F26 | Sisterhood | Global Sisterhood directory and map (15 verified organisations) | /app/sisterhood | FULLY FUNCTIONAL |
| F27 | Sisterhood | Women's Circles | /club (preview cards) | NOT IMPLEMENTED |
| F28 | Sisterhood | Anonymous Lounge | /club (2 labelled sample posts) | MOCK DATA |
| F29 | Sisterhood | Sister Match | /club (labelled fictional) | MOCK DATA |
| F30 | Sisterhood | Club Events | /club (formats only) | PLACEHOLDER |
| F31 | Sisterhood | Member Constellation | /club (fictional profiles) | MOCK DATA |
| F32 | Sisterhood | Muse Club Concierge | — (no code) | NOT IMPLEMENTED |
| F33 | Sisterhood | Expert Sessions | — (no code) | NOT IMPLEMENTED |
| F34 | Sisterhood | Posts, join/leave, member profiles, report/block, moderation, community notifications | — | NOT IMPLEMENTED |
| F35 | JoyMap | My Joy Map | /app/joy | PARTIALLY FUNCTIONAL |
| F36 | Personalisation | Discover (curated opportunities, filters, save your own event) | /app/free-care | FULLY FUNCTIONAL |
| F37 | Personalisation | Connections (people, share drafts via WhatsApp/email/text) | /app/connections | FULLY FUNCTIONAL |
| F38 | Personalisation | Proactive suggestions on Home | /app | UNVERIFIED |
| F39 | Personalisation | Theme switching (light/dark + presets) | header, /app/settings | FULLY FUNCTIONAL |
| F40 | Personalisation | Profile settings and example-profile switch | /app/settings | FULLY FUNCTIONAL |
| F41 | Personalisation | Export my data (JSON) | /app/settings | FULLY FUNCTIONAL |
| F42 | Personalisation | Delete all my data | /app/settings | FULLY FUNCTIONAL (after local fix; BROKEN on live site) |
| F43 | Personalisation | Connect your own llama.cpp model | /app/settings | BLOCKED (error path verified) |
| F44 | Experience | Help centre (search, guided tours, animations) | /app/help | FULLY FUNCTIONAL |
| F45 | Experience | Onboarding and location question | first run | FULLY FUNCTIONAL |
| F46 | Experience | Demo mode (synthetic profile, separate namespace) | /demo | FULLY FUNCTIONAL |
| F47 | Experience | Offline operation (on-device Muse) | all | FULLY FUNCTIONAL |
| F48 | Site | Homepage | / | FULLY FUNCTIONAL |
| F49 | Site | Features | /features | FULLY FUNCTIONAL |
| F50 | Site | How it works | /how-it-works | FULLY FUNCTIONAL |
| F51 | Site | Gallery (filters, clips, GIF links) | /gallery | PARTIALLY FUNCTIONAL |
| F52 | Site | Pricing and trials | /pricing | PLACEHOLDER (no payments, honestly stated) |
| F53 | Site | Science & Trust (FAQ) | /trust | FULLY FUNCTIONAL |
| F54 | Site | Privacy page | /privacy | FULLY FUNCTIONAL |
| F55 | Site | Club page (marketing) | /club | FULLY FUNCTIONAL (as honest marketing) |
| F56 | Site | Architecture and wearables showcases | /architecture, /architecture/wearables | UNVERIFIED |
| F57 | Site | About page | — | NOT IMPLEMENTED |
| F58 | Identity | App accounts, login and logout | — | NOT IMPLEMENTED (Google sign-in only for cloud features) |
| F59 | Identity | Cross-device sync (listed as a plan feature) | — | NOT IMPLEMENTED |
| F60 | Experience | Responsive mobile layout | all | FULLY FUNCTIONAL |
| F61 | Backend | Staging API: auth enforcement, CORS, validation, security headers | staging API | FULLY FUNCTIONAL (negative paths) |
| F62 | Backend | Quotas (10 per person per day, 200 per day, monthly cap) | staging API | BLOCKED (live) |
| F63 | Backend | Kill switch and budget meter | staging API | BLOCKED (live) |
| F64 | Backend | Population menopause-timing API | `/v1/population/menopause-timing` | PARTIALLY FUNCTIONAL (works; nothing in the frontend uses it) |

## Placeholder and "coming soon" references found

- `site/pages/ClubPage.tsx`: circles show "Opens with moderated accounts". Lounge and Sister Match are marked as samples. Constellation is marked "Fictional preview profiles · not real members". Events say "No events are scheduled yet".
- `modules/sisterhood/SisterhoodPage.tsx`: "Member circles … will open with secure accounts, moderation, reporting and blocking."
- `pages/Planned.tsx` (`/app/care`): "This part of FEMORA Muse is being built (phase 7). Nothing here is mocked up."
- `site/pages/HomePage.tsx`: "Free trial coming soon".
- `modules/billing/entitlements.ts`: `circles`, `lounge`, `sister-match` and `sync` are plan features with no implementation.
- `lib/app-state.tsx`: `addMemory` is defined but **never called**, so the Memory card can never contain anything (F06).
- Dead link: `/gallery` → "Animated GIF version" for the *Reminders & notifications* clip points to `media/gif/muse-planner.gif`, which does not exist.
