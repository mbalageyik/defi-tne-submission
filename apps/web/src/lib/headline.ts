/**
 * How an index key is headlined on the Overview tiles, the Index keys table and the key page: the
 * official value with the period, age and sample (n, pairs) behind it, then the latest published
 * period and its flags as secondary information. An empty latest period (NO TRADES) never hides an
 * official value, and its n = 0 never captions one; a key without an official value says so in words.
 */
import { periodBounds } from '@tne/sdk';
import { countText, plural, relativeText, timeCell } from './format.js';
import type { IndexPointData, OfficialValue } from './market.js';

export interface PeriodRef {
  readonly period: bigint;
  /** "5 Dec 23:00–00:00 UTC". */
  readonly text: string;
  readonly start: bigint;
  readonly end: bigint;
}

/** A period of `length` seconds with its UTC span. */
export function periodRef(period: bigint, length: bigint): PeriodRef {
  const { start, end } = periodBounds(period, length);
  return { period, start, end, text: `${timeCell(start)}–${timeCell(end).split(' ').pop()} UTC` };
}

export interface OfficialHeadline {
  readonly value: bigint;
  readonly period: PeriodRef;
  /** How long ago the official period ended, against chain time: "2 d 1 h ago". */
  readonly age: string;
  /** The sample of the official period. */
  readonly n: number;
  readonly pairs: number;
  readonly volume: bigint;
  readonly publishedAt: bigint;
}

export interface LatestPeriod {
  readonly period: PeriodRef;
  readonly flags: number;
  /** The published value and raw VWAP (they tell an outlier hold from a drift hold). */
  readonly value: bigint;
  readonly vwap: bigint;
  readonly n: number;
  /** The latest period is the one that set the official value. */
  readonly isOfficial: boolean;
}

export interface IndexHeadline {
  readonly official: OfficialHeadline | null;
  /** The latest published period, or null before the first publication. */
  readonly latest: LatestPeriod | null;
  /** Plain words for a key without an official value ("No official value yet"), else null. */
  readonly none: { readonly title: string; readonly detail: string } | null;
}

export interface HeadlineInput {
  readonly official: OfficialValue | null;
  readonly latest: IndexPointData | null;
  readonly publishedCount: number;
  readonly periodLength: bigint;
  /** Chain time (unix seconds) the age is measured against. */
  readonly now: bigint;
}

export function indexHeadline({ official, latest, publishedCount, periodLength, now }: HeadlineInput): IndexHeadline {
  const latestPeriod: LatestPeriod | null = latest
    ? { period: periodRef(latest.period, periodLength), flags: latest.flags, value: latest.value, vwap: latest.vwap, n: latest.n, isOfficial: official !== null && official.period === latest.period }
    : null;
  if (official) {
    const period = periodRef(official.period, periodLength);
    return {
      official: {
        value: official.value,
        period,
        age: relativeText(period.end, now > period.end ? now : period.end),
        n: official.point.n,
        pairs: official.point.pairs,
        volume: official.point.volume,
        publishedAt: official.point.publishedAt,
      },
      latest: latestPeriod,
      none: null,
    };
  }
  return {
    official: null,
    latest: latestPeriod,
    none: {
      title: 'No official value yet',
      detail:
        publishedCount === 0
          ? 'no period published yet'
          : `none of ${plural(publishedCount, 'published period')} passed the sufficiency tests`,
    },
  };
}

/** "3 Dec 22:00–23:00 UTC · 2 d ago · n = 14 · 4 pairs": the caption under an official value. */
export function officialCaption(o: OfficialHeadline): string {
  return `${o.period.text} · ${o.age} · n = ${countText(o.n)} · ${plural(o.pairs, 'pair')}`;
}

// ── Key history: runs of empty periods fold into one row ─────────────────────────────────

export type HistoryRow =
  | { readonly kind: 'point'; readonly point: IndexPointData }
  | {
      readonly kind: 'quiet';
      /** Oldest and newest period of the run. */
      readonly first: IndexPointData;
      readonly last: IndexPointData;
      readonly count: number;
    };

/** No print in the period: the published point only carries a value forward (or has none). */
const quiet = (p: IndexPointData): boolean => p.n === 0;

/**
 * Table rows of a key's history, newest first: consecutive periods without prints that published the
 * same value with the same flags fold into one row once there are at least `minRun` of them, so a day of
 * fast-forwarded empty hours reads as one line instead of 24 rows of zeros.
 */
export function historyRows(newestFirst: readonly IndexPointData[], minRun = 3): HistoryRow[] {
  const out: HistoryRow[] = [];
  let i = 0;
  while (i < newestFirst.length) {
    const p = newestFirst[i]!;
    let j = i + 1;
    if (quiet(p)) {
      while (j < newestFirst.length) {
        const q = newestFirst[j]!;
        if (!quiet(q) || q.value !== p.value || q.flags !== p.flags || q.period !== newestFirst[j - 1]!.period - 1n) break;
        j += 1;
      }
    }
    const run = j - i;
    if (run >= minRun) {
      out.push({ kind: 'quiet', first: newestFirst[j - 1]!, last: p, count: run });
    } else {
      for (let k = i; k < j; k += 1) out.push({ kind: 'point', point: newestFirst[k]! });
    }
    i = j;
  }
  return out;
}
