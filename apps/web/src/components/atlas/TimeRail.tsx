/**
 * A route line through time (docs/DESIGN.md §3.3): the stations of a series, an exit or a slice at
 * their real chain times, the past part in ink and the future part dashed in the control edge colour (3:1), gaps longer than six hours
 * drawn as a break, and "now" as a live line with its plate. `full` puts each station's detail under
 * it (the Overview), `compact` is one line (the series header), `vertical` stacks the stations with
 * "now" as a row between them (phones; `full` and `compact` switch to it when the width is too small).
 * Semantics: an ordered list named `label`, the current station `aria-current="step"`; the drawing is
 * hidden from screen readers. Time is chain time: the caller passes `now` from the chain clock.
 */
import { Fragment, useMemo, type CSSProperties, type ReactNode } from 'react';
import { cx } from './classes.js';
import { LABEL_STYLE, textWidth, TICK_STYLE, VALUE_STYLE, type TextStyle } from './text.js';
import { useElementWidth, useFontsReady } from './useMeasure.js';

export interface RailStation {
  readonly key: string;
  /** Phase name, set above the line in the label face: "Trading", "Delivery". */
  readonly label: string;
  /** When the station is reached (unix seconds, chain time). */
  readonly at: number;
  /** End of the station's span, when it has one (a delivery window). */
  readonly until?: number | undefined;
  /** The time as written under the station; default `timeText(at)` (and `until`). */
  readonly when?: string | undefined;
  /** Text under the station (`full` and `vertical`). */
  readonly detail?: ReactNode | undefined;
  /** Draw the station in caution (an exit window about to close). */
  readonly caution?: boolean | undefined;
}

export interface TimeRailProps {
  readonly stations: readonly RailStation[];
  /** Chain time now (unix seconds). */
  readonly now: number;
  readonly timeText: (t: number) => string;
  readonly variant?: 'full' | 'compact' | 'vertical' | undefined;
  /** Accessible name of the list ("Life of series #34"). */
  readonly label: string;
  /** The now plate's text; default "Now · " + timeText(now). */
  readonly nowText?: string | undefined;
  /**
   * A shorter plate text for a crowded compact rail (the time alone); default timeText(now). The compact
   * rail uses it only where the full text fits nowhere within its 56 px.
   */
  readonly nowShort?: string | undefined;
  /**
   * The Demo snapshot or a stale head (docs/DESIGN.md §2.2.1): nothing is live, so "now" is drawn in
   * ink (the recorded time), not in the live colour. Default false.
   */
  readonly recorded?: boolean | undefined;
  readonly className?: string | undefined;
}

// ── Layout (pure) ─────────────────────────────────────────────────────────────────────────────────

/** A gap between stations longer than this is drawn as a break (seconds). */
export const BREAK_AFTER = 6 * 3_600;

export interface Interval {
  readonly x0: number;
  readonly x1: number;
}

export interface RailGeometry {
  /** x of each station. */
  readonly xs: readonly number[];
  /** x of each station's `until`, or null. */
  readonly untilXs: readonly (number | null)[];
  /** x of now on the rail (clamped to the drawn line). */
  readonly nowX: number;
  /** Break marks between stations i and i + 1, at x. */
  readonly breaks: readonly { readonly after: number; readonly x: number }[];
  /** Where the line ends on the right. */
  readonly end: number;
}

export interface RailMeasures {
  /** Widths of the text each station needs to its right (the wider of label and time). */
  readonly textWidths: readonly number[];
  /** Space between one station's text and the next station. */
  readonly gap?: number | undefined;
}

/**
 * Station positions for a width: proportional to time (a break counts as two hours), but each station
 * at least its text width plus a gap after the previous one, and the last station's text inside the
 * width. Null when the stations do not fit: the caller stacks them instead.
 */
export function railGeometry(stations: readonly RailStation[], now: number, width: number, m: RailMeasures): RailGeometry | null {
  const n = stations.length;
  if (n === 0 || width <= 0) return null;
  const gap = m.gap ?? 20;
  const pad = 8;
  const unitsOf = (dt: number): number => (dt > BREAK_AFTER ? 2 * 3_600 : Math.max(0, dt));
  const u: number[] = [0];
  for (let i = 1; i < n; i++) u.push(u[i - 1]! + unitsOf(stations[i]!.at - stations[i - 1]!.at));
  const last = stations[n - 1]!;
  const tailUnits = Math.max(unitsOf((last.until ?? last.at) - last.at), 3_600);
  const lastText = m.textWidths[n - 1] ?? 0;
  const place = (scale: number): number[] => {
    const xs: number[] = [pad];
    for (let i = 1; i < n; i++) {
      const natural = pad + u[i]! * scale;
      xs.push(Math.max(natural, xs[i - 1]! + (m.textWidths[i - 1] ?? 0) + gap));
    }
    return xs;
  };
  const fits = (xs: readonly number[]): boolean => xs[n - 1]! + Math.max(lastText, 24) <= width - 2;
  const total = u[n - 1]! + tailUnits;
  let hi = total > 0 ? (width - pad - Math.max(lastText, 24)) / total : 0;
  let lo = 0;
  if (!fits(place(0))) return null;
  if (!fits(place(hi))) {
    for (let k = 0; k < 30; k++) {
      const mid = (lo + hi) / 2;
      if (fits(place(mid))) lo = mid;
      else hi = mid;
    }
    hi = lo;
  }
  const scale = hi;
  const xs = place(scale);
  const end = Math.min(width - 2, Math.max(xs[n - 1]! + Math.max(lastText, 24), xs[n - 1]! + tailUnits * scale));
  // a time on the rail: between the stations around it, in compressed time
  const xAt = (t: number): number => {
    if (t <= stations[0]!.at) return xs[0]!;
    for (let i = 0; i < n - 1; i++) {
      const a = stations[i]!.at;
      const b = stations[i + 1]!.at;
      if (t <= b) {
        if (b <= a) return xs[i + 1]!;
        if (b - a > BREAK_AFTER) {
          // inside a break: the first and last hour keep their scale, the rest sits on the break
          const span = xs[i + 1]! - xs[i]!;
          const f = (t - a) / (b - a);
          return xs[i]! + span * f;
        }
        return xs[i]! + ((t - a) / (b - a)) * (xs[i + 1]! - xs[i]!);
      }
    }
    return Math.min(end, xs[n - 1]! + Math.min(t - last.at, BREAK_AFTER) * scale);
  };
  const breaks: { after: number; x: number }[] = [];
  for (let i = 0; i < n - 1; i++) {
    if (stations[i + 1]!.at - stations[i]!.at > BREAK_AFTER) breaks.push({ after: i, x: (xs[i]! + xs[i + 1]!) / 2 });
  }
  return {
    xs,
    untilXs: stations.map((s) => (s.until !== undefined ? Math.min(end, xAt(s.until)) : null)),
    nowX: Math.min(end, Math.max(xs[0]!, xAt(now))),
    breaks,
    end,
  };
}

/**
 * Where the now plate sits: beside the now line in the label row ('above') or the time row ('below'), on
 * the rail line beside the now dot ('line'), over the now dot itself as the now marker ('mark', compact
 * rail), or in a row of its own above the labels ('top', the last resort).
 */
export type PlateSpot = { readonly row: 'above' | 'below' | 'top' | 'line' | 'mark'; readonly x: number; readonly short?: boolean | undefined };

const overlaps = (a: Interval, list: readonly Interval[], gap: number): boolean => list.some((b) => a.x0 < b.x1 + gap && a.x1 > b.x0 - gap);

/**
 * The compact rail keeps its 56 px (the series header's budget, docs/DESIGN.md §3.3): the now plate goes
 * beside the now line in the label row, then the time row, then on the line itself beside the now dot
 * (a solid plate over the line, clear of every station ring and break), first with the full text and
 * then with the short one; then, with the short text, over the now dot itself (a filled plate that marks
 * now, still clear of the rings); only when none of these is free does it take a row of its own above.
 */
export function placeCompactNowPlate(
  nowX: number,
  widths: { readonly full: number; readonly short: number },
  above: readonly Interval[],
  below: readonly Interval[],
  line: readonly Interval[],
  width: number,
  gap = 6,
): PlateSpot {
  const inside = (i: Interval): boolean => i.x0 >= 0 && i.x1 <= width;
  // beside the now dot on the line, or a little further along it to clear a station ring right next to now
  const onLine = (w: number): number | null => {
    for (let shift = 0; shift <= 24; shift += 1) {
      for (const c of [
        { x0: nowX + 8 + shift, x1: nowX + 8 + shift + w },
        { x0: nowX - 8 - shift - w, x1: nowX - 8 - shift },
      ]) {
        if (inside(c) && !overlaps(c, line, 2)) return c.x0;
      }
    }
    return null;
  };
  for (const [w, short] of [
    [widths.full, false],
    [widths.short, true],
  ] as const) {
    const spot = placeNowPlate(nowX, w, above, below, width, gap);
    if (spot.row !== 'top') return { ...spot, short };
    const x = onLine(w);
    if (x !== null) return { row: 'line', x, short };
  }
  // over the now dot: the plate covers the now line (at least 4 px of it on each side), centred when it can be
  const w = widths.short;
  const lo = Math.max(0, nowX + 4 - w);
  const hi = Math.min(width - w, nowX - 4);
  if (lo <= hi) {
    const centred = Math.min(hi, Math.max(lo, nowX - w / 2));
    const free = (x: number): boolean => !overlaps({ x0: x, x1: x + w }, line, 2);
    if (free(centred)) return { row: 'mark', x: centred, short: true };
    for (let d = 1; d <= hi - lo; d++) {
      for (const x of [centred - d, centred + d]) if (x >= lo && x <= hi && free(x)) return { row: 'mark', x, short: true };
    }
  }
  return { ...placeNowPlate(nowX, widths.full, above, below, width, gap), short: false };
}

/**
 * Where the now plate goes: beside the now line in the label row (right, then left), else in the time
 * row under the line, else in a row of its own above the labels. Never on a label, never past the ends.
 */
export function placeNowPlate(nowX: number, plateWidth: number, above: readonly Interval[], below: readonly Interval[], width: number, gap = 6): PlateSpot {
  const right = { x0: nowX + 6, x1: nowX + 6 + plateWidth };
  const left = { x0: nowX - 6 - plateWidth, x1: nowX - 6 };
  const inside = (i: Interval): boolean => i.x0 >= 0 && i.x1 <= width;
  for (const [row, list] of [
    ['above', above],
    ['below', below],
  ] as const) {
    for (const c of [right, left]) if (inside(c) && !overlaps(c, list, gap)) return { row, x: c.x0 };
  }
  const x = Math.min(Math.max(0, nowX - plateWidth / 2), Math.max(0, width - plateWidth));
  return { row: 'top', x };
}

/** The station the rail is at: the last one reached (null before the first). */
export function currentStation(stations: readonly RailStation[], now: number): number | null {
  let cur: number | null = null;
  stations.forEach((s, i) => {
    if (s.at <= now) cur = i;
  });
  return cur;
}

// ── Drawing ───────────────────────────────────────────────────────────────────────────────────────

const PLATE_STYLE: TextStyle = { ...VALUE_STYLE, weight: 600 };

const DIMS = {
  full: { top: 22, line: 50, time: 76, height: 88, stroke: 4, r: 7 },
  compact: { top: 14, line: 30, time: 52, height: 56, stroke: 3, r: 6 },
} as const;

function whenText(s: RailStation, timeText: (t: number) => string): string {
  if (s.when !== undefined) return s.when;
  return s.until !== undefined ? `${timeText(s.at)}–${timeText(s.until)}` : timeText(s.at);
}

export function TimeRail({ stations, now, timeText, variant = 'full', label, nowText, nowShort, recorded = false, className }: TimeRailProps) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const fonts = useFontsReady();
  const plateText = nowText ?? `Now · ${timeText(now)}`;
  const shortText = nowShort ?? timeText(now);
  const current = currentStation(stations, now);
  const sorted = stations;
  // a station exactly at now already prints that time under its ring: the plate would only repeat it
  const plateless = sorted.some((s) => s.at === now);

  const drawn = useMemo(() => {
    if (variant === 'vertical' || width <= 0) return null;
    // a full rail keeps room under each station for its detail (about two short lines)
    const minText = variant === 'full' && sorted.some((s) => s.detail) ? 150 : 0;
    const textWidths = sorted.map((s) => Math.max(minText, textWidth(s.label, LABEL_STYLE), textWidth(whenText(s, timeText), TICK_STYLE)) + 8);
    const geo = railGeometry(sorted, now, width, { textWidths, gap: variant === 'full' ? 24 : 18 });
    if (!geo) return null;
    const above = sorted.map((s, i) => ({ x0: geo.xs[i]! - 7, x1: geo.xs[i]! - 7 + textWidth(s.label, LABEL_STYLE) }));
    const below = sorted.map((s, i) => ({ x0: geo.xs[i]! - 7, x1: geo.xs[i]! - 7 + textWidth(whenText(s, timeText), TICK_STYLE) }));
    const plateW = textWidth(plateText, PLATE_STYLE) + 8;
    // the compact rail stays 56 px: the plate may sit on the line, clear of the rings and breaks, or shorten
    const rings = [...geo.xs.map((x) => ({ x0: x - 9, x1: x + 9 })), ...geo.breaks.map((b) => ({ x0: b.x - 9, x1: b.x + 9 }))];
    const spot =
      variant === 'compact'
        ? placeCompactNowPlate(geo.nowX, { full: plateW, short: textWidth(shortText, PLATE_STYLE) + 8 }, above, below, rings, width)
        : placeNowPlate(geo.nowX, plateW, above, below, width);
    return { geo, plateW, spot, above };
    // fonts: re-measure once the web fonts are in
  }, [variant, width, sorted, now, timeText, plateText, shortText, fonts]);

  const vertical = variant === 'vertical' || (width > 0 && drawn === null);
  const srItem = (s: RailStation, i: number): string =>
    `${s.label}, ${whenText(s, timeText)}${current === i ? ', current' : current !== null && i < current ? ', passed' : ''}`;

  if (vertical) {
    return (
      <div ref={ref} className={cx('min-w-0', className)}>
        <ol aria-label={label} className="relative">
          {sorted.map((s, i) => {
            const passed = s.at <= now;
            const nextAt = sorted[i + 1]?.at;
            const nowAfter = passed && (nextAt === undefined ? false : now < nextAt);
            const lastNow = passed && nextAt === undefined;
            return (
              <Fragment key={s.key}>
                <li aria-current={current === i ? 'step' : undefined} className={cx('relative pb-6 pl-8 last:pb-0', i < sorted.length - 1 && cx('before:absolute before:top-4 before:bottom-0', passed ? 'before:left-[6px] before:w-[3px] before:bg-fg' : 'before:left-[6.5px] before:border-l-2 before:border-dashed before:border-edge'))}>
                  <span aria-hidden="true" className={cx('absolute top-1 left-0 inline-block size-[15px] rounded-full', passed ? 'border-[3px] border-fg bg-fg' : s.caution ? 'border-[3px] border-caution-mark bg-ground' : 'border-2 border-edge bg-ground')} />
                  <p className={cx('type-label', passed ? 'text-fg' : 'text-fg-2', s.caution && 'text-caution')}>{s.label}</p>
                  <p className="mt-0.5 font-mono text-label text-fg-3">{whenText(s, timeText)}</p>
                  {s.detail ? <div className="mt-2 text-fg-2">{s.detail}</div> : null}
                  <span className="sr-only">{current === i ? ' (current)' : ''}</span>
                </li>
                {nowAfter || lastNow ? (
                  <li aria-hidden="true" className={cx('relative pb-6 pl-8', nowAfter && 'before:absolute before:top-0 before:h-2 before:left-[6px] before:w-[3px] before:bg-fg after:absolute after:top-4 after:bottom-0 after:left-[6.5px] after:border-l-2 after:border-dashed after:border-edge')}>
                    <span className={cx('absolute top-1.5 left-[3px] inline-block size-[9px] rounded-full', recorded ? 'bg-fg' : 'bg-live-mark')} />
                    <p className={cx('text-caption font-semibold', recorded ? 'text-fg' : 'text-live')}>{plateText}</p>
                  </li>
                ) : null}
              </Fragment>
            );
          })}
        </ol>
      </div>
    );
  }

  const v = variant === 'compact' ? 'compact' : 'full';
  const d = DIMS[v];
  const extraTop = !plateless && drawn?.spot.row === 'top' ? 22 : 0;
  const H = d.height + extraTop;
  const L = d.line + extraTop;

  return (
    <div ref={ref} className={cx('min-w-0', className)}>
      <div style={{ height: H }} className="relative">
        {drawn ? (
          <svg aria-hidden="true" focusable="false" width={width} height={H} className="block overflow-visible">
            {/* spans (a delivery window) as a band behind the line */}
            {sorted.map((s, i) => {
              const ux = drawn.geo.untilXs[i];
              return ux !== null && ux !== undefined ? <rect key={`band-${s.key}`} x={drawn.geo.xs[i]} y={L - 10} width={Math.max(0, ux - drawn.geo.xs[i]!)} height={20} rx={2} fill="var(--a-inset)" /> : null;
            })}
            {/* the line: past in ink, future light, open at breaks */}
            <RailLine x0={drawn.geo.xs[0]!} x1={drawn.geo.end} y={L} nowX={drawn.geo.nowX} stroke={d.stroke} breaks={drawn.geo.breaks.map((b) => b.x)} />
            {drawn.geo.breaks.map((b) => (
              <g key={`break-${b.after}`} stroke="var(--a-fg-3)" strokeWidth={1.5} strokeLinecap="round">
                <line x1={b.x - 7} x2={b.x - 2} y1={L + 6} y2={L - 6} />
                <line x1={b.x + 2} x2={b.x + 7} y1={L + 6} y2={L - 6} />
              </g>
            ))}
            {sorted.map((s, i) => {
              const x = drawn.geo.xs[i]!;
              const passed = s.at <= now;
              return (
                <g key={s.key}>
                  <circle cx={x} cy={L} r={d.r} fill={passed ? 'var(--a-fg)' : 'var(--a-surface)'} stroke={passed ? 'var(--a-fg)' : s.caution ? 'var(--a-caution-mark)' : 'var(--a-edge)'} strokeWidth={passed ? 3 : 2} />
                  <text x={x - 7} y={L - (v === 'full' ? 22 : 16)} className="font-mono" fontSize={11} fontWeight={500} letterSpacing="0.08em" fill={s.caution ? 'var(--a-caution)' : passed ? 'var(--a-fg)' : 'var(--a-fg-2)'}>
                    {s.label.toUpperCase()}
                  </text>
                  <text x={x - 7} y={L + (v === 'full' ? 28 : 22)} className="font-mono" fontSize={11} fill="var(--a-fg-3)">
                    {whenText(s, timeText)}
                  </text>
                </g>
              );
            })}
            <NowMark
              x={drawn.geo.nowX}
              lineY={L}
              top={L - (v === 'full' ? 34 : 28)}
              labels={drawn.above}
              spot={drawn.spot}
              text={plateless ? null : drawn.spot.short ? shortText : plateText}
              rowY={{ above: L - (v === 'full' ? 22 : 16), below: L + (v === 'full' ? 28 : 22), top: 14, line: L + 4 }}
              recorded={recorded}
            />
          </svg>
        ) : null}
      </div>
      <ol aria-label={label} className={cx(v === 'full' && drawn ? 'relative mt-2 grid' : 'sr-only')} style={v === 'full' && drawn ? gridColumns(drawn.geo.xs, width) : undefined}>
        {sorted.map((s, i) => (
          <li key={s.key} aria-current={current === i ? 'step' : undefined} className={cx('min-w-0', v === 'full' && 'pr-6')}>
            <span className="sr-only">{srItem(s, i)}</span>
            {v === 'full' && s.detail ? <div className="text-fg-2">{s.detail}</div> : null}
          </li>
        ))}
      </ol>
    </div>
  );
}

/** Grid columns that start at each station (the station's ring is 7 px left of its x). */
function gridColumns(xs: readonly number[], width: number): CSSProperties {
  const starts = xs.map((x) => Math.max(0, x - 7));
  const cols = starts.map((s, i) => `${Math.max(0, (starts[i + 1] ?? width) - s)}px`);
  return { gridTemplateColumns: cols.join(' '), marginLeft: starts[0] ?? 0 };
}

function RailLine({ x0, x1, y, nowX, stroke, breaks }: { x0: number; x1: number; y: number; nowX: number; stroke: number; breaks: readonly number[] }) {
  // split at breaks (a 12 px gap each)
  const cuts = [...breaks].sort((a, b) => a - b);
  const pieces: [number, number][] = [];
  let start = x0;
  for (const c of cuts) {
    pieces.push([start, c - 9]);
    start = c + 9;
  }
  pieces.push([start, x1]);
  return (
    <g strokeLinecap="round" strokeWidth={stroke}>
      {pieces.flatMap(([a, b], i) => {
        const out = [];
        const past = Math.min(b, nowX);
        if (past > a) out.push(<line key={`p${i}`} x1={a} x2={past} y1={y} y2={y} stroke="var(--a-fg)" />);
        const fut = Math.max(a, nowX);
        if (b > fut) out.push(<line key={`f${i}`} x1={fut} x2={b} y1={y} y2={y} stroke="var(--a-edge)" strokeWidth={2} strokeDasharray="5 4" strokeLinecap="butt" />);
        return out;
      })}
    </g>
  );
}

function NowMark({
  x,
  lineY,
  top,
  labels,
  spot,
  text,
  rowY,
  recorded,
}: {
  x: number;
  lineY: number;
  top: number;
  labels: readonly Interval[];
  spot: PlateSpot;
  /** The plate's text; null draws the now line and dot alone. */
  text: string | null;
  rowY: { above: number; below: number; top: number; line: number };
  recorded: boolean;
}) {
  // the now line stops short of a phase label it would cross
  const crosses = labels.some((l) => x > l.x0 - 3 && x < l.x1 + 3);
  const y0 = crosses ? lineY - 12 : spot.row === 'top' ? rowY.top + 6 : top;
  const baseline = spot.row === 'above' ? rowY.above : spot.row === 'below' ? rowY.below : spot.row === 'line' || spot.row === 'mark' ? rowY.line : rowY.top;
  const textW = text === null ? 0 : textWidth(text, PLATE_STYLE);
  const ink = recorded ? 'var(--a-fg)' : 'var(--a-live)';
  return (
    <g>
      <line x1={x} x2={x} y1={y0} y2={lineY + 10} stroke={recorded ? 'var(--a-fg)' : 'var(--a-live-mark)'} strokeWidth={1.5} />
      <circle cx={x} cy={lineY} r={4.5} fill={recorded ? 'var(--a-fg)' : 'var(--a-live-mark)'} />
      {/* on the line the text sits on a solid plate (DESIGN §6.4: never text on a line without a backing) */}
      {text === null ? null : spot.row === 'line' ? <rect x={spot.x} y={lineY - 9} width={textW + 8} height={18} rx={2} fill="var(--a-ground)" /> : null}
      {/* over the now dot the plate is the now mark: filled in the now colour, the time in the ground colour */}
      {text === null ? null : spot.row === 'mark' ? <rect x={spot.x} y={lineY - 9} width={textW + 8} height={18} rx={2} fill={ink} /> : null}
      {text === null ? null : (
        <text x={spot.x + 4} y={baseline} className="font-sans" fontSize={12} fontWeight={600} fill={spot.row === 'mark' ? 'var(--a-ground)' : ink}>
          {text}
        </text>
      )}
    </g>
  );
}
