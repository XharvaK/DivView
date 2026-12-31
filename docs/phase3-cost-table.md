# Phase 3 Cost & Architecture Table — Gzip Bytes & Real Emulator IO

Updated **2026-12-30** for the multi-market `FLAT_5SIG` format + daily `state_hours` docs (447h SC / 444h HC raw GGG hours via `node src/collector/measure-docs.ts` and `firebase emulators:exec --only firestore --project demo-divview "npm run test:phase3"`).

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

## Real Measured Document Sizes (`FLAT_5SIG` `payloadGz`, 2026-12-30)

| Document | League | Items / Window | Raw JSON | `payloadGz` (Bytes) | REST base64 wire |
|---|---|---|---:|---:|---:|
| `latest/{league}` | SC | 695 items (`dm`, `m`, 48h orb spk) | 195,940 B | **45,814 B** | **61,086 B** |
| `latest/{league}` | HC | 659 items (`dm`, `m`, 48h orb spk) | 174,516 B | **30,425 B** | **40,567 B** |
| `state_hours/{sc}_day_{d}` | SC | 24h interned direct markets | 981,864 B | **351,491 B** | internal only |
| `state_hours/{hc}_day_{d}` | HC | 24h interned direct markets | 235,316 B | **66,501 B** | internal only |
| `state_hours/{sc}_meta` | SC | rolling 168h seed | 242,081 B | **31,077 B** | internal only |
| `state_hours/{hc}_meta` | HC | rolling 168h seed | 192,262 B | **21,537 B** | internal only |
| `today/{sc}_currency` | SC | 173 items, 24h (12h avg ≈ 50 KB gz) | 307,466 B | **100,723 B** | **134,298 B** |
| `today/{sc}_soulcores` | SC | 238 items, 24h (largest category) | 385,879 B | **105,560 B** | **140,747 B** |
| `today/{sc}_*` (all 6 cats) | SC | 695 items, 24h | 1,163,094 B | **343,399 B** | — |
| `today/{hc}_currency` | HC | 171 items, 24h (largest HC cat; 12h avg ≈ 20 KB gz) | 227,284 B | **41,139 B** | **54,852 B** |
| `today/{hc}_*` (all 6 cats) | HC | 655 items, 24h | 760,054 B | **106,104 B** | — |
| `history/{sc}_{item}_{month}` | SC | `Regal Orb` 447h actual | 35,422 B | **11,629 B** | **15,506 B** |
| `history/{sc}_{item}_{month}` | SC | `Regal Orb` 720h / 1 mo | 56,834 B | **18,513 B** | **24,684 B** |
| `history/{sc}_{item}_{month}` | SC | 720h / 1 mo avg (n=70 sample) | — | **10,808 B** | **14,411 B** |
| `history/{hc}_{item}_{month}` | HC | 720h / 1 mo avg (n=67 sample; Regal 8,605 B) | — | **4,150 B** | **5,534 B** |
| `daily/{league}_{item}` | SC / HC | 120 days | 6,341 B | **736–741 B** | **982–988 B** |

*(Item icons in `public/icons/`: 653 WebP files, max 108 px, q=78 -> **3,171,792 B** total, **4,857 B** avg; downloaded once and cached long-term. Old single-market sizes before 2026-12-30: SC `latest` 27.0 KB gz, `today/soulcores` 51.7 KB gz, `history` 720h avg 5.6 KB gz; HC `latest` 19.9 KB gz, `today/currency` 24.9 KB gz.)*

## Exact Measured Collector IO & Monthly Collector Egress (SC + HC, 168h daily state docs)

| Scenario | Writes | Reads | Deletes | % of 20k write / 50k read daily cap |
|---|---:|---:|---:|---|
| **24 hourly runs + 1 UTC day rollover** | **3,218** | **3,755** | 0 | **16.1%** writes / **7.5%** reads |
| **48-hour catch-up (2 UTC rollovers)** | **6,206** | **5,599** | 0 | **31.0%** writes / **11.2%** reads |
| **Full-league single-pass backfill (447 h, emulator)** | **2,761** | **0** | 0 | **13.8%** writes / **0%** reads |

- **Collector Firestore egress (measured Admin SDK `bytesRead` per run, 8-day real GGG window `2026-12-23..2026-12-30`, SC + HC, 720 runs/month):**
  - **Before (no cache):** **`3,389,716 B` / hourly run** (`reads=40`, `writes=23`) = **`2.27 GiB/month`** (`81.4 MB/day` decimal).
  - **After (warm `.cache/state-days/` + `updatedAtMs` field mask):** **`539,166 B` / hourly run** (`reads=40`, `hits=14`, `misses=0`, `writes=23`) = **`0.36 GiB/month`** (`12.9 MB/day` decimal).
  - **Cold cache run (hour 10:00, no local copies):** `3,354,630 B` (`misses=14`).
  - **Saving:** **`2,850,550 B` / hourly run (`-84.1%`)** = **`1.91 GiB/month`** freed for visitors. Masked checks replace the 7 full reads per league, so total reads stay equal (`40` vs `40` on a warm cache; `+1` read only when a cached day's `updatedAtMs` changed).
  - **Daily rollover overhead (unchanged):** 1 daily UTC rollover (`history` + `daily` read for ~1,354 items ≈ `~9–11 MB/day` ≈ `0.27–0.32 GiB/month`).
  - **Total collector egress:** **`~2.54–2.59 GiB/month`** before → **`~0.63–0.68 GiB/month`** (`~22–23 MB/day`) after, leaving **`~9.3 GiB/month` (`~334 MB/day` decimal)** for visitors under the 10 GiB/month free tier.

*(Note: during the first 48 hours after switching from hourly `state_hours` without a backfill, `loadPriorStateHours` also reads any hours missing from daily docs out of the legacy hourly docs. Once 48h of daily docs exist or backfill completes, zero legacy reads happen.)*

### Safe Ways to Reduce Collector Egress

1. **Implemented (2026-12-31): Cache finished `state_hours` days in GitHub Actions cache.** Seven of the eight daily `state_hours` docs are finished UTC days. Each run verifies every cached day with a Firestore `fieldMask: ["updatedAtMs"]` read, re-fetching in full only on a miss or when `updatedAtMs` changed (for example after a daily gap retry). Cuts hourly run `bytesRead` from `3,389,716 B` to `539,166 B` (`-84.1%`, `~2.27 GiB/mo` → `~0.36 GiB/mo`).
2. **Not implemented yet: Compact closed daily state docs past 24h.** Only the trailing 24h needs raw volumes and `minR/maxR` for hourly pricing/unusual checks; older days (hours 25–168) only need `(itemIdx, market, volDiv)` for the 168h count and tie-break. Shrinking closed days removes most of the ~351 KB/day payload without any external cache.

## Traffic Comparison: 100 / 1,000 / 10,000 Visitors / Day (REST + `DecompressionStream`)

Per-visit baseline (same model as before, `1.2×` cached fetches/visit): 1 start-page view (`latest` SC = `61.1 KB` b64) + 2 item-page views (`today/currency` 12h avg ≈ `67.1 KB` b64 + 2× `history` avg `14.4 KB` b64; `SeriesStore` now loads **0** orb histories for direct charts and **1** for converted charts instead of 3).
- Cached `today` + `latest`: `1.2 × (61.1 + 67.1) = 153.8 KB/visit` (`~4.3 GiB/mo` @ 1k/day).
- Including `1.2×` `history` reads (cold day): `1.2 × (61.1 + 67.1 + 2 × 14.4) = 188.4 KB/visit` (`~5.3 GiB/mo` @ 1k/day).

### Pure Firestore (`latest` + `today` + `history` via REST `payloadGz`)

| Metric / day | 100 visitors | 1,000 visitors | 10,000 visitors | Free-tier ceiling (after ~0.66 GiB/mo collector) |
|---|---:|---:|---:|---|
| Reads (cached ~2.4/visit + 3,755 collector) | 3,995 | 6,155 | 27,755 | **~19,200 visitors/day** |
| Visitor egress (`154–188 KB`/visit) | ~15–19 MB | ~154–188 MB | **~1.54–1.88 GB** | — |
| Total egress (+ ~23 MB/day collector) | **~38–42 MB** | **~177–211 MB** | **~1.56–1.90 GB** | **~1,770–2,170 visitors/day** (`~334 MB/day` left) |
| Monthly total egress (30d) | ~1.1–1.2 GiB | **~5.2–6.2 GiB** | **~46–56 GiB** | **10 GiB / mo** |

### Hybrid (`latest` + `today` + `meta` in Firestore; closed months as static JSON on Hosting)

| Metric / day | 100 visitors | 1,000 visitors | 10,000 visitors | Free-tier ceiling (after ~0.66 GiB/mo collector) |
|---|---:|---:|---:|---|
| Firestore reads (cached ~2.4/visit + collector) | 3,995 | 6,155 | 27,755 | **~19,200 visitors/day** |
| Firestore total egress (`154 KB`/visit + ~23 MB/day collector) | **~38 MB** | **~177 MB** | **~1.56 GB** | **~2,170 visitors/day** (`10 GiB/mo`!) |
| Hosting transfer (~43 KB blended shell/icons + 2×10.8 KB static `history` ≈ 65 KB/visit) | ~6.5 MB | ~65 MB | **~650 MB** | **~5,500 visitors/day** (`360 MB/day`!) |
| Hosting deploys/day | 0 (1/mo) | 0 (1/mo) | 0 (1/mo) | never |

*(Previously, before the `FLAT_5SIG` format and daily state egress were counted, the Firestore egress ceiling was estimated at **~4,260 visitors/day**. After counting multi-market payloads and adding the finished-day collector cache (`~0.66 GiB/mo` collector egress vs `~2.6 GiB/mo` uncached), the free-tier ceiling is **~1,770–2,170 visitors/day** — ~1,000 visitors/day fits comfortably inside all free quotas.)*

