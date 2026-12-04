/**
 * Hourly candles of a key's prints (docs/DESIGN.md §3.3), drawn for a night panel: up candles hollow
 * (a 1.5 px up stroke), down candles filled in the down colour, both at 6:1 or more against the panel,
 * so they read without colour; wicks 1 px, bodies at least 1 px tall; volume bars in the bottom fifth.
 * The official index value is a dashed reference line with its plate; the last close sits on a plate on
 * the price axis. A readout line above the plot shows the latest candle, or the one under the pointer
 * or chosen with the arrow keys (the chart is focusable); it keeps the height of its longest reading, so
 * the plot never moves under the pointer. Time ticks every 6 or 24 hours, at least 64 px apart, each a
 * short mark under its hour's candle with the hour centred on it; a tick label under a plate is hidden,
 * and the price axis widens to its widest plate. No prints: a centred plate says so.
 */
import { Fragment, useId, useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { cx, SEGMENT, SEGMENT_ITEM } from './classes.js';
import { crisp, extent, hourTickText, linearScale, niceDomain, niceTicks, stackPlates, thinLabels, timeTicks } from './chart.js';
import { LabelPlate } from './LabelPlate.js';
import { textWidth, TICK_STYLE, VALUE_STYLE } from './text.js';
import { useElementWidth, useFontsReady } from './useMeasure.js';

export interface Candle {
  /** Start of the hour (unix seconds, chain time). */
  readonly t: number;
  readonly o: number;
  readonly h: number;
  readonly l: number;
  readonly c: number;
  /** Volume in lots. */
  readonly v?: number | undefined;
}

export interface CandleChartProps {
  readonly candles: readonly Candle[];
  /** Unit of the prices ("$/M dTok"). */
  readonly unit: string;
  /** The key's official index value, drawn as a dashed line ("index $4.820"). */
  readonly reference?: { readonly value: number; readonly label: string } | undefined;
  readonly ranges?: readonly string[] | undefined;
  readonly range?: string | undefined;
  readonly onRange?: (range: string) => void | undefined;
  readonly height?: number | undefined;
  /** Chain time now: the candle of the hour in progress is marked as such in the readout. */
  readonly now?: number | undefined;
  /** Date and time of a candle for the readout ("4 Dec 08:00 UTC"). */
  readonly timeText: (t: number) => string;
  /** A price ("4.805" or "$4.805"). */
  readonly valueText: (v: number) => string;
  /** Volume for the readout ("17 lots"). */
  readonly volumeText?: (v: number) => string | undefined;
  readonly emptyText?: string | undefined;
  /** Accessible name of the chart ("Hourly prints of DGT.G1.USE.D2"). */
  readonly label?: string | undefined;
  readonly className?: string | undefined;
}

const PAD = { top: 12, right: 64, bottom: 26, left: 4 } as const;
const HOUR = 3_600;
/** Said after the time of the candle of the hour in progress. */
const PROGRESS = '(in progress)';

/** One reading: "6 Dec 14:00 UTC (in progress) · O 4.825 H 4.830 L 4.825 C 4.830 · 1.8M dTok", broken only between its parts. */
function Readout({ time, inProgress, parts }: { readonly time: string; readonly inProgress: boolean; readonly parts: readonly string[] }) {
  return (
    <>
      <span className="whitespace-nowrap text-fg">{time}</span>
      {inProgress ? (
        <>
          {' '}
          <span className="whitespace-nowrap text-fg">{PROGRESS}</span>
        </>
      ) : null}
      {'\u00a0\u00b7 '}
      {parts.map((part, i) => (
        <Fragment key={i}>
          <span className="whitespace-nowrap">
            {part}
            {i === 3 && parts.length > 4 ? '\u00a0\u00b7' : ''}
          </span>{' '}
        </Fragment>
      ))}
    </>
  );
}

/** A time tick's label: centred on its hour, anchored inwards where centring would cross the svg's edge. */
export interface TimeTickLabel {
  readonly t: number;
  readonly text: string;
  readonly at: number;
  readonly width: number;
  readonly anchor: 'start' | 'middle' | 'end';
}

/** Labels of hour ticks at `xOf(t)` in an svg `width` px wide (DESIGN §6.1: no label crosses the edge). */
export function timeTickLabels(ticks: readonly number[], xOf: (t: number) => number, width: number, measure: (text: string) => number = (s) => textWidth(s, TICK_STYLE)): TimeTickLabel[] {
  return ticks.map((t) => {
    const text = hourTickText(t);
    const w = measure(text);
    const at = xOf(t);
    const anchor = at - w / 2 < 0 ? 'start' : at + w / 2 > width ? 'end' : 'middle';
    return { t, text, at, width: w, anchor };
  });
}

/** Geometry of one candle: hollow when it closed at or above its open, filled when below. */
export function candleShape(c: Candle, x: number, w: number, y: (v: number) => number) {
  const up = c.c >= c.o;
  const top = y(Math.max(c.o, c.c));
  const bottom = y(Math.min(c.o, c.c));
  const bodyH = Math.max(1, bottom - top);
  return {
    up,
    hollow: up,
    body: { x: x - w / 2, y: bodyH === 1 && bottom - top < 1 ? (top + bottom) / 2 - 0.5 : top, w, h: bodyH },
    wick: { x, y1: y(c.h), y2: y(c.l) },
  };
}

export function CandleChart({
  candles,
  unit,
  reference,
  ranges,
  range,
  onRange,
  height = 320,
  now,
  timeText,
  valueText,
  volumeText = (v) => `${v} ${v === 1 ? 'lot' : 'lots'}`,
  emptyText = 'No prints in this range',
  label = 'Price chart',
  className,
}: CandleChartProps) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const fonts = useFontsReady();
  const [picked, setPicked] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  const readoutId = useId();
  const sorted = useMemo(() => [...candles].sort((a, b) => a.t - b.t), [candles]);
  const n = sorted.length;
  const sel = picked !== null && picked < n ? picked : n - 1;

  const geo = useMemo(() => {
    if (width <= 0 || n === 0) return null;
    // the price axis is as wide as its widest plate (the last close, the index reference)
    const last0 = sorted[n - 1]!;
    const axisW = Math.max(
      PAD.right,
      textWidth(valueText(last0.c), { ...VALUE_STYLE, weight: 600 }) + 20,
      reference ? textWidth(reference.label, VALUE_STYLE) + 20 : 0,
    );
    const plotW = Math.max(40, width - PAD.left - axisW);
    const plotH = height - PAD.top - PAD.bottom;
    const volH = Math.round(plotH * 0.2);
    const priceH = plotH - volH - 8;
    const values = sorted.flatMap((c) => [c.h, c.l]);
    if (reference) values.push(reference.value);
    const ext = extent(values)!;
    const domain = niceDomain(ext[0], ext[1], 5, 0.06);
    const y = linearScale(domain, [PAD.top + priceH, PAD.top]);
    const t0 = sorted[0]!.t;
    const t1 = sorted[n - 1]!.t + HOUR;
    const slots = Math.max(1, Math.round((t1 - t0) / HOUR));
    const slot = plotW / slots;
    const x = (t: number) => PAD.left + ((t - t0) / HOUR + 0.5) * slot;
    const bodyW = Math.max(1, Math.min(14, slot * 0.6));
    const vmax = Math.max(1, ...sorted.map((c) => c.v ?? 0));
    const vy = linearScale([0, vmax], [PAD.top + plotH, PAD.top + plotH - volH]);
    // plates on the price axis: the last close and the reference, stacked so they never overlap
    const plateH = 18;
    const last = sorted[n - 1]!;
    const wanted = [y(last.c), ...(reference ? [y(reference.value)] : [])];
    const ys = stackPlates(wanted, plateH, PAD.top, PAD.top + priceH, 2);
    const blocked = ys.map((py) => [py - plateH / 2, py + plateH / 2] as const);
    const ticks = niceTicks(domain[0], domain[1], 5).filter((v) => v >= domain[0] && v <= domain[1]);
    const keepTicks = thinLabels(
      ticks.map((v) => ({ at: y(v), width: 14 })),
      4,
      blocked,
    ).map((i) => ticks[i]!);
    // each tick sits under its hour's candle (the centre of the hour's slot), not on the boundary before it
    const tt = timeTicks(t0, t1, plotW, 64, [6, 24]).filter((t) => t < t1);
    const timeLabels = timeTickLabels(tt, x, width);
    const keepTime = thinLabels(timeLabels, 8).map((i) => timeLabels[i]!);
    return { plotW, plotH, priceH, y, x, bodyW, vy, slot, ys, keepTicks, keepTime, t0, last, plateH };
  }, [width, n, sorted, height, reference, valueText, fonts]);

  const onPointer = (e: PointerEvent<SVGSVGElement>): void => {
    if (!geo) return;
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left - PAD.left;
    const i = Math.floor(px / geo.slot);
    const t = geo.t0 + i * HOUR;
    let best = -1;
    let bestD = Infinity;
    sorted.forEach((c, k) => {
      const d = Math.abs(c.t - t);
      if (d < bestD) {
        bestD = d;
        best = k;
      }
    });
    if (best >= 0) setPicked(best);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (n === 0) return;
    const cur = sel;
    let next = cur;
    if (e.key === 'ArrowLeft') next = Math.max(0, cur - 1);
    else if (e.key === 'ArrowRight') next = Math.min(n - 1, cur + 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = n - 1;
    else return;
    e.preventDefault();
    setPicked(next);
  };

  const shown = n > 0 ? sorted[sel]! : null;
  const progressOf = (c: Candle): boolean => now !== undefined && now >= c.t && now < c.t + HOUR;
  const inProgress = shown !== null && progressOf(shown);
  const parts = (c: Candle): string[] => [`O ${valueText(c.o)}`, `H ${valueText(c.h)}`, `L ${valueText(c.l)}`, `C ${valueText(c.c)}`, ...(c.v !== undefined ? [volumeText(c.v) ?? ''] : [])];
  // the longest reading (a monospaced line: the most characters), laid under the shown one so the readout keeps its height
  const longest = useMemo(() => {
    let best: Candle | null = null;
    let bestLen = -1;
    for (const c of sorted) {
      const len = timeText(c.t).length + (progressOf(c) ? PROGRESS.length + 1 : 0) + parts(c).join(' ').length;
      if (len > bestLen) {
        bestLen = len;
        best = c;
      }
    }
    return best;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sorted, now, timeText, valueText, volumeText]);
  const summary =
    n === 0
      ? `${label}: ${emptyText.toLowerCase()}.`
      : `${label}: ${n} hourly ${n === 1 ? 'candle' : 'candles'} from ${timeText(sorted[0]!.t)} to ${timeText(sorted[n - 1]!.t)}, last close ${valueText(sorted[n - 1]!.c)} ${unit}, high ${valueText(Math.max(...sorted.map((c) => c.h)))}, low ${valueText(Math.min(...sorted.map((c) => c.l)))}${reference ? `; ${reference.label}` : ''}.`;

  return (
    <div className={cx('min-w-0', className)}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="grid min-w-0 grow basis-72">
          <p id={readoutId} aria-live={focused ? 'polite' : undefined} className="col-start-1 row-start-1 min-w-0 max-w-none font-mono text-label text-fg-2">
            {shown ? <Readout time={timeText(shown.t)} inProgress={inProgress} parts={parts(shown)} /> : null}
          </p>
          {longest ? (
            <p aria-hidden="true" className="invisible col-start-1 row-start-1 min-w-0 max-w-none font-mono text-label">
              <Readout time={timeText(longest.t)} inProgress={progressOf(longest)} parts={parts(longest)} />
            </p>
          ) : null}
        </div>
        {ranges && ranges.length > 1 ? (
          <div role="group" aria-label="Range" className={SEGMENT}>
            {ranges.map((r) => (
              <button key={r} type="button" aria-pressed={r === range} onClick={() => onRange?.(r)} className={cx(SEGMENT_ITEM, 'font-mono')}>
                {r}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      <div
        ref={ref}
        role="group"
        aria-roledescription="chart"
        aria-label={summary}
        aria-describedby={readoutId}
        tabIndex={n > 0 ? 0 : -1}
        onKeyDown={onKey}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        className="relative mt-3 rounded-xs outline-offset-4"
        style={{ height }}
      >
        {geo ? (
          <svg width={width} height={height} aria-hidden="true" focusable="false" className="block" onPointerMove={onPointer} onPointerLeave={() => setPicked(null)}>
            {/* gridlines at the price ticks */}
            <g stroke="var(--a-rule)" strokeWidth={1}>
              {geo.keepTicks.map((v) => (
                <line key={v} x1={PAD.left} x2={PAD.left + geo.plotW} y1={crisp(geo.y(v))} y2={crisp(geo.y(v))} />
              ))}
            </g>
            {/* volume */}
            <g fill="var(--a-edge)">
              {sorted.map((c) =>
                c.v ? <rect key={`v${c.t}`} x={geo.x(c.t) - geo.bodyW / 2} y={geo.vy(c.v)} width={geo.bodyW} height={Math.max(1, PAD.top + geo.plotH - geo.vy(c.v))} /> : null,
              )}
            </g>
            {/* crosshair under the candles */}
            {picked !== null && shown ? <line x1={crisp(geo.x(shown.t))} x2={crisp(geo.x(shown.t))} y1={PAD.top} y2={PAD.top + geo.plotH} stroke="var(--a-fg-3)" strokeWidth={1} strokeDasharray="2 3" /> : null}
            {/* candles */}
            {sorted.map((c) => {
              const s = candleShape(c, geo.x(c.t), geo.bodyW, geo.y);
              const color = s.up ? 'var(--a-up)' : 'var(--a-down)';
              return (
                <g key={c.t}>
                  <line x1={crisp(s.wick.x)} x2={crisp(s.wick.x)} y1={s.wick.y1} y2={s.wick.y2} stroke={color} strokeWidth={1} />
                  {s.hollow ? (
                    <rect x={s.body.x + 0.75} y={s.body.y + 0.75} width={Math.max(0.5, s.body.w - 1.5)} height={Math.max(0.5, s.body.h - 1.5)} fill="var(--a-surface)" stroke={color} strokeWidth={1.5} />
                  ) : (
                    <rect x={s.body.x} y={s.body.y} width={s.body.w} height={s.body.h} fill={color} />
                  )}
                </g>
              );
            })}
            {/* the index reference */}
            {reference ? <line x1={PAD.left} x2={PAD.left + geo.plotW} y1={crisp(geo.y(reference.value))} y2={crisp(geo.y(reference.value))} stroke="var(--a-fg-2)" strokeWidth={1} strokeDasharray="4 4" /> : null}
            {/* price ticks on the right */}
            <g className="font-mono" fontSize={11} fill="var(--a-fg-3)">
              {geo.keepTicks.map((v) => (
                <text key={v} x={PAD.left + geo.plotW + 8} y={geo.y(v) + 4}>
                  {valueText(v)}
                </text>
              ))}
            </g>
            {/* time ticks: a short mark under the hour's candle, its hour centred under the mark */}
            <g stroke="var(--a-fg-3)" strokeWidth={1}>
              {geo.keepTime.map((l) => (
                <line key={l.t} x1={crisp(l.at)} x2={crisp(l.at)} y1={PAD.top + geo.plotH + 1} y2={PAD.top + geo.plotH + 5} />
              ))}
            </g>
            <g className="font-mono" fontSize={11} fill="var(--a-fg-3)">
              {geo.keepTime.map((l) => (
                <text key={l.t} x={l.at} y={height - 6} textAnchor={l.anchor}>
                  {l.text}
                </text>
              ))}
            </g>
            {/* plates: last close and the reference */}
            <LabelPlate x={PAD.left + geo.plotW + 8} y={geo.ys[0]! + 4} text={valueText(geo.last.c)} style={{ ...VALUE_STYLE, weight: 600 }} fill="var(--a-surface)" plate={geo.last.c >= geo.last.o ? 'var(--a-up)' : 'var(--a-down)'} />
            {reference && geo.ys[1] !== undefined ? <LabelPlate x={PAD.left + geo.plotW + 8} y={geo.ys[1] + 4} text={reference.label} style={VALUE_STYLE} fill="var(--a-fg)" plate="var(--a-inset)" stroke="var(--a-edge)" /> : null}
          </svg>
        ) : null}
        {n === 0 ? (
          <div className="absolute inset-0 grid place-items-center">
            <p className="rounded-xs bg-inset px-3 py-1.5 text-caption text-fg-2">{emptyText}</p>
          </div>
        ) : null}
      </div>
      <p className="sr-only">Prices in {unit}.</p>
    </div>
  );
}
