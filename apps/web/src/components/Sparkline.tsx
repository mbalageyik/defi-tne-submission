/**
 * Inline SVG sparkline of published index values (docs/DESIGN.md §3.2): a 1.25 px line in the label
 * colour (fg-2 in a night panel), `null` a gap, segments into a carried point dashed, the latest point a
 * dot (the live mark when it is the current period, else ink). role="img" with a text summary.
 */
import { cx } from './atlas/classes.js';
export interface SparkPoint {
  readonly value: number;
  /** Carried forward from the last official value (flag CARRIED): drawn dashed. */
  readonly carried?: boolean;
}

export interface SparklineProps {
  readonly points: readonly (SparkPoint | null)[];
  /** Text alternative, e.g. "24 published points, from $2.410 to $2.450". */
  readonly summary: string;
  readonly width?: number;
  readonly height?: number;
  readonly tone?: 'transacted' | 'posted';
  /** The last point is the current (provisional) period: its dot takes the live mark. */
  readonly live?: boolean | undefined;
  readonly className?: string | undefined;
}

interface Segment {
  readonly d: string;
  readonly carried: boolean;
}

/** Path segments for the points (exported for tests): runs of consecutive points, split at gaps and at carried/uncarried changes. */
export function sparkSegments(points: readonly (SparkPoint | null)[], width: number, height: number, pad = 2): { segments: Segment[]; last: { x: number; y: number } | null } {
  const values = points.filter((p): p is SparkPoint => p !== null).map((p) => p.value);
  if (values.length === 0) return { segments: [], last: null };
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const step = points.length > 1 ? (width - 2 * pad) / (points.length - 1) : 0;
  const xy = (i: number, v: number): { x: number; y: number } => ({
    x: points.length > 1 ? pad + i * step : width / 2,
    y: span === 0 ? height / 2 : pad + (1 - (v - min) / span) * (height - 2 * pad),
  });
  const segments: Segment[] = [];
  let last: { x: number; y: number } | null = null;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (!a || !b) continue;
    const p = xy(i - 1, a.value);
    const q = xy(i, b.value);
    segments.push({ d: `M${p.x.toFixed(1)} ${p.y.toFixed(1)}L${q.x.toFixed(1)} ${q.y.toFixed(1)}`, carried: b.carried === true });
  }
  for (let i = points.length - 1; i >= 0; i--) {
    const p = points[i];
    if (p) {
      last = xy(i, p.value);
      break;
    }
  }
  return { segments, last };
}

export function Sparkline({ points, summary, width = 160, height = 36, tone = 'transacted', live = false, className }: SparklineProps) {
  const { segments, last } = sparkSegments(points, width, height);
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      preserveAspectRatio="none"
      role="img"
      aria-label={summary}
      data-tone={tone}
      className={cx('block max-w-full overflow-visible', className)}
    >
      <line x1="0" x2={width} y1={height - 0.5} y2={height - 0.5} className="stroke-rule" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      {segments.map((seg, i) => (
        <path
          key={i}
          d={seg.d}
          fill="none"
          className="stroke-fg-3 night:stroke-fg-2"
          strokeWidth={1.25}
          strokeLinecap="round"
          strokeDasharray={seg.carried ? '2 3' : undefined}
          vectorEffect="non-scaling-stroke"
          data-carried={seg.carried ? '' : undefined}
        />
      ))}
      {/* The latest point: a round dot that stays round however the line is stretched (a zero-length round-capped stroke). */}
      {last ? (
        <path
          d={`M${last.x.toFixed(1)} ${last.y.toFixed(1)}h0`}
          className={live ? 'stroke-live-mark' : 'stroke-fg'}
          strokeWidth={4.5}
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
          data-last=""
        />
      ) : null}
    </svg>
  );
}
