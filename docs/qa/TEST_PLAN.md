# Test Plan

**Scope:** every route and feature discovered in code (`MASTER_FEATURE_INVENTORY.md`), the staging API (read-only), and the live site (read-only).

**Levels per feature**
1. **UI:** renders, controls visible, no console errors, no dead ends.
2. **Functional:** complete the workflow, validation, create/delete, survives reload.
3. **Integration:** correct API calls and responses, persistence location, authentication.
4. **Reliability:** invalid input, duplicate submit, offline, mobile, timezone, separate profiles and contexts, recovery.

**Environments**
- Local production build (`vite build` + `vite preview`, port 4173) of the tested commit, in Chromium via Playwright. Viewports: desktop 1280×900 and iPhone 13. Timezone America/Toronto.
- Staging API (read-only `curl`).
- Live GitHub Pages site (read-only, on-device engine only).

**Data:** synthetic only. Names were prefixed "QA". No real patient data and no real accounts.

**Safety constraints:**
- No destructive tests against production.
- No load tests.
- No Terraform plan or apply.
- No configuration, IAM, billing or inference changes.
- No push or deploy without your approval.
- Secrets reported by location only.

**Suites:**
- vitest (unit, integration, scenario, safety regression, health-library thresholds);
- tsc;
- build + check:dist;
- backend pytest; infra pytest; terraform test;
- npm audit; pip-audit;
- git-history secret grep;
- Playwright scripts in `docs/qa/scripts/`: `crawl`, `muse`, `feat`, `all`, `more`, `fix`, `fix2`, `food2`, `a11y2`, `live`;
- axe-core 4 with the WCAG 2.0/2.1/2.2 A/AA rule sets.

**Exit criteria for "ready for users"** (see `RELEASE_READINESS.md`): no open P0/P1; deployed SHA = tested SHA; authenticated paths verified on staging with test accounts; clinician review of safety wording; incomplete features disclosed.

**To reproduce**
1. Build the web app to an output directory.
2. Serve it with `npx vite preview --outDir <dir> --port 4173`.
3. Run each script with `NODE_PATH=$(npm root -g) node docs/qa/scripts/<name>.js`. Run it from a folder that contains a `shots/` directory, because the scripts write screenshots there.
4. For `a11y2.js`, also install `axe-core` locally.
