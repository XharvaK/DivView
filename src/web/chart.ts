import { esc, fmtNum } from "./format.ts";

export interface ChartPoint {
  tsSec: number;
  labelShort: string;
  labelFull: string;
  value: number | null;
  volDiv: number;
  trust: 0 | 1 | 2;
  unusual: boolean;
}

export interface CompareSeries {
  name: string;
  color: string;
  values: Array<number | null>;
  unusual: boolean[];
}

export interface PriceChartOptions {
  svg: SVGSVGElement;
  tip: HTMLElement;
  itemName: string;
  unitLabel: string;
  points: readonly ChartPoint[];
  showLog: boolean;
  compare: readonly CompareSeries[];
}

function fmtPct(v: number): string {
  if (Math.abs(v) < 0.05) return "0%";
  const sign = v > 0 ? "+" : "";
  return `${sign}${Math.abs(v) >= 100 ? Math.round(v) : v.toFixed(1)}%`;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

export function renderPriceChart(opts: PriceChartOptions): void {
  const { svg, tip, points, unitLabel, showLog, compare, itemName } = opts;
  const W = Math.max(260, svg.clientWidth || 720);
  const H = Math.max(200, svg.clientHeight || 360);
  const R = W < 500 ? 54 : 76;
  const B = 30;

  if (points.length === 0) {
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle">No trades recorded yet.</text>`;
    return;
  }

  const isCompare = compare.length > 0;
  const V = isCompare ? 0 : 52;
  const h = H - B - V - 10;
  const w = Math.max(100, W - R);
  const nLen = points.length;
  const xAt = (i: number) => (nLen === 1 ? w / 2 : (i * w) / (nLen - 1));

  // Choose x-axis tick indices evenly.
  const tickCount = W < 500 ? 3 : 6;
  const xTickSet = new Set<number>();
  if (nLen <= tickCount) {
    for (let i = 0; i < nLen; i++) xTickSet.add(i);
  } else {
    const step = (nLen - 1) / (tickCount - 1);
    for (let k = 0; k < tickCount; k++) {
      const idx = Math.round(k * step);
      if (idx === nLen - 1 && xAt(idx) >= w - 18) continue;
      xTickSet.add(idx);
    }
  }

  const xLabels = [...xTickSet]
    .sort((a, b) => a - b)
    .map(
      (i) =>
        `<text x="${xAt(i).toFixed(1)}" y="${H - 6}" text-anchor="${i === 0 ? "start" : "middle"}">${esc(points[i]!.labelShort)}</text>`,
    )
    .join("");

  if (isCompare) {
    // Convert every series to % change from its first non-null non-unusual value in this range.
    const normalized = compare.map((s) => {
      const base = s.values.find((v, i) => v !== null && v > 0 && !s.unusual[i]);
      if (base === undefined || base === null) {
        return { ...s, pct: s.values.map(() => null as number | null) };
      }
      return {
        ...s,
        pct: s.values.map((v, i) => (v === null || v <= 0 || s.unusual[i] ? null : (v / base - 1) * 100)),
      };
    });

    const allPct = normalized.flatMap((s) =>
      s.pct.filter((v): v is number => v !== null && Number.isFinite(v)),
    );
    if (allPct.length === 0) {
      svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
      svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle">Not enough overlapping trades to compare.</text>`;
      return;
    }

    const loRaw = Math.min(0, ...allPct);
    const hiRaw = Math.max(0, ...allPct);
    const pad = (hiRaw - loRaw || 10) * 0.1;
    const a = loRaw - pad;
    const b = hiRaw + pad;
    const yAt = (v: number) => 8 + h - ((v - a) / (b - a)) * h;
    const ticks = [0, 1, 2, 3].map((k) => loRaw + ((hiRaw - loRaw) * k) / 3);

    const paths = normalized
      .map((s) => {
        let d = "";
        let open = false;
        const dots: string[] = [];
        for (let i = 0; i < nLen; i++) {
          const val = s.pct[i];
          if (val === null || val === undefined || !Number.isFinite(val)) {
            open = false;
            continue;
          }
          d += `${open ? "L" : "M"}${xAt(i).toFixed(1)} ${yAt(val).toFixed(1)}`;
          open = true;
          const prevOk = i > 0 && s.pct[i - 1] !== null;
          const nextOk = i + 1 < nLen && s.pct[i + 1] !== null;
          if (!prevOk && !nextOk) {
            dots.push(`<circle cx="${xAt(i).toFixed(1)}" cy="${yAt(val).toFixed(1)}" r="3" fill="${s.color}"/>`);
          }
        }
        return `${d ? `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>` : ""}${dots.join("")}`;
      })
      .join("");

    const zeroLine = `<line x1="0" x2="${w}" y1="${yAt(0).toFixed(1)}" y2="${yAt(0).toFixed(1)}" stroke="var(--line2)" stroke-dasharray="3 4"/>`;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.setAttribute("aria-label", `Comparison of ${compare.map((s) => s.name).join(", ")} in percent`);
    svg.innerHTML = `${ticks.map((t) => `<line x1="0" x2="${w}" y1="${yAt(t).toFixed(1)}" y2="${yAt(t).toFixed(1)}" stroke="var(--line)"/><text x="${W}" y="${(yAt(t) + 5).toFixed(1)}" text-anchor="end">${fmtPct(t)}</text>`).join("")}
      ${zeroLine}${paths}${xLabels}
      <g class="at" opacity="0"><line y1="8" y2="${H - B}" stroke="var(--line2)"/></g>`;

    svg.onpointermove = (e) => {
      const rect = svg.getBoundingClientRect();
      const idx = clamp(Math.round(((e.clientX - rect.left) / w) * Math.max(1, nLen - 1)), 0, nLen - 1);
      const at = svg.querySelector(".at");
      const lineEl = at?.querySelector("line");
      if (at && lineEl) {
        at.setAttribute("opacity", "1");
        lineEl.setAttribute("x1", xAt(idx).toFixed(1));
        lineEl.setAttribute("x2", xAt(idx).toFixed(1));
      }
      const rows = normalized
        .map((s) => {
          const val = s.pct[idx];
          const txt = val === null || val === undefined ? "no trade" : fmtPct(val);
          return `<span style="display:block;color:${s.color}">${esc(s.name)}: ${txt}</span>`;
        })
        .join("");
      tip.innerHTML = `<b>${esc(points[idx]!.labelFull)}</b>${rows}`;
      tip.style.left = `${clamp(xAt(idx) + 20, 96, W - 70)}px`;
      tip.style.top = `92px`;
      tip.style.opacity = "1";
    };
    svg.onpointerleave = () => {
      svg.querySelector(".at")?.setAttribute("opacity", "0");
      tip.style.opacity = "0";
    };
    return;
  }

  // Single-item Design C mode. Exclude unusual spikes from Y-axis scale.
  const normalVals = points
    .filter((p) => !p.unusual && p.value !== null && Number.isFinite(p.value) && (!showLog || p.value > 0))
    .map((p) => p.value!);
  const fallbackVals = points
    .filter((p) => p.value !== null && Number.isFinite(p.value) && (!showLog || p.value > 0))
    .map((p) => p.value!);
  const scaleVals = normalVals.length > 0 ? normalVals : fallbackVals;

  if (scaleVals.length === 0) {
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle">No trades in this range.</text>`;
    return;
  }

  const lo = Math.min(...scaleVals);
  const hi = Math.max(...scaleVals);
  const useLog = showLog && lo > 0 && hi > 0;
  const tx = (v: number) => (useLog ? Math.log10(v) : v);
  const invTx = (v: number) => (useLog ? 10 ** v : v);

  const tLo = tx(lo);
  const tHi = tx(hi);
  const tPad = useLog ? Math.max(0.03, (tHi - tLo) * 0.1) : (hi - lo || hi) * 0.08;
  const a = tLo - tPad;
  const b = tHi + tPad;
  const yAt = (val: number) => 8 + h - ((tx(val) - a) / (b - a)) * h;
  const yClamped = (val: number) => clamp(yAt(val), 10, 8 + h - 2);

  const ticks = [0, 1, 2, 3].map((k) => invTx(tLo + ((tHi - tLo) * k) / 3));
  const maxVol = Math.max(...points.map((p) => p.volDiv || 0)) || 1;
  const bw = Math.max(2, (w / nLen) * 0.62);

  // Build line path from non-null, non-unusual points (breaks on gaps and unusual points).
  let d = "";
  let open = false;
  const loneDots: string[] = [];
  const unusualMarks: string[] = [];
  for (let i = 0; i < nLen; i++) {
    const p = points[i]!;
    if (p.value === null || !Number.isFinite(p.value) || (useLog && p.value <= 0)) {
      open = false;
      continue;
    }
    if (p.unusual && normalVals.length > 0) {
      open = false;
      unusualMarks.push(
        `<circle cx="${xAt(i).toFixed(1)}" cy="${yClamped(p.value).toFixed(1)}" r="4" fill="var(--card)" stroke="var(--down)" stroke-width="2"/>`,
      );
      continue;
    }
    d += `${open ? "L" : "M"}${xAt(i).toFixed(1)} ${yAt(p.value).toFixed(1)}`;
    open = true;
    const prev = points[i - 1];
    const next = points[i + 1];
    const prevOk = prev !== undefined && prev.value !== null && (!prev.unusual || normalVals.length === 0);
    const nextOk = next !== undefined && next.value !== null && (!next.unusual || normalVals.length === 0);
    if (!prevOk && !nextOk) {
      loneDots.push(`<circle cx="${xAt(i).toFixed(1)}" cy="${yAt(p.value).toFixed(1)}" r="3" fill="var(--gold)"/>`);
    }
  }

  const allSolidLine =
    d !== "" &&
    points.every((p) => p.value !== null && Number.isFinite(p.value) && (!p.unusual || normalVals.length === 0));

  const bars = points
    .map((p, i) => {
      const bh = ((p.volDiv || 0) / maxVol) * V;
      if (bh <= 0) return "";
      return `<rect x="${Math.max(0, xAt(i) - bw / 2).toFixed(1)}" y="${(H - B - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="1.5" fill="var(--gold)" opacity=".26"/>`;
    })
    .join("");

  const was = scaleVals[0]!;
  const now = scaleVals[scaleVals.length - 1]!;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("aria-label", `${itemName}, from ${fmtNum(was)} to ${fmtNum(now)} ${unitLabel}`);
  svg.innerHTML = `<defs><linearGradient id="dv-fill" x1="0" y1="0" x2="0" y2="1"><stop stop-color="var(--gold)" stop-opacity=".28"/><stop offset="1" stop-color="var(--gold)" stop-opacity="0"/></linearGradient></defs>
    ${ticks.map((t) => `<line x1="0" x2="${w}" y1="${yAt(t).toFixed(1)}" y2="${yAt(t).toFixed(1)}" stroke="var(--line)"/><text x="${W}" y="${(yAt(t) + 5).toFixed(1)}" text-anchor="end">${fmtNum(t)}</text>`).join("")}
    ${allSolidLine ? `<path d="${d}L${w} ${8 + h}L0 ${8 + h}Z" fill="url(#dv-fill)"/>` : ""}
    ${bars}
    ${d ? `<path d="${d}" fill="none" stroke="var(--gold)" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>` : ""}
    ${loneDots.join("")}
    ${unusualMarks.join("")}
    ${xLabels}
    <g class="at" opacity="0"><line y1="8" y2="${H - B}" stroke="var(--line2)"/><circle r="5.5" fill="var(--gold)" stroke="var(--card)" stroke-width="3"/></g>`;

  svg.onpointermove = (e) => {
    const rect = svg.getBoundingClientRect();
    const idx = clamp(Math.round(((e.clientX - rect.left) / w) * Math.max(1, nLen - 1)), 0, nLen - 1);
    const pt = points[idx]!;
    const at = svg.querySelector(".at");
    const lineEl = at?.querySelector("line");
    const dotEl = at?.querySelector("circle");
    const py = pt.value === null || (useLog && pt.value <= 0) ? -99 : yClamped(pt.value);
    if (at && lineEl && dotEl) {
      at.setAttribute("opacity", "1");
      lineEl.setAttribute("x1", xAt(idx).toFixed(1));
      lineEl.setAttribute("x2", xAt(idx).toFixed(1));
      dotEl.setAttribute("cx", xAt(idx).toFixed(1));
      dotEl.setAttribute("cy", String(py));
      dotEl.setAttribute("stroke", pt.unusual ? "var(--down)" : "var(--card)");
    }
    const extra = pt.unusual
      ? " · unusual price"
      : pt.trust === 1
        ? " · few trades"
        : "";
    tip.innerHTML = `<b>${pt.value === null ? "no trade" : `${fmtNum(pt.value)} ${esc(unitLabel)}`}</b><small>${esc(pt.labelFull)}${extra}</small>`;
    tip.style.left = `${clamp(xAt(idx) + 20, 86, W - 64)}px`;
    tip.style.top = `${pt.value === null ? 90 : clamp(py + 14, 72, H - 64)}px`;
    tip.style.opacity = "1";
  };
  svg.onpointerleave = () => {
    svg.querySelector(".at")?.setAttribute("opacity", "0");
    tip.style.opacity = "0";
  };
}
