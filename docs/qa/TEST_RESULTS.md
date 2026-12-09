# Test Results

Tested code: `5bec24c` (local, unpushed; parent `e56c684`; `origin/feature/femora-remote-inference` = `648269e`).
URLs tested:
- `http://localhost:4173`: local production build of the tested code;
- `https://florina787.github.io/Bea/`: live, read-only, built from `1446eac`;
- `https://femora-api-staging-191446371903.northamerica-northeast1.run.app`: staging API, read-only.

## Automated suites (on the tested code)

| Suite | Result |
|---|---|
| Web unit / integration / scenario (vitest, 26 files) | **456 passed**, 0 failed |
| TypeScript (`tsc -b`) | clean |
| Production build + `check:dist` (no secrets in 175 files) | pass |
| Backend pytest | **131 passed**, 9 skipped (need the Firestore emulator), 0 failed |
| Infra policy pytest | **32 passed** |
| `terraform test` | **8 passed** |
| `npm audit` / `pip-audit` | 0 vulnerabilities / none |
| Lint | No lint script exists in `femora/web/package.json` (NOT RUN) |
| **Total** | **627 passed, 0 failed, 9 skipped** |

## Browser functional tests (Playwright, Chromium)

| Set | Pass | Fail (real defect or missing feature) | Info | Notes |
|---|---|---|---|---|
| Muse deep test (`muse.js`) | 12 | 0 | — | typo, follow-up, emergencies, XSS, 5k chars, reload |
| Reminders, Food, Journey (`feat.js`, Toronto TZ) | 14 | 1 (date off by one, **fixed and re-verified**) | — | |
| All modules (`all.js` → `browser-modules.json`) | 51 | 4 | 4 | 5 further failures were wrong selectors in my script, re-run correctly in `fix.js`/`fix2.js` (all PASS) |
| History, memory, notifications, journey, demo, offline, site (`more.js` → `browser-more.json`) | 19 | 4 | 1 | 2 selector errors re-run in `food2.js` (PASS) |
| Re-runs of corrected selectors | 7 | 0 | — | profile isolation, memory toggle, MedScan, Discover ×2, Food scan, Food search |
| Accessibility (axe, 25 routes) | 25 | 0 (after fix; 23 routes failed before) | — | `axe-and-perf.jsonl` |
| Route crawl (27 routes, console errors) | 27 | 0 | — | `route-crawl.jsonl` |
| Live site safety (`live.js`, read-only) | 0 | **7** | — | P0. See SAFETY_REVIEW §1 |
| **Total** | **155** | **16** (7 live safety, 8 product, 1 fixed) | 5 | |

Real failures (product): JoyMap edit, JoyMap search, community features, Guardian background alerts, memory consent, future-date validation, About page, dead GIF link. Fixed and re-verified: reminder date, Delete all, a11y labels.

## Not run / blocked
- Authenticated cloud Muse reply, quota counting, kill switch trip, Epic OAuth, Google user A/B isolation: need Google test accounts. **BLOCKED.**
- Voice input (no microphone), camera scan (no camera; upload fallback verified), OS notifications (permission prompt).
- UNVERIFIED features: F15, F19, F38, F56.
- INP was not measured (needs real user input timing); LCP and CLS were measured locally only, not on the CDN.
- Load and soak testing was not performed, to avoid uncontrolled cost.
