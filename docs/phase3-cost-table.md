# Phase 3 Cost & Architecture Table — Measured Document Sizes

Measured on **2026-12-28** from real cached GGG hours (`Conquerors of Wraeclast` + `HC Conquerors of Wraeclast`) via `node src/collector/measure-docs.ts`.

## Official Free Limits

| Service | Free quota | Overage (Blaze) | Source |
|---|---|---|---|
| Cloud Firestore reads | **50,000 / day** | billed per 100k | [Firestore Pricing](https://firebase.google.com/docs/firestore/pricing) (checked 2026-12-28) |
| Cloud Firestore writes | **20,000 / day** | billed per 100k | [Firestore Pricing](https://firebase.google.com/docs/firestore/pricing) (checked 2026-12-28) |
| Cloud Firestore deletes | **20,000 / day** | billed per 100k | [Firestore Pricing](https://firebase.google.com/docs/firestore/pricing) (checked 2026-12-28) |
| Cloud Firestore storage | **1 GiB** total | billed per GiB/mo | [Firestore Pricing](https://firebase.google.com/docs/firestore/pricing) (checked 2026-12-28) |
| Cloud Firestore egress | **10 GiB / month** (~341 MB/day avg) | billed per GiB | [Firestore Pricing](https://firebase.google.com/docs/firestore/pricing) (checked 2026-12-28) |
| Firestore doc & index limits | **1 MiB / doc**, **40,000 index entries / doc** | hard limit | [Firestore Quotas](https://firebase.google.com/docs/firestore/quotas) (checked 2026-12-28) |
| Firebase Hosting storage | **10 GB** (retains old releases unless limited) | verify before Blaze | [Firebase Pricing](https://firebase.google.com/pricing) (checked 2026-12-28) |
| Firebase Hosting transfer | **360 MB / day** (~10.8 GB/mo, enforced **daily**) | **$0.15 / GB** | [Firebase Pricing](https://firebase.google.com/pricing) (checked 2026-12-28) |
| Cloud Scheduler | **3 jobs / month free** per Google billing account | **$0.10 / job / month** | [Cloud Scheduler Pricing](https://cloud.google.com/scheduler/pricing) (checked 2026-12-28) |

> **Index exemption rule:** Large unqueried fields are stored inside a single JSON string field `payload`, and `firestore.indexes.json` explicitly disables single-field indexing on `payload` across `latest`, `today`, `history`, `daily`, and `state_hours` (`indexes: []`). Reference: [Managing Indexes — Single-field exemptions](https://firebase.google.com/docs/firestore/query-data/index-overview#exemptions) (checked 2026-12-28).

## Real Measured Document Sizes (`measure-docs.ts`)

| Document | League | Items / Window | Raw size | Gzip size |
|---|---|---|---:|---:|
| `latest/{league}` | SC | 695 items (48h anchor + 24h item spark) | **187,301 B** | **55,595 B** |
| `latest/{league}` | HC | 624 items (48h anchor + 24h item spark) | **162,815 B** | **35,238 B** |
| `state_hours/{league}_{h}` (compact tuples) | SC | 1,723 traded direct tuples (1h) | **117,726 B** | **22,884 B** |
| `state_hours/{league}_{h}` (compact tuples) | HC | 467 traded direct tuples (1h) | **29,884 B** | **6,152 B** |
| `today/{sc}_currency` | SC | 173 items, 16h measured (24h ≈ 173 KB) | **115,456 B** | **32,660 B** |
| `today/{sc}_soulcores` | SC | 238 items, 16h measured (24h ≈ 220 KB) | **146,770 B** | **36,473 B** |
| `today/{sc}_*` (all 7 categories) | SC | 695 items, 16h measured (24h ≈ 663 KB) | **441,707 B** | **117,077 B** |
| `today/{hc}_*` (all 7 categories) | HC | 641 items, 16h measured (24h ≈ 526 KB) | **350,593 B** | **51,469 B** |
| `history/{sc}_{item}_{month}` | SC | `Fracturing Orb` 48h actual | **1,973 B** | **754 B** |
| `history/{sc}_{item}_{month}` | SC | 720h / 1 month (repeated sample; linear scale ~29.6 KB) | **26,040 B** | **2,399 B** |
| `history/{hc}_{item}_{month}` | HC | 720h / 1 month (repeated sample; linear scale ~26.4 KB) | **23,883 B** | **2,426 B** |
| `daily/{league}_{item}` | SC / HC | 120 days (full league) | **6,341 B** | **770 B** |

*(Fixed before writing: verbose raw `state_hours` was **1,675,657 B** — above Firestore's 1 MiB limit. Compact tuple encoding reduced it **14.2×** to **117,726 B**.)*

## Collector Writes / Day (SC + HC)

| Doc | Writes/hr | Writes/day |
|---|---:|---:|
| `latest/{league}` (2 docs) | 2 | 48 |
| `today/{league}_{category}` (7 categories × 2 leagues) | 14 | 336 |
| `state_hours/{league}_{hourId}` (2 docs, pruned >48h) | 2 | 48 (+48 deletes) |
| `meta/collector` (lock + advance + unlock) | 3 | 72 |
| `history/{league}_{item}_{month}` (if flushed once/hour) | ~1,319 | ~31,656 (**exceeds 20k/day!**) |
| `history` + `daily` (flushed **once/day** in production!) | — | **~2,640 / day** |
| **Total (with daily `history`/`daily` flush)** | **21/h** | **~3,144 / day** (15.7% of 20k cap) |

> **Important catch from real counts:** Updating `history` + `daily` every single hour for 1,319 items (SC+HC) would burn **~31,656 writes/day**, breaking Firestore's 20,000/day free cap! In production, the collector must run `writeHistoryAndDaily: false` during normal hourly ticks and flush `history` + `daily` once per UTC day (plus on backfill/catch-up day rollovers).

## Traffic Comparison: 100 / 1,000 / 10,000 Visitors / Day

Shell + self-hosted Vollkorn 500 font + warm/cold icon average on Hosting is marked **GUESS** (~150 KB/visit average until Phase 4 measures the real Vite build).
Firestore SDK egress uses measured uncompressed sizes (12h avg for `today/currency` ≈ 86 KB raw / ~24 KB gzip).

### Option 1 — Pure Firestore (all data in Firestore)

| Metric / day | 100 visitors | 1,000 visitors | 10,000 visitors | Free-tier ceiling |
|---|---:|---:|---:|---|
| Reads (uncached: 1 `latest` + 2 `today` + 2 `history` = 5/visit) | 500 | 5,000 | 50,000 | **~10,000 visitors/day** |
| Egress (uncached, `187 + 2×86 + 2×28 ≈ 415 KB`/visit) | ~42 MB | **~415 MB** | ~4.15 GB | **~820 visitors/day** (10 GiB/mo!) |
| Reads (cached until `:00` UTC, 1.2× fetches) | 280 | 2,800 | 28,000 | ~17,800 visitors/day |
| Egress (cached until `:00` UTC, ~330 KB/visit) | ~33 MB | ~330 MB | ~3.3 GB | **~1,030 visitors/day** (10 GiB/mo!) |

### Option 2 — Pure Static JSON on Firebase Hosting (gzipped, 24 deploys/day)

| Metric / day | 100 visitors | 1,000 visitors | 10,000 visitors | Free-tier ceiling |
|---|---:|---:|---:|---|
| Hosting deploys/day | 24 | 24 | 24 | Needs `versionRetentionCount` cap to stay <10 GB storage |
| Firestore reads | 0 | 0 | 0 | never |
| Hosting transfer (55.6 KB `latest` + 2×24 KB `today` + 2×2.4 KB `hist` = 108 KB gz + ~150 KB shell/icons **GUESS**) | ~26 MB | ~258 MB | **~2.58 GB** | **~1,395 visitors/day** (360 MB/day!) |

### Option 3 — Hybrid (`latest`+`today`+`meta` in Firestore cached until `:00`; closed months as static JSON on Hosting)

| Metric / day | 100 visitors | 1,000 visitors | 10,000 visitors | Free-tier ceiling |
|---|---:|---:|---:|---|
| Firestore reads (1.2× fetches of `latest` + `today`) | ~240 | ~2,400 | ~24,000 | ~20,800 visitors/day |
| Firestore egress (`1.2× (187 + 86) ≈ 328 KB`/visit) | ~33 MB | **~328 MB** | ~3.28 GB | **~1,040 visitors/day** (10 GiB/mo!) |
| Hosting transfer (~150 KB shell/icons **GUESS** + 2×2.4 KB static `history`) | ~15.5 MB | ~155 MB | **~1.55 GB** | **~2,320 visitors/day** (360 MB/day!) |
| Hosting deploys/day | 0 (1/mo) | 0 (1/mo) | 0 (1/mo) | never |

**Optimization for Phase 4:** Design C does not show sparklines on item rows in the start page table. Removing the 24h `spk` array from non-anchor items in `latest/{league}` will cut `latest/{sc}` from **187 KB raw (55.6 KB gz)** to roughly **~65–75 KB raw (~18 KB gz)** (**GUESS** — measure in Phase 4!), which raises the free Firestore egress ceiling to **~2,100–2,500 visitors/day** with zero daily Hosting deploys.
