/**
 * A figure with its provenance (docs/DESIGN.md §3.2): the label in the label face, the value in the
 * figure face (never wrapped, never cut: the unit moves under it when the cell is narrow), the unit,
 * a note and the provenance caption. No border of its own: StatStrip draws the rules between cells.
 * `value: null` renders the em dash with `missing` as its reason.
 */
import type { ReactNode } from 'react';
import { annotate, type IntLike } from '@tne/sdk';
import { cx } from './atlas/classes.js';
import { Missing } from './Value.js';

/** `transacted`, `posted`, `neutral` and `ok` are ink (a price says what it is in its label); `critical` down, `caution` shortfall, `live` now. */
export type StatTone = 'transacted' | 'posted' | 'neutral' | 'ok' | 'critical' | 'caution' | 'live';

export interface StatProps {
  readonly label: string;
  readonly value: string | null;
  readonly unit?: string | undefined;
  /** Chain time the value refers to (unix seconds). */
  readonly at?: IntLike | undefined;
  /** Sample count and what it counts: [312, 'trades']. */
  readonly n?: readonly [IntLike, string] | undefined;
  readonly tone?: StatTone;
  /** One line under the value (secondary figure). */
  readonly note?: ReactNode;
  /** Why the value is missing (title of the em dash). */
  readonly missing?: string;
  /** xl: the lead figure of a page or strip; l: settlement totals; m: compact cells. */
  readonly size?: 'xl' | 'l' | 'm';
  readonly className?: string | undefined;
}

const TONE: Readonly<Record<StatTone, string>> = {
  transacted: 'text-fg',
  posted: 'text-fg',
  neutral: 'text-fg',
  ok: 'text-fg',
  critical: 'text-down',
  caution: 'text-caution',
  live: 'text-live',
};

const SIZE: Readonly<Record<NonNullable<StatProps['size']>, string>> = {
  xl: 'text-fig-xl',
  l: 'text-fig-l',
  m: 'text-fig-m',
};

export function Stat({ label, value, unit, at, n, tone = 'neutral', note, missing = 'no observations yet', size = 'l', className }: StatProps) {
  const caption = at !== undefined || n !== undefined ? statCaption(at, n) : undefined;
  return (
    <div className={className}>
      <div className="type-label text-fg-3">{label}</div>
      <div className="mt-1.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
        {value === null ? (
          <span className={cx('type-figure text-fg-3', SIZE[size])}>
            <Missing why={missing} />
          </span>
        ) : (
          <>
            <span className={cx('type-figure', SIZE[size], TONE[tone])}>{value}</span>
            {unit ? <span className="whitespace-nowrap text-ui text-fg-3">{unit}</span> : null}
          </>
        )}
      </div>
      {note ? <div className="mt-1 text-caption text-fg-2">{note}</div> : null}
      {caption ? <div className="mt-1 text-caption text-fg-3">{caption}</div> : null}
    </div>
  );
}

/** "4 Dec 2026 10:00 UTC · n = 312 trades" (either part optional). */
export function statCaption(at: IntLike | undefined, n: readonly [IntLike, string] | undefined): string {
  const base = annotate('', { at, n: n?.[0] }).replace(/^ · /, '');
  return n?.[1] ? `${base} ${n[1]}` : base;
}
