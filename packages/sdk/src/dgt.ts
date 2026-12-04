/**
 * DGT rulebook (Graded Throughput) — enums, labels and bigint math that mirror
 * `contracts/contracts/libraries/DGT.sol` and the Solidity interfaces exactly.
 *
 * Units (docs/SPEC.md §3):
 *  - settlement-token amounts: base units of a 6-decimal token ($1 = 1_000_000n)
 *  - price: base units per 1,000,000 dTok ("$/M dTok"); 3_000_000n = $3.00 /M dTok
 *  - lot: 10,000 dTPM sustained over the whole window ⇒ lotDTok = 10,000 × window minutes
 *  - notional = price × lots × lotDTok / 1e6 (H lot at $3.00 = $1.80; 30-day M lot = $1,296)
 *
 * Integer types follow viem's decoding of the Solidity types: uint8/16/32 → number, uint64 and
 * wider → bigint. Math helpers accept a bigint or a safe-integer number and produce bigint; they
 * divide exactly like Solidity (truncating). bigint never overflows — where Solidity would revert
 * on overflow the SDK keeps computing, which never happens at protocol magnitudes.
 */
import { encodeAbiParameters, keccak256, stringToBytes, type Hex } from 'viem';
import { pad, toTimestamp, toUint, type IntLike } from './util.js';

export type { IntLike } from './util.js';

// ── Units ────────────────────────────────────────────────────────────────────────────────────

/** Decimals of the settlement token (USDC, tUSDC, USDC.e). */
export const USDC_DECIMALS = 6;
/** $1 in settlement-token base units. */
export const ONE_USDC = 1_000_000n;
/** dTPM per lot (DGT.LOT_DTPM). */
export const LOT_DTPM = 10_000;
/** Basis-point denominator (DGT.BPS). */
export const BPS = 10_000n;
/** Prices are quoted per 1,000,000 dTok (DGT.PRICE_SCALE). */
export const PRICE_SCALE = 1_000_000n;

// ── Contract coordinates ─────────────────────────────────────────────────────────────────────

/** Grades: a lower number is a higher grade; a G2-qualified endpoint may deliver G2, G3 and G4. */
export const Grade = { G1: 1, G2: 2, G3: 3, G4: 4 } as const;
export type Grade = (typeof Grade)[keyof typeof Grade];
export type GradeCode = 'G1' | 'G2' | 'G3' | 'G4';
export const GRADES: readonly Grade[] = [1, 2, 3, 4];

/** Hubs (delivery points). */
export const Region = { USE: 0, EUW: 1, TRC: 2 } as const;
export type Region = (typeof Region)[keyof typeof Region];
export type RegionCode = 'USE' | 'EUW' | 'TRC';
export const REGIONS: readonly Region[] = [0, 1, 2];
export const REGION_COUNT = 3;

/** Data classes: a higher number is stricter; D3 delivers against D2 at par, not the reverse. */
export const DataClass = { D0: 0, D1: 1, D2: 2, D3: 3 } as const;
export type DataClass = (typeof DataClass)[keyof typeof DataClass];
export type DataClassCode = 'D0' | 'D1' | 'D2' | 'D3';
export const DATA_CLASSES: readonly DataClass[] = [0, 1, 2, 3];

/** Delivery windows (DGT.W_H … DGT.W_Q). */
export const DeliveryWindow = { H: 0, D: 1, W: 2, M: 3, Q: 4 } as const;
export type DeliveryWindow = (typeof DeliveryWindow)[keyof typeof DeliveryWindow];
export type WindowCode = 'H' | 'D' | 'W' | 'M' | 'Q';
export const DELIVERY_WINDOWS: readonly DeliveryWindow[] = [0, 1, 2, 3, 4];

export interface GradeInfo {
  readonly code: GradeCode;
  readonly name: string;
}
export const GRADE_INFO: Readonly<Record<Grade, GradeInfo>> = {
  1: { code: 'G1', name: 'Frontier' },
  2: { code: 'G2', name: 'Workhorse' },
  3: { code: 'G3', name: 'Efficient' },
  4: { code: 'G4', name: 'Utility' },
};

export interface RegionInfo {
  readonly code: RegionCode;
  readonly name: string;
  readonly description: string;
}
export const REGION_INFO: Readonly<Record<Region, RegionInfo>> = {
  0: { code: 'USE', name: 'US East', description: 'US East hub' },
  1: { code: 'EUW', name: 'EU West', description: 'EU West hub (EEA + CH)' },
  2: {
    code: 'TRC',
    name: 'Türkiye',
    description: 'Türkiye hub: segregated book; production settles in a TRY token',
  },
};

export interface DataClassInfo {
  readonly code: DataClassCode;
  readonly name: string;
  readonly description: string;
}
export const DATA_CLASS_INFO: Readonly<Record<DataClass, DataClassInfo>> = {
  0: { code: 'D0', name: 'Open', description: 'Provider default retention and training terms; KYB only' },
  1: { code: 'D1', name: 'No-Train', description: 'Contractual training opt-out; at most 30 days of abuse monitoring' },
  2: { code: 'D2', name: 'ZDR', description: 'Zero data retention on the delivery endpoint; Article 28 DPA' },
  3: {
    code: 'D3',
    name: 'ZDR + resident + certified',
    description: 'Zero retention, named region enforced at the endpoint, SOC 2 Type II and ISO/IEC 27001',
  },
};

export interface WindowInfo {
  readonly code: WindowCode;
  readonly name: string;
  /** Human length of the window. */
  readonly length: string;
  /** Per-order minimum lots (DGT.minLots). */
  readonly minLots: number;
  /** Ticker label format (UTC, from the window start). */
  readonly labelFormat: string;
}
export const WINDOW_INFO: Readonly<Record<DeliveryWindow, WindowInfo>> = {
  0: { code: 'H', name: 'Hour', length: '1 h', minLots: 1, labelFormat: 'YYYY-MM-DDTHH' },
  1: { code: 'D', name: 'Day', length: '1 d', minLots: 10, labelFormat: 'YYYY-MM-DD' },
  2: { code: 'W', name: 'Week', length: '7 d', minLots: 5, labelFormat: 'YYYY-Www' },
  3: { code: 'M', name: 'Month', length: '28–31 d', minLots: 1, labelFormat: 'YYYY-MM' },
  4: { code: 'Q', name: 'Quarter', length: '89–92 d', minLots: 1, labelFormat: 'YYYYQn' },
};

// ── Errors (names match the Solidity custom errors where one exists) ─────────────────────────

export type DgtErrorName =
  | 'InvalidGrade'
  | 'InvalidRegion'
  | 'InvalidDataClass'
  | 'InvalidWindow'
  | 'InvalidWindowLength'
  | 'InvalidLabel';

export class DgtError extends Error {
  readonly errorName: DgtErrorName;

  constructor(errorName: DgtErrorName, message: string) {
    super(message);
    this.name = 'DgtError';
    this.errorName = errorName;
  }
}

// ── Guards and code lookups ──────────────────────────────────────────────────────────────────

const isSmallInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

export const isGrade = (v: unknown): v is Grade => isSmallInt(v) && v >= 1 && v <= 4;
export const isRegion = (v: unknown): v is Region => isSmallInt(v) && v >= 0 && v < REGION_COUNT;
export const isDataClass = (v: unknown): v is DataClass => isSmallInt(v) && v >= 0 && v <= 3;
export const isDeliveryWindow = (v: unknown): v is DeliveryWindow => isSmallInt(v) && v >= 0 && v <= 4;

export function gradeCode(grade: number): GradeCode {
  if (!isGrade(grade)) throw new DgtError('InvalidGrade', `invalid grade ${grade}`);
  return GRADE_INFO[grade].code;
}

export function regionCode(region: number): RegionCode {
  if (!isRegion(region)) throw new DgtError('InvalidRegion', `invalid region ${region}`);
  return REGION_INFO[region].code;
}

export function dataClassCode(dataClass: number): DataClassCode {
  if (!isDataClass(dataClass)) throw new DgtError('InvalidDataClass', `invalid data class ${dataClass}`);
  return DATA_CLASS_INFO[dataClass].code;
}

export function windowCode(window: number): WindowCode {
  if (!isDeliveryWindow(window)) throw new DgtError('InvalidWindow', `invalid window ${window}`);
  return WINDOW_INFO[window].code;
}

function lookupCode<T extends number>(table: Readonly<Record<T, { readonly code: string }>>, code: string): T | undefined {
  for (const [value, info] of Object.entries(table) as [string, { readonly code: string }][]) {
    if (info.code === code) return Number(value) as T;
  }
  return undefined;
}

export function parseGradeCode(code: string): Grade {
  const v = lookupCode<Grade>(GRADE_INFO, code);
  if (v === undefined) throw new DgtError('InvalidGrade', `unknown grade code ${JSON.stringify(code)}`);
  return v;
}

export function parseRegionCode(code: string): Region {
  const v = lookupCode<Region>(REGION_INFO, code);
  if (v === undefined) throw new DgtError('InvalidRegion', `unknown region code ${JSON.stringify(code)}`);
  return v;
}

export function parseDataClassCode(code: string): DataClass {
  const v = lookupCode<DataClass>(DATA_CLASS_INFO, code);
  if (v === undefined) throw new DgtError('InvalidDataClass', `unknown data class code ${JSON.stringify(code)}`);
  return v;
}

export function parseWindowCode(code: string): DeliveryWindow {
  const v = lookupCode<DeliveryWindow>(WINDOW_INFO, code);
  if (v === undefined) throw new DgtError('InvalidWindow', `unknown window code ${JSON.stringify(code)}`);
  return v;
}

// ── DGT.sol mirror ───────────────────────────────────────────────────────────────────────────

/** DGT.validateTerms: throws the first failing check, in the Solidity order. */
export function validateTerms(grade: number, region: number, dataClass: number, window: number): void {
  if (!isSmallInt(grade) || grade < 1 || grade > 4) throw new DgtError('InvalidGrade', `invalid grade ${grade}`);
  if (!isSmallInt(region) || region < 0 || region >= REGION_COUNT) {
    throw new DgtError('InvalidRegion', `invalid region ${region}`);
  }
  if (!isSmallInt(dataClass) || dataClass < 0 || dataClass > 3) {
    throw new DgtError('InvalidDataClass', `invalid data class ${dataClass}`);
  }
  if (!isSmallInt(window) || window < 0 || window > 4) throw new DgtError('InvalidWindow', `invalid window ${window}`);
}

/** DGT.tick: minimum price increment, $0.005/M dTok for G1–G2 and $0.001/M dTok for G3–G4. */
export function tick(grade: number): bigint {
  return grade <= Grade.G2 ? 5_000n : 1_000n;
}

/** DGT.minLots: per-order minimum, 10 (D), 5 (W), 1 otherwise. A granularity rule, not an account minimum. */
export function minLots(window: number): number {
  if (window === DeliveryWindow.D) return 10;
  if (window === DeliveryWindow.W) return 5;
  return 1;
}

const HOUR = 3_600n;
const DAY = 86_400n;

/** DGT.checkWindowLength as a predicate. */
export function isValidWindowLength(window: number, start: IntLike, end: IntLike): boolean {
  const s = toUint(start, 'start');
  const e = toUint(end, 'end');
  if (e <= s) return false;
  const len = e - s;
  switch (window) {
    case DeliveryWindow.H:
      return len === HOUR;
    case DeliveryWindow.D:
      return len === DAY;
    case DeliveryWindow.W:
      return len === 7n * DAY;
    case DeliveryWindow.M:
      return len >= 28n * DAY && len <= 31n * DAY && len % DAY === 0n;
    case DeliveryWindow.Q:
      return len >= 89n * DAY && len <= 92n * DAY && len % DAY === 0n;
    default:
      return false;
  }
}

/** DGT.checkWindowLength: throws InvalidWindowLength like the Solidity library. */
export function checkWindowLength(window: number, start: IntLike, end: IntLike): void {
  if (!isValidWindowLength(window, start, end)) {
    throw new DgtError('InvalidWindowLength', `invalid length for window ${window}: [${start}, ${end})`);
  }
}

/** DGT.lotDTok: dTok delivered by one lot over [start, end) = 10,000 dTPM × whole minutes. */
export function lotDTok(start: IntLike, end: IntLike): bigint {
  const s = toUint(start, 'start');
  const e = toUint(end, 'end');
  if (e < s) throw new RangeError(`end ${e} is before start ${s}`);
  return BigInt(LOT_DTPM) * ((e - s) / 60n);
}

/** DGT.notional: settlement-token amount for `lots` lots at `price` ($/M dTok). */
export function notional(price: IntLike, lots: IntLike, lotDTok_: IntLike): bigint {
  return (toUint(price, 'price') * toUint(lots, 'lots') * toUint(lotDTok_, 'lotDTok')) / PRICE_SCALE;
}

/** DGT.vwap: volume-weighted contract price ($/M dTok) of a position from its notional; 0 for no lots. */
export function vwap(notional_: IntLike, lots: IntLike, lotDTok_: IntLike): bigint {
  const l = toUint(lots, 'lots');
  if (l === 0n) return 0n;
  const d = toUint(lotDTok_, 'lotDTok');
  if (d === 0n) throw new RangeError('lotDTok must be positive');
  return (toUint(notional_, 'notional') * PRICE_SCALE) / (l * d);
}

/** DGT.bps: amount × rate / 10,000, truncated. */
export function bps(amount: IntLike, rateBps: IntLike): bigint {
  return (toUint(amount, 'amount') * toUint(rateBps, 'rateBps')) / BPS;
}

export interface Imbalance {
  /** Pay = S / 1e6 × IP, settlement-token units owed to buyers. */
  readonly pay: bigint;
  /** A = max(alpha × P_spot, A_floor), $/M dTok. */
  readonly adder: bigint;
  /** IP = max(0, P_spot − P_k) + A, $/M dTok. */
  readonly imbalancePrice: bigint;
}

/**
 * DGT.imbalance (doc 04 §6.2).
 * @param shortfallDTok S = max(S_traffic, S_avail) in dTok
 * @param contractPrice P_k, the seller's volume-weighted contract price ($/M dTok)
 * @param spotPrice     P_spot at settlement ($/M dTok)
 */
export function imbalance(
  shortfallDTok: IntLike,
  contractPrice: IntLike,
  spotPrice: IntLike,
  alphaBps: IntLike,
  adderFloor: IntLike,
): Imbalance {
  const spot = toUint(spotPrice, 'spotPrice');
  const pk = toUint(contractPrice, 'contractPrice');
  const floor = toUint(adderFloor, 'adderFloor');
  let adder = (spot * toUint(alphaBps, 'alphaBps')) / BPS;
  if (adder < floor) adder = floor;
  const imbalancePrice = (spot > pk ? spot - pk : 0n) + adder;
  const pay = (toUint(shortfallDTok, 'shortfallDTok') * imbalancePrice) / PRICE_SCALE;
  return { pay, adder, imbalancePrice };
}

/** True when `price` is positive and a multiple of the grade's tick (CapacityExchange order check). */
export function isValidPrice(price: IntLike, grade: number): boolean {
  const p = toUint(price, 'price');
  return p > 0n && p % tick(grade) === 0n;
}

/** Rounds a price to the grade's tick ('nearest' rounds half up). A positive input never rounds to 0. */
export function roundToTick(price: IntLike, grade: number, mode: 'down' | 'up' | 'nearest' = 'nearest'): bigint {
  const p = toUint(price, 'price');
  const t = tick(grade);
  const rem = p % t;
  const down = p - rem;
  let rounded: bigint;
  if (mode === 'down' || rem === 0n) rounded = down;
  else if (mode === 'up') rounded = down + t;
  else rounded = rem * 2n >= t ? down + t : down;
  return p > 0n && rounded === 0n ? t : rounded;
}

// ── Index keys and labels ────────────────────────────────────────────────────────────────────

const assertUint8 = (v: number, name: string): void => {
  if (!isSmallInt(v) || v < 0 || v > 255) throw new RangeError(`${name} must be a uint8, got ${v}`);
};

/** DGT.indexKey = keccak256(abi.encode("DGT", grade, region, dataClass)). Window-independent. */
export function indexKey(grade: number, region: number, dataClass: number): Hex {
  assertUint8(grade, 'grade');
  assertUint8(region, 'region');
  assertUint8(dataClass, 'dataClass');
  return keccak256(
    encodeAbiParameters(
      [{ type: 'string' }, { type: 'uint8' }, { type: 'uint8' }, { type: 'uint8' }],
      ['DGT', grade, region, dataClass],
    ),
  );
}

/** Instrument family id of a commitment slice: keccak256 of its name, e.g. "PTU.AZURE-OPENAI". */
export function instrumentId(name: string): Hex {
  if (name.length === 0) throw new RangeError('instrument name must not be empty');
  return keccak256(stringToBytes(name));
}

/** DGT.sliceIndexKey = keccak256(abi.encode("SLICE", instrument)). */
export function sliceIndexKey(instrument: Hex): Hex {
  return keccak256(encodeAbiParameters([{ type: 'string' }, { type: 'bytes32' }], ['SLICE', instrument]));
}

/** Index key label of a DGT family, e.g. "DGT.G2.EUW.D2". */
export function keyLabel(grade: number, region: number, dataClass: number): string {
  return `DGT.${gradeCode(grade)}.${regionCode(region)}.${dataClassCode(dataClass)}`;
}

/** Index key label of a slice instrument family, e.g. "SLICE.PTU.AZURE-OPENAI". */
export function sliceKeyLabel(instrumentName: string): string {
  return `SLICE.${instrumentName}`;
}

export interface KeyTerms {
  readonly grade: Grade;
  readonly region: Region;
  readonly dataClass: DataClass;
}

const KEY_LABEL_RE = /^DGT\.(G[1-4])\.(USE|EUW|TRC)\.(D[0-3])$/;

/** Parses "DGT.G2.EUW.D2" into its coordinates. */
export function parseKeyLabel(label: string): KeyTerms {
  const m = KEY_LABEL_RE.exec(label);
  if (!m) throw new DgtError('InvalidLabel', `not a DGT index key label: ${JSON.stringify(label)}`);
  return { grade: parseGradeCode(m[1]!), region: parseRegionCode(m[2]!), dataClass: parseDataClassCode(m[3]!) };
}

export interface IndexKeyEntry extends KeyTerms {
  readonly key: Hex;
  readonly label: string;
}

let dgtKeyTable: readonly IndexKeyEntry[] | undefined;

/** Every DGT index key (4 grades × 3 hubs × 4 data classes), computed once on first use. */
export function dgtIndexKeys(): readonly IndexKeyEntry[] {
  if (!dgtKeyTable) {
    const rows: IndexKeyEntry[] = [];
    for (const grade of GRADES) {
      for (const region of REGIONS) {
        for (const dataClass of DATA_CLASSES) {
          rows.push({ grade, region, dataClass, key: indexKey(grade, region, dataClass), label: keyLabel(grade, region, dataClass) });
        }
      }
    }
    dgtKeyTable = rows;
  }
  return dgtKeyTable;
}

/**
 * Label of an index key: one of the 48 DGT families, or a slice family among `sliceInstruments`
 * (instrument names such as "PTU.AZURE-OPENAI"). The on-chain `label(key)` remains authoritative.
 */
export function labelForIndexKey(key: Hex, sliceInstruments: readonly string[] = []): string | undefined {
  const k = key.toLowerCase();
  const dgt = dgtIndexKeys().find((e) => e.key === k);
  if (dgt) return dgt.label;
  for (const name of sliceInstruments) {
    if (sliceIndexKey(instrumentId(name)) === k) return sliceKeyLabel(name);
  }
  return undefined;
}

// ── Calendar windows and tickers (UTC) ───────────────────────────────────────────────────────

const HOUR_S = 3_600;
const DAY_S = 86_400;

const daysOf = (ts: number): number => Math.floor(ts / DAY_S);
/** 0 = Monday … 6 = Sunday (1970-01-01 was a Thursday). */
const isoWeekday = (days: number): number => (((days + 3) % 7) + 7) % 7;

/** ISO-8601 week-numbering year and week of a timestamp. */
export function isoWeek(timestamp: IntLike): { readonly year: number; readonly week: number } {
  const days = daysOf(toTimestamp(timestamp));
  const thursday = days - isoWeekday(days) + 3;
  const year = new Date(thursday * DAY_S * 1000).getUTCFullYear();
  const jan1 = Date.UTC(year, 0, 1) / 1000 / DAY_S;
  return { year, week: Math.floor((thursday - jan1) / 7) + 1 };
}

/** Number of ISO weeks (52 or 53) in an ISO week-numbering year. */
export function isoWeeksInYear(year: number): number {
  return isoWeek(Date.UTC(year, 11, 28) / 1000).week;
}

/** Unix seconds of Monday 00:00 UTC of ISO week `week` of `year`. */
export function isoWeekStart(year: number, week: number): number {
  const jan4 = Date.UTC(year, 0, 4) / 1000 / DAY_S;
  return (jan4 - isoWeekday(jan4) + (week - 1) * 7) * DAY_S;
}

export interface WindowBounds {
  /** Inclusive start, unix seconds. */
  readonly start: bigint;
  /** Exclusive end, unix seconds. */
  readonly end: bigint;
}

/**
 * The calendar window of kind `window` that contains `timestamp` (UTC): the clock hour, the day,
 * the ISO week (Monday 00:00 – Sunday 24:00), the calendar month or the calendar quarter.
 */
export function windowBounds(window: number, timestamp: IntLike): WindowBounds {
  const ts = toTimestamp(timestamp);
  const d = new Date(ts * 1000);
  let start: number;
  let end: number;
  switch (window) {
    case DeliveryWindow.H:
      start = Math.floor(ts / HOUR_S) * HOUR_S;
      end = start + HOUR_S;
      break;
    case DeliveryWindow.D:
      start = daysOf(ts) * DAY_S;
      end = start + DAY_S;
      break;
    case DeliveryWindow.W: {
      const days = daysOf(ts);
      start = (days - isoWeekday(days)) * DAY_S;
      end = start + 7 * DAY_S;
      break;
    }
    case DeliveryWindow.M:
      start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
      end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000;
      break;
    case DeliveryWindow.Q: {
      const q = Math.floor(d.getUTCMonth() / 3);
      start = Date.UTC(d.getUTCFullYear(), q * 3, 1) / 1000;
      end = Date.UTC(d.getUTCFullYear(), q * 3 + 3, 1) / 1000;
      break;
    }
    default:
      throw new DgtError('InvalidWindow', `invalid window ${window}`);
  }
  return { start: BigInt(start), end: BigInt(end) };
}

/** The first calendar window of kind `window` that starts strictly after `timestamp`. */
export function nextWindow(window: number, timestamp: IntLike): WindowBounds {
  return windowBounds(window, windowBounds(window, timestamp).end);
}

/**
 * Ticker label of a window, from its start (UTC): H `YYYY-MM-DDTHH` · D `YYYY-MM-DD` ·
 * W `YYYY-Www` (ISO week) · M `YYYY-MM` · Q `YYYYQn`.
 */
export function windowLabel(window: number, start: IntLike): string {
  const ts = toTimestamp(start, 'start');
  const d = new Date(ts * 1000);
  const Y = pad(d.getUTCFullYear(), 4);
  const MM = pad(d.getUTCMonth() + 1);
  const DD = pad(d.getUTCDate());
  switch (window) {
    case DeliveryWindow.H:
      return `${Y}-${MM}-${DD}T${pad(d.getUTCHours())}`;
    case DeliveryWindow.D:
      return `${Y}-${MM}-${DD}`;
    case DeliveryWindow.W: {
      const { year, week } = isoWeek(ts);
      return `${pad(year, 4)}-W${pad(week)}`;
    }
    case DeliveryWindow.M:
      return `${Y}-${MM}`;
    case DeliveryWindow.Q:
      return `${Y}Q${Math.floor(d.getUTCMonth() / 3) + 1}`;
    default:
      throw new DgtError('InvalidWindow', `invalid window ${window}`);
  }
}

const LABEL_PATTERNS: Readonly<Record<DeliveryWindow, RegExp>> = {
  0: /^(\d{4})-(\d{2})-(\d{2})T(\d{2})$/,
  1: /^(\d{4})-(\d{2})-(\d{2})$/,
  2: /^(\d{4})-W(\d{2})$/,
  3: /^(\d{4})-(\d{2})$/,
  4: /^(\d{4})Q([1-4])$/,
};

/** Inverse of windowLabel: the window start (unix seconds) a label denotes. Throws on invalid labels. */
export function parseWindowLabel(window: number, label: string): bigint {
  if (!isDeliveryWindow(window)) throw new DgtError('InvalidWindow', `invalid window ${window}`);
  const m = LABEL_PATTERNS[window].exec(label);
  const bad = (): DgtError => new DgtError('InvalidLabel', `invalid ${WINDOW_INFO[window].code} label ${JSON.stringify(label)}`);
  if (!m) throw bad();
  const n = m.slice(1).map(Number);
  const [y = 0, a = 0, b = 0, c = 0] = n;
  let start: number;
  switch (window) {
    case DeliveryWindow.H:
      start = Date.UTC(y, a - 1, b, c) / 1000;
      break;
    case DeliveryWindow.D:
      start = Date.UTC(y, a - 1, b) / 1000;
      break;
    case DeliveryWindow.W:
      if (a < 1 || a > isoWeeksInYear(y)) throw bad();
      start = isoWeekStart(y, a);
      break;
    case DeliveryWindow.M:
      start = Date.UTC(y, a - 1, 1) / 1000;
      break;
    default:
      start = Date.UTC(y, (a - 1) * 3, 1) / 1000;
  }
  // Round-trip guards against out-of-range fields (month 13, 31 Feb, hour 24, …).
  if (!(start >= 0) || windowLabel(window, start) !== label) throw bad();
  return BigInt(start);
}

export interface SeriesTerms {
  readonly grade: number;
  readonly region: number;
  readonly dataClass: number;
  readonly window: number;
  readonly start: IntLike;
}

/** Ticker `DGT.<G>.<R>.<D>.<W>.<label>`, e.g. `DGT.G2.EUW.D2.H.2026-12-04T10`. */
export function seriesTicker(series: SeriesTerms): string {
  return `${keyLabel(series.grade, series.region, series.dataClass)}.${windowCode(series.window)}.${windowLabel(series.window, series.start)}`;
}

export interface ParsedTicker extends KeyTerms {
  readonly window: DeliveryWindow;
  readonly label: string;
  /** Start of the calendar window the label denotes (unix seconds). */
  readonly start: bigint;
  /** End of that calendar window (unix seconds, exclusive). */
  readonly end: bigint;
  readonly keyLabel: string;
  readonly indexKey: Hex;
}

const TICKER_RE = /^(DGT\.G[1-4]\.(?:USE|EUW|TRC)\.D[0-3])\.([HDWMQ])\.(.+)$/;

/** Parses a series ticker. The window bounds are the calendar window of the label. */
export function parseTicker(ticker: string): ParsedTicker {
  const m = TICKER_RE.exec(ticker);
  if (!m) throw new DgtError('InvalidLabel', `not a DGT ticker: ${JSON.stringify(ticker)}`);
  const terms = parseKeyLabel(m[1]!);
  const window = parseWindowCode(m[2]!);
  const label = m[3]!;
  const start = parseWindowLabel(window, label);
  const { end } = windowBounds(window, start);
  return {
    ...terms,
    window,
    label,
    start,
    end,
    keyLabel: m[1]!,
    indexKey: indexKey(terms.grade, terms.region, terms.dataClass),
  };
}

/** Mirror of ICapacityToken.Series (field types as viem decodes them). */
export interface Series {
  readonly grade: number;
  readonly region: number;
  readonly dataClass: number;
  readonly window: number;
  readonly start: bigint;
  readonly end: bigint;
  readonly lotDTPM: number;
  readonly minLots: number;
  readonly tick: bigint;
  readonly lotDTok: bigint;
  readonly indexKey: Hex;
}

/**
 * The Series struct CapacityToken.createSeries stores for these terms (SPEC §4.2): validates terms and
 * window length like the contract (the `start > block.timestamp` check is the caller's).
 */
export function seriesFromTerms(
  grade: number,
  region: number,
  dataClass: number,
  window: number,
  start: IntLike,
  end: IntLike,
): Series {
  validateTerms(grade, region, dataClass, window);
  checkWindowLength(window, start, end);
  const s = toUint(start, 'start');
  const e = toUint(end, 'end');
  return {
    grade,
    region,
    dataClass,
    window,
    start: s,
    end: e,
    lotDTPM: LOT_DTPM,
    minLots: minLots(window),
    tick: tick(grade),
    lotDTok: lotDTok(s, e),
    indexKey: indexKey(grade, region, dataClass),
  };
}

// ── Providers (IProviderRegistry) ────────────────────────────────────────────────────────────

export const ProviderKind = { Local: 0, DataCenter: 1 } as const;
export type ProviderKind = (typeof ProviderKind)[keyof typeof ProviderKind];
export const PROVIDER_KIND_LABELS: Readonly<Record<ProviderKind, string>> = { 0: 'Local', 1: 'Data center' };

export const ProviderStatus = { None: 0, Provisional: 1, Qualified: 2, Deranked: 3, Suspended: 4 } as const;
export type ProviderStatus = (typeof ProviderStatus)[keyof typeof ProviderStatus];
export const PROVIDER_STATUS_LABELS: Readonly<Record<ProviderStatus, string>> = {
  0: 'Not registered',
  1: 'Provisional',
  2: 'Qualified',
  3: 'Deranked',
  4: 'Suspended',
};

export const VerificationTrack = { Attested: 0, Surveilled: 1 } as const;
export type VerificationTrack = (typeof VerificationTrack)[keyof typeof VerificationTrack];
export const VERIFICATION_TRACK_LABELS: Readonly<Record<VerificationTrack, string>> = { 0: 'Attested', 1: 'Surveilled' };
export const VERIFICATION_TRACK_DESCRIPTIONS: Readonly<Record<VerificationTrack, string>> = {
  0: 'Open weights with a weights digest (and an optional TEE quote): dispositive',
  1: 'Closed models verified statistically (fingerprints, probes): probabilistic',
};

// ── Orders (ICapacityExchange) ───────────────────────────────────────────────────────────────

export const Side = { Ask: 0, Bid: 1 } as const;
export type Side = (typeof Side)[keyof typeof Side];
export const SIDE_LABELS: Readonly<Record<Side, string>> = { 0: 'Ask', 1: 'Bid' };

/** Primary: a provider sells new, collateralised capacity. Resale: a holder sells units it owns. */
export const Source = { Primary: 0, Resale: 1 } as const;
export type Source = (typeof Source)[keyof typeof Source];
export const SOURCE_LABELS: Readonly<Record<Source, string>> = { 0: 'Primary', 1: 'Resale' };

/** Mirror of ICapacityExchange.ExchangeParams (uint16 → number, uint64/uint128 → bigint). */
export interface ExchangeParams {
  readonly primaryBuyerFeeBps: number;
  readonly primarySellerFeeBps: number;
  readonly resaleFeeBps: number;
  readonly levyBps: number;
  readonly collateralBpsLocal: number;
  readonly collateralBpsDataCenter: number;
  readonly adderAlphaBps: number;
  readonly adderFloor: bigint;
  readonly reportGrace: bigint;
  readonly minCollateralLocal: bigint;
  readonly minCollateralDataCenter: bigint;
}

/** Rulebook defaults (SPEC §3): 600/300/50/40 bps fees, 20%/10% collateral, A = max(15% P_spot, $0.25). */
export const DEFAULT_EXCHANGE_PARAMS: ExchangeParams = Object.freeze({
  primaryBuyerFeeBps: 600,
  primarySellerFeeBps: 300,
  resaleFeeBps: 50,
  levyBps: 40,
  collateralBpsLocal: 2_000,
  collateralBpsDataCenter: 1_000,
  adderAlphaBps: 1_500,
  adderFloor: 250_000n,
  reportGrace: 3_600n,
  minCollateralLocal: 25_000_000n,
  minCollateralDataCenter: 5_000_000_000n,
});

export interface FeeSplit {
  /** Fee = base × feeBps / 1e4. */
  readonly fee: bigint;
  /** Delivery Assurance levy carved out of the fee = base × levyBps / 1e4. */
  readonly levy: bigint;
  /** Remainder of the fee to the treasury. */
  readonly treasury: bigint;
}

/** A fee on `base` and its levy/treasury split, as the contracts book it. */
export function splitFee(base: IntLike, feeBps: IntLike, levyBps: IntLike): FeeSplit {
  const fee = bps(base, feeBps);
  const levy = bps(base, levyBps);
  if (levy > fee) throw new RangeError('levy exceeds fee (levyBps must not exceed feeBps)');
  return { fee, levy, treasury: fee - levy };
}

export interface BuyQuote extends FeeSplit {
  readonly notional: bigint;
  /** notional + fee: what the taker pays (the `maxCost` bound of buy()). */
  readonly total: bigint;
}

/** ICapacityExchange.quoteBuy: primary 600 bps or resale 50 bps on top of notional. */
export function quoteBuy(
  price: IntLike,
  lots: IntLike,
  lotDTok_: IntLike,
  source: number,
  params: ExchangeParams = DEFAULT_EXCHANGE_PARAMS,
): BuyQuote {
  const n = notional(price, lots, lotDTok_);
  const feeBps = source === Source.Resale ? params.resaleFeeBps : params.primaryBuyerFeeBps;
  const split = splitFee(n, feeBps, params.levyBps);
  return { notional: n, ...split, total: n + split.fee };
}

/** Amount placeBid locks: notional + primary buyer fee (the higher fee). */
export function bidLockAmount(
  price: IntLike,
  lots: IntLike,
  lotDTok_: IntLike,
  params: ExchangeParams = DEFAULT_EXCHANGE_PARAMS,
): bigint {
  const n = notional(price, lots, lotDTok_);
  return n + bps(n, params.primaryBuyerFeeBps);
}

export interface ResaleFill {
  readonly notional: bigint;
  /** Fee charged to each side (50 bps by default), of which `levy` goes to the vault. */
  readonly feeEachSide: bigint;
  readonly levyEachSide: bigint;
  readonly treasuryEachSide: bigint;
  readonly buyerPays: bigint;
  readonly sellerReceives: bigint;
}

/** Cash legs of a resale trade: seller gets notional − fee, buyer pays notional + fee. */
export function resaleFill(notional_: IntLike, params: ExchangeParams = DEFAULT_EXCHANGE_PARAMS): ResaleFill {
  const n = toUint(notional_, 'notional');
  const split = splitFee(n, params.resaleFeeBps, params.levyBps);
  return {
    notional: n,
    feeEachSide: split.fee,
    levyEachSide: split.levy,
    treasuryEachSide: split.treasury,
    buyerPays: n + split.fee,
    sellerReceives: n - split.fee,
  };
}

/**
 * The default exposure one primary fill adds to its seller's collateral requirement
 * (CapacityExchange._newFill): ⌈lots × lotDTok × (max(0, R − price) + max(alpha × R, A_floor) + 1) / 1e6⌉,
 * where R is the reference price of the series' index key at the moment of the fill
 * (CapacityExchange.referencePrice: the index value, else the governance value). The + 1 per M dTok absorbs
 * the flooring of a multi-fill position VWAP at settlement. Each fill is rounded up on its own, so a
 * seller's open exposure (exposureOf) is the sum of its fills' exposures, which can exceed the exposure
 * of the same lots in one fill. 0 for 0 lots.
 *
 * Throws a RangeError for R = 0: the exchange refuses primary trades without a reference price
 * (NoReferencePrice). The primary price floor (70% of R, PriceBelowReference) is a separate check.
 */
export function fillExposure(
  lots: IntLike,
  lotDTok_: IntLike,
  price: IntLike,
  referencePrice: IntLike,
  params: Pick<ExchangeParams, 'adderAlphaBps' | 'adderFloor'> = DEFAULT_EXCHANGE_PARAMS,
): bigint {
  const dTok = toUint(lots, 'lots') * toUint(lotDTok_, 'lotDTok');
  const ref = toUint(referencePrice, 'referencePrice');
  if (ref === 0n) throw new RangeError('referencePrice must be positive: the exchange refuses primary trades without one (NoReferencePrice)');
  const { imbalancePrice } = imbalance(0n, price, ref, params.adderAlphaBps, params.adderFloor);
  // Math.ceilDiv(dTok × (IP + 1), 1e6)
  return (dTok * (imbalancePrice + 1n) + PRICE_SCALE - 1n) / PRICE_SCALE;
}

/**
 * ICapacityExchange.collateralOf `required` (CapacityExchange._requiredOf): 0 without open notional, else
 * max(minCollateral[kind], openNotional × collateralBps[kind] / 1e4 (floored), openExposure).
 *
 * - `openNotional`: the seller's unsettled positions and resting primary asks (collateralOf's third value).
 * - `openExposure`: the sum of the default exposures (fillExposure) of its unsettled primary fills
 *   (CapacityExchange.exposureOf). A sale the seller is about to make adds its notional at placeAsk and
 *   its exposure at the fill; pass both to test a fill before sending it.
 * - `kind`: ProviderKind of the seller in the registry (Local 0, DataCenter 1).
 */
export function collateralRequired(
  openNotional: IntLike,
  openExposure: IntLike,
  kind: number,
  params: ExchangeParams = DEFAULT_EXCHANGE_PARAMS,
): bigint {
  const open = toUint(openNotional, 'openNotional');
  const exposure = toUint(openExposure, 'openExposure');
  if (kind !== ProviderKind.Local && kind !== ProviderKind.DataCenter) {
    throw new RangeError(`kind must be ProviderKind.Local (0) or ProviderKind.DataCenter (1), got ${String(kind)}`);
  }
  if (open === 0n) return 0n; // open exposure only ever exists with open notional
  const dc = kind === ProviderKind.DataCenter;
  let required = bps(open, dc ? params.collateralBpsDataCenter : params.collateralBpsLocal);
  const min = dc ? params.minCollateralDataCenter : params.minCollateralLocal;
  if (required < min) required = min;
  if (required < exposure) required = exposure;
  return required;
}

export interface SettlementInput {
  /** Position notional escrowed for the seller. */
  readonly notional: IntLike;
  readonly lots: IntLike;
  readonly lotDTok: IntLike;
  /** Delivered share from the oracle report (10,000 when settled by grace expiry). */
  readonly deliveredBps: number;
  /** P_spot ($/M dTok) from the report; the position VWAP when settled by grace expiry. */
  readonly spotPrice: IntLike;
  /** Seller collateral currently deposited. */
  readonly collateralDeposited: IntLike;
  /** Most the AssuranceVault would pay for this claim: min(coverCap, idle assets). */
  readonly vaultCoverAvailable: IntLike;
  readonly params?: ExchangeParams;
}

export interface SettlementPreview {
  readonly delivered: bigint;
  readonly refund: bigint;
  readonly sellerFee: bigint;
  readonly levy: bigint;
  readonly treasuryFee: bigint;
  /** Paid to the seller: delivered − sellerFee. */
  readonly sellerPayout: bigint;
  readonly shortfallDTok: bigint;
  readonly contractPrice: bigint;
  readonly imbalance: bigint;
  readonly adder: bigint;
  readonly imbalancePrice: bigint;
  readonly collateralSlashed: bigint;
  readonly vaultCovered: bigint;
  readonly uncovered: bigint;
  /** Added to the series buyer pool: refund + slashed + covered. */
  readonly buyerPoolIncrease: bigint;
}

/** CapacityExchange.settleSeller arithmetic (SPEC §4.3), for previews and reconciliation. */
export function previewSettlement(input: SettlementInput): SettlementPreview {
  const params = input.params ?? DEFAULT_EXCHANGE_PARAMS;
  const d = input.deliveredBps;
  if (!isSmallInt(d) || d < 0 || d > 10_000) throw new RangeError(`deliveredBps must be in [0, 10000], got ${d}`);
  const n = toUint(input.notional, 'notional');
  const lots = toUint(input.lots, 'lots');
  const ld = toUint(input.lotDTok, 'lotDTok');
  const delivered = (n * BigInt(d)) / BPS;
  const refund = n - delivered;
  const sellerFee = bps(delivered, params.primarySellerFeeBps);
  const levy = bps(delivered, params.levyBps);
  const shortfallDTok = (lots * ld * (BPS - BigInt(d))) / BPS;
  const contractPrice = vwap(n, lots, ld);
  const imb = imbalance(shortfallDTok, contractPrice, input.spotPrice, params.adderAlphaBps, params.adderFloor);
  const deposited = toUint(input.collateralDeposited, 'collateralDeposited');
  const collateralSlashed = imb.pay < deposited ? imb.pay : deposited;
  const remaining = imb.pay - collateralSlashed;
  const available = toUint(input.vaultCoverAvailable, 'vaultCoverAvailable');
  const vaultCovered = remaining > 0n ? (remaining < available ? remaining : available) : 0n;
  return {
    delivered,
    refund,
    sellerFee,
    levy,
    treasuryFee: sellerFee - levy,
    sellerPayout: delivered - sellerFee,
    shortfallDTok,
    contractPrice,
    imbalance: imb.pay,
    adder: imb.adder,
    imbalancePrice: imb.imbalancePrice,
    collateralSlashed,
    vaultCovered,
    uncovered: remaining - vaultCovered,
    buyerPoolIncrease: refund + collateralSlashed + vaultCovered,
  };
}

/**
 * A position's deliveredBps for its DeliveryReport (SPEC §5.1): floor(1e4 × (1 − S / contracted)) with
 * S = max(S_traffic, S_avail) capped at the contracted dTok (lots × lotDTok); 10,000 when nothing was contracted.
 */
export function deliveredBpsFor(shortfallDTok: IntLike, contractedDTok: IntLike): number {
  const contracted = toUint(contractedDTok, 'contractedDTok');
  if (contracted === 0n) return 10_000;
  const s = toUint(shortfallDTok, 'shortfallDTok');
  const shortfall = s < contracted ? s : contracted;
  return Number(((contracted - shortfall) * BPS) / contracted);
}

/** CapacityExchange.redeem payout: buyerPool × lots / primaryLots (floor). */
export function redeemPayout(buyerPool: IntLike, lots: IntLike, primaryLots: IntLike): bigint {
  const p = toUint(primaryLots, 'primaryLots');
  if (p === 0n) throw new RangeError('primaryLots must be positive');
  return (toUint(buyerPool, 'buyerPool') * toUint(lots, 'lots')) / p;
}

// ── Delivery Assurance Fund (IAssuranceVault) ────────────────────────────────────────────────

export const DEFAULT_COVER_CAP_ABSOLUTE = 250_000_000_000n;
export const DEFAULT_COVER_CAP_BPS = 1_500;

/** IAssuranceVault.coverCap: min(capAbsolute, capBps × totalAssets / 1e4). */
export function coverCap(
  totalAssets: IntLike,
  capAbsolute: IntLike = DEFAULT_COVER_CAP_ABSOLUTE,
  capBps: IntLike = DEFAULT_COVER_CAP_BPS,
): bigint {
  const pct = bps(totalAssets, capBps);
  const abs = toUint(capAbsolute, 'capAbsolute');
  return pct < abs ? pct : abs;
}

// ── Commitment Desk (ICommitmentDesk) ────────────────────────────────────────────────────────

/**
 * Doc 20 §3 lifecycle. Main path Intake → … → Printed; exits Rejected, Withdrawn, Expired, Refused,
 * FailedExecution → Refunded.
 */
export const SliceState = {
  None: 0,
  Intake: 1,
  Attested: 2,
  KybCleared: 3,
  ConsentPrecheck: 4,
  Listed: 5,
  Matched: 6,
  ConsentRequested: 7,
  Consented: 8,
  Executed: 9,
  Settled: 10,
  Printed: 11,
  Rejected: 12,
  Withdrawn: 13,
  Expired: 14,
  Refused: 15,
  FailedExecution: 16,
  Refunded: 17,
} as const;
export type SliceState = (typeof SliceState)[keyof typeof SliceState];

export const SLICE_STATE_LABELS: Readonly<Record<SliceState, string>> = {
  0: 'None',
  1: 'Intake',
  2: 'Attested',
  3: 'KYB cleared',
  4: 'Consent precheck',
  5: 'Listed',
  6: 'Matched',
  7: 'Consent requested',
  8: 'Consented',
  9: 'Executed',
  10: 'Settled',
  11: 'Printed',
  12: 'Rejected',
  13: 'Withdrawn',
  14: 'Expired',
  15: 'Refused',
  16: 'Failed execution',
  17: 'Refunded',
};

/** Main path, in order. */
export const SLICE_MAIN_PATH: readonly SliceState[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

/** Exit states and the states each can be reached from (ICommitmentDesk NatSpec). */
export const SLICE_EXITS: Readonly<Partial<Record<SliceState, readonly SliceState[]>>> = {
  12: [1, 2, 3, 4],
  13: [5, 6],
  14: [5, 6, 7, 8],
  15: [7],
  16: [8],
  17: [16],
};

/** States no transition leaves. */
export const SLICE_TERMINAL_STATES: readonly SliceState[] = [11, 12, 13, 14, 15, 17];

export const isTerminalSliceState = (state: number): boolean =>
  (SLICE_TERMINAL_STATES as readonly number[]).includes(state);

/** Fees are success-only: Desk 10% seller · RFQ 8% seller · Posted 8% seller + 2% buyer. */
export const SaleMode = { Desk: 0, RFQ: 1, Posted: 2 } as const;
export type SaleMode = (typeof SaleMode)[keyof typeof SaleMode];
export const SALE_MODE_LABELS: Readonly<Record<SaleMode, string>> = { 0: 'Desk', 1: 'RFQ', 2: 'Posted' };

export interface DeskFees {
  readonly sellerFeeBps: number;
  readonly buyerFeeBps: number;
}
export const DESK_FEES: Readonly<Record<SaleMode, DeskFees>> = {
  0: { sellerFeeBps: 1_000, buyerFeeBps: 0 },
  1: { sellerFeeBps: 800, buyerFeeBps: 0 },
  2: { sellerFeeBps: 800, buyerFeeBps: 200 },
};

/** ICommitmentDesk.feesFor. */
export function deskFees(mode: number): DeskFees {
  const fees = DESK_FEES[mode as SaleMode];
  if (!fees) throw new RangeError(`invalid sale mode ${mode}`);
  return fees;
}

/** Desk rulebook defaults (SPEC §3): $250 listing bond, 14-day execution window. */
export const DESK_DEFAULTS = Object.freeze({ listingBond: 250_000_000n, executionWindow: 1_209_600n });

/** A price-per-face below 40% of the official slice index value is refused (stolen-inventory floor). */
export const STOLEN_INVENTORY_FLOOR_BPS = 4_000;

export interface SliceValues {
  readonly faceValue: IntLike;
  readonly providerBilling: IntLike;
  readonly bestAlternative: IntLike;
}

export interface Corridor {
  readonly floor: bigint;
  readonly ceiling: bigint;
  readonly empty: boolean;
}

const UINT128_MAX = (1n << 128n) - 1n;

/**
 * ICommitmentDesk.corridor closed form: ceiling = (faceValue − providerBilling) × 1e4 / (1e4 + buyerFeeBps);
 * floor = bestAlternative × 1e4 / (1e4 − sellerFeeBps), capped at the uint128 maximum as the desk stores
 * it; empty if floor > ceiling. A provider billing at or above face value leaves no room: ceiling 0.
 */
export function deskCorridor(slice: SliceValues, mode: number): Corridor {
  const { sellerFeeBps, buyerFeeBps } = deskFees(mode);
  const face = toUint(slice.faceValue, 'faceValue');
  const billing = toUint(slice.providerBilling, 'providerBilling');
  const room = face > billing ? face - billing : 0n;
  const ceiling = (room * BPS) / (BPS + BigInt(buyerFeeBps));
  const f = (toUint(slice.bestAlternative, 'bestAlternative') * BPS) / (BPS - BigInt(sellerFeeBps));
  const floor = f > UINT128_MAX ? UINT128_MAX : f;
  return { floor, ceiling, empty: floor > ceiling };
}

/** Slice print price: ask × 1e6 / faceValue (settlement units per 1.000000 of face). */
export function slicePricePerFace(askPrice: IntLike, faceValue: IntLike): bigint {
  const face = toUint(faceValue, 'faceValue');
  if (face === 0n) throw new RangeError('faceValue must be positive');
  return (toUint(askPrice, 'askPrice') * PRICE_SCALE) / face;
}

/** True when an official slice index value V > 0 exists and pricePerFace < 40% × V. */
export function isBelowStolenInventoryFloor(pricePerFace: IntLike, referenceValue: IntLike): boolean {
  const v = toUint(referenceValue, 'referenceValue');
  if (v === 0n) return false;
  return toUint(pricePerFace, 'pricePerFace') * BPS < v * BigInt(STOLEN_INVENTORY_FLOOR_BPS);
}

export interface DeskSettlement {
  readonly askPrice: bigint;
  readonly sellerFee: bigint;
  readonly buyerFee: bigint;
  /** Held by the contract from match: askPrice + buyerFee. */
  readonly escrowed: bigint;
  /** Paid to the seller at settlement: askPrice − sellerFee (the listing bond is returned on top). */
  readonly sellerProceeds: bigint;
}

/** Cash legs of a desk sale at `askPrice` in `mode`. */
export function deskSettlement(askPrice: IntLike, mode: number): DeskSettlement {
  const { sellerFeeBps, buyerFeeBps } = deskFees(mode);
  const ask = toUint(askPrice, 'askPrice');
  const sellerFee = bps(ask, sellerFeeBps);
  const buyerFee = bps(ask, buyerFeeBps);
  return { askPrice: ask, sellerFee, buyerFee, escrowed: ask + buyerFee, sellerProceeds: ask - sellerFee };
}

// ── Compute Price Index (IComputePriceIndex) ─────────────────────────────────────────────────

/** IndexFlags bitmask (IOSCO Principle 7 data-sufficiency disclosure). */
export const IndexFlag = {
  SUFFICIENT: 1 << 0,
  LOW_N: 1 << 1,
  LOW_PAIRS: 1 << 2,
  PAIR_CONCENTRATION: 1 << 3,
  CONTRIBUTOR_CONCENTRATION: 1 << 4,
  BUYER_CONCENTRATION: 1 << 5,
  OUTLIER_HOLD: 1 << 6,
  CARRIED: 1 << 7,
  NO_TRADES: 1 << 8,
  RELEASED: 1 << 9,
} as const;
export type IndexFlagName = keyof typeof IndexFlag;

export interface IndexFlagInfo {
  readonly name: IndexFlagName;
  readonly bit: number;
  readonly label: string;
  readonly description: string;
}

export const INDEX_FLAG_INFO: readonly IndexFlagInfo[] = [
  { name: 'SUFFICIENT', bit: IndexFlag.SUFFICIENT, label: 'Sufficient', description: 'Every sufficiency test passed; value = period VWAP' },
  { name: 'LOW_N', bit: IndexFlag.LOW_N, label: 'Low n', description: 'Fewer than 5 arm’s-length transactions' },
  { name: 'LOW_PAIRS', bit: IndexFlag.LOW_PAIRS, label: 'Few pairs', description: 'Fewer than 3 distinct unrelated buyer–seller pairs' },
  { name: 'PAIR_CONCENTRATION', bit: IndexFlag.PAIR_CONCENTRATION, label: 'Pair concentration', description: 'One buyer–seller pair above 40% of volume' },
  { name: 'CONTRIBUTOR_CONCENTRATION', bit: IndexFlag.CONTRIBUTOR_CONCENTRATION, label: 'Contributor concentration', description: 'One seller entity above 30% of volume' },
  { name: 'BUYER_CONCENTRATION', bit: IndexFlag.BUYER_CONCENTRATION, label: 'Buyer concentration', description: 'One buyer entity above 20% of volume' },
  { name: 'OUTLIER_HOLD', bit: IndexFlag.OUTLIER_HOLD, label: 'Outlier hold', description: 'VWAP more than 30% from the last official value; held for administrator review' },
  { name: 'CARRIED', bit: IndexFlag.CARRIED, label: 'Carried', description: 'Value carried forward from the last official point' },
  { name: 'NO_TRADES', bit: IndexFlag.NO_TRADES, label: 'No trades', description: 'No arm’s-length prints in the period' },
  { name: 'RELEASED', bit: IndexFlag.RELEASED, label: 'Released', description: 'An outlier hold released by the administrator' },
];

/** The flags set in a bitmask, in bit order. Unknown bits are ignored. */
export function decodeIndexFlags(flags: number): readonly IndexFlagInfo[] {
  return INDEX_FLAG_INFO.filter((f) => (flags & f.bit) !== 0);
}

export const hasIndexFlag = (flags: number, flag: number): boolean => (flags & flag) === flag;

/** Sufficiency thresholds (SPEC §4.4); shares in basis points of period volume. */
export const INDEX_THRESHOLDS = Object.freeze({
  minTransactions: 5,
  minPairs: 3,
  maxPairShareBps: 4_000,
  maxSellerShareBps: 3_000,
  maxBuyerShareBps: 2_000,
  outlierBandBps: 3_000,
});

/** Index period number of a timestamp: floor(timestamp / periodLength). */
export function indexPeriod(timestamp: IntLike, periodLength: IntLike): bigint {
  const len = toUint(periodLength, 'periodLength');
  if (len === 0n) throw new RangeError('periodLength must be positive');
  return toUint(timestamp, 'timestamp') / len;
}

/** [start, end) of an index period in unix seconds. */
export function periodBounds(period: IntLike, periodLength: IntLike): WindowBounds {
  const len = toUint(periodLength, 'periodLength');
  if (len === 0n) throw new RangeError('periodLength must be positive');
  const start = toUint(period, 'period') * len;
  return { start, end: start + len };
}

/** dTok per minute that `lots` units of a series entitle the holder to draw: lots × 10,000 (gateway bucket rate). */
export function dTokPerMinute(lots: IntLike): bigint {
  return toUint(lots, 'lots') * BigInt(LOT_DTPM);
}
