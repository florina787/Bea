# Release Readiness

## Decision

**NOT READY — BLOCKING ISSUES FOUND.**

1. **The deployed site has P0 medical-safety defects.**
   - "I think I'm having a stroke" gets postpartum-depression information.
   - "my lips are swelling up" gets information about gas.
   - "he threatened to kill me" gets headache information.
   - Breathing and seizure emergencies are missed.

   The fixes exist only in local commits `e56c684` and `5bec24c`. The deployed site does **not** contain the tested code.
2. **The local code is only PARTIALLY VERIFIED.** Identity and authenticated paths can't be tested without Google test accounts: cloud Muse, quotas, kill switch, Epic and user A/B isolation.
3. **Much of the advertised product is not built.**
   - Sisterhood is a directory and map only. Circles, lounge, matching, events, constellation, concierge, experts and moderation don't exist; /club shows labelled previews.
   - Consent-based memory is UI only.
   - There are no app accounts and no sync.

## Area summary

| Area | Result | Evidence |
|---|---|---|
| Code state | Tested `5bec24c` (local). Origin `648269e`. Live `1446eac` | `git log`; live bundle hash differs |
| Automated suites | 627 passed, 0 failed, 9 skipped | TEST_RESULTS.md |
| Browser functional | 155 pass, 16 fail (7 live safety, 8 product gaps, 1 fixed), 5 info | evidence/*.json |
| Medical safety, local | Pass: 33/33 emergency, crisis and abuse cases; 1 open P2 | SAFETY_REVIEW.md |
| Medical safety, live | **Fail: 7/7 checks wrong** | scripts/live.js |
| Security | No P0/P1 open locally; Delete-all P1 fixed locally | SECURITY_AND_PRIVACY_AUDIT.md |
| Accessibility | 0 axe violations on 25 routes after fixes | ACCESSIBILITY_REVIEW.md |
| Performance | Local LCP ≤ 1.3 s, CLS ≤ 0.1 (one outlier) | axe-and-perf.jsonl |
| Sisterhood | 1 of 9 features functional (directory and map) | SISTERHOOD_TEST_REPORT.md |
| JoyMap | Partially functional (no edit, search or integration) | JOYMAP_TEST_REPORT.md |
| Identity and isolation | Blocked | CROSS_FEATURE_JOURNEYS.md #10 |
| Deployment | Live ≠ tested | EPIC_EXECUTION_MATRIX.md E11 |

## Issues by priority

**P0**
- Live site: missed emergencies and abuse (stroke, seizure, breathing, anaphylaxis, threat); wrong advice for an accidental double dose and a third-person overdose. *Fixed locally; needs deploy.*

**P1**
- Delete all my data left the Muse conversation visible. Fixed locally (`5bec24c`); **still live**.

**P2**
- "heavy period, dizzy" is not flagged urgent. Needs a clinician-approved rule.
- Reminders date shown one day early west of UTC. Fixed locally.
- No edit for medications, check-ups or Joy entries.
- Consent-based memory is UI only.
- Guardian check-ins don't alert while the app is closed (disclosed in the UI).
- Epic routes are not deployed on staging (404).
- Label-in-name accessibility. Fixed locally.

**P3**
- Topic misroutes (dye hair, heart-attack signs, numb arm).
- Song-lyric over-trigger (accepted).
- Dead GIF link in the gallery.
- Discover saves nothing, silently, without a date.
- Journey accepts future dates.
- Food matcher and region-limited search.
- No About page.
- `/healthz` 404 on staging.
- Epic session handle not cleared by Delete all.
- One CLS outlier.

## Next actions requiring your approval

1. **Approve a push** of `e56c684` and `5bec24c` plus this QA documentation to `feature/femora-remote-inference`. The Pages workflow then redeploys the site, which removes the live P0s. After the deploy, I'll re-run `scripts/live.js` against the live site to confirm.
2. Provide (or create yourself) **two synthetic Google test accounts** for authenticated staging tests (User A and User B). Never paste credentials here; you would sign in yourself in a browser session.
3. Decide whether to deploy the Epic routes to staging, which needs a Terraform change and your approval.
4. Product decisions:
   - whether to keep Sisterhood social features on public pages as "coming";
   - whether to remove the Memory card until it works;
   - whether to add edit to the planner and JoyMap.
5. Arrange a clinician review of the safety and menopause wording.
