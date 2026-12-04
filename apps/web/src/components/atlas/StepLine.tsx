/**
 * An index history as a step line (docs/DESIGN.md §3.3): each published value holds until the next
 * period; carried values (an insufficient period that kept the last official value) are dashed; a period
 * with nothing published leaves a gap; the latest point is marked. `spark` draws it small without axes
 * (the index board's wide variant and tables). `running` adds the period in progress as its own live mark
 * after the line, a little apart from it: the published line keeps its ink dot, and only what is happening
 * now is in the live colour (§2.2.1).
 */
import { useMemo } from 'react';
import { cx } from './classes.js';
import { crisp, extent, hourTickText, linearScale, niceDomain, niceTicks, thinLabels, timeTicks } from './chart.js';
import { textWidth, TICK_STYLE } from './text.js';
import { useElementWidth, useFontsReady } from './useMeasure.js';

export interface StepPoint {
  /** Start of the period (unix seconds). */
  readonly t: number;
  /** The value of the period, or null when nothing was published. */
  readonly value: number | null;
  /** The value was carried forward from an earlier period. */
  readonly carried?: boolean | undefined;
}

export interface StepLineProps {
  readonly points: readonly StepPoint[];
  readonly unit: string;
  readonly valueText: (v: number) => string;
  readonly timeText: (t: number) => string;
  readonly height?: number | undefined;
  /** Small, without axes (a sparkline). */
  readonly spark?: boolean | undefined;
  /** Width of a spark (px); the full chart takes its container's width. */
  readonly sparkWidth?: number | undefined;
  /** The latest point is the period in progress: it is marked in the live colour. */
  readonly live?: boolean | undefined;
  /**
   * The period in progress, with its value so far: drawn as a live mark after the line, at the right edge;
   * the latest published point stays ink. Leave it out when nothing is live (the Demo snapshot).
   */
  readonly running?: { readonly value: number } | undefined;
  readonly label?: string | undefined;
  readonly className?: string | undefined;
}

export interface StepSegment {
  /** x pairs and value of one held step. */
  readonly x0: number;
  readonly x1: number;
  readonly y: number;
  readonly carried: boolean;
  /** Vertical join from the previous step's value, when there is one with no gap between. */
  readonly fromY: number | null;
}

/** The centre of a label `w` px wide wanted at `x`, moved inside [lo, hi] so it never leaves the plot. */
export function clampedCentre(x: number, w: number, lo: number, hi: number): number {
  if (hi - lo <= w) return (lo + hi) / 2;
  return Math.min(Math.max(x, lo + w / 2), hi - w / 2);
}

/** The held steps of a history: one per period with a value, joined vertically to the previous one unless a gap separates them. */
export function stepSegments(points: readonly StepPoint[], x: (t: number) => number, y: (v: number) => number, periodEnd: (i: number) => number): StepSegment[] {
  const out: StepSegment[] = [];
  let prev: number | null = null;
  points.forEach((p, i) => {
    if (p.value === null || !Number.isFinite(p.value)) {
      prev = null;
      return;
    }
    const py = y(p.value);
    out.push({ x0: x(p.t), x1: periodEnd(i), y: py, carried: p.carried === true, fromY: prev });
    prev = py;
  });
  return out;
}

export function StepLine({ points, unit, valueText, timeText, height, spark = false, sparkWidth = 96, live = false, running, label = 'Index history', className }: StepLineProps) {
  const [ref, measured] = useElementWidth<HTMLDivElement>();
  const fonts = useFontsReady();
  // Callers build a fresh array on every poll: the geometry below (and its tick measurements) is kept
  // while the points themselves are the same (docs/DESIGN.md §9).
  const pointsKey = points.map((p) => `${p.t}:${p.value ?? ''}:${p.carried === true ? 1 : 0}`).join(',');
  const sorted = useMemo(() => [...points].sort((a, b) => a.t - b.t), [pointsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const width = spark ? sparkWidth : measured;
  const H = height ?? (spark ? 24 : 220);
  const runV = running && Number.isFinite(running.value) ? running.value : undefined;
  const dot = spark ? 2.25 : 3.5;
  // the plot's right edge (the value axis sits past it); the running mark takes its own room inside it,
  // apart from the line's last dot
  const axisRight = spark ? 4 : 56;
  const runRoom = runV !== undefined ? (spark ? 10 : 18) : 0;
  const pad = spark ? { top: 3, right: axisRight + runRoom, bottom: 3, left: 1 } : { top: 14, right: axisRight + runRoom, bottom: 26, left: 4 };
  const ext = useMemo(() => {
    const values = sorted.map((p) => p.value);
    return extent(runV !== undefined ? [...values, runV] : values);
  }, [sorted, runV]);

  const geo = useMemo(() => {
    if (width <= 0 || sorted.length === 0 || !ext) return null;
    const period = sorted.length > 1 ? Math.max(1, Math.min(...sorted.slice(1).map((p, i) => p.t - sorted[i]!.t))) : 3_600;
    const t0 = sorted[0]!.t;
    const t1 = sorted[sorted.length - 1]!.t + period;
    const x = linearScale([t0, t1], [pad.left, width - pad.right]);
    const domain = spark ? ([ext[0], ext[1]] as const) : niceDomain(ext[0], ext[1], 4, 0.1);
    const y = linearScale(domain[0] === domain[1] ? [domain[0] - 1, domain[1] + 1] : domain, [H - pad.bottom, pad.top]);
    const segs = stepSegments(sorted, x, y, (i) => x(sorted[i + 1]?.t ?? t1));
    const ticks = spark ? [] : niceTicks(domain[0], domain[1], 4).filter((v) => v >= domain[0] && v <= domain[1]);
    const tt = spark ? [] : timeTicks(t0, t1, width - pad.left - pad.right, 64);
    // each label centred on its tick, but kept inside the plot (the first and last ticks sit at its edges)
    const timeLabels = tt.map((t) => {
      const text = hourTickText(t);
      const w = textWidth(text, TICK_STYLE);
      return { t, text, w, at: clampedCentre(x(t), w, 0, width - pad.right) };
    });
    const keepTime = thinLabels(timeLabels.map((l) => ({ at: l.at, width: l.w })), 8).map((i) => timeLabels[i]!);
    // the running mark: at the right edge of the plot, at its value so far
    const runAt = runV !== undefined ? { cx: width - axisRight - dot, cy: y(runV) } : null;
    return { x, y, segs, ticks, keepTime, t1, runAt };
  }, [width, sorted, ext, spark, H, pad.left, pad.right, pad.top, pad.bottom, fonts, runV, axisRight, dot]);

  const lastWithValue = [...sorted].reverse().find((p) => p.value !== null);
  const carriedCount = sorted.filter((p) => p.carried && p.value !== null).length;
  const gaps = sorted.filter((p) => p.value === null).length;
  const summary =
    lastWithValue && lastWithValue.value !== null
      ? `${label}: ${sorted.length} periods from ${timeText(sorted[0]!.t)}, latest ${valueText(lastWithValue.value)} ${unit} at ${timeText(lastWithValue.t)}${carriedCount ? `, ${carriedCount} carried` : ''}${gaps ? `, ${gaps} without a value` : ''}${runV !== undefined ? `; this period so far ${valueText(runV)} ${unit}` : ''}.`
      : `${label}: no published value yet${runV !== undefined ? `; this period so far ${valueText(runV)} ${unit}` : ''}.`;

  const svg = geo ? (
    <svg width={width} height={H} aria-hidden="true" focusable="false" className="block overflow-visible">
      {!spark ? (
        <g>
          <g stroke="var(--a-rule)" strokeWidth={1}>
            {geo.ticks.map((v) => (
              <line key={v} x1={pad.left} x2={width - axisRight} y1={crisp(geo.y(v))} y2={crisp(geo.y(v))} />
            ))}
          </g>
          <g className="font-mono" fontSize={11} fill="var(--a-fg-3)">
            {geo.ticks.map((v) => (
              <text key={v} x={width - axisRight + 8} y={geo.y(v) + 4}>
                {valueText(v)}
              </text>
            ))}
            {geo.keepTime.map((l) => (
              <text key={l.t} x={l.at} y={H - 8} textAnchor="middle">
                {l.text}
              </text>
            ))}
          </g>
        </g>
      ) : null}
      <g fill="none" strokeWidth={spark ? 1.25 : 1.75} strokeLinejoin="round" strokeLinecap="round">
        {geo.segs.map((s, i) => (
          <g key={i} stroke={spark ? 'var(--a-fg-3)' : 'var(--a-fg)'} strokeDasharray={s.carried ? '3 3' : undefined}>
            {s.fromY !== null ? <line x1={s.x0} x2={s.x0} y1={s.fromY} y2={s.y} /> : null}
            <line x1={s.x0} x2={s.x1} y1={s.y} y2={s.y} />
          </g>
        ))}
      </g>
      {geo.segs.length > 0 ? (
        <circle cx={geo.segs[geo.segs.length - 1]!.x1} cy={geo.segs[geo.segs.length - 1]!.y} r={dot} fill={live && runV === undefined ? 'var(--a-live-mark)' : 'var(--a-fg)'} />
      ) : null}
      {geo.runAt ? <circle data-running="" cx={geo.runAt.cx} cy={geo.runAt.cy} r={dot} fill="var(--a-live-mark)" /> : null}
    </svg>
  ) : null;

  if (spark) {
    return (
      <span role="img" aria-label={summary} className={cx('inline-block align-middle', className)} style={{ width: sparkWidth, height: H }}>
        {svg}
      </span>
    );
  }
  return (
    <div ref={ref} role="img" aria-label={summary} className={cx('relative min-w-0', className)} style={{ height: H }}>
      {svg}
      {!lastWithValue ? (
        <div className="absolute inset-0 grid place-items-center">
          <p className="rounded-xs bg-inset px-3 py-1.5 text-caption text-fg-2">No published value yet</p>
        </div>
      ) : null}
    </div>
  );
}
