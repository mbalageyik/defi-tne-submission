/**
 * The Markets timetable's groups (docs/DESIGN.md §4.2): like a departures board, the series delivering
 * now first, then the upcoming ones by delivery start ("Starts 14:00 UTC · in 55 min"), then those
 * settling, then the finalized and the closed ones. Rows keep the order loadMarket gives them inside a
 * group. Pure: the page renders the groups, the tests check them.
 */
import { clockText, relativeText, timeCell } from '../../lib/format.js';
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
          return { key, kind: g.kind, label: `Starts ${startText(g.start, now)}`, note: relativeText(g.start, now), rows: g.rows };
        case 'settling':
          return { key, kind: g.kind, label: 'Settling', note: 'delivery over: reports and settlement', rows: g.rows };
        case 'finalized':
          return { key, kind: g.kind, label: 'Finalized', note: 'holders redeem', rows: g.rows };
        case 'closed':
          return { key, kind: g.kind, label: 'Closed', note: 'ended without a primary trade', rows: g.rows };
      }
    });
}
