/**
 * The flags of an index point as StatusDots (docs/DESIGN.md §2.2, §4.4): a dot and the word, the flag's
 * description as the tooltip. Sufficient and Released are ink; Carried is a hollow ink dot (a value carried
 * forward, provisional in look); No trades is a hollow muted dot; every shortfall of the sufficiency tests
 * (Low n, Few pairs, the concentrations) and every hold (Outlier hold, Drift hold) is caution, drawn as a
 * diamond, so a thin period reads as a warning and never as a failure.
 */
import { decodeIndexFlags, type IndexFlagName } from '@tne/sdk';
import { indexFlagChips } from '../../lib/chips.js';
import { cx } from '../atlas/classes.js';
import { StatusDot, type StatusTone } from '../atlas/StatusDot.js';

/** How each flag is drawn. */
export const FLAG_LOOK: Readonly<Record<IndexFlagName, { readonly tone: StatusTone; readonly hollow: boolean }>> = {
  SUFFICIENT: { tone: 'ink', hollow: false },
  LOW_N: { tone: 'caution', hollow: false },
  LOW_PAIRS: { tone: 'caution', hollow: false },
  PAIR_CONCENTRATION: { tone: 'caution', hollow: false },
  CONTRIBUTOR_CONCENTRATION: { tone: 'caution', hollow: false },
  BUYER_CONCENTRATION: { tone: 'caution', hollow: false },
  OUTLIER_HOLD: { tone: 'caution', hollow: false },
  CARRIED: { tone: 'ink', hollow: true },
  NO_TRADES: { tone: 'muted', hollow: true },
  RELEASED: { tone: 'ink', hollow: false },
};

export interface FlagDot {
  readonly label: string;
  /** The flag's description (typographic apostrophes made plain). */
  readonly title: string | undefined;
  readonly tone: StatusTone;
  readonly hollow: boolean;
}

/** Typographic apostrophes in SDK prose become plain ones. */
export const plainText = (s: string | undefined): string | undefined => s?.replace(/\u2019/g, "'");

/**
 * The dots of a flags bitmask, in bit order. With the point's value and VWAP, a hold the drift test raised
 * reads Drift hold (lib/chips.ts tells the two holds apart).
 */
export function flagDots(flags: number, point?: { readonly value: bigint; readonly vwap: bigint }, outlierBandBps?: number): FlagDot[] {
  const names = decodeIndexFlags(flags).map((f) => f.name);
  return indexFlagChips(flags, point, outlierBandBps).map((chip, i) => {
    const look = FLAG_LOOK[names[i] ?? 'NO_TRADES'];
    return { label: chip.label, title: plainText(chip.title), tone: look.tone, hollow: look.hollow };
  });
}

export function FlagDots({
  flags,
  point,
  outlierBandBps,
  className,
}: {
  readonly flags: number;
  readonly point?: { readonly value: bigint; readonly vwap: bigint } | undefined;
  readonly outlierBandBps?: number | undefined;
  readonly className?: string | undefined;
}) {
  const dots = flagDots(flags, point, outlierBandBps);
  if (dots.length === 0) return null;
  return (
    <span className={cx('inline-flex flex-wrap items-center gap-x-3 gap-y-1', className)}>
      {dots.map((d) => (
        <StatusDot key={d.label} tone={d.tone} hollow={d.hollow} label={d.label} title={d.title} />
      ))}
    </span>
  );
}
