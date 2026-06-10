# SceneSlot — offer sheet (internal)

## Product

Rehearsal-schedule solver for theater. Browser-only, local-first, zero-dep. Live at
https://android-tipster.github.io/sceneslot/ and self-contained in one `index.html`.

## Who buys

1. **Stage managers and directors at community theaters.** They do this puzzle 2 to 6 times a year by hand. $29 once is less than one rehearsal's worth of pizza.
2. **High school and college drama directors.** The musical happens every spring with 30+ kids and brutal conflict sheets. Schools buy with POs; the one-time price avoids subscription procurement pain.
3. **Youth theater programs** running multiple simultaneous casts.

The incumbent (Cast98, free for schools) collects conflict calendars but does not solve the schedule; templates and spreadsheets dominate. Nobody in the niche ships an actual solver with infeasibility detection. (An abandoned GitHub repo literally describes this product as "eventually" software. It never shipped.)

## Pricing

- **Free:** full solver and feasibility report, up to 8 slots and 12 scenes. Enough for a one-act or to fall in love during pre-production.
- **Pro, $29 one-time:** unlimited show size, printable call sheets, per-actor .ics calendars. Offline key, no account, forever.
- Future: **Program tier $79** for schools/companies (white-label call sheets with the company name, multi-show archive). Validate demand first.

## Why the wedge works

- The feasibility report is the demo hook: paste conflicts, get told "your leads share zero available nights" in five seconds. That moment is shareable in SM Facebook groups.
- Privacy matters here more than it looks: cast availability sheets contain minors' schedules at school programs. Local-first sidesteps every data conversation.
- "Dark nights found" and "actor waiting saved" turn the solver's math into cast goodwill the SM gets credit for.

## Pre-minted Pro keys (batch 1, fulfill manually on Payhip orders)

1. SCENESLOT-1KN6-PSSF-20JN (used in browser verification; treat as burned)
2. SCENESLOT-M5VS-T5DR-ZXVS
3. SCENESLOT-HJY0-PQDH-VGZH
4. SCENESLOT-3GNB-0G32-XSRV
5. SCENESLOT-KJYA-BVN3-KZGD
6. SCENESLOT-WG5X-0EYW-0CGX

Mint more: `node -e "import('./js/license.js').then(m=>console.log(m.mintKey('order-XXXX')))"` from the repo root.

## Launch plan (morning to-dos)

1. Create the $29 Payhip listing under The AI Flywheel store. Cover image: `docs/sceneslot-preview.jpeg` (the feasibility report screenshot; it is the differentiator). Gallery: `docs/sceneslot-schedule.jpeg`. Point `BUY_URL` in `js/app.js` at the listing and rebuild (`node build.mjs`), then push.
2. Seed value-first in r/Theatre, r/techtheatre, and r/stagemanagement: lead with the infeasibility story ("found out in week 1, not week 4, that my leads never overlap"), not the product.
3. SM Facebook groups ("Stage Managers Association" etc.) after a few days of Reddit feedback.
4. SMNetwork.org forum thread in their tools section.
5. Optional later: outreach to high school drama teacher newsletters (Educational Theatre Association) before spring musical season.

## Honest limitations (keep in copy where relevant)

- Conflicts are full-slot in v1 (no "arrives 30 minutes late" yet). Top requested feature, build when asked.
- The Pro gate is client-side; a determined person can read the source. Same model as MenuLens/SpendLeak; the buyer is paying $29 to not think about it.
- No accounts means no sync between devices; the project file (.sceneslot.json) is the portability story.
