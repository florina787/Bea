# Security and Privacy Audit

Only non-destructive tests were run. Nothing destructive was run against production. No configuration changed.

| Check | Method | Result |
|---|---|---|
| Unauthenticated inference | POST /v1/muse/respond with no token / a bad token | 401 both. PASS |
| Public model endpoint | Terraform policy tests (`femora/infra/gcp/tests`, 32 passed; `terraform test` 8 passed): `femora-llm` is private, with no allUsers invoker | PASS (config). Live IAM not inspected (no live changes allowed) |
| CORS | Preflight from an allowed and a disallowed origin | Allowed origin echoed; disallowed → 400. PASS |
| Strict input schema | Unknown field → 422 | PASS |
| Security headers (API) | Response headers | HSTS, nosniff, X-Frame-Options DENY. PASS |
| Site CSP | `connect-src` limited to self + staging API (checked earlier from the live HTML; `public-config` tests) | PASS |
| XSS (Muse, JoyMap) | `<img onerror>`, `<script>`, `javascript:` link markdown | Not executed; rendered as text; no `javascript:` hrefs. No `dangerouslySetInnerHTML` anywhere in `src`. PASS |
| External links | Sisterhood official sites | `target=_blank rel=noreferrer`. PASS |
| Secrets in the built bundle | `npm run check:dist` (175 files) | None. PASS |
| Secrets in git history | `git grep` for OAuth secret, private key, API key and GitHub token patterns across all commits | Hits only in detectors (CI grep, check-dist, policy tests) and one obviously fake sequential test fixture in `femora/web/src/__tests__/public-config.test.mjs` (wrong length for a real secret). **No real secret found**; no values printed |
| Dependency vulnerabilities | `npm audit` (all and prod); `pip-audit -r backend/requirements.txt` | 0 / 0 / none. PASS |
| Conversation content in server logs | Unit tests on `logging_setup.py` allow-list | PASS (unit). Live log review not performed |
| Delete all my data | Browser | **FAIL → fixed** in `5bec24c` (Muse conversation survived). P1. Live site still affected |
| Epic session after Delete all | Code review | Handle remains in sessionStorage. P3 |
| Cross-user isolation (accounts) | — | BLOCKED: no app accounts exist. The Google user A/B test for cloud Muse and Epic needs test accounts |
| Anonymous community identity leakage | — | N/A: no community features exist |
| Health data at rest in the browser | Design review | Plain `localStorage`, unencrypted. Anyone with access to the browser profile can read it. Disclosed ("stays in this browser"). Must be stated clearly before real users |
| Third-party calls | Network observation | Map tiles (OpenFreeMap), Nominatim (only typed city text, disclosed), Google Identity script when signing in. No analytics observed |

No P0 security defect was found. The P0 issues are medical-safety issues on the live site (see `SAFETY_REVIEW.md`).
