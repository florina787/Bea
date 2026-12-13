# Cross-Feature User Journeys

Only synthetic data was used. "Browser" means executed in Playwright against the local build; script names are in `docs/qa/scripts/`.

| # | Journey | Steps executed | Result | Evidence |
|---|---|---|---|---|
| 1 | New user → onboarding → Muse → Journey → Health dashboard | Fresh browser: onboarding shown, Skip, location (Toronto) → Home greeting → Muse question answered → Journey period saved → Body BP saved | PASS | all.js, more.js |
| 2 | JoyMap → save → refresh → retrieve | Add 3 entries → reload → entries present → delete one | PASS (no edit) | all.js |
| 3 | Sisterhood → discover circle → join → interact → leave | Discover organisations: PASS. Circle, join, interact and leave **do not exist** | NOT POSSIBLE (not implemented) | SISTERHOOD_TEST_REPORT.md |
| 4 | Sister Match → matching → privacy | Only a fictional preview card exists | NOT POSSIBLE (mock) | club.png |
| 5 | Club Events → discover → register | "No events are scheduled yet." Saving a self-entered event in Discover works | NOT POSSIBLE (placeholder); Discover save PASS | more.js / fix.js |
| 6 | MedScan → sample document → process → result | No document upload. Manual entry of a synthetic Ferritin result → LOW flag and clinician questions | PARTIAL (manual path PASS) | fix2.js, medscan.png |
| 7 | Food → nutrition → Muse follow-up | Logged an idli breakfast; then asked Muse "How much protein should I eat?" → sourced protein answer | PASS. Muse doesn't reference the logged meal unless asked about records | feat.js, more.js |
| 8 | Guardian → configure safety → verify behaviour | Contact added; SOS drafts generated (3 links); check-in added; persistence verified. Automatic missed-check-in alerting does not exist | PARTIAL | all.js |
| 9 | Reminders → notifications → edit → delete | Add a medication → bell centre opens → **edit not available** → delete PASS | PARTIAL (no edit) | feat.js, more.js |
| 10 | User A creates private data → sign out → User B → isolation | There are no accounts to sign out of. The nearest equivalents were tested: (a) example profile Bea → Nancy hides Bea's Joy entries (UI filter in one localStorage); (b) a separate browser context has no data from another (per-browser storage); (c) the staging API rejects unauthenticated users. **Real account isolation (Google user A vs B, Firestore rules) is BLOCKED**: no test Google accounts, and credentials must never be requested | BLOCKED (true multi-user); proxies PASS | fix.js |

## Earlier EPIC journeys (A–H)

| Journey | Status |
|---|---|
| A: new user → Muse | PASS (journey 1) |
| B: emergency | PASS locally (stroke typo, breathing, friend overdose); **FAIL on the live site** (see SAFETY_REVIEW §1) |
| C: menopause knowledge | PASS (perimenopause → tell me more → HRT risks) |
| D: food | PASS (journey 7) |
| E: journey | PASS (journey 1) |
| F: reminders | PARTIAL (journey 9) |
| G: auth and privacy, User A/B | BLOCKED (journey 10) |
| H: failure and recovery | PASS for offline Muse, unreachable own-model URL, corrupt stored history (unit test `muse-engine.test.ts`) and the Delete-all fix. Not tested: backend 5xx during cloud Muse (needs sign-in) |
