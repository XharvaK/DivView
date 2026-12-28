# DivView Phase 1 Report — Data First

Measured on 2026-12-28 from Grinding Gear Games' public Currency Exchange feed (`https://web.poecdn.com/api/currency-exchange/poe2/{id}`), RePoE (`https://repoe-fork.github.io/poe2/base_items.min.json`), and one cached snapshot of poe.ninja (`https://poe.ninja/poe2/api/economy/exchange/current/overview`).

- **48-hour window:** `2026-12-26T16:00:00.000Z` to `2026-12-28T15:00:00.000Z` (48/48 hours, **0 chain breaks**).
- **Latest hour size:** `4.185.839` B unpacked, `234.654` B gzip (5,000 total markets across all leagues).
- **Non-private leagues seen:** Conquerors of Wraeclast, Early Access, HC Conquerors of Wraeclast, HC Early Access, Standard.
- **Exact league starts (binary-searched):**
  - `Conquerors of Wraeclast`: prev hour `2026-12-11 20:00Z` = 0 markets; first markets `2026-12-11T21:00:00Z` (18 markets); first traded `2026-12-11T22:00:00Z`.
  - `HC Conquerors of Wraeclast`: prev hour `2026-12-11 23:00Z` = 0 markets; first markets `2026-12-12T00:00:00Z` (16 markets); first traded `2026-12-12T00:00:00Z`.
- **RePoE names (`data/items.json`):** 5,957 total keys trimmed to 1,871 entries (`201,612` B compact). **720/720 observed SC+HC item IDs mapped (0 unknown IDs).** Note: 27 duplicate display names exist (e.g., `Orb of Extraction` has both `Bench` and `Currency` IDs).

## 1. League Overview (48h)

| Metric | Conquerors of Wraeclast (SC) | HC Conquerors of Wraeclast (HC) |
|---|---:|---:|
| Markets / hour (min / med / max) | 3412 / 3884 / 4239 | 578 / 654 / 741 |
| Zero-trade markets / hour (min / med / max) | 1161 / 1431 / 1677 | 173 / 219 / 273 |
| Distinct items (all 48h) | 718 | 681 |
| Ever directly priced vs Div/Chaos/Ex | 695 | 648 |
| Traded ONLY in non-anchor pairs (2-hop candidates) | **0** | **0** |
| Divine / Exalted (min / med / max) | 338.76 / 363.16 / 389.71 | 130.12 / 146.74 / 164.99 |
| Chaos / Exalted (min / med / max) | 15.09 / 16.62 / 19.12 | 5.62 / 6.38 / 6.91 |
| Divine / Chaos (min / med / max) | 19.38 / 23.37 / 25.41 | 19.59 / 22.73 / 24.50 |
| Anchor triangle gap % (min / med / max) | -3.13% / 5.18% / 12.28% | -17.77% / -1.70% / 17.58% |
| Multi-market max/min ratio (med / p90) | 2.18x / 14.95x | 1.66x / 5.54x |

Every single traded item across all 48 hours in both SC and HC has at least one direct anchor market against Divine, Chaos, or Exalted (`neverDirectCount = 0`). No 2-hop pricing is needed.

## 2. Empirical Reliability Curves & Derived Trust Limits

### Curve A1 — Hour-to-Hour Jump (Exalted price) vs `min(volume in Divine)` (ALL pairs)

#### SC (n = 31,592 pairs)

| Volume | n | Median % | p75 % | p90 % |
|---|---:|---:|---:|---:|
| <0.1 | 3036 | 75.0% | 111.0% | 1175.5% |
| 0.1-0.25 | 1595 | 46.3% | 97.7% | 521.0% |
| 0.25-0.5 | 1441 | 44.6% | 91.8% | 403.9% |
| 0.5-1 | 1552 | 42.9% | 89.8% | 351.5% |
| 1-2 | 2341 | 29.1% | 76.5% | 217.5% |
| 2-5 | 3589 | 21.9% | 61.7% | 144.8% |
| 5-10 | 2309 | 14.1% | 32.8% | 69.6% |
| 10-25 | 2389 | 10.2% | 20.7% | 41.5% |
| 25-100 | 3685 | 6.6% | 12.9% | 23.3% |
| 100+ | 9655 | 3.0% | 6.0% | 10.6% |

#### HC (n = 13,003 pairs)

| Volume | n | Median % | p75 % | p90 % |
|---|---:|---:|---:|---:|
| <0.1 | 2189 | 22.2% | 66.7% | 150.0% |
| 0.1-0.25 | 1610 | 20.0% | 50.0% | 93.7% |
| 0.25-0.5 | 1272 | 22.2% | 47.4% | 90.7% |
| 0.5-1 | 1334 | 18.2% | 36.9% | 69.2% |
| 1-2 | 1582 | 15.8% | 34.6% | 68.1% |
| 2-5 | 1720 | 12.7% | 26.6% | 49.1% |
| 5-10 | 1124 | 10.5% | 19.6% | 33.8% |
| 10-25 | 1159 | 8.4% | 15.8% | 24.1% |
| 25-100 | 793 | 6.1% | 10.8% | 17.5% |
| 100+ | 220 | 2.9% | 7.2% | 11.4% |

### Curve A3 — Hour-to-Hour Jump (Same Anchor Only) vs `min(volume in Divine)`

#### SC same-anchor only

| Volume | n | Median % | p75 % | p90 % |
|---|---:|---:|---:|---:|
| <0.1 | 1694 | 15.5% | 50.0% | 100.0% |
| 0.1-0.25 | 933 | 12.5% | 33.3% | 64.3% |
| 0.25-0.5 | 786 | 11.7% | 30.0% | 57.1% |
| 0.5-1 | 875 | 14.2% | 31.5% | 57.6% |
| 1-2 | 1448 | 13.5% | 27.7% | 49.8% |
| 2-5 | 2440 | 13.1% | 24.7% | 41.0% |
| 5-10 | 1732 | 10.0% | 19.5% | 31.0% |
| 10-25 | 1975 | 8.1% | 15.0% | 24.0% |
| 25-100 | 3272 | 5.5% | 10.6% | 17.2% |
| 100+ | 8924 | 2.2% | 4.8% | 8.8% |

#### HC same-anchor only

| Volume | n | Median % | p75 % | p90 % |
|---|---:|---:|---:|---:|
| <0.1 | 2050 | 19.8% | 57.2% | 112.0% |
| 0.1-0.25 | 1480 | 17.7% | 41.3% | 73.9% |
| 0.25-0.5 | 1142 | 18.0% | 37.6% | 64.2% |
| 0.5-1 | 1170 | 15.2% | 29.5% | 47.6% |
| 1-2 | 1339 | 13.0% | 27.4% | 50.0% |
| 2-5 | 1545 | 11.1% | 24.7% | 39.0% |
| 5-10 | 1054 | 10.0% | 18.5% | 33.3% |
| 10-25 | 1089 | 8.1% | 14.8% | 22.5% |
| 25-100 | 770 | 5.7% | 10.3% | 16.7% |
| 100+ | 220 | 3.1% | 6.0% | 10.9% |

### Curve A4 — Hour-to-Hour Jump (Exalted price) vs `min(volume in Exalted)`

#### SC (Exalted volume)

| Volume | n | Median % | p75 % | p90 % |
|---|---:|---:|---:|---:|
| <10 | 1391 | 90.7% | 353.6% | 1559.7% |
| 10-50 | 2100 | 50.1% | 97.9% | 676.6% |
| 50-150 | 2190 | 43.7% | 94.4% | 438.6% |
| 150-500 | 3106 | 37.9% | 87.0% | 298.8% |
| 500-1500 | 4024 | 24.8% | 66.9% | 170.9% |
| 1500-5000 | 3866 | 14.6% | 33.5% | 72.0% |
| 5000-20000 | 3366 | 8.1% | 16.2% | 30.7% |
| 20000+ | 11549 | 3.4% | 6.9% | 12.3% |

#### HC (Exalted volume)

| Volume | n | Median % | p75 % | p90 % |
|---|---:|---:|---:|---:|
| <10 | 1587 | 21.4% | 69.5% | 197.3% |
| 10-50 | 2742 | 21.3% | 51.0% | 94.4% |
| 50-150 | 2260 | 18.7% | 41.8% | 82.0% |
| 150-500 | 2474 | 14.8% | 30.7% | 58.9% |
| 500-1500 | 1826 | 10.9% | 20.9% | 35.9% |
| 1500-5000 | 1360 | 7.8% | 14.7% | 23.5% |
| 5000-20000 | 609 | 5.7% | 10.3% | 16.6% |
| 20000+ | 145 | 2.5% | 6.6% | 9.9% |

### Curve B1 — Cross-Market Disagreement vs Secondary Market Volume (Divine)

SC reference `M1 >= 5 Div`, HC reference `M1 >= 1 Div`. Note that even liquid pairs carry the anchor triangle spread (SC med `+5.18%`, max `+12.28%`; HC `-17.77%` to `+17.58%`).

#### SC (n = 33,592 pairs)

| Volume | n | Median % | p75 % | p90 % |
|---|---:|---:|---:|---:|
| <0.1 | 19 | 98.9% | 99.9% | 100.0% |
| 0.1-0.25 | 40 | 87.9% | 95.2% | 98.7% |
| 0.25-0.5 | 110 | 80.3% | 89.1% | 95.1% |
| 0.5-1 | 278 | 71.1% | 90.3% | 96.3% |
| 1-2 | 1874 | 69.3% | 108.4% | 281.3% |
| 2-5 | 4441 | 56.8% | 95.4% | 224.9% |
| 5-10 | 3998 | 41.4% | 66.7% | 124.5% |
| 10-25 | 5228 | 28.7% | 44.7% | 63.3% |
| 25-100 | 8402 | 19.7% | 31.0% | 42.8% |
| 100+ | 9202 | 6.4% | 15.5% | 24.2% |

#### HC (n = 3,538 pairs)

| Volume | n | Median % | p75 % | p90 % |
|---|---:|---:|---:|---:|
| <0.1 | 203 | 75.6% | 98.2% | 205.4% |
| 0.1-0.25 | 310 | 79.6% | 110.3% | 211.3% |
| 0.25-0.5 | 308 | 69.6% | 91.2% | 170.2% |
| 0.5-1 | 459 | 50.6% | 80.1% | 122.3% |
| 1-2 | 893 | 42.2% | 91.7% | 229.1% |
| 2-5 | 725 | 22.8% | 44.0% | 88.8% |
| 5-10 | 295 | 15.1% | 25.9% | 42.1% |
| 10-25 | 241 | 12.1% | 18.0% | 27.8% |
| 25-100 | 104 | 10.6% | 18.7% | 24.1% |
| 100+ | 0 | —% | —% | —% |

### Fine-Grained Threshold Readout (Non-Anchor Items, All Markets)

| Bucket (Div/h) | SC n | SC switch % | SC med | SC p90 | HC n | HC switch % | HC med | HC p90 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 0–1 | 7,624 | 43.8% | 54.2% | 656.6% | 6,405 | 8.8% | 20.2% | 98.6% |
| 1–5 | 5,930 | 34.4% | 24.2% | 174.1% | 3,302 | 12.7% | 13.9% | 57.0% |
| 5–10 | 2,309 | 25.0% | 14.1% | 69.6% | 1,124 | 6.2% | 10.5% | 33.6% |
| 10–15 | 1,111 | 20.6% | 11.7% | 50.5% | 551 | 4.2% | 8.4% | 25.2% |
| 15–25 | 1,278 | 14.5% | 8.9% | 33.0% | 608 | 7.7% | 8.4% | 23.1% |
| 25–40 | 1,025 | 15.9% | 7.6% | 30.6% | 360 | 3.9% | **6.4%** | **18.9%** |
| 40–60 | 1,138 | 10.8% | 6.6% | 22.9% | 213 | 3.8% | **6.5%** | **18.2%** |
| 60–100 | 1,522 | 8.3% | **6.0%** | **18.7%** | 220 | 0.5% | 5.1% | 15.1% |
| 100–200 | 1,713 | 8.7% | 4.9% | 15.5% | 133 | 0.0% | 3.8% | 11.7% |
| 200–500 | 2,004 | 7.2% | 3.8% | 12.3% | 86 | 0.0% | 2.1% | 9.2% |
| 500+ | 5,938 | 7.4% | 2.5% | 8.1% | 1 | 0.0% | 2.4% | 2.4% |

**Derived "solid" thresholds** (same reliability target in both leagues: marginal bucket **median h2h jump <= 6.5% AND p90 <= 20%**):
- **SC (`Conquerors of Wraeclast`): `>= 60 Div/hr`** (`~21,800 Ex/hr` at 363 Ex/Div). Latest hour: **268/678** non-anchor items solid (36.1% of 48h observations). Cumulative h2h: med `3.29%`, p90 `11.88%`.
- **HC (`HC Conquerors of Wraeclast`): `>= 25 Div/hr`** (`~3,700 Ex/hr` at 147 Ex/Div). Latest hour: **42/377** non-anchor items solid (9.3% of 48h observations). Cumulative h2h: med `5.48%`, p90 `16.54%`.
- Stricter alternative (`<= 6.0%` med): SC `60 Div/hr` (6.0% / 18.7%), HC `60 Div/hr` (5.1% / 15.1%, leaving only 22/377 HC items solid).

### Effect on Concrete Orbs (48 Hours)

#### SC (>= 60 Div/hr)

| Orb | Solid (h) | Thin (h) | Gap (h) | Med Vol (Div) | Med Vol (Ex) | Med Units | Med Jump | p90 Jump |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Mirror of Kalandra | 48 | 0 | 0 | 116081.5 | 42090598 | 48 | 2.0% | 3.9% |
| Hinekora's Lock | 48 | 0 | 0 | 79668.0 | 28947052 | 165 | 2.5% | 4.8% |
| Fracturing Orb | 48 | 0 | 0 | 12058.0 | 4519838 | 3813 | 2.4% | 6.7% |
| Perfect Chaos Orb | 48 | 0 | 0 | 20588.5 | 7529829 | 7053 | 2.4% | 5.9% |
| Perfect Exalted Orb | 48 | 0 | 0 | 19532.0 | 7173387 | 9163 | 2.0% | 3.9% |
| Orb of Annulment | 48 | 0 | 0 | 22797.0 | 8293974 | 60478 | 1.3% | 3.4% |
| Perfect Jeweller's Orb | 48 | 0 | 0 | 6050.1 | 2307826 | 16180 | 2.6% | 8.2% |
| Orb of Chance | 48 | 0 | 0 | 1062.0 | 398813 | 25734 | 2.7% | 8.6% |
| Vaal Orb | 48 | 0 | 0 | 1829.0 | 665991 | 140703 | 3.4% | 7.4% |
| Orb of Alchemy | 48 | 0 | 0 | 450.4 | 171876 | 115766 | 5.7% | 19.9% |
| Regal Orb | 48 | 0 | 0 | 126.1 | 47944 | 46979 | 10.2% | 36.0% |
| Artificer's Orb | 7 | 41 | 0 | 47.0 | 17630 | 10044 | 43.9% | 134.6% |
| Gemcutter's Prism | 48 | 0 | 0 | 431.1 | 168134 | 43553 | 4.0% | 9.7% |
| Lesser Jeweller's Orb | 0 | 48 | 0 | 1.0 | 379 | 816 | 48.6% | 1108.8% |
| Chance Shard | 0 | 48 | 0 | 1.3 | 495 | 325 | 12.1% | 92.4% |

#### HC (>= 25 Div/hr)

| Orb | Solid (h) | Thin (h) | Gap (h) | Med Vol (Div) | Med Vol (Ex) | Med Units | Med Jump | p90 Jump |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Mirror of Kalandra | 4 | 0 | 44 | 875.0 | 130273 | 1 | —% | —% |
| Hinekora's Lock | 15 | 0 | 33 | 185.0 | 27202 | 1 | 7.9% | 11.4% |
| Fracturing Orb | 48 | 0 | 0 | 75.5 | 11148 | 27 | 3.7% | 9.2% |
| Perfect Chaos Orb | 42 | 6 | 0 | 61.0 | 9370 | 25 | 5.1% | 15.9% |
| Perfect Exalted Orb | 48 | 0 | 0 | 114.0 | 16632 | 43 | 3.2% | 9.7% |
| Orb of Annulment | 44 | 4 | 0 | 46.0 | 6779 | 138 | 6.7% | 16.8% |
| Perfect Jeweller's Orb | 48 | 0 | 0 | 91.5 | 13466 | 68 | 3.8% | 9.3% |
| Orb of Chance | 2 | 46 | 0 | 8.4 | 1238 | 118 | 9.7% | 22.9% |
| Vaal Orb | 5 | 43 | 0 | 15.8 | 2333 | 605 | 8.5% | 21.8% |
| Orb of Alchemy | 0 | 48 | 0 | 2.7 | 422 | 691 | 15.7% | 46.5% |
| Regal Orb | 0 | 48 | 0 | 0.5 | 73 | 303 | 32.2% | 95.8% |
| Artificer's Orb | 0 | 48 | 0 | 0.5 | 78 | 117 | 23.9% | 76.7% |
| Gemcutter's Prism | 3 | 45 | 0 | 15.2 | 2261 | 384 | 8.0% | 27.8% |
| Lesser Jeweller's Orb | 0 | 47 | 1 | 0.1 | 8 | 31 | 20.0% | 181.5% |
| Chance Shard | 0 | 44 | 4 | 0.1 | 12 | 12 | 0.0% | 47.2% |

*(Note: `Artificer's Orb` in SC flips between Divine bulk at ~2.64 Ex and Chaos at ~1.19 Ex, causing 43.9% median h2h jumps despite 47 Div/hr volume; the 60 Div/hr threshold correctly marks it thin in most hours.)*

## 3. Surprises Found in the Real Data

1. **1-Divine bulk trade hijacking (SC):** Because the minimum Divine trade is 1 Divine (361 Ex in SC vs 147 Ex in HC), **730/32,631 (2.2%)** SC hourly records have `anchor=Divine, anchorVolume=1`, and **632 of those 730 (86.6%)** are **>2x higher** than their own Chaos/Exalt market (e.g., `Vaal Siphoner`: 40 units for 1 Div = 9.02 Ex vs 0.25 Ex in Exalt; `Lesser Jeweller's Orb`: 313 units for 1 Div = 1.15 Ex vs 0.037 Ex in Exalt). In HC only 121/450 (26.9%) are >2x higher.
2. **Persistent bulk premium even at high volume:** `Artificer's Orb` trades every hour across all three anchors at completely different prices: **0.77 Ex** (Exalt, ~25–33 Div/h), **1.0–1.2 Ex** (Chaos, ~33–50 Div/h), **2.5–2.8 Ex** (Divine, ~39–118 Div/h). `Regal Orb` and `Orb of Alchemy` show the same ordering (`Ex < Chaos < Div`).
3. **Anchor-switching explains SC's excess noise:** In Curve A3 (same anchor only), SC and HC match within ~0.5 percentage points at every bucket from 1 to 200 Div/h. Under single-hour top-volume switching, 43.8% of SC's 0–1 Div/h pairs flip anchors (vs 8.8% in HC), exploding SC p90 jump from 77% to **657%**.
4. **poe.ninja uses a ~6-hour VWAP ending 1 hour earlier:** Comparing poe.ninja to our 6h VWAP (`09:00Z–14:00Z`) yields **`divInEx = 346.34`** vs poe.ninja `346.3`, **`divInChaos = 19.58`** vs poe.ninja `19.58`, and **0.08% median error** across 32 liquid orbs (only 1 above 5%, excluding bulk-anchor diffs).
5. **Recommended pricing rule improvement (for Phase 3, after approval):** Ignore `anchor=Divine` when `anchorVolume < 5` (or pick a sticky anchor by **24h volume** instead of 1h volume, and prefer Chaos/Exalt when a cheap orb's unit price is well under 10 Ex).
6. **Zero 2-hop orphans:** 100% of actually traded items in SC and HC have direct Div/Chaos/Exalt markets.
7. **Duplicate names in RePoE:** 27 display names map to multiple IDs (e.g., `Orb of Extraction` has both `...Bench` and `...Currency`). Always key by internal ID, never display name.

## 4. poe.ninja Comparison (SC)

- **Our latest finished hour:** `2026-12-28 15:00Z` (`divInEx = 360.77`, `divInChaos = 19.70`, `chaosInEx = 18.97`, triangle gap `+3.59%`).
- **poe.ninja snapshot (fetched ONCE):** `2026-12-28T16:17:30.905Z`, HTTP `date: Mon, 28 Dec 2026 16:17:19 GMT`, `age: 298s`, approx built `2026-12-28T16:12:32.905Z`, `core.rates = {"exalted":346.3,"chaos":19.58}`.
- **Coverage:** 53/53 Currency lines matched (0 unmatched, 0 missing in 15:00Z after fixing `Orb of Extraction` duplicate ID). **25 within 5%**, **28 above 5%**.

### Differences > 5% (28 orbs)

| Orb | poe.ninja (Div) | Ours 15:00Z (Div) | Diff | 1h Vol (Div) | Our A / PN A | Best Lag | Explanation |
|---|---:|---:|---:|---:|---|---|---|
| Vaal Siphoner | 0.0004139 | 0.02500 | +5940.1% | 1.0 | div / exalted | -4h (105.3%) | Single 1-Div bulk trade (40 units) beats Exalt market (0.01 Div); poe.ninja stays on Exalt. |
| Lesser Jeweller's Orb | 0.00009956 | 0.003195 | +3109.0% | 1.0 | div / exalted | -0h (3109.0%) | Single 1-Div bulk trade (313 units) beats Chaos (0.41 Div) and Exalt (0.22 Div). |
| Vaal Arcanist's Infuser | 0.001505 | 0.009091 | +504.0% | 1.0 | div / exalted | -4h (26.3%) | Single 1-Div bulk trade (110 units) beats Chaos (0.91 Div) and Exalt (0.29 Div). |
| Artificer's Shard | 0.001189 | 0.005640 | +374.4% | 1.0 | chaos / exalted | -3h (27.3%) | Thin Chaos trade (20 C = 1.02 Div) + 1-Div bulk trade; poe.ninja stays on Exalt. |
| Yugul's Orb of Sacrifice | 0.01364 | 0.03331 | +144.2% | 1.1 | chaos / exalted | -1h (89.1%) | Thin Chaos trade (1.1 Div); poe.ninja pins Exalt over 6h window. |
| Scroll of Wisdom | 0.00002716 | 0.00004988 | +83.6% | 3.8 | chaos / exalted | -3h (1.5%) | Thin Chaos trade (3.8 Div) vs Exalt market; matches -3h at 1.5%. |
| Yaomac's Orb of Sacrifice | 0.1774 | 0.05938 | -66.5% | 3.1 | chaos / chaos | -4h (6.7%) | Thin Chaos market (3.1 Div, range 0.4–3.0 C/unit). |
| Transmutation Shard | 0.001805 | 0.0006930 | -61.6% | 0.0 | ex / exalted | -3h (4.4%) | Very thin Exalt market (<0.1 Div/h); matches -3h at 4.4%. |
| Regal Orb | 0.002566 | 0.003561 | +38.8% | 234.0 | div / chaos | -4h (0.6%) | Anchor switch to Div bulk (234 Div @ 1.28 Ex) vs Chaos (173 Div @ 1.12 Ex); matches -4h at 0.6%. |
| Orb of Alchemy | 0.003595 | 0.004159 | +15.7% | 770.0 | div / chaos | -3h (4.2%) | Anchor switch to Div bulk (770 Div @ 1.50 Ex) vs Chaos (613 Div @ 1.30 Ex); poe.ninja stays on Chaos. |
| Regal Shard | 0.0003046 | 0.0003465 | +13.7% | 0.0 | ex / exalted | -2h (0.0%) | Extremely thin Exalt market (<0.1 Div/h); matches -2h at 0.0%. |
| Perfect Chaos Orb | 3.870 | 3.413 | -11.8% | 34703.0 | div / divine | -3h (0.2%) | Price moved rapidly down vs poe.ninja 6h window (09–14Z); matches -3h at 0.2%. |
| Orb of Transmutation | 0.0008034 | 0.0008978 | +11.7% | 47.0 | div / chaos | -4h (0.2%) | Div bulk (47 Div) vs Chaos anchor on poe.ninja; matches -4h at 0.2%. |
| Orb of Augmentation | 0.0008061 | 0.0008899 | +10.4% | 73.3 | chaos / chaos | -5h (1.3%) | Rising Chaos/Ex & 6h lag; matches -5h at 1.3%. |
| Arcanist's Etcher | 0.005474 | 0.004923 | -10.1% | 102.7 | chaos / chaos | -1h (0.7%) | 6h lag + Div bulk bleed; matches -1h at 0.7%. |
| Perfect Regal Orb | 0.06634 | 0.05985 | -9.8% | 636.7 | chaos / chaos | -3h (1.2%) | 6h lag (09–14Z window); matches -3h at 1.2%. |
| Perfect Orb of Transmutation | 0.05506 | 0.04982 | -9.5% | 1132.1 | chaos / chaos | -2h (0.0%) | 6h lag; matches -2h at 0.0%. |
| Vaal Armourer's Infuser | 0.1545 | 0.1399 | -9.5% | 750.1 | chaos / chaos | -2h (0.8%) | 6h lag; matches -2h at 0.8%. |
| Kopec's Orb of Sacrifice | 0.09114 | 0.09968 | +9.4% | 5.5 | chaos / chaos | -4h (0.1%) | Thin Chaos trade (5.5 Div) + 6h lag; matches -4h at 0.1%. |
| Armourer's Scrap | 0.006681 | 0.006179 | -7.5% | 938.7 | chaos / chaos | -2h (0.2%) | 6h lag; matches -2h at 0.2%. |
| Greater Regal Orb | 0.005943 | 0.006384 | +7.4% | 102.7 | chaos / chaos | -2h (0.6%) | 6h lag + Chaos/Div spread; matches -2h at 0.6%. |
| Greater Orb of Augmentation | 0.001262 | 0.001173 | -7.0% | 48.3 | chaos / chaos | -4h (0.6%) | 6h lag; matches -4h at 0.6%. |
| Ancient Infuser | 0.1604 | 0.1492 | -7.0% | 320.7 | chaos / chaos | -2h (0.2%) | 6h lag; matches -2h at 0.2%. |
| Orb of Chance | 0.04126 | 0.03843 | -6.9% | 1357.0 | div / divine | -2h (0.4%) | 6h lag; matches -2h at 0.4%. |
| Gemcutter's Prism | 0.01132 | 0.01056 | -6.7% | 671.5 | chaos / chaos | -1h (0.3%) | 6h lag; matches -1h at 0.3%. |
| Greater Orb of Transmutation | 0.001178 | 0.001104 | -6.3% | 24.2 | chaos / chaos | -5h (3.5%) | Thin Chaos (24.2 Div) + 6h lag; matches -5h at 3.5%. |
| Greater Exalted Orb | 0.01492 | 0.01409 | -5.6% | 905.1 | chaos / chaos | -0h (5.6%) | Div/Chaos spread & 6h window (poe.ninja pins Chaos; 6h VWAP diff +19.9% due to Div trades). |
| Cryptic Key | 0.2782 | 0.2630 | -5.5% | 858.4 | chaos / chaos | -3h (0.8%) | 6h lag; matches -3h at 0.8%. |

### Within 5% (25 orbs)

| Orb | poe.ninja (Div) | Ours 15:00Z (Div) | Diff | 1h Vol (Div) | Our A / PN A |
|---|---:|---:|---:|---:|---|
| Hinekora's Lock | 542.0 | 519.0 | -4.2% | 124052.0 | div / divine |
| Artificer's Orb | 0.003065 | 0.003193 | +4.2% | 50.3 | chaos / chaos |
| Perfect Exalted Orb | 2.490 | 2.594 | +4.2% | 36202.0 | div / divine |
| Exalted Orb | 0.002887 | 0.002772 | -4.0% | 18005.0 | div / divine |
| Blacksmith's Whetstone | 0.004706 | 0.004891 | +3.9% | 316.6 | chaos / chaos |
| Perfect Jeweller's Orb | 0.2989 | 0.2874 | -3.9% | 6615.4 | chaos / chaos |
| Architect's Orb | 2.000 | 1.928 | -3.6% | 4478.4 | chaos / divine |
| Crystallised Corruption | 0.5197 | 0.5023 | -3.3% | 1235.7 | chaos / chaos |
| Vaal Orb | 0.01085 | 0.01049 | -3.3% | 1830.5 | chaos / divine |
| Greater Jeweller's Orb | 0.005401 | 0.005237 | -3.0% | 41.7 | chaos / chaos |
| Core Destabiliser | 0.8610 | 0.8359 | -2.9% | 1536.5 | chaos / chaos |
| Orb of Annulment | 0.4268 | 0.4380 | +2.6% | 38089.0 | div / divine |
| Chance Shard | 0.003819 | 0.003720 | -2.6% | 1.4 | ex / exalted |
| Perfect Orb of Augmentation | 0.2237 | 0.2180 | -2.5% | 13520.0 | div / divine |
| Kamasa's Orb of Sacrifice | 0.3665 | 0.3583 | -2.2% | 97.8 | chaos / chaos |
| Vaal Catalysing Infuser | 2.000 | 1.959 | -2.0% | 2586.0 | div / divine |
| Orb of Extraction | 2.340 | 2.300 | -1.7% | 1964.2 | chaos / chaos |
| Fracturing Orb | 4.370 | 4.298 | -1.6% | 22077.0 | div / divine |
| Vaal Cultivation Orb | 1.160 | 1.175 | +1.3% | 3207.7 | chaos / chaos |
| Vaal Blacksmith's Infuser | 1.170 | 1.158 | -1.0% | 3891.0 | div / divine |
| Glassblower's Bauble | 0.007321 | 0.007386 | +0.9% | 113.1 | chaos / chaos |
| Greater Chaos Orb | 0.1487 | 0.1477 | -0.6% | 7610.9 | chaos / chaos |
| Mirror of Kalandra | 2708 | 2692 | -0.6% | 129199.0 | div / divine |
| Chaos Orb | 0.05107 | 0.05076 | -0.6% | 568008.0 | div / divine |
| Divine Orb | 1.000 | 1.000 | 0.0% | 568008.0 | chaos / chaos |

## 5. Hourly Table — SC (`Conquerors of Wraeclast`, 48h, prices in Exalted except Div (C))

| Hour (UTC) | Div (Ex) | Div (C) | Chaos (Ex) | Gap% | Mirror | Lock | Frac | Perf C | Perf Ex | Annul | Perf Jew | Chance | Vaal | Alch |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 12-26 16:00 | 373.59 | 25.06 | 15.42 | 3.4% | 784.5k | 138.0k | 998 | 866 | 762 | 137 | 160 | 13.7 | 5.19 | 1.48 |
| 12-26 17:00 | 377.36 | 25.36 | 15.79 | 6.1% | 803.4k | 143.0k | 1014 | 867 | 741 | 137 | 165 | 13.9 | 5.11 | 1.45 |
| 12-26 18:00 | 385.48 | 25.41 | 16.14 | 6.4% | 831.9k | 156.1k | 1079 | 929 | 761 | 139 | 171 | 15.8 | 5.14 | 1.49 |
| 12-26 19:00 | 389.71 | 25.05 | 16.70 | 7.3% | 810.9k | 158.6k | 1019 | 960 | 767 | 141 | 174 | 15.2 | 5.24 | 1.56 |
| 12-26 20:00 | 378.81 | 25.01 | 16.75 | 10.5% | 782.9k | 152.4k | 1087 | 935 | 747 | 137 | 174 | 15.4 | 5.45 | 1.35 |
| 12-26 21:00 | 363.14 | 24.85 | 15.60 | 6.8% | 779.0k | 147.6k | 1021 | 867 | 718 | 134 | 164 | 15.0 | 4.89 | 1.37 |
| 12-26 22:00 | 364.56 | 25.03 | 15.86 | 8.9% | 784.9k | 151.6k | 1014 | 873 | 720 | 134 | 167 | 14.7 | 4.77 | 1.55 |
| 12-26 23:00 | 380.32 | 25.13 | 15.64 | 3.4% | 821.5k | 155.7k | 983 | 914 | 759 | 138 | 164 | 14.6 | 4.89 | 1.41 |
| 12-27 00:00 | 383.67 | 25.10 | 15.34 | 0.4% | 834.8k | 157.1k | 973 | 923 | 768 | 136 | 164 | 13.9 | 4.72 | 1.43 |
| 12-27 01:00 | 379.35 | 24.95 | 16.08 | 5.8% | 822.5k | 155.1k | 1040 | 897 | 760 | 132 | 172 | 15.6 | 4.92 | 1.20 |
| 12-27 02:00 | 370.48 | 24.78 | 15.93 | 6.5% | 830.9k | 153.3k | 984 | 875 | 762 | 131 | 171 | 14.4 | 4.86 | 1.57 |
| 12-27 03:00 | 368.82 | 24.68 | 15.54 | 3.9% | 833.9k | 156.2k | 994 | 888 | 750 | 130 | 161 | 15.0 | 4.86 | 1.44 |
| 12-27 04:00 | 362.41 | 24.58 | 15.37 | 4.2% | 810.5k | 153.2k | 983 | 895 | 750 | 132 | 160 | 15.1 | 5.05 | 1.52 |
| 12-27 05:00 | 357.41 | 24.44 | 15.33 | 4.8% | 834.4k | 148.6k | 995 | 906 | 751 | 131 | 161 | 13.9 | 5.28 | 1.34 |
| 12-27 06:00 | 349.81 | 24.06 | 15.19 | 4.5% | 837.6k | 144.0k | 985 | 930 | 764 | 130 | 159 | 13.8 | 4.80 | 1.39 |
| 12-27 07:00 | 348.19 | 23.85 | 15.09 | 3.4% | 818.1k | 142.8k | 984 | 963 | 753 | 131 | 156 | 14.8 | 4.93 | 1.54 |
| 12-27 08:00 | 355.06 | 23.61 | 15.30 | 1.8% | 822.8k | 149.3k | 1019 | 1012 | 775 | 137 | 148 | 15.3 | 5.08 | 1.59 |
| 12-27 09:00 | 358.84 | 23.43 | 15.37 | 0.4% | 818.7k | 159.3k | 1010 | 1032 | 788 | 140 | 140 | 15.4 | 5.32 | 1.62 |
| 12-27 10:00 | 358.12 | 23.46 | 15.25 | -0.1% | 830.7k | 162.0k | 1018 | 1030 | 793 | 139 | 135 | 15.0 | 5.18 | 1.62 |
| 12-27 11:00 | 354.11 | 23.38 | 15.37 | 1.4% | 831.5k | 157.6k | 1019 | 1007 | 809 | 138 | 133 | 15.6 | 4.87 | 1.59 |
| 12-27 12:00 | 348.76 | 23.19 | 15.75 | 4.7% | 828.5k | 153.7k | 998 | 971 | 810 | 136 | 136 | 15.7 | 4.69 | 1.61 |
| 12-27 13:00 | 358.65 | 23.07 | 16.63 | 7.0% | 936.2k | 171.1k | 1057 | 982 | 847 | 139 | 140 | 17.5 | 4.94 | 1.69 |
| 12-27 14:00 | 364.60 | 23.22 | 16.60 | 5.7% | 936.9k | 180.2k | 1032 | 1011 | 878 | 141 | 139 | 16.2 | 5.06 | 1.59 |
| 12-27 15:00 | 365.31 | 23.42 | 16.86 | 8.1% | 973.1k | 171.6k | 1019 | 1023 | 856 | 140 | 141 | 16.9 | 5.13 | 1.24 |
| 12-27 16:00 | 367.30 | 23.75 | 17.00 | 9.9% | 961.2k | 177.2k | 1089 | 1065 | 822 | 139 | 142 | 15.4 | 4.87 | 1.45 |
| 12-27 17:00 | 367.37 | 23.68 | 16.29 | 5.0% | 975.8k | 183.6k | 1027 | 1153 | 791 | 142 | 136 | 15.4 | 4.53 | 1.36 |
| 12-27 18:00 | 366.38 | 23.52 | 16.55 | 6.2% | 960.6k | 186.5k | 1113 | 1257 | 786 | 142 | 139 | 16.0 | 4.52 | 1.18 |
| 12-27 19:00 | 366.84 | 23.37 | 16.82 | 7.1% | 928.5k | 186.3k | 1259 | 1260 | 789 | 142 | 140 | 15.5 | 4.37 | 1.13 |
| 12-27 20:00 | 380.12 | 23.15 | 18.44 | 12.3% | 964.6k | 195.5k | 1320 | 1239 | 849 | 148 | 155 | 17.5 | 4.52 | 1.56 |
| 12-27 21:00 | 375.94 | 22.80 | 17.38 | 5.4% | 992.9k | 195.3k | 1388 | 1167 | 832 | 145 | 137 | 17.6 | 4.32 | 1.28 |
| 12-27 22:00 | 374.52 | 22.61 | 17.02 | 2.7% | 982.5k | 199.2k | 1401 | 1220 | 833 | 145 | 127 | 17.1 | 4.04 | 1.38 |
| 12-27 23:00 | 380.11 | 22.67 | 17.67 | 5.4% | 996.1k | 206.1k | 1434 | 1234 | 851 | 148 | 131 | 17.1 | 3.70 | 1.34 |
| 12-28 00:00 | 380.35 | 22.81 | 17.74 | 6.4% | 1010.7k | 214.5k | 1338 | 1237 | 855 | 146 | 131 | 17.6 | 3.78 | 1.33 |
| 12-28 01:00 | 363.87 | 22.72 | 17.49 | 9.2% | 960.1k | 205.8k | 1255 | 1189 | 796 | 141 | 127 | 16.2 | 4.02 | 1.28 |
| 12-28 02:00 | 363.18 | 22.47 | 16.93 | 4.7% | 984.1k | 202.4k | 1285 | 1192 | 800 | 141 | 114 | 15.6 | 3.89 | 1.27 |
| 12-28 03:00 | 358.58 | 22.54 | 17.02 | 7.0% | 999.6k | 193.4k | 1329 | 1174 | 792 | 139 | 109 | 15.7 | 4.32 | 1.47 |
| 12-28 04:00 | 355.03 | 22.35 | 16.81 | 5.8% | 962.8k | 188.5k | 1343 | 1172 | 817 | 139 | 109 | 15.1 | 4.23 | 1.44 |
| 12-28 05:00 | 350.13 | 21.81 | 16.44 | 2.4% | 938.9k | 194.5k | 1334 | 1175 | 834 | 136 | 118 | 15.4 | 4.00 | 1.33 |
| 12-28 06:00 | 350.49 | 21.47 | 16.66 | 2.1% | 934.9k | 194.4k | 1358 | 1204 | 853 | 137 | 119 | 14.8 | 3.80 | 1.38 |
| 12-28 07:00 | 345.82 | 21.09 | 16.60 | 1.2% | 916.2k | 192.9k | 1360 | 1203 | 839 | 136 | 114 | 15.0 | 3.75 | 1.08 |
| 12-28 08:00 | 338.78 | 20.57 | 16.90 | 2.6% | 896.0k | 187.7k | 1426 | 1252 | 811 | 133 | 114 | 14.6 | 4.04 | 1.21 |
| 12-28 09:00 | 338.76 | 20.16 | 17.38 | 3.4% | 903.0k | 186.1k | 1482 | 1318 | 802 | 137 | 116 | 14.5 | 3.74 | 1.18 |
| 12-28 10:00 | 346.76 | 19.79 | 17.73 | 1.2% | 942.7k | 188.6k | 1524 | 1350 | 833 | 145 | 120 | 14.5 | 3.89 | 1.42 |
| 12-28 11:00 | 353.10 | 19.52 | 17.53 | -3.1% | 972.2k | 189.8k | 1550 | 1382 | 863 | 148 | 102 | 14.1 | 3.79 | 1.16 |
| 12-28 12:00 | 347.63 | 19.45 | 18.97 | 6.1% | 949.8k | 190.4k | 1527 | 1342 | 856 | 150 | 105 | 14.5 | 3.80 | 1.38 |
| 12-28 13:00 | 344.76 | 19.39 | 18.82 | 5.8% | 921.1k | 187.6k | 1504 | 1343 | 888 | 152 | 104 | 14.3 | 3.71 | 1.48 |
| 12-28 14:00 | 346.06 | 19.38 | 19.12 | 7.1% | 938.9k | 183.9k | 1501 | 1310 | 908 | 153 | 104 | 13.9 | 3.76 | 1.44 |
| 12-28 15:00 | 360.77 | 19.70 | 18.97 | 3.6% | 971.1k | 187.3k | 1551 | 1231 | 936 | 158 | 107 | 13.9 | 3.92 | 1.50 |

## 6. Commands Run & Test Output

- `npm run typecheck` (`tsc --noEmit`): exit 0, 0 errors.
- `npm test` (`node --test src/shared/pricing.test.ts`): **8/8 pass** (real Divine/Exalted record = 344.76 Ex with inverted ratio names `305`/`352`, both pair directions, zero trades, one side zero, deep vs thin absurd market, triangle gap preserved, private leagues skipped, unpriced non-anchor tracking).
- `npm run phase1:fetch`: exit 0 (48/48 GGG hours cached, SC/HC boundaries found, 1 poe.ninja fetch).
- `npm run items:refresh`: exit 0 (1,871 items written to `data/items.json`, 720/720 observed mapped).
- `npm run phase1:analyze`: exit 0 (0 chain breaks).


## 7. Addendum — 24h Anchor, Gap Tracking & Unified 25 Div/h Limit

Updated after Phase 1 review:

- **Rule change:** Each non-anchor item now uses its **trailing 24-hour anchor** (highest volume in Divine across Divine, Chaos, or Exalted over `[h - 23h, h]`, inclusive of `h`, never future hours). With fewer than 24 hours of history, uses what is available.
- **Gaps:** If the 24h anchor has no trade in hour `h`, hour `h` is recorded as a gap with `lastKnown` price and `ageHours`; it does not jump to another market. When the 24h anchor changes, `anchorChanged = true` and `previousAnchor` are stored so charts can mark the shift.
- **Unified threshold:** `25 Div/h` in the 24h anchor market for BOTH leagues. Under the 24h anchor, the `25–60 Div/h` marginal bucket matches across leagues:
  - **SC (`Conquerors of Wraeclast`):** med `6.4%`, p90 `19.3%` (`n = 2,127`). Latest hour (`1798470000`): **314** solid non-anchor items (317 incl. anchors), **41** gap items that traded only on another anchor (55 total gaps across the 24h window).
  - **HC (`HC Conquerors of Wraeclast`):** med `6.3%`, p90 `18.2%` (`n = 558`). Latest hour: **42** solid non-anchor items (45 incl. anchors), **24** gap items that traded only on another anchor.
  - Note: 48 weekend hours is a small sample; re-check the `25 Div/h` threshold after full league backfill.
- **Hour-to-hour jumps >2x across the 48h window:**
  - SC: `17.5%` (5,525 / 31,592) -> **`4.1%`** (1,171 / 28,878).
  - HC: `10.6%` (1,384 / 13,003) -> **`6.9%`** (859 / 12,411).
- **Test cases at hour `1798470000` (SC, `2026-12-28T15:00:00Z`):**

| Item | Before (1h deepest) | After (24h anchor) |
|---|---|---|
| Ancient Liquid Disgust | 360.77 Ex (div, 2.00 Div, thin) | **1.28 Ex** (ex, 0.54 Div, thin; 24h vol 17.16 Div) |
| Rune of Reach | 2525.38 Ex (div, 14.00 Div, thin) | **29.99 Ex** (chaos, 4.97 Div, thin; 24h vol 130.30 Div) |
| Omen of the Sovereign | 10.12 Ex (div, 3.00 Div, thin) | **1.53 Ex** (chaos, 2.74 Div, thin; 24h vol 41.28 Div) |

## 8. Addendum 2 — Most-Hours-Traded 24h Anchor & >5x Unusual Flag

Updated after Design C review:

- **Anchor rule:** Market (`div`, `chaos`, `ex`) with trades in the **most distinct hours** over `[h - 23h, h]` (never future hours). Volume in Divine only breaks ties (deterministic order `div > chaos > ex` if still tied).
- **Unusual price flag (`isUnusual`):** Prices `> 5x` or `< 0.2x` the item's own trailing 24h median (when at least 3 priced hours exist) are flagged `isUnusual = true`, excluded from Rising/Falling and chart Y-axis scaling while preserved in raw data.
- **Solid limit:** stays `25 Div/h` in both leagues.
- **Verified results (48h window, hour `1798470000`):**
  - **SC (`Conquerors of Wraeclast`):** `677` priced, **`313`** solid, `364` thin, **`1`** gap with alt trade (`15` total gaps across 24h), `>2x` h2h jumps **`4.9%`** (1,536 / 31,299), unusual **`16`** in latest hour (`515` across 48h).
  - **HC (`HC Conquerors of Wraeclast`):** `360` priced, **`42`** solid, `318` thin, **`17`** gaps with alt trade (`261` total gaps across 24h), `>2x` h2h jumps **`6.9%`** (865 / 12,551), unusual **`7`** in latest hour (`166` across 48h).

| Item | 1h-deepest | Volume-first 24h | Most-hours 24h (current) |
|---|---|---|---|
| Lesser Essence of Seeking | 8.33 Ex (ex) | GAP (222 Div / 78,388 Ex last) | **8.33 Ex** (ex, 21h, 0.07 Div, thin) |
| Ancient Liquid Disgust | 360.77 Ex (div) | 1.28 Ex (ex) | **1.28 Ex** (ex, 24h, 0.54 Div, thin) |
| Rune of Reach | 2525.38 Ex (div) | 29.99 Ex (chaos) | **29.99 Ex** (chaos, 24h, 4.97 Div, thin) |
| Omen of the Sovereign | 10.12 Ex (div) | 1.53 Ex (chaos) | **1.53 Ex** (chaos, 24h, 2.74 Div, thin) |

- **Icon source audit (zero downloads):** RePoE `visual_identity.dds_file` covers **718 / 718** observed 48h SC+HC items (**0 missing**), deduplicating to **651** unique `.dds` paths (`https://image.ggpk.exposed/poe2/<dds_file>?format=webp`).

