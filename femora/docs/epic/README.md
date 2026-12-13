# Epic API catalogue for FEMORA

Extracted from https://fhir.epic.com/Specifications on **2026-12-08** (listing and all 719 specification pages fetched 20:21–20:33 UTC) with
`femora/tools/epic-catalogue/fetch.py` and `build.py`. Re-run both to refresh when Epic updates the catalogue.

## Why these files hold facts and links, not Epic's text

The open.epic Terms of Use for developers say: *"You can keep copies of the Materials for yourself. You may distribute
them only by linking others directly to the Materials on the website."* This repository is public, so the committed
files contain identifiers, names, versions, methods, URL templates, documented audiences, categories, parameter
**names**, counts, sandbox support and FEMORA's classification, each with a direct link to Epic's page. Epic's
descriptions, parameter descriptions, sample requests/responses, remarks and change logs are extracted into a private,
git-ignored file (`build.py --private …`) for the owner's own use only.

## Files

| File | Contents |
|---|---|
| `epic_api_catalogue.json` | All 719 entries; every field labelled by provenance (`epic`, `derived`, `femora`, `unavailable`); timestamps; source URLs |
| `epic_api_catalogue.csv` | Same, UTF-8 with BOM for Excel; list fields joined with `; ` |
| `epic_api_catalogue.md` | Index by Epic category |
| `epic_fhir_r4_inventory.md` | R4 by resource, with the sandbox's own supported interactions |
| `epic_smart_scope_matrix.md` | Patient-authorised R4 APIs and inferred SMART v1 scopes (Epic does not publish per-API scopes) |
| `femora_epic_integration_matrix.md` | Women's-health domains → matching APIs, access class, sandbox support |
| `epic_api_gaps.md` | Domains without an Epic API and where the data lives; missing documentation; partial specs |
| `epic_api_extraction_report.md` | Method, counts, provenance labels, licence note |
| `EPIC_SANDBOX_INTEGRATION.md` (on the `feature/femora-epic-sandbox-integration` branch) | Connector, registration checklist, security, cost |

## Quality assurance (verified counts)

| Measure | Value |
|---|---|
| Catalogue entries discovered (`/Specifications/Selections`) | **719** (the "~715" figure is out of date) |
| Unique Epic IDs / unique names | 719 / 719 (no duplicate entries) |
| FHIR / non-FHIR (interfaces, CDS Hooks, outgoing) | 639 / 80 |
| By version | R4 464 · STU3 125 · DSTU2 38 · none 92 |
| Same operation published in more than one FHIR version | 85 groups |
| Specification pages retrieved | **719 / 719**; inaccessible: **0** |
| Complete (every field Epic publishes for that kind of API present) | 484 |
| Partial (Epic's page omits a field — e.g. no request parameters on a Read, no sample) | 235 — an omission by Epic, not a fetch failure; listed in `epic_api_gaps.md` |
| Documented audience includes Patients (class A) | 568 overall; **416 R4** |
| Clinician/administrative only (B) / backend only (C) / unknown (D) | 84 / 67 / 0 |
| SMART scope strings documented per API | **0 of 719** (Epic grants the APIs on the client registration) |
| Women's-health-related entries (FEMORA keyword/resource mapping) | 316; **221 R4 patient-authorised** |
| R4 APIs whose resource + interaction the sandbox CapabilityStatement lists | 438 of 443 resource-level R4 specs |

## Public-index audit (automated)

`python -m pytest femora/tools/epic-catalogue` checks the committed files, so a later rebuild cannot quietly publish
Epic's text:

* every entry has only permitted fields (identifying metadata, derived values, FEMORA's analysis) and none of
  description, samples, remarks, errors, change log, parameter descriptions or response structures;
* every entry's `spec_url` is exactly `https://fhir.epic.com/Specifications?api=<its own id>`;
* **every** link in every public JSON/CSV/Markdown file is a direct link to `fhir.epic.com` (specification pages and
  the sandbox's public endpoints); no other host appears;
* no HTML markup, sample payloads or long prose in any string (names ≤ 200 characters; URL templates ≤ 1,000);
* CSV and JSON agree (719 rows, same names and links);
* no private copy or raw cache is tracked, both are git-ignored, and no sandbox login or `password = value` appears;
* optionally (`EPIC_LIVE=1`) the live listing still has the same number of entries: **719 on 2026-12-08** (re-checked).

Result on 2026-12-08: 7 passed; live check passed.

**Classification caveat.** Class A means *Epic documents Patients as an audience for the API*. It does not mean every
Epic customer has licensed or enabled it, and it is not proof the sandbox returns data for it.

## Sandbox findings (verified live, 2026-12-08)

* Base: `https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4` — CapabilityStatement: Epic November 2026, FHIR 4.0.1, 60 resource types.
* SMART configuration (`/.well-known/smart-configuration`, no credentials needed): authorize
  `…/oauth2/authorize`, token `…/oauth2/token`, PKCE `S256`, capabilities include launch-standalone, client-public,
  context-standalone-patient, permission-patient, permission-v1/v2, sso-openid-connect.
* Unauthenticated FHIR read (`Patient/erXuFYUfucBZaryVksYEcMg3`) → **401** (expected: every clinical read needs an OAuth token).
* Epic publishes synthetic MyChart test patients for the sandbox (fhir.epic.com → Documentation → Test Patients); their logins are deliberately not copied here.
* **Read-only API validation with synthetic patients was not possible**: Epic's sandbox requires a registered client
  ID even for test patients. FEMORA's connector was verified against the live discovery endpoint; an authorize request
  with a placeholder client returns Epic's OAuth2 error. See the registration checklist in `EPIC_SANDBOX_INTEGRATION.md`.

## Key gaps for FEMORA

* No Epic API is named for menopause, hormones or thyroid/metabolic health: these come from Observation (Labs) by
  LOINC code and Condition. There is no cycle-tracking API.
* MedicationStatement has no R4 specification in the catalogue (DSTU2/STU3 only).
* Per-API SMART scopes and per-API sandbox data are not published.
