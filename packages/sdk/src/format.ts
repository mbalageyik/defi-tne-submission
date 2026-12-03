/**
 * Display formatting. Rules (SPEC §6, brand): every number carries its unit, a UTC timestamp and its
 * sample count where applicable (`$2.450 /M dTok · 4 Dec 2026 10:00 UTC · n = 7`); decimal places are
 * fixed per column (pass `dp`). Formatting is locale-independent and exact (bigint, half-up rounding).
 */
import { USDC_DECIMALS } from './dgt.js';
import { pad, toTimestamp, type IntLike } from './util.js';

/** Unit of DGT prices. */
export const PRICE_UNIT = '/M dTok';
export const DTOK_UNIT = 'dTok';
export const DTPM_UNIT = 'dTPM';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

const toBigInt = (value: IntLike, name: string): bigint => {
  if (typeof value === 'bigint') return value;
  if (Number.isSafeInteger(value)) return BigInt(value);
  throw new TypeError(`${name} must be an integer (bigint or safe integer), got ${String(value)}`);
};

/** Thousands separators on a string of digits. */
export function groupDigits(digits: string, separator = ','): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, separator);
}

export interface DecimalOptions {
  /** Decimals of the integer `value` (token decimals). Default 6. */
  readonly decimals?: number;
  /** Decimal places to display. Default: `decimals`. Rounds half away from zero. */
  readonly dp?: number;
  /** Thousands separators. Default true. */
  readonly grouping?: boolean;
}

/** Fixed-point rendering of an integer amount: formatDecimal(1_296_000_000n, { dp: 2 }) → "1,296.00". */
export function formatDecimal(value: IntLike, options: DecimalOptions = {}): string {
  const decimals = options.decimals ?? USDC_DECIMALS;
  const dp = options.dp ?? decimals;
  if (!Number.isInteger(decimals) || decimals < 0 || !Number.isInteger(dp) || dp < 0) {
    throw new RangeError('decimals and dp must be non-negative integers');
  }
  const v = toBigInt(value, 'value');
  const negative = v < 0n;
  let abs = negative ? -v : v;
  let scaleDp = decimals;
  if (dp < decimals) {
    const div = 10n ** BigInt(decimals - dp);
    const rem = abs % div;
    abs = abs / div + (rem * 2n >= div ? 1n : 0n);
    scaleDp = dp;
  }
  const unit = 10n ** BigInt(scaleDp);
  const whole = (abs / unit).toString();
  let frac = scaleDp > 0 ? (abs % unit).toString().padStart(scaleDp, '0') : '';
  if (dp > scaleDp) frac = frac.padEnd(dp, '0');
  const intPart = options.grouping === false ? whole : groupDigits(whole);
  const sign = negative && abs !== 0n ? '-' : '';
  return `${sign}${intPart}${frac ? `.${frac}` : ''}`;
}

/** Settlement-token amount with all 6 decimals: 1_800_000n → "1.800000". */
export function formatAmount(amount: IntLike, options: Omit<DecimalOptions, 'decimals'> = {}): string {
  return formatDecimal(amount, { ...options, decimals: USDC_DECIMALS });
}

/** Dollar amount from 6-decimal base units, 2 dp by default: 1_296_000_000n → "$1,296.00". */
export function formatUsd(amount: IntLike, options: Omit<DecimalOptions, 'decimals'> = {}): string {
  const s = formatDecimal(amount, { dp: 2, ...options, decimals: USDC_DECIMALS });
  return s.startsWith('-') ? `-$${s.slice(1)}` : `$${s}`;
}

/** Amount with a token symbol: formatToken(25_000_000n, 'tUSDC') → "25.00 tUSDC". */
export function formatToken(amount: IntLike, symbol: string, options: DecimalOptions = {}): string {
  return `${formatDecimal(amount, { dp: 2, ...options })} ${symbol}`;
}

/** DGT price ($/M dTok, 6-decimal base units) with its unit, 3 dp by default: 2_450_000n → "$2.450 /M dTok". */
export function formatPrice(price: IntLike, options: Omit<DecimalOptions, 'decimals'> & { readonly unit?: boolean } = {}): string {
  const { unit = true, ...rest } = options;
  const s = formatUsd(price, { dp: 3, ...rest });
  return unit ? `${s} ${PRICE_UNIT}` : s;
}

const COMPACT_STEPS: readonly (readonly [decimals: number, suffix: string])[] = [
  [9, 'B'],
  [6, 'M'],
  [3, 'k'],
];

/**
 * Normalized tokens: 600_000n → "600,000 dTok". Compact (at most 2 dp, trailing zeros dropped; below
 * 1,000 the plain number): 600_000n → "600k dTok", 14_400_000n → "14.4M dTok", 999_999n → "1M dTok".
 */
export function formatDTok(value: IntLike, options: { readonly compact?: boolean; readonly unit?: boolean } = {}): string {
  const v = toBigInt(value, 'dTok');
  const unit = options.unit === false ? '' : ` ${DTOK_UNIT}`;
  if (options.compact) {
    const abs = v < 0n ? -v : v;
    for (let i = 0; i < COMPACT_STEPS.length; i++) {
      const step = COMPACT_STEPS[i]!;
      const size = 10n ** BigInt(step[0]);
      if (abs < size) continue;
      // Rounded to 2 dp the value may reach 1,000 of this suffix: show the next larger one (999,999 → "1M").
      const div = size / 100n;
      const hundredths = abs / div + ((abs % div) * 2n >= div ? 1n : 0n);
      const [decimals, suffix] = hundredths >= 100_000n && i > 0 ? COMPACT_STEPS[i - 1]! : step;
      const s = formatDecimal(v, { decimals, dp: 2 });
      return `${s.replace(/\.?0+$/, '')}${suffix}${unit}`;
    }
  }
  return `${formatDecimal(v, { decimals: 0 })}${unit}`;
}

/** Throughput of `lots` lots: 3 → "30,000 dTPM". */
export function formatDTPM(lots: IntLike): string {
  return `${formatDecimal(toBigInt(lots, 'lots') * 10_000n, { decimals: 0 })} ${DTPM_UNIT}`;
}

/** "1 lot" / "10 lots". */
export function formatLots(lots: IntLike): string {
  const v = toBigInt(lots, 'lots');
  return `${formatDecimal(v, { decimals: 0 })} ${v === 1n ? 'lot' : 'lots'}`;
}

/** Basis points as a percentage: 600 → "6.00%". */
export function formatBps(value: IntLike, dp = 2): string {
  return `${formatDecimal(value, { decimals: 2, dp })}%`;
}

/** Sample count, brand style: 7 → "n = 7". */
export function formatN(n: IntLike): string {
  return `n = ${formatDecimal(n, { decimals: 0 })}`;
}

export type TimePrecision = 'day' | 'hour' | 'minute' | 'second';

/** UTC timestamp, brand style: 1796378400 → "4 Dec 2026 10:00 UTC". */
export function formatUtc(timestamp: IntLike, precision: TimePrecision = 'minute'): string {
  const d = new Date(toTimestamp(timestamp) * 1000);
  const date = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  if (precision === 'day') return date;
  const hh = pad(d.getUTCHours());
  const mm = pad(d.getUTCMinutes());
  const time = precision === 'hour' ? `${hh}:00` : precision === 'minute' ? `${hh}:${mm}` : `${hh}:${mm}:${pad(d.getUTCSeconds())}`;
  return `${date} ${time} UTC`;
}

/** ISO-8601 UTC with a Z: 1796378400 → "2026-12-04T10:00:00Z". */
export function formatIsoUtc(timestamp: IntLike): string {
  return new Date(toTimestamp(timestamp) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * A value with its provenance: annotate("$2.450 /M dTok", { at: 1796378400, n: 7 })
 * → "$2.450 /M dTok · 4 Dec 2026 10:00 UTC · n = 7". The value should already carry its unit.
 */
export function annotate(
  value: string,
  meta: { readonly at?: IntLike | undefined; readonly n?: IntLike | undefined; readonly precision?: TimePrecision },
): string {
  const parts = [value];
  if (meta.at !== undefined) parts.push(formatUtc(meta.at, meta.precision ?? 'minute'));
  if (meta.n !== undefined) parts.push(formatN(meta.n));
  return parts.join(' · ');
}

/** "0x1234…cdef" (4 hex digits each side by default). Works for addresses and hashes. */
export function shortAddress(value: string, head = 4, tail = 4): string {
  if (!/^0x[0-9a-fA-F]*$/.test(value)) throw new TypeError(`not a hex string: ${value}`);
  if (value.length <= 2 + head + tail + 1) return value;
  return `${value.slice(0, 2 + head)}…${value.slice(-tail)}`;
}

/** Duration in the largest exact units: 3600 → "1 h", 5400 → "1 h 30 min", 1209600 → "14 d". */
export function formatDuration(seconds: IntLike): string {
  let s = toBigInt(seconds, 'seconds');
  if (s < 0n) throw new RangeError('duration must be non-negative');
  if (s === 0n) return '0 s';
  const units: readonly [bigint, string][] = [
    [86_400n, 'd'],
    [3_600n, 'h'],
    [60n, 'min'],
    [1n, 's'],
  ];
  const parts: string[] = [];
  for (const [size, label] of units) {
    if (s >= size) {
      parts.push(`${s / size} ${label}`);
      s %= size;
    }
  }
  return parts.join(' ');
}

/**
 * Parses a decimal amount into integer base units without rounding: parseDecimal("1,296.5") →
 * 1_296_500_000n. Accepts a leading "-" and "$" in either order ("-$1.80" as formatUsd writes it, or
 * "$-1.80"), grouping commas and surrounding spaces; rejects more fractional digits than `decimals`,
 * exponents and anything else.
 */
export function parseDecimal(text: string, decimals = USDC_DECIMALS): bigint {
  if (!Number.isInteger(decimals) || decimals < 0) throw new RangeError('decimals must be a non-negative integer');
  const m = /^(-?)\s*(?:\$\s*)?(-?)((?:\d{1,3}(?:,\d{3})+)|\d+)?(?:\.(\d*))?$/.exec(text.trim());
  if (!m || (m[1] && m[2]) || (m[3] === undefined && !m[4])) {
    throw new SyntaxError(`not a decimal amount: ${JSON.stringify(text)}`);
  }
  const whole = (m[3] ?? '0').replace(/,/g, '');
  const frac = m[4] ?? '';
  if (frac.length > decimals) throw new RangeError(`more than ${decimals} decimal places: ${JSON.stringify(text)}`);
  const v = BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0') || '0');
  return m[1] || m[2] ? -v : v;
}

/** Parses a dollar amount into 6-decimal base units: "1.80" → 1_800_000n. */
export const parseUsd = (text: string): bigint => parseDecimal(text, USDC_DECIMALS);

/** Parses a price in $/M dTok into base units: "2.45" → 2_450_000n. A trailing "/M dTok" is accepted. */
export function parsePrice(text: string): bigint {
  const v = parseDecimal(text.replace(/\s*\/\s*M\s*dTok\s*$/i, ''), USDC_DECIMALS);
  if (v < 0n) throw new RangeError('price must be non-negative');
  return v;
}
