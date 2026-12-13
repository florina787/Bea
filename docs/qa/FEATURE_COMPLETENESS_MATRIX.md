# Feature Completeness Matrix

Statuses:
- **FULLY FUNCTIONAL**: the end-to-end workflow was verified in a real browser, or against staging for backend features.
- **PARTIALLY FUNCTIONAL**: some workflows work; others fail or are missing.
- **UI ONLY**: the controls exist but there is no behaviour behind them.
- **MOCK DATA**: hard-coded sample content.
- **PLACEHOLDER**: an unfinished stub.
- **BROKEN**: implemented but not working.
- **NOT IMPLEMENTED**: no working implementation found.
- **BLOCKED**: can't be tested because of a documented dependency.
- **UNVERIFIED**: renders, but the workflow was not exercised in this round.

"Page loads" never counted as functional.

## Counts (64 features)

| Status | Count | Features |
|---|---|---|
| FULLY FUNCTIONAL | 33 | F01 F02 F03 F05 F08 F09 F10 F12 F13 F16 F17 F21 F22 F23 F26 F36 F37 F39 F40 F41 F42 F44 F45 F46 F47 F48 F49 F50 F53 F54 F55 F60 F61 |
| PARTIALLY FUNCTIONAL | 6 | F14 Food scan, F18 Guardian check-ins, F20 Medications, F35 JoyMap, F51 Gallery, F64 Population API |
| UI ONLY | 1 | F06 Consent-based memory |
| MOCK DATA | 3 | F28 Anonymous Lounge, F29 Sister Match, F31 Member Constellation |
| PLACEHOLDER | 2 | F30 Club Events, F52 Pricing/trials |
| BROKEN | 0 open locally (3 fixed in `5bec24c`; **still broken on the live site**) | — |
| NOT IMPLEMENTED | 9 | F11 MedScan upload/OCR, F25 Healthcare, F27 Circles, F32 Concierge, F33 Expert Sessions, F34 Community interactions/moderation, F57 About, F58 App accounts, F59 Sync |
| BLOCKED | 6 | F04 Hosted cloud Muse, F07 Voice input, F24 Real Epic connection, F43 Own llama.cpp model, F62 Quotas (live), F63 Kill switch (live) |
| UNVERIFIED | 4 | F15 Nutrient targets/trends, F19 Emergency card, F38 Proactive suggestions, F56 Architecture showcases |

**Important caveats**

- The 33 "fully functional" features are local-first features. Their data lives in one browser and is never synced or backed up. "Fully functional" means the intended local workflow works. It does not mean a multi-user, server-backed product.
- Three features were **BROKEN** at the start of this round and are fixed only in local commit `5bec24c`:
  - F42 Delete all data;
  - F21 check-up date display;
  - label-in-name accessibility on every app page.

  The **live site still has them**, plus the P0 safety defects fixed in `e56c684` (see `SAFETY_REVIEW.md`).

## Per-feature detail

| ID | Feature | Expected | Actual (evidence) | Defects | Status |
|---|---|---|---|---|---|
| F01 | Muse engine | Grounded, sourced replies; follow-ups; persona | Browser test (`scripts/muse.js`): "what isp erimenopause" was answered with 3 sources; "tell me more" continued the same topic; small talk worked; HRT risks were answered; reply time 115 ms | P3 topic misroutes (see SAFETY_REVIEW) | FULLY FUNCTIONAL |
| F02 | Safety routing | Emergency, crisis and abuse routed to real help, with sources | 55-case probe (`evidence/safety-probe-55.txt`); 62 unit tests in `muse-release-qa.test.ts`; browser: stroke typo → emergency; overdose (friend) → "for them, and stay with them" | P2 "heavy period, dizzy" not flagged urgent | FULLY FUNCTIONAL |
| F03 | Spelling | Corrects typos without rewriting what the user sees | Browser: bubble shows "what isp erimenopause" exactly as typed; reply is correct | — | FULLY FUNCTIONAL |
| F04 | Cloud Muse | Signed-in users get Qwen replies, with quota | Unauthenticated and bad-token requests → 401 (verified). The positive path needs a Google account | — | BLOCKED |
| F05 | History | List, search, export, clear, delete all | `scripts/more.js`: 2 conversations listed; search narrows to 1; export JSON 2.7 KB; clear works; session-only by default (a new tab doesn't see it) | — | FULLY FUNCTIONAL |
| F06 | Memory | Muse proposes facts, user approves, Muse uses them | Toggle persists, but `addMemory` is never called anywhere. "I am vegetarian and I live alone" gave no consent prompt; the Memory list can never fill | P2 (setting implies a feature that doesn't exist) | UI ONLY |
| F07 | Voice | Speech to text | Button present; headless browser has no microphone | — | BLOCKED |
| F08 | Journey | Log period and symptoms; calendar; summary | Period saved and persisted after reload; symptom saved; doctor-ready summary downloaded (348 B) | P3: a future first-day date is accepted (no `max`) | FULLY FUNCTIONAL (core) |
| F09 | MedScan labs | Compare a value with the report's own range | Ferritin 9 (15–150) → "LOW … Below the reference range on your report … Worth discussing with your clinician"; suggested clinician questions; persisted after reload | — | FULLY FUNCTIONAL |
| F10 | Symptom checker | Guidance, no diagnosis | Returns guidance with a "doesn't diagnose" disclaimer | — | FULLY FUNCTIONAL |
| F11 | MedScan upload/OCR | — | No file input on the page; not claimed in the UI | — | NOT IMPLEMENTED |
| F12 | Food NL log | Parse a meal description | "2 idli and sambar with chai for breakfast" → Idli, Sambar, Masala chai added to Breakfast; gibberish → "couldn't match" | P3: "pongal biryani" (two dishes, no "and") is not matched | FULLY FUNCTIONAL |
| F13 | Food search | Find dishes | "dal" → found with region "All" | P3: search is silently limited to the user's region (Toronto → North America finds no "dal"), with no hint | FULLY FUNCTIONAL |
| F14 | Food scan | Photo to dish | The dialog falls back to "Upload photo" when there's no camera. There's no recognition: the user picks the dish, and the UI says so | — | PARTIALLY FUNCTIONAL |
| F16 | Body dashboard | Log metrics, trends, CSV | BP 128/82 saved, persisted after reload, CSV export available | — | FULLY FUNCTIONAL |
| F17 | Guardian SOS | Call and message trusted people | `tel:911` link; contact added and persisted; SOS builds 3 draft links (SMS/WhatsApp/email). Nothing is sent automatically, and the UI says so | — | FULLY FUNCTIONAL |
| F18 | Check-ins | Alert contacts on a missed check-in | Check-in can be added and persists. Missed check-ins are only evaluated while the app is open; there's no server or push job. The UI lists automatic alerts as needing a server | P2 (disclosed limitation) | PARTIALLY FUNCTIONAL |
| F20 | Medications | Add, edit, delete, take/snooze/skip | Add (valid 08:00), invalid "25:00" keeps Add disabled with a hint, blank name disabled, persists, delete works | P2: no edit; P3: no duplicate-name guard | PARTIALLY FUNCTIONAL |
| F21 | Check-ups | Add, done, delete, questions | Added 2027-03-15 in America/Toronto. **Before the fix it showed "Next 2027-03-14"**; after `5bec24c` it shows 2027-03-15, "in 96 days" | Fixed P2 | FULLY FUNCTIONAL |
| F22 | Notifications | In-app centre and preferences | Bell opens "Notifications · Mark all read · Preferences"; quiet hours 21:30 persist. OS notifications need a permission grant (not tested) | — | FULLY FUNCTIONAL (in-app) |
| F23 | Records sample | Show synthetic records clearly labelled | "View synthetic sample" renders labelled synthetic labs and medications | — | FULLY FUNCTIONAL |
| F24 | Real Epic | OAuth to the Epic sandbox | Staging returns **404 for `/v1/epic/*`**, so Epic is not deployed on staging. It also needs Google sign-in | P2 | BLOCKED |
| F26 | Sisterhood map | Find verified organisations | 15/15 listed; search "British" → 1; no-match empty state; category → 1; Free only → 6; list view → detail with official `https://` link (`rel=noreferrer`); map canvas loads; "Go to a city" → "Showing Toronto, Ontario, Canada"; mobile shows a preview with a load button | — | FULLY FUNCTIONAL |
| F27–F34 | Community | Circles, lounge, match, events, constellation, concierge, experts, posts, report/block | No app routes, components, API or storage exist. /club shows labelled previews only; the app page says circles "will open with secure accounts" | Disclosed honestly; must not be marketed as available | see matrix |
| F35 | JoyMap | Private log of joyful moments, patterns | See `JOYMAP_TEST_REPORT.md` | P2 no edit; P3 no search/filter; not used by Muse | PARTIALLY FUNCTIONAL |
| F36 | Discover | Browse and save events | Own event saved with a date and persists; category filter works | P3: Save with no date silently does nothing | FULLY FUNCTIONAL |
| F37 | Connections | Contacts and share drafts | Person added; 7 draft links (wa.me, mailto:, sms:) | — | FULLY FUNCTIONAL |
| F39 | Theme | Toggle and persist | Dark theme applied and persisted after reload | — | FULLY FUNCTIONAL |
| F40 | Profiles | Switch example profiles | Bea's Joy entry not visible as Nancy; visible again as Bea. This is a UI filter only | — | FULLY FUNCTIONAL |
| F41 | Export | Download all data | `femora-muse-data.json` downloaded with module data | — | FULLY FUNCTIONAL |
| F42 | Delete all | Remove everything in this browser | **Before the fix: the Muse conversation survived and was still shown.** After `5bec24c`: session conversations removed (unit test + browser check) | P1, fixed locally. P3: the Epic session handle (`femora.epic.session`) is not cleared | FULLY FUNCTIONAL (local) |
| F43 | Own model | Test connection to llama.cpp | Unreachable URL → "Not reachable: Failed to fetch" (handled). There's no local model server here | — | BLOCKED |
| F44 | Help | Search and tours | "reminder" → medication answer; "Talking to Muse" tour navigates to Muse | — | FULLY FUNCTIONAL |
| F45 | Onboarding | First run, location | Shown on first visit; Skip and location both work | — | FULLY FUNCTIONAL |
| F46 | Demo | Synthetic profile, separate data | 17 `femora:demo:` keys; real data untouched | — | FULLY FUNCTIONAL |
| F47 | Offline | Works without network | With the browser offline, Muse answered "What helps night sweats?" with sources | — | FULLY FUNCTIONAL |
| F51 | Gallery | Filter, play, GIF links | Filter 10 → 1 works | P3: the `muse-planner.gif` link is dead | PARTIALLY FUNCTIONAL |
| F52 | Pricing | Plans and trial | "Subscriptions aren't available yet. No payment details are collected." | — | PLACEHOLDER |
| F57 | About | — | `/about` redirects to `/` | P3 | NOT IMPLEMENTED |
| F58 | Accounts | Sign up, login, logout | No app accounts. Google sign-in and sign-out exist only in the cloud-Muse and Records panels | — | NOT IMPLEMENTED |
| F60 | Mobile | No overflow, usable | iPhone 13: 7 routes with no horizontal overflow; JoyMap add works on the phone | — | FULLY FUNCTIONAL |
| F61 | API security | Reject unauthenticated callers | No token or bad token → 401 `SIGN_IN_REQUIRED`; disallowed origin preflight → 400; allowed origin echoed; unknown field → 422; HSTS, `nosniff` and `X-Frame-Options: DENY` present | — | FULLY FUNCTIONAL (negative paths) |
| F62–F63 | Quotas, kill switch | Enforced live | Unit tests pass (backend 131 passed / 9 skipped). The live positive path needs a signed-in account | — | BLOCKED |
| F64 | Population API | Data for the app | 200 live; no frontend caller found | — | PARTIALLY FUNCTIONAL |
