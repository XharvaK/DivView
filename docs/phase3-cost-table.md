# Phase 3 Cost & Architecture Table — Gzip Bytes & Real Emulator IO

Measured on **2026-12-28** from real cached GGG hours (`Conquerors of Wraeclast` + `HC Conquerors of Wraeclast`) via `node src/collector/measure-docs.ts` and `firebase emulators:exec --only firestore --project demo-divview "npm run test:phase3"`.

## Official Free Limits

| Service | Free quota | Overage (Blaze) | Source |
|---|---|---|---|
| Cloud Firestore reads | **50,000 / day** | billed per 100k | [Firestore Pricing](https://firebase.google.com/docs/firestore/pricing) (checked 2026-12-28) |
| Cloud Firestore writes | **20,000 / day** | billed per 100k | [Firestore Pricing](https://firebase.google.com/docs/firestore/pricing) (checked 2026-12-28) |
| Cloud Firestore deletes | **20,000 / day** | billed per 100k | [Firestore Pricing](https://firebase.google.com/docs/firestore/pricing) (checked 2026-12-28) |
| Cloud Firestore storage | **1 GiB** total | billed per GiB/mo | [Firestore Pricing](https://firebase.google.com/docs/firestore/pricing) (checked 2026-12-28) |
| Cloud Firestore egress | **10 GiB / month** (~341 MB/day avg) | billed per GiB | [Firestore Pricing](https://firebase.google.com/docs/firestore/pricing) (checked 2026-12-28) |
| Firestore doc & index limits | **1 MiB / doc**, **40,000 index entries / doc** | hard limit | [Firestore Quotas](https://firebase.google.com/docs/firestore/quotas) (checked 2026-12-28) |
| Firebase Hosting storage | **10 GB** | verify before Blaze | [Firebase Pricing](https://firebase.google.com/pricing) (checked 2026-12-28) |
| Firebase Hosting transfer | **360 MB / day** (~10.8 GB/mo, enforced **daily**) | **$0.15 / GB** | [Firebase Pricing](https://firebase.google.com/pricing) (checked 2026-12-28) |
| Cloud Scheduler | **3 jobs / month free** per billing account | **$0.10 / job / month** | [Cloud Scheduler Pricing](https://cloud.google.com/scheduler/pricing) (checked 2026-12-28) |

> **Index exemption:** Payloads are stored as gzipped `Bytes` in `payloadGz` (exempted from automatic single-field indexing in `firestore.indexes.json`). Reference: [Single-field exemptions](https://firebase.google.com/docs/firestore/query-data/index-overview#exemptions) (checked 2026-12-28).

## Real Measured Document Sizes (`payloadGz`, no row sparklines)

| Document | League | Items / Window | Raw JSON | `payloadGz` (Bytes) | REST base64 wire |
|---|---|---|---:|---:|---:|
| `latest/{league}` | SC | 695 items (48h anchor spk only) | 128,334 B | **26,968 B** | **35,958 B** |
| `latest/{league}` | HC | 624 items (48h anchor spk only) | 113,033 B | **19,850 B** | **26,467 B** |
| `state_hours/{league}_{h}` | SC | 1,723 traded direct tuples (1h) | 117,726 B | **21,940 B** | internal only |
| `state_hours/{league}_{h}` | HC | 467 traded direct tuples (1h) | 29,884 B | **5,966 B** | internal only |
| `today/{sc}_currency` | SC | 173 items, 16h (12h avg ≈ 23 KB gz) | 115,456 B | **31,227 B** | **41,636 B** |
| `today/{sc}_soulcores` | SC | 238 items, 16h | 146,770 B | **34,859 B** | **46,479 B** |
| `today/{sc}_*` (all 7 cats) | SC | 695 items, 16h | 441,707 B | **112,275 B** | — |
| `today/{hc}_*` (all 7 cats) | HC | 641 items, 16h | 350,593 B | **49,291 B** | — |
| `history/{sc}_{item}_{month}` | SC | `Fracturing Orb` 48h actual | 1,973 B | **754 B** | **1,006 B** |
| `history/{sc}_{item}_{month}` | SC | 720h / 1 mo (repeated sample) | 26,040 B | **2,257 B** | **3,010 B** |
| `history/{hc}_{item}_{month}` | HC | 720h / 1 mo (repeated sample) | 23,883 B | **2,227 B** | **2,970 B** |
| `daily/{league}_{item}` | SC / HC | 120 days | 6,341 B | **742 B** | **990 B** |

*(Item icons in `public/icons/`: 653 WebP files, max 108 px, q=78 -> **3,171,792 B** total, **4,857 B** avg; downloaded once and cached long-term.)*

## Measured Phase 4.5 Vite Build Sizes (`vite v8.4.6`)

| Asset | Raw | Gzip / wire | Notes |
|---|---:|---:|---|
| `index.html` + `format.css` + `format.js` + `index.js` | 78,716 B | **22.05 KB** | Start-page shell (`format.js` 14.22 KB incl. icon map) |
| `item.html` + `item.js` (extra on item page) | 18,066 B | **6.92 KB** | Chart + compare + unit/span controls + short slugs |
| `how.html` + `how.js` | 3,098 B | **1.47 KB** | Shared `format.css` + `format.js` |
| `stix-two-text-latin-400-normal.woff2` | 19,100 B | **19.10 KB** | Latin-only fallback (Windows uses built-in Sitka) |
| First ~24 visible icons (cold visit) | ~117 KB | **~117 KB** | `public/icons/*.webp`, lazy-loaded below the fold |

**Start-page budget check (code + data, excl. fonts & icons):** `22.05 KB` code + `26.97 KB` `latest/{sc}` `payloadGz` = **`49.02 KB`** (under the `200 KB` limit; `68.12 KB` counting STIX Two Text latin-400).

## Exact Measured Collector IO (Emulator `IoCounter`, SC + HC, `WINDOW_HOURS = 48`)

| Scenario | Writes | Reads | Deletes | % of 20k write / 50k read daily cap |
|---|---:|---:|---:|---|
| **24 hourly runs + 1 UTC day rollover** | **3,168** | **5,557** | 0 (48 steady state) | **15.8%** writes / **11.1%** reads |
| **48-hour catch-up (2 UTC rollovers)** | **6,110** | **5,481** | 0 | **30.6%** writes / **11.0%** reads |
| **Full-league single-pass backfill (404 h, 17 d)** | **2,835** | **0** | 0 | **14.2%** writes / **0%** reads |

- Hourly ticks write ONLY `latest`, `today`, `state_hours`, and `meta`.
- `WINDOW_HOURS = 48` keeps the full trailing 24h anchor window for `hourId - 24h` so 24h changes and Rising/Falling movers are accurate.
- `history` and `daily` are flushed **once per completed UTC day** from `today`, before `today` rolls over.

## Traffic Comparison: 100 / 1,000 / 10,000 Visitors / Day (REST + `DecompressionStream`)

> **Changed after these measurements.** The browser no longer drops its copies at `:00` UTC, which was before new prices were published. `latest` is asked for again once the next hour can be out (1 minute after it closes), `today` is kept until `latest` moves on, `history` until the next UTC day and closed months for good. An open, visible tab asks for `latest` by itself: every 2 minutes from then until the new hour arrives, usually about 6 reads an hour. An item priced in Divine or Chaos also reads the `history` of the three orb rates (3 small documents, once per UTC day). The site no longer reads `daily`: day and week candles are built from `history`. The tables below were not measured again.

Per visit assumption: 1 start-page view (`latest` = `36 KB` base64) + 2 item-page views (`today/currency` 12h avg ≈ `31 KB` base64 + `history` ≈ `3 KB` base64), cached in browser until next `:00` UTC (`1.2×` fetches/visit). Hosting transfer uses real measured Phase 4.5 build sizes: **~165 KB** cold (`22.05` shell + `6.92` item + `19.10` STIX latin + `~117` first 24 icons) and **~0 KB** warm (immutable cache); tables below show blended `25%` cold ≈ **`~41 KB`/visit** plus the all-cold floor.

### Option 1 — Pure Firestore (`latest` + `today` + `history` via REST `payloadGz`)

| Metric / day | 100 visitors | 1,000 visitors | 10,000 visitors | Free-tier ceiling |
|---|---:|---:|---:|---|
| Reads (uncached: 5/visit + collector) | 6,053 | 10,553 | 55,553 | **~8,890 visitors/day** |
| Egress (uncached: `36 + 2×31 + 2×3 = 104 KB`/visit) | ~10 MB | ~104 MB | **~1.04 GB** | **~3,280 visitors/day** (10 GiB/mo!) |
| Reads (cached until `:00` UTC, `1.2×` fetches: ~2.4/visit + collector) | 5,793 | 7,953 | 29,553 | **~18,500 visitors/day** |
| Egress (cached until `:00` UTC: `1.2×(36+31) ≈ 80 KB`/visit) | ~8 MB | ~80 MB | **~800 MB** | **~4,260 visitors/day** (10 GiB/mo!) |

### Option 2 — Pure Static JSON on Firebase Hosting (gzipped, 24 deploys/day)

| Metric / day | 100 visitors | 1,000 visitors | 10,000 visitors | Free-tier ceiling |
|---|---:|---:|---:|---|
| Hosting deploys/day | 24 | 24 | 24 | Needs release retention limit |
| Firestore reads | 0 | 0 | 0 | never |
| Hosting transfer (78 KB data + ~43 KB blended shell/icons = ~121 KB/visit) | ~12 MB | ~121 MB | **~1.21 GB** | **~2,975 visitors/day** (~1,440 all-cold, 360 MB/day!) |

### Option 3 — Hybrid (Recommended: `latest` + `today` + `meta` in Firestore gzip `Bytes`; closed months as static JSON on Hosting)

| Metric / day | 100 visitors | 1,000 visitors | 10,000 visitors | Free-tier ceiling |
|---|---:|---:|---:|---|
| Firestore reads (cached until `:00` UTC, ~2.4/visit + collector) | 5,793 | 7,953 | 29,553 | **~18,500 visitors/day** |
| Firestore egress (`1.2× (36 + 31) ≈ 80 KB`/visit) | **~8 MB** | **~80 MB** | **~800 MB** | **~4,260 visitors/day** (10 GiB/mo!) |
| Hosting transfer (~43 KB blended shell/icons + 2×2.3 KB static `history` = ~48 KB/visit) | ~4.8 MB | ~48 MB | **~480 MB** | **~7,500 visitors/day** (~2,030 all-cold, 360 MB/day!) |
| Hosting deploys/day | 0 (1/mo) | 0 (1/mo) | 0 (1/mo) | never |

Moving to gzip `payloadGz` + dropping unused row sparklines raised the Firestore egress free ceiling from **~1,040** to **~4,260 visitors/day** (and `latest/{sc}` wire size fell **8×** from `297 KB` raw to `36 KB` base64).
