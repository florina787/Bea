# Sisterhood — Test Report

**Bottom line:** Sisterhood today is one working feature: a curated directory and map of 15 verified organisations. Everything social is absent:
- circles
- the lounge
- matching
- events
- the constellation
- the concierge
- expert sessions
- posts
- join and leave
- profiles
- report and block
- moderation

No route, component, API endpoint or data store exists for any of them. They appear only as clearly labelled previews on the marketing page `/club`.

The code does **not** simulate community activity and present it as real. Sample content is labelled "sample" or "fictional", and the app page says circles "will open with secure accounts, moderation, reporting and blocking. Until then Muse won't pretend other members exist."

Evidence:
- browser results: `evidence/browser-modules.json` (area "Sisterhood", "Club page") and `scripts/all.js`
- screenshots: `evidence/screenshots/sisterhood.png`, `sisterhood-mobile.png`, `club.png`.

| Feature | Route | User purpose | Expected | Actual | Tests performed | Result | Backend / data | Status |
|---|---|---|---|---|---|---|---|---|
| Sisterhood landing (in app) | /app/sisterhood | Find support near you | Directory, map, filters | Renders directory, map, filters and an honest "circles not yet open" card | Load, console errors, axe | PASS (0 errors, 0 axe violations) | None. Static `places.ts` (15 entries, each with a `verifiedAt` date) | FULLY FUNCTIONAL |
| Global Sisterhood Map | /app/sisterhood | See organisations on a map | Map with markers; city search | MapLibre canvas loads on desktop; mobile shows a preview image and an "Explore the interactive map" button; "Go to a city" geocodes "Toronto" via OpenStreetMap Nominatim → "Showing Toronto, Ontario, Canada" | Map load, geocode, mobile preview | PASS | External: OpenFreeMap tiles, Nominatim search (only the typed text is sent; the UI says so) | FULLY FUNCTIONAL |
| Search, filters, discovery | /app/sisterhood | Narrow the list | Text search, categories, "Free only", list/map | 15/15 → "British" 1/15 → no match "No organisations match." → "Yoga & wellness" 1/15 → Free only 6/15 | 5 filter tests | PASS | Client-side filter | FULLY FUNCTIONAL |
| Organisation detail | /app/sisterhood | Learn about and visit an organisation | Detail card, official link | Verified date, category, cost, languages, scope note, `https://www.menopause.org` with `target=_blank rel=noreferrer` | Select and link attributes | PASS | Static | FULLY FUNCTIONAL |
| Women's Circles | /club (preview) | Join a moderated circle | Join, leave, post | 8 static cards, each "Opens with moderated accounts"; no buttons | Looked for join controls: none | n/a | None | NOT IMPLEMENTED |
| Anonymous Lounge | /club (preview) | Post anonymously | Post, reply, report | 2 hard-coded posts labelled "· sample" | Inspection and browser | n/a | None | MOCK DATA |
| Sister Match | /club (preview) | Opt-in introductions | Consent flow, match, privacy | One "Sample member B … Fictional" card | Inspection and browser | n/a | None | MOCK DATA |
| Club Events | /club | Discover and register for events | Event list, registration | "Event formats we're designing … No events are scheduled yet" | Inspection | n/a | None. User-saved events live in Discover (F36), a separate local feature | PLACEHOLDER |
| Member Constellation | /club | See members | Member graph | 7 avatar buttons, "Fictional preview profiles · not real members"; hover shows an interest | Keyboard and hover; axe found a label-in-name issue, fixed in `5bec24c` | n/a | None | MOCK DATA |
| Muse Club Concierge | — | — | — | No code found (searched "Concierge") | Code search | — | — | NOT IMPLEMENTED |
| Expert Sessions | — | — | — | No code found | Code search | — | — | NOT IMPLEMENTED |
| Posts and interactions | — | — | — | None | — | — | — | NOT IMPLEMENTED |
| Join / leave circle | — | — | — | None | — | — | — | NOT IMPLEMENTED |
| Member profiles and privacy | — | — | — | None. Your own location is never shown (UI notice) | — | — | — | NOT IMPLEMENTED |
| Reporting, blocking, moderation | — | — | — | None (the "Report & block" tile on /club is a promise) | — | — | — | NOT IMPLEMENTED |
| Community notifications | /app/settings | Community digest | "Community & sisterhood" category exists in notification preferences; no community content source exists | Settings inspection | — | — | UI ONLY (category only) |
| Empty and error states | /app/sisterhood | — | — | Empty search state works; offline geocode shows "Search is unavailable offline." (from code; not forced in browser) | Empty search | PASS | — | — |

**Cross-user isolation and anonymity:** not testable, because there are no users, posts or identities to isolate. No API endpoint exists, so nothing can leak identity through API responses or logs. The only outbound data is:
- map tiles;
- the city text typed into "Go to a city" (sent to OpenStreetMap, disclosed in the UI).

**Defects**
- P2 (product honesty): pricing lists "circles", "lounge" and "sister-match" as features of a future "FEMORA Circle" plan. Keep them marked "coming" anywhere they are mentioned.
- P3: on `/club`, the avatar buttons' accessible names did not include their visible initials. Fixed in `5bec24c`.

**Missing product requirements, needed before any community feature is built**
- account model and identity verification;
- data model for circles, posts, membership and matches;
- moderation workflow and staffing;
- report/block API with audit trail;
- anonymity design (pseudonymous IDs; no linkage in logs);
- safeguarding escalation for crisis content in posts (reuse Muse's safety engine);
- data retention;
- age gating;
- an abuse-response SLA.
