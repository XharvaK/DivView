# Phase 3 Cost & Architecture Table — Firestore vs Static JSON

Checked on **2026-12-28** against official Google/Firebase documentation.

## Official Free Limits

| Service | Free quota | Overage (Blaze) | Source |
|---|---|---|---|
| Cloud Firestore reads | **50,000 / day** | billed per 100k | [Firestore Pricing](https://firebase.google.com/docs/firestore/pricing) (checked 2026-12-28) |
| Cloud Firestore writes | **20,000 / day** | billed per 100k | [Firestore Pricing](https://firebase.google.com/docs/firestore/pricing) (checked 2026-12-28) |
| Cloud Firestore deletes | **20,000 / day** | billed per 100k | [Firestore Pricing](https://firebase.google.com/docs/firestore/pricing) (checked 2026-12-28) |
| Cloud Firestore storage | **1 GiB** total | billed per GiB/mo | [Firestore Pricing](https://firebase.google.com/docs/firestore/pricing) (checked 2026-12-28) |
| Cloud Firestore egress | **10 GiB / month** | billed per GiB | [Firestore Pricing](https://firebase.google.com/docs/firestore/pricing) (checked 2026-12-28) |
| Firestore doc & index limits | **1 MiB / doc**, **40,000 index entries / doc** | hard limit | [Firestore Quotas](https://firebase.google.com/docs/firestore/quotas) (checked 2026-12-28) |
| Firebase Hosting storage | **10 GB** (retains old releases unless limited) | $0.026/GB (GUESS — verify before Blaze) | [Firebase Pricing](https://firebase.google.com/pricing) (checked 2026-12-28) |
| Firebase Hosting transfer | **360 MB / day** (~10.8 GB/mo, enforced **daily**) | **$0.15 / GB** | [Firebase Pricing](https://firebase.google.com/pricing) (checked 2026-12-28) |
| Cloud Scheduler | **3 jobs / month free** per Google billing account | **$0.10 / job / month** | [Cloud Scheduler Pricing](https://cloud.google.com/scheduler/pricing) (checked 2026-12-28) |

> **Index exemption rule:** Firestore automatically creates ascending + descending single-field index entries for every nested field inside a map, which wastes space and counts toward the **40,000 index entries/doc** limit. Exempt large unqueried map/array payload fields in `firestore.indexes.json` (`fieldOverrides` -> `exempt: true`), or store compact arrays/JSON strings so each document stays well under 100 index entries. Reference: [Managing Indexes — Single-field exemptions](https://firebase.google.com/docs/firestore/query-data/index-overview#exemptions) (checked 2026-12-28).

## Measured & Estimated Payload Sizes

- Start page `latest/{league}` (all ~680 SC / ~360 HC items + sparkline + anchors + movers): **~110 KB raw / ~28 KB gzip** (GUESS scaled from 46-row `designs/real-data.js` = 186 KB incl. 6 full 48h featured series).
- Item chart `today/{league}_{category}` (running UTC day, up to 24h): **~26 KB raw / ~7 KB gzip** per hour slice; ~100–250 KB compact per category/day.
- Closed month static JSON `history/{league}_{item}_{YYYY-MM}.json` (720h of `[t, pEx, volDiv, flags]`): **~12 KB raw / ~4 KB gzip** per item.
- Static app shell (JS + CSS + Vollkorn 500 woff2, excluding lazy icons): **~95 KB gzip** (budget target: < 200 KB).
- Lazy item icons (`public/icons/`, 651 unique WebP files): ~2.9 MB total in storage; typical start-page visit loads ~40–50 visible icons (~180–220 KB once, cached long-term by browser).

## Collector Writes / Day (2 leagues: SC + HC)

| Doc | Writes/hr | Writes/day |
|---|---:|---:|
| `latest/{league}` (2 docs) | 2 | 48 |
| `today/{league}_{category}` (~6 categories × 2 leagues) | 12 | 288 |
| `meta/collector` | 1 | 24 |
| `daily/{league}_{item}` (once/day, ~1,100 items) | — | ~1,100 |
| `history/{league}_{item}_{month}` (if in Firestore, once/day) | — | ~1,100 |
| **Total collector writes (Hybrid)** | **15/h** | **~1,460 / day** (7.3% of 20,000 free limit) |

*(Note: closed monthly history written as static JSON on Hosting costs **0 Firestore writes** and **0 Firestore reads** for all historical chart views.)*

## Daily Traffic Comparison: 100 / 1,000 / 10,000 Visitors

Assumptions per visitor: 1 start-page visit + 2 item-page views (with **1 returning refresh** for uncached scenarios). App shell (~95 KB gzip) + visible icons (~200 KB on first cold load, ~0 KB on repeat visit) assumed ~150 KB Hosting transfer averaged across cold/warm browsers.

### Option 1 — Pure Firestore (`latest` + `today` + `history` in Firestore)

| Metric (per day) | 100 visitors | 1,000 visitors | 10,000 visitors | Leaves free tier at |
|---|---:|---:|---:|---|
| Reads (no browser cache: 1 `latest` + 2 `history` + 2 `today` = 5/visit) | 500 + 24 collector = **524** | **5,024** | **50,024** | **~9,995 visitors/day** |
| Reads (cached until next `:00` UTC, 1.3× fetches/visit avg = ~2.6/visit) | **284** | **2,624** | **26,024** | **~19,200 visitors/day** |
| Collector writes | 2,560 | 2,560 | 2,560 | never (20k cap) |
| Firestore egress (~35 KB/read avg) | ~18 MB | ~175 MB | ~1.75 GB (~52 GB/mo) | **~1,900 visitors/day** (10 GiB/mo cap!) |

*Hidden trap:* Even with browser caching, Firestore's **10 GiB/month egress cap** (~340 MB/day) breaks around **~3,000–5,000 visitors/day**, well before the 50,000 read cap!

### Option 2 — Pure Static JSON on Firebase Hosting (24 deploys/day for `latest`)

| Metric (per day) | 100 visitors | 1,000 visitors | 10,000 visitors | Leaves free tier at |
|---|---:|---:|---:|---|
| Hosting deploys/day | 24 | 24 | 24 | **Requires `versionRetentionCount` cap** (e.g. keep last 5 releases, else 24 × ~15 MB/mo grows past 10 GB storage!) |
| Firestore reads | **0** | **0** | **0** | never |
| Hosting transfer (150 KB shell/icons + 28 KB `latest` + 2×8 KB item = ~194 KB/visit) | **~19 MB/day** | **~194 MB/day** | **~1,940 MB/day** | **~1,850 visitors/day** (360 MB/day cap; Blaze overage ~$0.24/day at 10k) |

### Option 3 — Hybrid (Recommended)

- **`latest/{league}` + `today/{league}_{category}` + `meta/collector` in Firestore**, cached in the browser (`localStorage`/`IndexedDB`) until the next `:00` UTC boundary (no deploy needed every hour!).
- **Closed monthly history (`history/*.json`) + static app/icons on Firebase Hosting** (deployed **once per month** or on code change — **not** 24×/day!).

| Metric (per day) | 100 visitors | 1,000 visitors | 10,000 visitors | Leaves free tier at |
|---|---:|---:|---:|---|
| Firestore reads (1 `latest` + 1 `today`, cached until `:00` UTC; ~1.2× fetch/visit) | **144** | **1,224** | **12,024** | **~41,500 visitors/day** |
| Collector writes | ~1,460 | ~1,460 | ~1,460 | never (20k cap) |
| Firestore egress (~28 KB `latest` raw? ~110 KB uncompressed in SDK = **~110 KB** per cold read) | ~11 MB/day | ~110 MB/day | ~1.1 GB/day | **~3,000 visitors/day** (10 GiB/mo cap!) |
| Hosting transfer (150 KB shell/icons + 2×4 KB static history = ~158 KB/visit) | **~16 MB/day** | **~158 MB/day** | **~1,580 MB/day** | **~2,280 visitors/day** (360 MB/day cap) |
| Hosting deploys/day | 0 (1/month) | 0 (1/month) | 0 (1/month) | never |

**Bottom line:** On **Spark (free, no card)** with GitHub Actions running the hourly collector, the Hybrid layout stays comfortably free up to **~2,000–2,500 visitors/day** with zero daily Hosting deploys. Moving `latest` to Cloudflare/R2 or Blaze Hosting ($0.15/GB overage) only matters above ~2,300 visitors/day.

> **Blaze note:** Cloud Scheduler gives 3 jobs free/month per billing account, then $0.10/job/month. A budget alert notifies by email but **does not stop spending** automatically.
