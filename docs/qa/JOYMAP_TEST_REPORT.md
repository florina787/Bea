# JoyMap — Test Report

**Implementation:**
- `femora/web/src/pages/Joy.tsx` (route `/app/joy`, sidebar "My Joy Map")
- state in `src/lib/app-state.tsx` (`joy`, `addJoy`, `removeJoy`), persisted to `localStorage` key `femora:v1:joy`.

**Intended purpose (from the code):** "A private place for what lifts you. There's no pressure to be positive." The user records a moment in one of 10 categories:
- Made me happy
- Felt confident
- Felt appreciated
- Activity I enjoyed
- People I love
- Music
- Places
- Hobbies
- Achievements
- Grateful for

"Your patterns" shows a bar per category, counted only from what the user recorded.

**Final status: PARTIALLY FUNCTIONAL.** Add, list, delete, patterns and persistence all work. Edit, search and filter do not exist, and JoyMap feeds no other feature.

Evidence:
- `evidence/browser-modules.json` (area "JoyMap", "Profiles", "Mobile")
- `scripts/all.js`, `scripts/fix.js`
- `evidence/screenshots/joymap.png`, `joymap-mobile.png`.

| # | Test | Level | Steps | Expected | Actual | Result |
|---|---|---|---|---|---|---|
| 1 | Entry point | UI | Sidebar → My Joy Map; direct URL | Page loads | Loads; 0 console errors; 0 axe violations (after the shared header fix) | PASS |
| 2 | First-time / empty state | UI | Fresh browser | Friendly empty state | "Nothing yet." and the patterns hint | PASS |
| 3 | Validation | Functional | Whitespace-only text | Save disabled | Disabled | PASS |
| 4 | Create | Functional | "Felt confident" + "QA joy: gave a talk at work" → Save | Listed, newest first | Listed | PASS |
| 5 | Create with HTML-like text | Security | `<img src=x onerror=…> QA music` | Rendered as text, no script | Rendered literally; `window.__x` unset | PASS |
| 6 | Duplicate submission | Reliability | Double-click Save | One entry | 1 occurrence | PASS |
| 7 | Patterns / visualisation | Functional | Two categories | Bars with counts | "Music 2, Felt confident 1" | PASS |
| 8 | Date handling | Functional | View entries | Date per entry | `12/9/2026` (locale date from a timestamp; no timezone bug) | PASS |
| 9 | Refresh persistence | Functional | Reload | Entries remain | Remain | PASS |
| 10 | Delete | Functional | Delete one | Count −1 | 3 → 2 | PASS |
| 11 | Edit an entry | Functional | — | Edit control | **No edit control exists** | FAIL (missing) |
| 12 | Search / filter | Functional | — | Filter by category or text | **None exists** | FAIL (missing) |
| 13 | Mobile | Reliability | iPhone 13 | Usable, no overflow | 390 px = viewport; entry added | PASS |
| 14 | Profile separation | Isolation | Switch example profile Bea → Nancy | Bea's entries hidden | Hidden; visible again as Bea | PASS (UI filter only, in one localStorage) |
| 15 | Export / delete | Privacy | Settings → Export / Delete all | Included / removed | Included in the export; removed by Delete all | PASS |
| 16 | Integration with Muse or Home | Integration | — | Muse could reference joy moments | No code reads joy entries. Muse removes "joy" library actions (`conversationEngine.ts`). The Home "Joy & encouragement" card is driven by a notification preference, not by entries | NOT INTEGRATED |
| 17 | Authentication and user isolation | Security | — | Per-account isolation | No accounts exist. Data is per browser, readable by anyone using that browser profile | N/A (by design; disclose) |
| 18 | Sync and backup | Reliability | — | — | None; clearing browser data loses entries (export exists) | N/A |

**Defects**
- P2: no edit. A user must delete and re-add an entry to correct a typo.
- P3: no category filter or text search. The list will become hard to use as it grows.
- P3: the patterns bars have no accessible text alternative beyond the visible numbers. They are readable as text, so this is acceptable.

**Missing product requirements to decide:**
- Should Muse use JoyMap, with consent? An example: "You said walking with friends lifted you last month."
- Should entries carry a mood or "hard day" type, given the page says "hard days belong in your journal too"?
- Retention and export format.
