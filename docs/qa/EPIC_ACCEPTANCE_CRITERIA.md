# EPIC Acceptance Criteria

Result: ✅ met with browser or staging evidence · ⚠️ partly met · ❌ not met · ⛔ blocked.

## E1 Onboarding and Identity
- ✅ First visit shows onboarding; Skip works; the location question is required once and can be changed later.
- ✅ Demo uses a separate synthetic namespace.
- ❌ A user can create an account, log in and log out. There are no app accounts.
- ⛔ Google sign-in and sign-out for cloud features (needs a test account).

## E2 Muse AI
- ✅ Replies are sourced, follow-ups keep the topic, and the user's typed text is shown unchanged.
- ✅ History list, search, export, clear and delete-all work. Session-only by default.
- ✅ Works offline with the on-device engine.
- ❌ Consent-based memory stores and uses approved facts (UI only).
- ⛔ Signed-in users get hosted Qwen replies within quota.

## E3 Medical and Clinical Safety
- ✅ (local) Emergency, crisis, abuse and urgent messages route to real help with matching sources, including typos and third-person wording.
- ✅ Negated and hypothetical messages don't trigger false emergencies.
- ❌ (live site) The same criteria fail on the deployed build.
- ⚠️ Clinician review of the wording: not done.

## E4 Menopause and Women's Health
- ✅ Perimenopause explanation, HRT risks, journey logging, doctor-ready summary.
- ⚠️ Expert clinical review outstanding.

## E5 Food
- ✅ NL logging, honest no-match, search, scan fallback to upload.
- ⚠️ Multi-dish phrases without "and"; region-limited search without a hint; trends not exercised.

## E6 Journey
- ✅ Log period and symptom, persist, summary.
- ⚠️ Future dates accepted.

## E7 Reminders
- ✅ Validation (time format, blank name), add, delete, persist, correct local dates (after fix).
- ❌ Edit.
- ⛔ OS notifications (permission prompt).

## E8 Backend / AI infrastructure
- ✅ Staging healthy (/readyz 200), sign-in enforced (401), CORS restricted, strict schema (422), security headers.
- ✅ Unit and infra tests pass.
- ⛔ Live quotas, kill switch, authenticated reply.
- ❌ Epic routes available on staging (404).

## E9 Security and Privacy
- ✅ No secrets in the bundle or history; 0 known dependency vulnerabilities; XSS-safe rendering.
- ✅ (after fix) Delete all removes all FEMORA data including session conversations.
- ⛔ Cross-account isolation.

## E10 UX, accessibility and reliability
- ✅ 0 axe WCAG 2.0/2.1/2.2 A/AA violations on 25 routes (after fix).
- ✅ No horizontal overflow on iPhone 13 (7 routes); keyboard reaches and uses the composer.
- ✅ Local LCP ≤ 1.3 s; CLS ≤ 0.1 on 24/25 routes (one unrepeated 0.466 reading on /app/free-care).

## E11 Deployment and Release
- ❌ Deployed SHA equals tested SHA (live `1446eac` vs tested `5bec24c`).
- ✅ Build, typecheck, tests and the dist secret check pass on the tested SHA.

## E12 Cross-EPIC journeys
- See `CROSS_FEATURE_JOURNEYS.md`: 5 pass, 3 partial, 1 not possible (community), 1 blocked (multi-user).
