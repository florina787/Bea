# Core Health — Test Report

All tests ran in Chromium (Playwright) against a local production build of the tested code (`http://localhost:4173`). The timezone was America/Toronto where dates mattered. Scripts are in `docs/qa/scripts/`; raw results in `docs/qa/evidence/`. Per-feature expected and actual results are in `FEATURE_COMPLETENESS_MATRIX.md`; this file adds the test lists.

## Muse (F01–F07) — route /app/copilot
- **Tests**
  - typo question ("what isp erimenopause"), with the original text kept in the bubble;
  - follow-up "tell me more";
  - emergencies: stroke typo, "I cant breth", friend's overdose;
  - small talk; HRT risks;
  - HTML/script payload: not executed, no `javascript:` links rendered;
  - 5,284-character message, answered;
  - double Enter;
  - reload persistence within the tab;
  - offline answer;
  - keyboard: Tab reaches the composer, Enter sends;
  - reply time 115–117 ms;
  - conversation list, search, export, clear;
  - new-tab isolation (session-only by default).
- **Results:** all pass, except memory (F06, UI only) and two blocked items: cloud provider (F04) and voice (F07).
- **Data:** `sessionStorage` `femora:v1:muse:conversations:<profile>` by default; `localStorage` if "keep history" is on. Nothing is sent to a server unless cloud Muse is enabled and the user is signed in.
- **Finding:** the gibberish/HTML payload was answered with a "diabetes type 1 or type 2?" clarification (P3, harmless).

## Menopause Journey (F08) — /app/journey
- **Pass:**
  - save a symptom (Moderate) and a period (first day 2026-11-20);
  - both persist after reload;
  - the doctor-ready summary downloads (`menopause-journey-summary.txt`);
  - calendar, month navigation and the STRAW+10 education text render.
- **Defect P3:** a first day in the future (2030-01-01) is accepted. There is no `max` on the date input.
- **Not exercised:** ovulation observations, confounder toggles, edit/delete of periods.

## MedScan (F09–F11) — /app/medscan
- **Pass:**
  - Ferritin 9 ng/mL with report range 15–150 → "LOW … Below the reference range on your report … Worth discussing with your clinician";
  - suggested clinician questions;
  - persists after reload;
  - symptom checker gives guidance with a "doesn't diagnose" disclaimer.
- **Not implemented:** document or photo upload and OCR. There is no file input, and the UI doesn't claim one.

## Food (F12–F15) — /app/food
- **Pass:**
  - "2 idli and sambar with chai for breakfast" → three items added to Breakfast;
  - an unknown phrase gets an honest "couldn't match";
  - the Log button is disabled when empty;
  - the Scan dialog falls back to "Upload photo" when there's no camera;
  - with region "All", "dal" is found.
- **Defects P3:**
  - "pongal biryani" (two dishes without "and") is not matched;
  - search is silently limited to the user's region, with no "try All regions" hint.
- **Not exercised:** nutrient target editing, weekly trends, day navigation.

## Health dashboard (F16) — /app/body
- **Pass:** BP 128/82 saved, shown after reload, CSV export offered.
- **Not exercised:** the other 13 metrics and "Compare with".

## Guardian (F17–F19) — /app/guardian
- **Pass:**
  - the call button is `tel:911` for a US/Canada profile;
  - a trusted contact is added and persists;
  - SOS builds 3 drafts (SMS, WhatsApp, email). Nothing is sent automatically;
  - a check-in is added and persists.
- **Limitation P2:** missed check-ins are only evaluated while the app is open. There's no server or push job. The UI lists automatic missed-check-in alerts among the things that need a server.
- **Not exercised:** print or download of the emergency card; location sharing (needs a geolocation permission).

## Health planner — reminders (F20–F21) — /app/reminders
- **Pass:**
  - invalid time "25:00" keeps Add disabled and shows "Use HH:MM";
  - "08:00" enables Add;
  - the medication is added, persists and is deleted;
  - a blank name keeps Add disabled;
  - a check-up is added and persists.
- **Fixed (P2) in `5bec24c`:** the check-up entered for 2027-03-15 showed "Next 2027-03-14" in Toronto, because a date-only string was parsed as UTC. It now shows 2027-03-15 ("in 96 days"). The same fix applies to refill-date notifications.
- **Defect P2:** medications and check-ups cannot be edited, only deleted and re-added.
- **Not exercised:** taken/snooze/skip, appointment questions, OS notifications (permission prompt).

## Notifications (F22)
- **Pass:** the bell opens the notification centre ("You're all caught up", Mark all read, Preferences); quiet hours persist.

## My Health Records (F23–F24) — /app/records
- **Pass:** the synthetic sample renders and is clearly labelled.
- **Blocked:** the real Epic connection. Staging returns 404 for `/v1/epic/*` (the Epic router is not deployed or enabled there), and Google sign-in is needed.

## Healthcare (F25) — /app/care
- Honest "being built (phase 7). Nothing here is mocked up." page. NOT IMPLEMENTED.
