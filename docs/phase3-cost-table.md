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

## Exact Measured Collector IO (Emulator `IoCounter`, SC + HC)

| Scenario | Writes | Reads | Deletes | % of 20k write / 50k read daily cap |
|---|---:|---:|---:|---|
| **24 hourly runs + 1 UTC day rollover** | **3,164** | **4,353** | 0 (48 steady state) | **15.8%** writes / **8.7%** reads |
| **48-hour catch-up (2 UTC rollovers)** | **6,102** | **5,425** | 0 | **30.5%** writes / **10.9%** reads |

- Hourly ticks write ONLY `latest`, `today`, `state_hours`, and `meta`.
- `history` and `daily` are flushed **once per completed UTC day** from `today`, before `today` rolls over.

## Traffic Comparison: 100 / 1,000 / 10,000 Visitors / Day (REST + `DecompressionStream`)

Per visit assumption: 1 start-page view (`latest` = `36 KB` base64) + 2 item-page views (`today/currency` 12h avg ≈ `31 KB` base64 + `history` ≈ `3 KB` base64), cached in browser until next `:00` UTC (`1.2×` fetches/visit). Shell + Vollkorn 500 woff2 + cached/cold icons measured after Phase 4 build (~150 KB Hosting avg **GUESS** below until build).

### Option 1 — Pure Firestore (`latest` + `today` + `history` via REST `payloadGz`)

| Metric / day | 100 visitors | 1,000 visitors | 10,000 visitors | Free-tier ceiling |
|---|---:|---:|---:|---|
| Reads (uncached: 5/visit + collector) | 4,853 | 9,353 | 54,353 | **~9,130 visitors/day** |
| Egress (uncached: `36 + 2×31 + 2×3 = 104 KB`/visit) | ~10 MB | ~104 MB | **~1.04 GB** | **~3,280 visitors/day** (10 GiB/mo!) |
| Reads (cached until `:00` UTC, `1.2×` fetches: ~2.4/visit + collector) | 4,593 | 6,753 | 28,353 | **~19,000 visitors/day** |
| Egress (cached until `:00` UTC: `1.2×(36+31) ≈ 80 KB`/visit) | ~8 MB | ~80 MB | **~800 MB** | **~4,260 visitors/day** (10 GiB/mo!) |

### Option 2 — Pure Static JSON on Firebase Hosting (gzipped, 24 deploys/day)

| Metric / day | 100 visitors | 1,000 visitors | 10,000 visitors | Free-tier ceiling |
|---|---:|---:|---:|---|
| Hosting deploys/day | 24 | 24 | 24 | Needs release retention limit |
| Firestore reads | 0 | 0 | 0 | never |
| Hosting transfer (27 KB `latest` + 2×23 KB `today` + 2×2.3 KB `hist` = 78 KB + ~150 KB shell/icons **GUESS**) | ~23 MB | ~228 MB | **~2.28 GB** | **~1,580 visitors/day** (360 MB/day!) |

### Option 3 — Hybrid (Recommended: `latest` + `today` + `meta` in Firestore gzip `Bytes`; closed months as static JSON on Hosting)

| Metric / day | 100 visitors | 1,000 visitors | 10,000 visitors | Free-tier ceiling |
|---|---:|---:|---:|---|
| Firestore reads (cached until `:00` UTC, ~2.4/visit + collector) | 4,593 | 6,753 | 28,353 | **~19,000 visitors/day** |
| Firestore egress (`1.2× (36 + 31) ≈ 80 KB`/visit) | **~8 MB** | **~80 MB** | **~800 MB** | **~4,260 visitors/day** (10 GiB/mo!) |
| Hosting transfer (~150 KB shell/icons **GUESS** + 2×2.3 KB static `history`) | ~15.5 MB | ~155 MB | **~1.55 GB** | **~2,320 visitors/day** (360 MB/day!) |
| Hosting deploys/day | 0 (1/mo) | 0 (1/mo) | 0 (1/mo) | never |

Moving to gzip `payloadGz` + dropping unused row sparklines raised the Firestore egress free ceiling from **~1,040** to **~4,260 visitors/day** (and `latest/{sc}` wire size fell **8×** from `297 KB` raw to `36 KB` base64).
