import { niceTicks, type Candle, type Interval } from "../shared/candles.ts";
import { esc, fmtCompact, fmtNum, formatLocalTime } from "./format.ts";

export interface CompareLine {
  name: string;
  color: string;
  /** One value per candle slot of the main series. */
  values: Array<number | null>;
}

export interface ChartData {
  /** Changes when the visitor looks at something else. The zoom is kept while it stays the same. */
  key: string;
  candles: Candle[];
  interval: Interval;
  unitLabel: string;
  title: string;
  log: boolean;
  /** Empty for candles. Otherwise the main item plus the compared ones, drawn as % lines. */
  compare: CompareLine[];
}

const AXIS_BOTTOM = 30;
const PAD_TOP = 26;
const MIN_SLOTS = 12;
/** Fewer candles than this stay at the right edge instead of being stretched across the chart. */
const MIN_FILL = 5;

const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n));
const px = (n: number): string => n.toFixed(1);

function fmtPct(v: number): string {
  const a = Math.abs(v);
  if (a < 0.05) return "0%";
  const txt = a >= 100 ? Math.round(a).toLocaleString("en-US") : a.toFixed(1);
  return `${v > 0 ? "+" : "−"}${txt}%`;
}

function dayLabel(tsSec: number, weekday = true): string {
  return new Date(tsSec * 1000).toLocaleDateString("en-GB", {
    ...(weekday ? { weekday: "short" as const } : {}),
    day: "numeric",
    month: "short",
  });
}

function spanLabel(c: Candle, interval: Interval): string {
  if (interval === "1w") {
    const [from, to] = [dayLabel(c.tsSec, false), dayLabel(c.endSec - 1, false)];
    return from === to ? from : `${from} to ${to}`;
  }
  if (interval === "1d") return dayLabel(c.tsSec);
  return `${dayLabel(c.tsSec)}, ${formatLocalTime(c.tsSec)} to ${formatLocalTime(c.endSec)}`;
}

/** Candle chart that can be zoomed, dragged and read with a crosshair, keyboard included. */
export class CandleChart {
  private readonly svg: SVGSVGElement;
  private readonly readout: HTMLElement;
  private readonly resetBtn: HTMLButtonElement;
  private data: ChartData | null = null;
  /** Visible slots, and how many slots the right edge is away from the newest candle. */
  private count = 0;
  private offset = 0;
  private hover: { index: number; y: number | null } | null = null;
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private gesture: { x: number; offset: number; count: number; dist: number; moved: boolean } | null = null;
  private frame = 0;
  /** Length of the longest price, so that the axis is wide enough for its tag. */
  private labelChars = 0;
  private readonly host: HTMLElement;
  private readonly onNeedOlder: () => void;

  constructor(host: HTMLElement, onNeedOlder: () => void) {
    this.host = host;
    this.onNeedOlder = onNeedOlder;
    host.innerHTML = `<div class="readout" aria-live="polite"></div>
      <svg tabindex="0" role="img" aria-label="Price chart"></svg>
      <button type="button" class="chart-reset" hidden>Back to now</button>`;
    this.readout = host.querySelector(".readout")!;
    this.svg = host.querySelector("svg")!;
    this.resetBtn = host.querySelector("button")!;
    this.resetBtn.addEventListener("click", () => this.reset());

    // On the host, because the reset button can appear right under the pointer.
    host.addEventListener("wheel", (e) => this.onWheel(e), { passive: false });
    this.svg.addEventListener("pointerdown", (e) => this.onDown(e));
    this.svg.addEventListener("pointermove", (e) => this.onMove(e));
    for (const type of ["pointerup", "pointercancel"] as const) {
      this.svg.addEventListener(type, (e) => this.onUp(e));
    }
    this.svg.addEventListener("pointerleave", (e) => {
      // A candle picked with the keyboard (no y) stays when the mouse moves away.
      if (e.pointerType === "mouse" && !this.gesture && this.hover?.y !== null) this.setHover(null);
    });
    this.svg.addEventListener("dblclick", () => this.reset());
    this.svg.addEventListener("keydown", (e) => this.onKey(e));
    this.svg.addEventListener("blur", () => this.setHover(null));
    new ResizeObserver(() => {
      if (this.data) this.setView(this.offset, this.count || this.defaultCount());
    }).observe(this.svg);
  }

  update(data: ChartData): void {
    const same = this.data?.key === data.key;
    this.data = data;
    const prices = data.compare.length > 0 ? [] : data.candles.flatMap((c) => (c.close === null ? [] : [c.high!, c.low!, c.close]));
    this.labelChars = prices.reduce((max, v) => Math.max(max, fmtNum(v).length), 0);
    if (same) {
      this.setView(this.offset, this.count);
    } else {
      this.hover = null;
      this.reset();
    }
  }

  // ---------------------------------------------------------------- view

  private get width(): number {
    return Math.max(260, this.svg.clientWidth || 720);
  }

  private get axisWidth(): number {
    return Math.max(this.width < 520 ? 52 : 66, this.labelChars * 7.7 + 14);
  }

  private get plotWidth(): number {
    return this.width - this.axisWidth;
  }

  private maxCount(): number {
    return Math.max(MIN_FILL, Math.min(this.data?.candles.length ?? 0, Math.floor(this.plotWidth / 3.5)));
  }

  private defaultCount(): number {
    const n = this.data?.candles.length ?? 0;
    const roomy = Math.round(this.plotWidth / (this.width < 520 ? 9 : 16));
    return clamp(Math.min(n, clamp(roomy, 30, 84)), MIN_FILL, this.maxCount());
  }

  private reset(): void {
    this.setView(0, this.defaultCount());
  }

  private setView(offset: number, count: number): boolean {
    const n = this.data?.candles.length ?? 0;
    const nextCount = clamp(count, Math.min(MIN_SLOTS, this.maxCount()), this.maxCount());
    const nextOffset = clamp(offset, 0, Math.max(0, n - nextCount));
    const changed = Math.abs(nextCount - this.count) > 1e-6 || Math.abs(nextOffset - this.offset) > 1e-6;
    this.count = nextCount;
    this.offset = nextOffset;
    this.resetBtn.textContent = nextOffset < 0.5 ? "Reset zoom" : "Back to now";
    this.resetBtn.hidden = nextOffset < 0.5 && Math.abs(nextCount - this.defaultCount()) < 0.5;
    if (n - nextOffset - nextCount < 4) this.onNeedOlder();
    this.schedule();
    return changed;
  }

  /** Zooms while the slot under `x` stays where it is. */
  private zoom(factor: number, x: number): boolean {
    const right = 1 - clamp(x / this.plotWidth, 0, 1);
    const next = clamp(this.count * factor, Math.min(MIN_SLOTS, this.maxCount()), this.maxCount());
    return this.setView(this.offset + (this.count - next) * right, next);
  }

  private startSlot(): number {
    return (this.data?.candles.length ?? 0) - this.offset - this.count;
  }

  private indexAt(x: number): number {
    const n = this.data?.candles.length ?? 0;
    const i = Math.floor(this.startSlot() + (x / this.plotWidth) * this.count);
    return clamp(i, Math.max(0, Math.ceil(this.startSlot() - 0.5)), n - 1);
  }

  // ---------------------------------------------------------------- input

  private localPoint(e: MouseEvent): { x: number; y: number } {
    const r = this.svg.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private onWheel(e: WheelEvent): void {
    if (!this.data || this.readout.contains(e.target as Node)) return;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    const sideways = e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY);
    const changed = sideways
      ? this.setView(this.offset - (((e.deltaX || e.deltaY) * unit) / this.plotWidth) * this.count, this.count)
      : this.zoom(Math.exp(clamp(e.deltaY * unit, -240, 240) * 0.0016), this.localPoint(e).x);
    // At the end of the zoom the page scrolls as usual.
    if (changed) e.preventDefault();
  }

  private beginGesture(moved: boolean): void {
    const pts = [...this.pointers.values()];
    const [a, b] = pts;
    this.gesture = a
      ? {
          x: b ? (a.x + b.x) / 2 : a.x,
          offset: this.offset,
          count: this.count,
          dist: b ? Math.max(20, Math.abs(a.x - b.x)) : 0,
          moved,
        }
      : null;
  }

  private onDown(e: PointerEvent): void {
    if (!this.data || e.button !== 0) return;
    this.pointers.set(e.pointerId, this.localPoint(e));
    this.svg.setPointerCapture(e.pointerId);
    this.beginGesture(this.pointers.size > 1);
  }

  private onMove(e: PointerEvent): void {
    if (!this.data) return;
    const p = this.localPoint(e);
    if (!this.pointers.has(e.pointerId) || !this.gesture) {
      if (e.pointerType === "mouse") this.setHover({ index: this.indexAt(p.x), y: p.y });
      return;
    }
    this.pointers.set(e.pointerId, p);
    const g = this.gesture;
    const [a, b] = [...this.pointers.values()];
    if (a && b && g.dist > 0) {
      const count = clamp(
        (g.count * g.dist) / Math.max(20, Math.abs(a.x - b.x)),
        Math.min(MIN_SLOTS, this.maxCount()),
        this.maxCount(),
      );
      const right = 1 - clamp(g.x / this.plotWidth, 0, 1);
      this.hover = null;
      this.setView(g.offset + (g.count - count) * right, count);
      return;
    }
    if (!g.moved && Math.abs(p.x - g.x) < 5) return;
    g.moved = true;
    this.hover = null;
    this.svg.classList.add("dragging");
    this.setView(g.offset + ((p.x - g.x) / this.plotWidth) * g.count, g.count);
  }

  private onUp(e: PointerEvent): void {
    const tapped = this.gesture !== null && !this.gesture.moved && e.type === "pointerup";
    this.pointers.delete(e.pointerId);
    this.svg.classList.remove("dragging");
    if (this.pointers.size > 0) {
      this.beginGesture(true);
      return;
    }
    this.gesture = null;
    if (tapped && this.data) {
      const p = this.localPoint(e);
      this.setHover({ index: this.indexAt(p.x), y: p.y });
    }
  }

  private onKey(e: KeyboardEvent): void {
    if (!this.data) return;
    const last = this.data.candles.length - 1;
    const at = this.hover?.index ?? last;
    let to: number | null = null;
    if (e.key === "ArrowLeft") to = at - (this.hover ? 1 : 0);
    else if (e.key === "ArrowRight") to = at + 1;
    else if (e.key === "Home") to = 0;
    else if (e.key === "End") to = last;
    else if (e.key === "+" || e.key === "=") this.zoom(0.8, this.plotWidth);
    else if (e.key === "-") this.zoom(1.25, this.plotWidth);
    else if (e.key === "Escape") this.setHover(null);
    else return;
    e.preventDefault();
    if (to === null) return;
    const index = clamp(to, 0, last);
    const start = this.startSlot();
    if (index < start) this.setView(this.offset + (start - index), this.count);
    else if (index > start + this.count - 1) {
      this.setView(this.offset - (index - (start + this.count - 1)), this.count);
    }
    this.setHover({ index, y: null });
  }

  private setHover(next: { index: number; y: number | null } | null): void {
    this.hover = next;
    this.schedule();
  }

  private schedule(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  // ---------------------------------------------------------------- drawing

  private message(text: string): void {
    this.svg.setAttribute("viewBox", `0 0 ${this.width} ${this.svg.clientHeight || 360}`);
    this.svg.innerHTML = `<text x="${this.width / 2}" y="${(this.svg.clientHeight || 360) / 2}" text-anchor="middle">${esc(text)}</text>`;
    this.readout.innerHTML = "";
  }

  private draw(): void {
    const data = this.data;
    if (!data) return;
    const n = data.candles.length;
    if (!data.candles.some((c) => c.close !== null || c.unusual !== null)) {
      this.message(n === 0 ? "No trades recorded yet." : "No trades in this time.");
      return;
    }
    const W = this.width;
    const H = Math.max(220, this.svg.clientHeight || 360);
    const w = this.plotWidth;
    const cell = w / this.count;
    const start = this.startSlot();
    const xOf = (i: number): number => (i - start + 0.5) * cell;
    const first = Math.max(0, Math.floor(start));
    const last = Math.min(n - 1, Math.ceil(start + this.count) - 1);
    const isCompare = data.compare.length > 0;
    const hasVol = !isCompare && data.candles.some((c) => c.volDiv > 0);
    const volH = hasVol ? Math.round(H * 0.11) : 0;
    const bottom = H - AXIS_BOTTOM;
    const plotBottom = bottom - volH - (hasVol ? 30 : 12);
    const frame = { W, H, w, cell, xOf, first, last, volH, bottom, plotBottom };

    this.svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const body = isCompare ? this.drawCompare(data, frame) : this.drawCandles(data, frame);
    if (body === null) {
      this.message("No trades in this time.");
      return;
    }
    const time = this.timeAxis(data, frame);
    this.svg.innerHTML = `<defs><clipPath id="plot-clip"><rect x="0" y="0" width="${px(w)}" height="${H}"/></clipPath></defs>${time}${body}`;
    this.writeReadout(data);
  }

  private timeAxis(data: ChartData, f: Frame): string {
    const c = data.candles;
    const day = (i: number): string => new Date(c[i]!.tsSec * 1000).toDateString();
    const startsNew = (i: number, unitOf: (i: number) => string | number): boolean =>
      i === 0 || unitOf(i) !== unitOf(i - 1);
    const at = (i: number): Date => new Date(c[i]!.tsSec * 1000);
    const month = (i: number): number => at(i).getMonth();
    const week = (i: number): number => {
      const d = at(i);
      return new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7)).getTime();
    };
    const hourBlock = (size: number) => (i: number): string => `${day(i)} ${Math.floor(at(i).getHours() / size)}`;

    // Finest rhythm whose labels still have room. Each entry: slots between labels, and what starts one.
    const perSlotHours = { "1h": 1, "4h": 4, "1d": 24, "1w": 168 }[data.interval];
    const levels: Array<[number, (i: number) => string | number]> = [
      ...[1, 3, 6, 12].map((h): [number, (i: number) => string | number] => [h, hourBlock(h)]),
      [24, day],
      [48, (i) => Math.floor(Math.round(new Date(day(i)).getTime() / 86_400_000) / 2)],
      [168, week],
      [336, (i) => Math.floor(Math.round(week(i) / 604_800_000) / 2)],
      [730, month],
    ];
    const minGap = f.W < 520 ? 74 : 96;
    const level =
      levels.find(([hours]) => hours >= perSlotHours && (hours / perSlotHours) * f.cell >= minGap) ??
      levels[levels.length - 1]!;
    const intraday = level[0] < 24;

    let out = "";
    let lastX = -Infinity;
    for (let i = f.first; i <= f.last; i++) {
      const isDay = startsNew(i, day);
      const x = f.xOf(i) - f.cell / 2;
      const showsDays = perSlotHours < 24 && f.cell * (24 / perSlotHours) >= 26;
      const isLine = showsDays ? isDay && i > 0 : startsNew(i, level[1]) && i > 0;
      if (isLine && x > 1 && x < f.w) {
        out += `<line class="divider" x1="${px(x)}" x2="${px(x)}" y1="${PAD_TOP - 14}" y2="${px(f.bottom)}"/>`;
      }
      if (!startsNew(i, level[1])) continue;
      const strong = !intraday || (isDay && i > 0);
      const text =
        intraday && !(isDay && i > 0)
          ? formatLocalTime(c[i]!.tsSec)
          : dayLabel(c[i]!.tsSec, level[0] <= 48 && f.W >= 520);
      const half = text.length * 3.9;
      const tx = clamp(perSlotHours >= 24 || !strong ? f.xOf(i) : x + half + 7, half, f.w - half);
      if (tx - half < lastX + 12 || f.xOf(i) < 0 || f.xOf(i) > f.w) continue;
      out += `<text class="${strong ? "strong" : ""}" x="${px(tx)}" y="${f.H - 8}" text-anchor="middle">${text}</text>`;
      lastX = tx + half;
    }
    return out;
  }

  private priceAxis(
    lo: number,
    hi: number,
    f: Frame,
    yOf: (v: number) => number,
    fmt: (v: number, decimals: number) => string,
    avoidY: number | null,
  ): string {
    const target = clamp(Math.round((f.plotBottom - PAD_TOP) / 62), 3, 7);
    const { ticks, decimals } = niceTicks(lo, hi, target);
    return ticks
      .map((t) => {
        const y = yOf(t);
        const label =
          avoidY !== null && Math.abs(y - avoidY) < 21
            ? ""
            : `<text x="${f.W}" y="${px(y + 5)}" text-anchor="end">${fmt(t, decimals)}</text>`;
        return `<line class="grid-line" x1="0" x2="${px(f.w)}" y1="${px(y)}" y2="${px(y)}"/>${label}`;
      })
      .join("");
  }

  private drawCandles(data: ChartData, f: Frame): string | null {
    const seen = data.candles.slice(f.first, f.last + 1);
    const priced = seen.filter((c) => c.close !== null);
    const highs = priced.map((c) => c.high!);
    const lows = priced.map((c) => c.low!);
    const odd = seen.filter((c) => c.unusual !== null).map((c) => c.unusual!);
    if (priced.length === 0 && odd.length === 0) return null;
    const hi = Math.max(...(highs.length > 0 ? highs : odd));
    const lo = Math.min(...(lows.length > 0 ? lows : odd));

    const useLog = data.log && lo > 0;
    const t = (v: number): number => (useLog ? Math.log(v) : v);
    const room = t(hi) - t(lo) || (useLog ? 0.1 : hi * 0.04 || 1);
    const a = t(lo) - room * 0.09;
    const b = t(hi) + room * 0.09;
    const yOf = (v: number): number => PAD_TOP + ((b - t(v)) / (b - a)) * (f.plotBottom - PAD_TOP);
    const back = (y: number): number => {
      const v = b - ((y - PAD_TOP) / (f.plotBottom - PAD_TOP)) * (b - a);
      return useLog ? Math.exp(v) : v;
    };

    const newest = data.candles.findLast((c) => c.close !== null) ?? null;
    const nowY = newest ? yOf(newest.close!) : null;
    const nowShown = nowY !== null && nowY >= PAD_TOP - 6 && nowY <= f.plotBottom + 6;
    const grid = this.priceAxis(
      useLog ? Math.exp(a) : a,
      useLog ? Math.exp(b) : b,
      f,
      yOf,
      (v, d) => v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }),
      nowShown ? nowY : null,
    );

    const bw = clamp(f.cell * 0.68, 1.2, 46);
    const maxVol = Math.max(...seen.map((c) => c.volDiv)) || 1;
    let marks = "";
    for (let i = f.first; i <= f.last; i++) {
      const c = data.candles[i]!;
      const x = f.xOf(i);
      const cls = c.close === null || c.close === c.open ? "flat" : c.close > c.open! ? "rise" : "fall";
      if (c.volDiv > 0) {
        const vh = Math.max(1, (c.volDiv / maxVol) * f.volH);
        marks += `<rect class="vol ${cls}" x="${px(x - bw / 2)}" y="${px(f.bottom - vh)}" width="${px(bw)}" height="${px(vh)}"/>`;
      }
      if (c.unusual !== null) {
        marks += `<circle class="odd" cx="${px(x)}" cy="${px(clamp(yOf(c.unusual), PAD_TOP, f.plotBottom))}" r="4"/>`;
      }
      if (c.close === null) continue;
      const top = yOf(Math.max(c.open!, c.close));
      const h = Math.max(1.6, yOf(Math.min(c.open!, c.close)) - top);
      if (c.high! > Math.max(c.open!, c.close) || c.low! < Math.min(c.open!, c.close)) {
        marks += `<line class="wick ${cls}" x1="${px(x)}" x2="${px(x)}" y1="${px(yOf(c.high!))}" y2="${px(yOf(c.low!))}"/>`;
      }
      marks += `<rect class="candle ${cls}" x="${px(x - bw / 2)}" y="${px(top)}" width="${px(bw)}" height="${px(h)}" rx="${bw > 6 ? 1 : 0}"/>`;
    }

    const extreme = (value: number, isHigh: boolean): string => {
      const i = data.candles.findIndex((c, k) => k >= f.first && k <= f.last && (isHigh ? c.high : c.low) === value);
      if (i < 0) return "";
      const text = fmtNum(value);
      const x = clamp(f.xOf(i), text.length * 4.6 + 2, f.w - text.length * 4.6 - 2);
      return `<text class="extreme" x="${px(x)}" y="${px(yOf(value) + (isHigh ? -9 : 20))}" text-anchor="middle">${text}</text>`;
    };
    const extremes = priced.length > 1 && hi > lo ? extreme(hi, true) + extreme(lo, false) : "";

    const nowCls = newest && newest.close! >= newest.open! ? "rise" : "fall";
    const nowTag =
      newest && nowShown
        ? `<line class="now-line ${nowCls}" x1="0" x2="${px(f.w)}" y1="${px(nowY)}" y2="${px(nowY)}"/>${this.tag(f, nowY, fmtNum(newest.close), `now-tag ${nowCls}`)}`
        : "";

    const first = priced[0];
    const end = priced[priced.length - 1];
    this.svg.setAttribute(
      "aria-label",
      first && end
        ? `${data.title}, from ${fmtNum(first.open)} to ${fmtNum(end.close)} ${data.unitLabel}, between ${fmtNum(lo)} and ${fmtNum(hi)}. Use the arrow keys to read single candles.`
        : `${data.title}, only unusual prices in this time`,
    );
    return `${grid}<g clip-path="url(#plot-clip)">${marks}</g>${extremes}${nowTag}${this.crosshair(data, f, (y) => fmtNum(back(y)))}`;
  }

  private drawCompare(data: ChartData, f: Frame): string | null {
    // Every line starts at 0% on its first visible price.
    const lines = data.compare.map((s) => {
      const vals = s.values.slice(f.first, f.last + 1);
      const base = vals.find((v): v is number => v !== null && v > 0);
      return { ...s, pct: vals.map((v) => (v === null || base === undefined ? null : (v / base - 1) * 100)) };
    });
    const all = lines.flatMap((s) => s.pct.filter((v): v is number => v !== null));
    if (all.length === 0) return null;
    const lo = Math.min(0, ...all);
    const hi = Math.max(0, ...all);
    const room = (hi - lo || 10) * 0.08;
    const a = lo - room;
    const b = hi + room;
    const yOf = (v: number): number => PAD_TOP + ((b - v) / (b - a)) * (f.plotBottom - PAD_TOP);
    const grid = this.priceAxis(a, b, f, yOf, (v, d) => (v === 0 ? "0%" : `${v > 0 ? "+" : "−"}${Math.abs(v).toFixed(d)}%`), null);

    let marks = `<line class="zero" x1="0" x2="${px(f.w)}" y1="${px(yOf(0))}" y2="${px(yOf(0))}"/>`;
    for (const s of lines) {
      let d = "";
      let open = false;
      s.pct.forEach((v, k) => {
        if (v === null) {
          open = false;
          return;
        }
        const x = px(f.xOf(f.first + k));
        // A zero-length segment with round caps keeps a lonely hour visible as a dot.
        d += open ? `L${x} ${px(yOf(v))}` : `M${x} ${px(yOf(v))}h0`;
        open = true;
      });
      marks += `<path class="cmp-line" d="${d}" stroke="${s.color}"/>`;
    }
    this.svg.setAttribute("aria-label", `Change of ${data.compare.map((s) => s.name).join(", ")} in percent`);
    return `${grid}<g clip-path="url(#plot-clip)">${marks}</g>${this.crosshair(data, f, (y) => fmtPct(b - ((y - PAD_TOP) / (f.plotBottom - PAD_TOP)) * (b - a)))}`;
  }

  private tag(f: Frame, y: number, text: string, cls: string): string {
    const x = f.w + 4;
    const tw = f.W - x;
    return `<rect class="${cls}" x="${px(x)}" y="${px(y - 13)}" width="${px(tw)}" height="26" rx="2"/><text class="${cls} tag-text" x="${px(x + tw / 2)}" y="${px(y + 5)}" text-anchor="middle">${text}</text>`;
  }

  private crosshair(data: ChartData, f: Frame, priceAt: (y: number) => string): string {
    const h = this.hover;
    if (!h || h.index < f.first || h.index > f.last) return "";
    const c = data.candles[h.index]!;
    const x = clamp(f.xOf(h.index), 0, f.w);
    const text = data.interval === "1h" || data.interval === "4h" ? `${dayLabel(c.tsSec)}, ${formatLocalTime(c.tsSec)}` : dayLabel(c.tsSec);
    const tw = text.length * 7.6 + 18;
    const tx = clamp(x, tw / 2, f.w - tw / 2);
    const showY = h.y !== null && h.y >= PAD_TOP && h.y <= f.plotBottom;
    return `<g class="cross"><line x1="${px(x)}" x2="${px(x)}" y1="${PAD_TOP - 14}" y2="${px(f.bottom)}"/>${
      showY ? `<line x1="0" x2="${px(f.w)}" y1="${px(h.y!)}" y2="${px(h.y!)}"/>${this.tag(f, h.y!, priceAt(h.y!), "cross-tag")}` : ""
    }<rect class="cross-tag" x="${px(tx - tw / 2)}" y="${f.H - 27}" width="${px(tw)}" height="26" rx="2"/><text class="cross-tag tag-text" x="${px(tx)}" y="${f.H - 9}" text-anchor="middle">${text}</text></g>`;
  }

  private writeReadout(data: ChartData): void {
    const n = data.candles.length;
    const index = this.hover ? this.hover.index : data.candles.findLastIndex((c) => c.close !== null);
    const c = data.candles[clamp(index, 0, n - 1)]!;
    const when = `<b>${esc(spanLabel(c, data.interval))}</b>`;

    if (data.compare.length > 0) {
      const from = Math.max(0, Math.floor(this.startSlot()));
      this.readout.innerHTML =
        when +
        data.compare
          .map((s) => {
            const base = s.values.slice(from).find((v): v is number => v !== null && v > 0);
            const v = s.values[index] ?? null;
            const pct = v === null || base === undefined ? "no trade" : fmtPct((v / base - 1) * 100);
            return `<span><i style="background:${s.color}"></i>${esc(s.name)} <em>${pct}</em></span>`;
          })
          .join("");
      return;
    }

    if (c.close === null) {
      this.readout.innerHTML =
        when +
        (c.unusual !== null
          ? `<span>Unusual price <em>${fmtNum(c.unusual)}</em>, left out of the chart</span>`
          : `<span>No trades</span>`);
      return;
    }
    const pct = (c.close / c.open! - 1) * 100;
    const cls = Math.abs(pct) < 0.05 ? "flat" : pct > 0 ? "up" : "down";
    const move = `<span class="${cls}">${cls === "flat" ? "" : pct > 0 ? "▲ " : "▼ "}${fmtPct(pct).replace(/^[+−]/, "")}</span>`;
    const cells: Array<[string, number]> =
      data.interval === "1h"
        ? [["Average", c.close]]
        : [["Open", c.open!], ["High", c.high!], ["Low", c.low!], ["Close", c.close]];
    this.readout.innerHTML = `${when}${cells.map(([k, v]) => `<span>${k} <em>${fmtNum(v)}</em></span>`).join("")}${move}${c.volDiv > 0 ? `<span>Traded <em>${fmtCompact(c.volDiv)}</em> Div</span>` : ""}${c.thin ? "<span>few trades</span>" : ""}`;
  }
}

interface Frame {
  W: number;
  H: number;
  w: number;
  cell: number;
  xOf: (i: number) => number;
  first: number;
  last: number;
  volH: number;
  bottom: number;
  plotBottom: number;
}
