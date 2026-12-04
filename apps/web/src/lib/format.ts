/**
 * Display formatting for the app (docs/DESIGN.md §4), on top of @tne/sdk's exact bigint formatters.
 * Every helper takes integers as the contracts store them and never rounds to flatter; a missing value
 * is `null`, which components render as the em dash.
 */
import {
  formatBps,
  formatDecimal,
  formatDuration,
  formatPrice,
  formatUsd,
  formatUtc,
  GRADE_INFO,
  DATA_CLASS_INFO,
  REGION_INFO,
  WINDOW_INFO,
  type IntLike,
} from '@tne/sdk';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const two = (n: number): string => String(n).padStart(2, '0');
const date = (ts: IntLike): Date => new Date(Number(ts) * 1000);

/** DGT price without unit, 3 dp: 2_450_000n -> "$2.450". */
export const priceText = (price: IntLike): string => formatPrice(price, { unit: false });

/** Settlement-token money, 2 dp: 1_296_000_000n -> "$1,296.00". */
export const moneyText = (amount: IntLike): string => formatUsd(amount);

/** Allowances at or above 2^255 are the wallet's "unlimited" approval (max uint256 and its spent remainder). */
const UNLIMITED_ALLOWANCE = 1n << 255n;

/** A token allowance: "unlimited" for an infinite approval, else the amount. */
export const allowanceText = (amount: bigint): string => (amount >= UNLIMITED_ALLOWANCE ? 'unlimited' : formatUsd(amount));

/** Slice index value per $1 of face (6-decimal fixed point), 4 dp: 624_400n -> "0.6244". */
export const sliceValueText = (value: IntLike): string => formatDecimal(value, { decimals: 6, dp: 4 });

/** Whole count with separators: 1204 -> "1,204". */
export const countText = (n: IntLike): string => formatDecimal(n, { decimals: 0 });

/** "1 lot" / "12 lots". */
export const lotsText = (lots: IntLike): string => `${countText(lots)} ${BigInt(lots) === 1n ? 'lot' : 'lots'}`;

/** Basis points as a percentage, 2 dp: 8_200 -> "82.00%". */
export const bpsText = (bps: IntLike): string => formatBps(bps);

/** Full UTC timestamp: "4 Dec 2026 10:00 UTC". */
export const timeText = (ts: IntLike): string => formatUtc(ts, 'minute');

/** Table cell time (the column header carries UTC): "4 Dec 10:00". */
export function timeCell(ts: IntLike): string {
  const d = date(ts);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
}

/** Clock time only: "10:00 UTC". */
export function clockText(ts: IntLike): string {
  const d = date(ts);
  return `${two(d.getUTCHours())}:${two(d.getUTCMinutes())} UTC`;
}

/**
 * A delivery window: "4 Dec 2026 11:00–12:00 UTC" within one day, "4 Dec 2026 00:00 – 5 Dec 2026 00:00 UTC"
 * across days.
 */
export function windowText(start: IntLike, end: IntLike): string {
  const s = date(start);
  const e = date(end);
  const sameDay =
    s.getUTCFullYear() === e.getUTCFullYear() && s.getUTCMonth() === e.getUTCMonth() && s.getUTCDate() === e.getUTCDate();
  if (sameDay) return `${formatUtc(start, 'minute').replace(/ UTC$/, '')}–${two(e.getUTCHours())}:${two(e.getUTCMinutes())} UTC`;
  return `${formatUtc(start, 'minute').replace(/ UTC$/, '')} – ${formatUtc(end, 'minute')}`;
}

/**
 * Relative time from `now` (both unix seconds), as a secondary caption: "in 42 min", "3 h ago",
 * "in 2 d 4 h", "now" within a minute. Coarse on purpose: two units at most.
 */
export function relativeText(ts: IntLike, now: IntLike): string {
  const delta = Number(BigInt(ts) - BigInt(now));
  const abs = Math.abs(delta);
  if (abs < 60) return 'now';
  let text: string;
  if (abs < 3_600) text = `${Math.floor(abs / 60)} min`;
  else if (abs < 86_400) {
    const h = Math.floor(abs / 3_600);
    const m = Math.floor((abs % 3_600) / 60);
    text = m > 0 && h < 10 ? `${h} h ${m} min` : `${h} h`;
  } else {
    const d = Math.floor(abs / 86_400);
    const h = Math.floor((abs % 86_400) / 3_600);
    text = h > 0 && d < 10 ? `${d} d ${h} h` : `${d} d`;
  }
  return delta > 0 ? `in ${text}` : `${text} ago`;
}

/** Duration in exact units: 3600 -> "1 h". */
export const durationText = (seconds: IntLike): string => formatDuration(seconds);

/** "G2 Workhorse". */
export const gradeText = (grade: number): string => {
  const g = GRADE_INFO[grade as keyof typeof GRADE_INFO];
  return g ? `${g.code} ${g.name}` : `G${grade}`;
};

/** "EU West (EUW)". */
export const regionText = (region: number): string => {
  const r = REGION_INFO[region as keyof typeof REGION_INFO];
  return r ? `${r.name} (${r.code})` : `region ${region}`;
};

/** "D2 ZDR". */
export const dataClassText = (dataClass: number): string => {
  const d = DATA_CLASS_INFO[dataClass as keyof typeof DATA_CLASS_INFO];
  return d ? `${d.code} ${d.name}` : `D${dataClass}`;
};

/** Window length: "1 h", "1 d", "7 d", "28–31 d", "89–92 d". */
export const windowLengthText = (window: number): string => WINDOW_INFO[window as keyof typeof WINDOW_INFO]?.length ?? '—';

export interface ProvenanceInput {
  readonly chainId: number;
  readonly block?: bigint | undefined;
  /** Chain time the figures were read at (unix seconds). */
  readonly at?: bigint | undefined;
  /** Sample count and what it counts: [42, 'series'] -> "n = 42 series". */
  readonly n?: readonly [IntLike, string] | undefined;
  /** Extra trailing parts ("prices $/M dTok"). */
  readonly extra?: readonly string[] | undefined;
}

/** Provenance caption: "chain 31337 · block 1,204 · 4 Dec 2026 10:02 UTC · n = 42 series". */
export function provenanceText(p: ProvenanceInput): string {
  const parts = [`chain ${p.chainId}`];
  if (p.block !== undefined) parts.push(`block ${countText(p.block)}`);
  if (p.at !== undefined) parts.push(timeText(p.at));
  if (p.n) parts.push(`n = ${countText(p.n[0])}${p.n[1] ? ` ${p.n[1]}` : ''}`);
  if (p.extra) parts.push(...p.extra);
  return parts.join(' · ');
}

/** The noun for a count: noun(1, 'claim') -> "claim", noun(3, 'claim') -> "claims". */
export const noun = (n: IntLike, word: string, pluralWord = `${word}s`): string => (BigInt(n) === 1n ? word : pluralWord);

/** Plural helper for captions: (1, 'trade') -> "1 trade", (3, 'trade') -> "3 trades". */
export const plural = (n: IntLike, word: string, pluralWord = `${word}s`): string =>
  `${countText(n)} ${BigInt(n) === 1n ? word : pluralWord}`;
