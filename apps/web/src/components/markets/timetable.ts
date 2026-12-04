/**
 * The Markets timetable's groups (docs/DESIGN.md §4.2): like a departures board, the series delivering
 * now first, then the upcoming ones by delivery start ("Starts 14:00 UTC · in 55 min"), then those
 * settling, then the finalized and the closed ones. Rows keep the order loadMarket gives them inside a
 * group. Pure: the page renders the groups, the tests check them.
 */
import { clockText, relativeText, timeCell } from '../../lib/format.js';
import { NBSP } from '../atlas/tokens.js';
import type { SeriesRow } from '../../lib/market.js';

export type GroupKind = 'delivering' | 'starts' | 'settling' | 'finalized' | 'closed';

export interface TimetableGroup {
  /** Stable key: the kind, plus the start time for an upcoming group. */
  readonly key: string;
  readonly kind: GroupKind;
  /** The group row's words: "Delivering now", "Starts 14:00 UTC", "Settling". */
  readonly label: string;
  /** A countdown or a note after the label ("in 55 min"), in chain time. */
  readonly note?: string;
  readonly rows: readonly SeriesRow[];
}

const DAY = 86_400n;

/** "14:00 UTC" on the day of `now`, else "6 Dec 00:00 UTC". */
export function startText(start: bigint, now: bigint): string {
  return start / DAY === now / DAY ? clockText(start) : `${timeCell(start)} UTC`;
}

const RANK: Readonly<Record<GroupKind, number>> = { delivering: 0, starts: 1, settling: 2, finalized: 3, closed: 4 };

/** A start's countdown: "in 55 min", or "starting now" within the minute (never a bare "now"). */
export const startsIn = (start: bigint, now: bigint): string => {
  const rel = relativeText(start, now);
  return rel === 'now' ? 'starting now' : rel;
};

/** The timetable sheet's title and dek: what is open now, in numbers, and when the next delivery starts. */
export interface TimetableHead {
  readonly title: string;
  readonly dek: string;
}

const GROUPING = 'Grouped by delivery start, soonest first, then the series settling and the finalized ones.';

/**
 * The sheet's head for the listed series (all of them, whatever the filters), `now` being chain time: one
 * line of numbers ("1 delivering now · 2 settling · next delivery at 14:00 UTC, in 55 min"), so the
 * timetable itself starts on the first screen; the group rows say how it is ordered.
 */
export function timetableHead(rows: readonly SeriesRow[] | undefined, now: bigint): TimetableHead {
  if (rows === undefined) return { title: 'Series by delivery start', dek: GROUPING };
  if (rows.length === 0) return { title: 'Nothing listed yet', dek: GROUPING };
  // open as the filter means it (isOpenPhase): not finalized and not closed
  const open = rows.filter((r) => r.phase !== 'finalized' && r.phase !== 'closed').length;
  if (open === 0) return { title: 'No series open', dek: `${rows.length} listed, every one finalized or closed.` };
  const delivering = rows.filter((r) => r.phase === 'delivering').length;
  const settling = rows.filter((r) => r.phase === 'awaiting-reports' || r.phase === 'settling').length;
  const upcoming = rows.filter((r) => r.phase === 'trading' && r.series.start > now);
  const next = upcoming.reduce<bigint | undefined>((m, r) => (m === undefined || r.series.start < m ? r.series.start : m), undefined);
  const parts = [
    ...(delivering > 0 ? [`${delivering} delivering now`] : []),
    ...(settling > 0 ? [`${settling} settling`] : []),
    ...(next !== undefined ? [`next delivery at ${startText(next, now)}, ${startsIn(next, now)}`] : []),
  ];
  if (parts.length === 0) return { title: `${open} series open`, dek: GROUPING };
  const line = parts.join(`${NBSP}· `);
  return { title: `${open} series open`, dek: `${line.charAt(0).toUpperCase()}${line.slice(1)}.` };
}

/** Groups the rows for the timetable, `now` being chain time. */
export function timetableGroups(rows: readonly SeriesRow[], now: bigint): TimetableGroup[] {
  const groups = new Map<string, { kind: GroupKind; start: bigint; rows: SeriesRow[] }>();
  for (const r of rows) {
    let kind: GroupKind;
    switch (r.phase) {
      case 'trading':
        kind = 'starts';
        break;
      case 'delivering':
        kind = 'delivering';
        break;
      case 'awaiting-reports':
      case 'settling':
        kind = 'settling';
        break;
      case 'finalized':
        kind = 'finalized';
        break;
      case 'closed':
        kind = 'closed';
        break;
    }
    const key = kind === 'starts' ? `starts-${r.series.start}` : kind;
    const g = groups.get(key) ?? { kind, start: r.series.start, rows: [] };
    g.rows.push(r);
    groups.set(key, g);
  }
  return [...groups.entries()]
    .sort(([, a], [, b]) => RANK[a.kind] - RANK[b.kind] || (a.start < b.start ? -1 : a.start > b.start ? 1 : 0))
    .map(([key, g]) => {
      switch (g.kind) {
        case 'delivering':
          return { key, kind: g.kind, label: 'Delivering now', rows: g.rows };
        case 'starts':
          return { key, kind: g.kind, label: `Starts ${startText(g.start, now)}`, note: startsIn(g.start, now), rows: g.rows };
        case 'settling':
          return { key, kind: g.kind, label: 'Settling', note: 'delivery over: reports and settlement', rows: g.rows };
        case 'finalized':
          return { key, kind: g.kind, label: 'Finalized', note: 'holders redeem', rows: g.rows };
        case 'closed':
          return { key, kind: g.kind, label: 'Closed', note: 'ended without a primary trade', rows: g.rows };
      }
    });
}
