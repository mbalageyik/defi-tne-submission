/**
 * One bar per hour of chain time (docs/DESIGN.md §3.3): bars in the grade-2 tone with a 2 px rounded
 * top; the hour in progress outlined in the live mark over the live wash; the highest bar carries its
 * value on a plate; hour labels every six hours with the day at midnight. No hover tag. A visually
 * hidden table carries the same numbers for screen readers. The caller's Figure says what one bar is.
 */
import { useMemo } from 'react';
import { cx } from './classes.js';
import { crisp, hourTickText, linearScale, thinLabels, timeTicks } from './chart.js';
import { LabelPlate, plateBox } from './LabelPlate.js';
import { textWidth, TICK_STYLE, VALUE_STYLE } from './text.js';
import { useElementWidth, useFontsReady } from './useMeasure.js';

export interface HourBar {
  /** Start of the hour (unix seconds, chain time). */
  readonly t: number;
  readonly value: number;
}

export interface HourBarsProps {
  readonly bars: readonly HourBar[];
  /** Chain time now: the bar of the hour in progress is outlined. */
  readonly now: number;
  readonly valueText: (v: number) => string;
  /** What a bar measures ("tUSDC notional"). */
  readonly unit: string;
  readonly height?: number | undefined;
  /** The hour of a bar for the table ("5 Dec 09:00 UTC"); default the hour tick text. */
  readonly timeText?: (t: number) => string | undefined;
  /** Accessible name ("Notional traded per hour"). */
  readonly label?: string | undefined;
  /**
   * A recording (the Demo snapshot): nothing is live, so the last hour is outlined in ink with no wash
   * (docs/DESIGN.md §2.2.1), and the words say "the hour of the recording".
   */
  readonly recorded?: boolean | undefined;
  readonly className?: string | undefined;
}

const HOUR = 3_600;
const PAD = { top: 30, right: 4, bottom: 26, left: 4 } as const;

/** Index of the bar of the hour in progress (null when none is). */
export function hourInProgress(bars: readonly HourBar[], now: number): number | null {
  const i = bars.findIndex((b) => now >= b.t && now < b.t + HOUR);
  return i >= 0 ? i : null;
}

/** Index of the highest bar (the first of equals); null when every bar is zero. */
export function peakBar(bars: readonly HourBar[]): number | null {
  let best: number | null = null;
  bars.forEach((b, i) => {
    if (b.value > 0 && (best === null || b.value > bars[best]!.value)) best = i;
  });
  return best;
}

export function HourBars({ bars, now, valueText, unit, height = 200, timeText = hourTickText, label = 'Bars by hour', recorded = false, className }: HourBarsProps) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const fonts = useFontsReady();
  const sorted = useMemo(() => [...bars].sort((a, b) => a.t - b.t), [bars]);
  const live = hourInProgress(sorted, now);
  const peak = peakBar(sorted);

  const geo = useMemo(() => {
    if (width <= 0 || sorted.length === 0) return null;
    const t0 = sorted[0]!.t;
    const t1 = sorted[sorted.length - 1]!.t + HOUR;
    const slots = Math.max(1, Math.round((t1 - t0) / HOUR));
    const plotW = width - PAD.left - PAD.right;
    const slot = plotW / slots;
    const barW = Math.max(1, slot * 0.72);
    const x = (t: number) => PAD.left + ((t - t0) / HOUR) * slot + (slot - barW) / 2;
    const max = Math.max(1e-9, ...sorted.map((b) => b.value));
    const y = linearScale([0, max], [height - PAD.bottom, PAD.top]);
    const ticks = timeTicks(t0, t1, plotW, 48, [6, 12, 24]);
    // each label starts at its tick, moved left where it would run past the plot's right edge
    const labels = ticks.map((t) => {
      const text = hourTickText(t);
      const w = textWidth(text, TICK_STYLE);
      const tick = PAD.left + ((t - t0) / HOUR) * slot;
      return { t, text, w, tick, at: Math.max(0, Math.min(tick, width - PAD.right - w)) };
    });
    const keep = thinLabels(
      labels.map((l) => ({ at: l.at, width: l.w, anchor: 'start' as const })),
      8,
    ).map((i) => labels[i]!);
    return { slot, barW, x, y, keep };
  }, [width, height, sorted, fonts]);

  const total = sorted.reduce((s, b) => s + b.value, 0);
  const summary = `${label}: ${sorted.length} ${sorted.length === 1 ? 'hour' : 'hours'}, ${valueText(total)} in all${peak !== null ? `, highest ${valueText(sorted[peak]!.value)} at ${timeText(sorted[peak]!.t)}` : ''}${live !== null ? `; the last bar is the hour ${recorded ? 'of the recording' : 'in progress'}` : ''}.`;

  return (
    <div className={cx('min-w-0', className)}>
      <div ref={ref} role="img" aria-label={summary} className="relative" style={{ height }}>
        {geo ? (
          <svg width={width} height={height} aria-hidden="true" focusable="false" className="block">
            <line x1={PAD.left} x2={width - PAD.right} y1={crisp(height - PAD.bottom)} y2={crisp(height - PAD.bottom)} stroke="var(--a-edge)" strokeWidth={1} />
            {sorted.map((b, i) => {
              const x = geo.x(b.t);
              const top = b.value > 0 ? Math.min(geo.y(b.value), height - PAD.bottom - 1) : height - PAD.bottom;
              const h = height - PAD.bottom - top;
              if (i === live) {
                const liveTop = Math.min(top, height - PAD.bottom - 4);
                return (
                  <rect
                    key={b.t}
                    x={x + 0.75}
                    y={liveTop + 0.75}
                    width={Math.max(1, geo.barW - 1.5)}
                    height={Math.max(1, height - PAD.bottom - liveTop - 0.75)}
                    rx={2}
                    fill={recorded ? 'none' : 'var(--a-live-wash)'}
                    stroke={recorded ? 'var(--a-fg)' : 'var(--a-live-mark)'}
                    strokeWidth={1.5}
                  />
                );
              }
              return h > 0 ? <path key={b.t} d={roundedTop(x, top, geo.barW, h, Math.min(2, geo.barW / 2))} fill="var(--a-grade-2)" /> : null;
            })}
            {/* hour labels every six hours, the day at midnight */}
            <g className="font-mono" fontSize={11} fill="var(--a-fg-3)">
              {geo.keep.map((l) => (
                <g key={l.t}>
                  <line x1={crisp(l.tick)} x2={crisp(l.tick)} y1={height - PAD.bottom} y2={height - PAD.bottom + 4} stroke="var(--a-edge)" />
                  <text x={l.at} y={height - 8}>
                    {l.text}
                  </text>
                </g>
              ))}
            </g>
            {/* the peak's value on a plate */}
            {peak !== null ? <PeakPlate x={geo.x(sorted[peak]!.t) + geo.barW / 2} y={geo.y(sorted[peak]!.value) - 8} text={valueText(sorted[peak]!.value)} width={width} /> : null}
          </svg>
        ) : null}
        {sorted.length === 0 ? (
          <div className="absolute inset-0 grid place-items-center">
            <p className="rounded-xs bg-inset px-3 py-1.5 text-caption text-fg-2">Nothing in these hours</p>
          </div>
        ) : null}
      </div>
      <table className="sr-only">
        <caption>
          {label} ({unit})
        </caption>
        <thead>
          <tr>
            <th scope="col">Hour</th>
            <th scope="col">Value</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((b, i) => (
            <tr key={b.t}>
              <td>
                {timeText(b.t)}
                {i === live ? (recorded ? ' (the hour of the recording)' : ' (in progress)') : ''}
              </td>
              <td>{valueText(b.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A bar with rounded top corners. */
function roundedTop(x: number, y: number, w: number, h: number, r: number): string {
  const rr = Math.min(r, h);
  return `M${x} ${y + h}V${y + rr}Q${x} ${y} ${x + rr} ${y}H${x + w - rr}Q${x + w} ${y} ${x + w} ${y + rr}V${y + h}Z`;
}

function PeakPlate({ x, y, text, width }: { x: number; y: number; text: string; width: number }) {
  const w = textWidth(text, VALUE_STYLE);
  // keep the plate inside the chart
  const box = plateBox(x, y, w, VALUE_STYLE.size, 'middle');
  const shift = box.x < 0 ? -box.x : box.x + box.w > width ? width - (box.x + box.w) : 0;
  return <LabelPlate x={x + shift} y={Math.max(14, y)} anchor="middle" text={text} style={{ ...VALUE_STYLE, weight: 600 }} fill="var(--a-fg)" plate="var(--a-surface)" stroke="var(--a-rule)" />;
}
