# Accessibility Review (WCAG 2.2 AA)

**Method:** axe-core 4 (rule tags wcag2a, wcag2aa, wcag21a, wcag21aa, wcag22aa) on 25 routes, after onboarding. Plus a keyboard check of Muse and mobile layout checks on an iPhone 13. Raw results: `evidence/axe-and-perf.jsonl`.

| Finding | WCAG | Where | Before | After `5bec24c` |
|---|---|---|---|---|
| Header location button: visible text "Toronto · North America" but accessible name "Change location" | 2.5.3 Label in Name | every `/app/*` page (16 routes) | Serious | Fixed: name is "Toronto · North America: change location" |
| Constellation avatars: visible initials not in the accessible name | 2.5.3 | /club (7 nodes) | Serious | Fixed: name starts with the initials |

**Result after the fixes:** 0 violations on all 25 routes.

**Other checks**
- Tab reaches the Muse composer; Enter sends.
- Replies are announced through an `aria-live` region.
- Location dialog: `role=dialog` with `aria-modal` and a label.
- Form fields are wrapped in `<label>`.
- Toggles use `aria-pressed` and radios use `role=radio`.

**Not covered by automation (manual review still needed)**
- screen-reader walkthroughs (NVDA, VoiceOver);
- 200 % and 400 % zoom and reflow;
- colour contrast in the dark theme and all three presets (axe ran in the default theme only);
- focus order inside the map;
- reduced-motion behaviour of the site animations;
- captions and transcripts for gallery clips (transcripts exist in `media.ts`; not reviewed).

## Performance (local build, Chromium, no throttling)
- LCP: 64–1,224 ms across 25 routes. The marketing pages are around 1.1–1.2 s because of their hero media.
- CLS: ≤ 0.072 on 24 routes. One run measured 0.466 on `/app/free-care`; two later runs measured 0.024 and 0.021. Treat it as a possible first-load shift in Discover (P3, to investigate).
- Muse local reply: 115–117 ms.
- INP: not measured.
- No CDN or real-network measurements were taken. These are best-case numbers.
