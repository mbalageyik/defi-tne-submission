/**
 * Chart arithmetic shared by the SVG charts (docs/DESIGN.md §3.3, §6.3): linear scales, round tick
 * values, hourly time ticks at least 64 px apart, thinning of tick labels so that no two sit closer than
 * 8 px, and stacking of value plates that must never overlap. Pure functions: the charts call them with
 * measured widths, the tests with estimated ones.
 */

export interface Scale {
  (v: number): number;
  readonly domain: readonly [number, number];
  readonly range: readonly [number, number];
  invert(px: number): number;
}

/** A linear map from `domain` to `range` (a flat domain maps to the middle of the range). */
export function linearScale(domain: readonly [number, number], range: readonly [number, number]): Scale {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  const span = d1 - d0;
  const f = ((v: number) => (span === 0 ? (r0 + r1) / 2 : r0 + ((v - d0) / span) * (r1 - r0))) as Scale;
  Object.defineProperty(f, 'domain', { value: [d0, d1] as const });
  Object.defineProperty(f, 'range', { value: [r0, r1] as const });
  Object.defineProperty(f, 'invert', { value: (px: number) => (r1 === r0 ? d0 : d0 + ((px - r0) / (r1 - r0)) * span) });
  return f;
}

/** Smallest and largest finite value (null when there is none). */
export function extent(values: readonly (number | null | undefined)[]): readonly [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (v === null || v === undefined || !Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return lo === Infinity ? null : [lo, hi];
}

/** A step of 1, 2, 2.5 or 5 times a power of ten close to span / count. */
export function niceStep(span: number, count: number): number {
  if (!(span > 0) || !(count > 0)) return 1;
  const raw = span / count;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const f = raw / pow;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nice * pow;
}

/** Round tick values covering [min, max], about `count` of them. */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [];
  if (min === max) return [min];
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  const step = niceStep(hi - lo, count);
  const first = Math.ceil(lo / step - 1e-9) * step;
  const out: number[] = [];
  for (let v = first; v <= hi + step * 1e-9; v += step) out.push(Number(v.toPrecision(12)));
  return out;
}

/** A domain widened to round ticks with a margin, for a value axis. */
export function niceDomain(lo: number, hi: number, count = 5, margin = 0.08): readonly [number, number] {
  if (lo === hi) {
    const pad = lo === 0 ? 1 : Math.abs(lo) * 0.02;
    return [lo - pad, hi + pad];
  }
  const pad = (hi - lo) * margin;
  const step = niceStep(hi - lo + 2 * pad, count);
  return [Math.floor((lo - pad) / step) * step, Math.ceil((hi + pad) / step) * step];
}

export interface TickLabel {
  /** Centre (or anchor point) of the label along the axis, px. */
  readonly at: number;
  /** Label width along the axis, px. */
  readonly width: number;
  /** Where the label sits relative to `at`. */
  readonly anchor?: 'start' | 'middle' | 'end';
}

const span = (t: TickLabel): readonly [number, number] => {
  const a = t.anchor ?? 'middle';
  const x0 = a === 'start' ? t.at : a === 'end' ? t.at - t.width : t.at - t.width / 2;
  return [x0, x0 + t.width];
};

/**
 * Indexes of the labels to keep so that no two are closer than `minGap` px, keeping the first and
 * dropping the later of two that would touch. `blocked` spans (plates on the axis) hide what they cover.
 */
export function thinLabels(labels: readonly TickLabel[], minGap = 8, blocked: readonly (readonly [number, number])[] = []): number[] {
  // walk along the axis whatever order the ticks come in (a value axis runs upwards in px)
  const order = labels.map((l, i) => ({ i, s: span(l) })).sort((a, b) => a.s[0] - b.s[0] || a.i - b.i);
  const keep: number[] = [];
  let lastEnd = -Infinity;
  for (const { i, s } of order) {
    const [x0, x1] = s;
    if (blocked.some(([b0, b1]) => x0 < b1 + 2 && x1 > b0 - 2)) continue;
    if (x0 < lastEnd + minGap) continue;
    keep.push(i);
    lastEnd = x1;
  }
  return keep.sort((a, b) => a - b);
}

/** True when every pair of kept labels is at least `minGap` px apart (for tests and assertions). */
export function labelsClear(labels: readonly TickLabel[], minGap = 8): boolean {
  const spans = labels.map(span).sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < spans.length; i++) if (spans[i]![0] < spans[i - 1]![1] + minGap) return false;
  return true;
}

const HOUR = 3_600;
const STEPS_H = [1, 2, 3, 6, 12, 24, 48, 72, 168] as const;

/**
 * Hour-aligned (UTC) tick times between t0 and t1 for a plot `width` px wide: the smallest step of 1, 2,
 * 3, 6, 12 or 24 hours (or whole days) whose ticks fall at least `minSpacing` px apart. `allowed`
 * narrows the steps (the candle chart uses 6 and 24 hours only).
 */
export function timeTicks(t0: number, t1: number, width: number, minSpacing = 64, allowed: readonly number[] = STEPS_H): number[] {
  if (!(t1 > t0) || !(width > 0)) return [];
  const pxPerSecond = width / (t1 - t0);
  const steps = allowed.length > 0 ? allowed : STEPS_H;
  const hours = steps.find((h) => h * HOUR * pxPerSecond >= minSpacing) ?? steps[steps.length - 1]!;
  const step = hours * HOUR;
  const first = Math.ceil(t0 / step) * step;
  const out: number[] = [];
  for (let t = first; t <= t1; t += step) out.push(t);
  return out;
}

/** "06:00" for an hour tick, "5 Dec" at midnight UTC. */
export function hourTickText(t: number): string {
  const d = new Date(t * 1000);
  if (d.getUTCHours() === 0 && d.getUTCMinutes() === 0) return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/**
 * Vertical positions for value plates on one axis (the last price, the index reference): each wants
 * to sit centred on its value; plates that would overlap are pushed apart (by at least `gap`) and
 * kept inside [top, bottom]. Plates keep their order.
 */
export function stackPlates(wanted: readonly number[], height: number, top: number, bottom: number, gap = 2): number[] {
  const order = wanted.map((y, i) => ({ y, i })).sort((a, b) => a.y - b.y);
  const ys = order.map((o) => Math.min(Math.max(o.y, top + height / 2), bottom - height / 2));
  for (let k = 1; k < ys.length; k++) if (ys[k]! < ys[k - 1]! + height + gap) ys[k] = ys[k - 1]! + height + gap;
  for (let k = ys.length - 1; k >= 0; k--) {
    const limit = k === ys.length - 1 ? bottom - height / 2 : ys[k + 1]! - height - gap;
    if (ys[k]! > limit) ys[k] = limit;
  }
  const out = new Array<number>(wanted.length);
  order.forEach((o, k) => {
    out[o.i] = ys[k]!;
  });
  return out;
}

/** Round to the half pixel, so a 1 px line lands on a pixel row. */
export const crisp = (v: number): number => Math.round(v) + 0.5;

/** A path through points, with a break wherever a value is missing. */
export function brokenPath(points: readonly (readonly [number, number] | null)[]): string {
  let d = '';
  let pen = false;
  for (const p of points) {
    if (!p) {
      pen = false;
      continue;
    }
    d += `${pen ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`;
    pen = true;
  }
  return d;
}
