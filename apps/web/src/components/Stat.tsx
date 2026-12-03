/**
 * A figure with its provenance (docs/DESIGN.md §4): label, value + unit, then a caption with the
 * timestamp and sample count. `value: null` renders the em dash with `missing` as its title.
 */
import type { ReactNode } from 'react';
import { annotate, type IntLike } from '@tne/sdk';

export type StatTone = 'transacted' | 'posted' | 'neutral' | 'ok' | 'critical';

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
  readonly size?: 'l' | 'm';
}

export function Stat({ label, value, unit, at, n, tone = 'neutral', note, missing = 'no observations yet', size = 'l' }: StatProps) {
  const caption = at !== undefined || n !== undefined ? statCaption(at, n) : undefined;
  return (
    <div className={`stat${size === 'm' ? ' stat--m' : ''}`}>
      <div className="stat__label">{label}</div>
      <div className="stat__value">
        {value === null ? (
          <span className="ghost" title={missing}>
            —
          </span>
        ) : (
          <>
            <span className={`tone-${tone}`}>{value}</span>
            {unit ? <span className="stat__unit">{unit}</span> : null}
          </>
        )}
      </div>
      {note ? <div className="stat__note">{note}</div> : null}
      {caption ? <div className="stat__caption caption">{caption}</div> : null}
    </div>
  );
}

/** "4 Dec 2026 10:00 UTC · n = 312 trades" (either part optional). */
export function statCaption(at: IntLike | undefined, n: readonly [IntLike, string] | undefined): string {
  const base = annotate('', { at, n: n?.[0] }).replace(/^ · /, '');
  return n?.[1] ? `${base} ${n[1]}` : base;
}
