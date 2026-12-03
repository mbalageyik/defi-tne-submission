/**
 * Market activity by the demo accounts (SPEC §9): what the market-activity simulator
 * (`pnpm --filter @tne/keeper sim`) and the Fuji keeper's activity step trade in each index period so
 * every DGT key publishes a SUFFICIENT point on a plausible price path. Every trade is simulated
 * activity between fictional demo accounts and is disclosed as such. Pure functions only (no I/O), so
 * each rule is tested on plain data; lib/activityRunner.ts reads the chain and sends the transactions.
 *
 *  - sufficiency: the ComputePriceIndex tests on a period's prints, in the contract's integer arithmetic;
 *  - price walk: a bounded, seeded random walk per key, anchored on the index's own last value, so a
 *    restart reproduces the same level and no step can trip the 30% outlier hold or the 50% drift hold,
 *    and never below the exchange's primary price floor (70% of the key's reference price);
 *  - trade plan: which demo buyer takes how many lots from which eligible demo seller, given every print
 *    already recorded in the period (anyone's), so the period ends SUFFICIENT without over-trading;
 *  - top-ups: settlement token, seller collateral (open notional and the default exposure of fills) and gas
 *    each account needs before it trades.
 */
import { keccak256, stringToBytes, type Hex } from 'viem';
import { BUYERS, DGT_MARKETS, eligibleSellers, type MarketKey } from './seedPlan.js';
import { IndexFlag, ProviderKind, imbalance, type ExchangeParams } from './sdk.js';

const BPS = 10_000n;

// ── Sufficiency (ComputePriceIndex, SPEC §4.4) ─────────────────────────────────────────────

/** The index's sufficiency thresholds (ComputePriceIndex constants). */
export const SUFFICIENCY = {
  minTransactions: 5,
  minPairs: 3,
  maxPairBps: 4_000n,
  maxSellerBps: 3_000n,
  maxBuyerBps: 2_000n,
  /** A sufficient VWAP further than this from the official value (bps of it) is held. */
  outlierBandBps: 3_000n,
  /** A sufficient VWAP further than this from the drift reference (bps of it) is held. */
  driftBandBps: 5_000n,
  /** The drift reference is the point this many periods back, or the drift anchor if that is later. */
  driftLookbackPeriods: 24n,
} as const;

/** One arm's-length print as the index aggregates it: entities (registry.entityOf) and dTok volume. */
export interface PrintVolume {
  readonly buyerEntity: Hex;
  readonly sellerEntity: Hex;
  readonly volume: bigint;
}

export interface Sufficiency {
  readonly n: number;
  readonly pairs: number;
  readonly volume: bigint;
  readonly maxPair: bigint;
  readonly maxSeller: bigint;
  readonly maxBuyer: bigint;
  /** IndexFlag bits of every failing test (NO_TRADES alone for an empty period); 0 when sufficient. */
  readonly flags: number;
  readonly sufficient: boolean;
}

const lower = (h: string): string => h.toLowerCase();

/** A period's aggregates, updated one print at a time like ComputePriceIndex._aggregate. */
export class PeriodTally {
  n = 0;
  volume = 0n;
  private readonly pair = new Map<string, bigint>();
  private readonly seller = new Map<string, bigint>();
  private readonly buyer = new Map<string, bigint>();

  constructor(prints: readonly PrintVolume[] = []) {
    for (const p of prints) this.add(p);
  }

  /** Adds an arm's-length print; a related one (same entity on both sides) is ignored, as on chain. */
  add(p: PrintVolume): void {
    if (p.volume <= 0n || lower(p.buyerEntity) === lower(p.sellerEntity)) return;
    this.n += 1;
    this.volume += p.volume;
    const key = `${lower(p.buyerEntity)}|${lower(p.sellerEntity)}`;
    this.pair.set(key, (this.pair.get(key) ?? 0n) + p.volume);
    this.seller.set(lower(p.sellerEntity), this.sellerVolume(p.sellerEntity) + p.volume);
    this.buyer.set(lower(p.buyerEntity), this.buyerVolume(p.buyerEntity) + p.volume);
  }

  buyerVolume(entity: Hex): bigint {
    return this.buyer.get(lower(entity)) ?? 0n;
  }

  sellerVolume(entity: Hex): bigint {
    return this.seller.get(lower(entity)) ?? 0n;
  }

  pairVolume(buyerEntity: Hex, sellerEntity: Hex): bigint {
    return this.pair.get(`${lower(buyerEntity)}|${lower(sellerEntity)}`) ?? 0n;
  }

  copy(): PeriodTally {
    const c = new PeriodTally();
    c.n = this.n;
    c.volume = this.volume;
    for (const [k, v] of this.pair) c.pair.set(k, v);
    for (const [k, v] of this.seller) c.seller.set(k, v);
    for (const [k, v] of this.buyer) c.buyer.set(k, v);
    return c;
  }

  assess(): Sufficiency {
    const max = (m: Map<string, bigint>): bigint => [...m.values()].reduce((a, b) => (b > a ? b : a), 0n);
    const maxPair = max(this.pair);
    const maxSeller = max(this.seller);
    const maxBuyer = max(this.buyer);
    let flags = 0;
    if (this.n === 0) flags = IndexFlag.NO_TRADES;
    else {
      if (this.n < SUFFICIENCY.minTransactions) flags |= IndexFlag.LOW_N;
      if (this.pair.size < SUFFICIENCY.minPairs) flags |= IndexFlag.LOW_PAIRS;
      if (maxPair * BPS > this.volume * SUFFICIENCY.maxPairBps) flags |= IndexFlag.PAIR_CONCENTRATION;
      if (maxSeller * BPS > this.volume * SUFFICIENCY.maxSellerBps) flags |= IndexFlag.CONTRIBUTOR_CONCENTRATION;
      if (maxBuyer * BPS > this.volume * SUFFICIENCY.maxBuyerBps) flags |= IndexFlag.BUYER_CONCENTRATION;
    }
    return { n: this.n, pairs: this.pair.size, volume: this.volume, maxPair, maxSeller, maxBuyer, flags, sufficient: flags === 0 };
  }
}

/** The sufficiency tests of ComputePriceIndex on a period's prints (related prints ignored). */
export const assessPrints = (prints: readonly PrintVolume[]): Sufficiency => new PeriodTally(prints).assess();

/** Whether a sufficient VWAP would be held against the official value (|VWAP − official| > 30%). */
export function isOutlier(vwap: bigint, official: bigint): boolean {
  if (official === 0n) return false;
  const diff = vwap > official ? vwap - official : official - vwap;
  return diff * BPS > official * SUFFICIENCY.outlierBandBps;
}

/**
 * Whether a sufficient VWAP inside the outlier band would still be held for drift: more than 50% from the
 * drift reference, the value of the point 24 periods back or of the drift anchor if that is later
 * (ComputePriceIndex._drifted; 0 means no reference).
 */
export function isDrifted(vwap: bigint, driftReference: bigint): boolean {
  if (driftReference === 0n) return false;
  const diff = vwap > driftReference ? vwap - driftReference : driftReference - vwap;
  return diff * BPS > driftReference * SUFFICIENCY.driftBandBps;
}

/** The period whose point the drift hold tests `period` against: max(period − 24, drift anchor). */
export function driftReferencePeriod(period: bigint, driftAnchorPeriod: bigint): bigint {
  const back = period > SUFFICIENCY.driftLookbackPeriods ? period - SUFFICIENCY.driftLookbackPeriods : 0n;
  return back > driftAnchorPeriod ? back : driftAnchorPeriod;
}

/** CapacityExchange.PRIMARY_PRICE_FLOOR_BPS: a primary price below 70% of the key's reference price is refused. */
export const PRIMARY_PRICE_FLOOR_BPS = 7_000n;

/** The lowest primary price on the tick that clears the floor against reference price R (one tick without R). */
export function primaryPriceFloor(reference: bigint, tick: bigint): bigint {
  if (tick <= 0n) throw new RangeError('tick must be positive');
  const min = (reference * PRIMARY_PRICE_FLOOR_BPS + BPS - 1n) / BPS;
  const onTick = ((min + tick - 1n) / tick) * tick;
  return onTick < tick ? tick : onTick;
}

// ── Seeded randomness ──────────────────────────────────────────────────────────────────────

/** A uniform integer in [−10,000, 10,000] from the seed and `parts` (keccak256, so stable everywhere). */
export function seededBps(seed: string, ...parts: readonly (string | number | bigint)[]): bigint {
  const h = BigInt(keccak256(stringToBytes([seed, ...parts.map(String)].join('|'))));
  return (h % 20_001n) - 10_000n;
}

/** A uniform integer in [0, n) from the seed and `parts`. */
export function seededIndex(n: number, seed: string, ...parts: readonly (string | number | bigint)[]): number {
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError('n must be a positive integer');
  return Number(BigInt(keccak256(stringToBytes([seed, 'index', ...parts.map(String)].join('|')))) % BigInt(n));
}

/** `items` in a seeded order (Fisher–Yates driven by seededIndex). */
export function seededOrder<T>(items: readonly T[], seed: string, ...parts: readonly (string | number | bigint)[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = seededIndex(i + 1, seed, 'order', ...parts, i);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

// ── Price walk ─────────────────────────────────────────────────────────────────────────────

export interface WalkParams {
  /** Largest random step per period, bps of the reference. */
  readonly stepBps: bigint;
  /** Share of the gap to the base level closed each period (mean reversion), bps. */
  readonly revertBps: bigint;
  /** The level stays within base ± this, bps of base. */
  readonly bandBps: bigint;
  /** The level stays within reference ± this, bps of the reference: well inside the 30% outlier band. */
  readonly maxMoveBps: bigint;
  /** The level stays within the drift reference ± this, bps of it: well inside the 50% drift band. */
  readonly maxDriftBps: bigint;
}

export const DEFAULT_WALK: WalkParams = { stepBps: 200n, revertBps: 1_500n, bandBps: 2_500n, maxMoveBps: 2_000n, maxDriftBps: 4_000n };

/** `value` rounded to the nearest multiple of `tick` (half up), never below one tick. */
export function roundToTickNearest(value: bigint, tick: bigint): bigint {
  if (tick <= 0n) throw new RangeError('tick must be positive');
  const rounded = ((value + tick / 2n) / tick) * tick;
  return rounded < tick ? tick : rounded;
}

export interface LevelInput {
  readonly seed: string;
  readonly label: string;
  /** Anchor of the walk ($/M dTok), e.g. $2.45 for G2.EUW.D2. */
  readonly base: bigint;
  readonly tick: bigint;
  readonly period: bigint;
  /**
   * The value the period will be outlier-tested against: the previous period's VWAP when that period is
   * SUFFICIENT, else the key's official value; 0 or undefined before the key has one (then the base).
   */
  readonly reference?: bigint | undefined;
  /** The value the period's drift is tested against (see isDrifted); 0 or undefined when there is none. */
  readonly driftReference?: bigint | undefined;
  readonly walk?: WalkParams;
}

/**
 * The price level of `period`: reference + mean reversion toward the base + a seeded step, kept within
 * the base band and within maxMoveBps of the reference (when the two ranges do not meet, as close to the
 * base as maxMoveBps allows) and, where that range meets it, within maxDriftBps of the drift reference,
 * rounded to the tick. Deterministic in its inputs.
 */
export function periodLevel(input: LevelInput): bigint {
  const w = input.walk ?? DEFAULT_WALK;
  const base = input.base;
  if (base <= 0n) throw new RangeError('base must be positive');
  const r = input.reference !== undefined && input.reference > 0n ? input.reference : base;
  const u = seededBps(input.seed, 'walk', input.label, input.period);
  const target = r + ((base - r) * w.revertBps) / BPS + (r * w.stepBps * u) / (BPS * BPS);
  const baseLo = (base * (BPS - w.bandBps)) / BPS;
  const baseHi = (base * (BPS + w.bandBps)) / BPS;
  const refLo = (r * (BPS - w.maxMoveBps)) / BPS;
  const refHi = (r * (BPS + w.maxMoveBps)) / BPS;
  let lo = baseLo > refLo ? baseLo : refLo;
  let hi = baseHi < refHi ? baseHi : refHi;
  const d = input.driftReference;
  if (d !== undefined && d > 0n && lo <= hi) {
    const dLo = (d * (BPS - w.maxDriftBps)) / BPS;
    const dHi = (d * (BPS + w.maxDriftBps)) / BPS;
    const lo2 = lo > dLo ? lo : dLo;
    const hi2 = hi < dHi ? hi : dHi;
    if (lo2 <= hi2) [lo, hi] = [lo2, hi2];
  }
  let level: bigint;
  if (lo > hi) level = r > base ? refLo : refHi;
  else level = target < lo ? lo : target > hi ? hi : target;
  return roundToTickNearest(level, input.tick);
}

/** A seller's ask price in `period`: the level ± up to two ticks (seeded per seller), never below one tick. */
export function sellerPrice(seed: string, label: string, period: bigint, seller: number, level: bigint, tick: bigint): bigint {
  const offset = BigInt(seededIndex(5, seed, 'offset', label, period, seller) - 2);
  const p = level + offset * tick;
  return p < tick ? tick : p;
}

// ── Trade plan ─────────────────────────────────────────────────────────────────────────────

/** A demo account in a plan: its SPEC §9 index and its registry entity. */
export interface Trader {
  readonly index: number;
  readonly entity: Hex;
}

export interface PlanInput {
  /** Arm's-length prints already recorded in the period, by anyone. */
  readonly existing: readonly PrintVolume[];
  /** Demo buyers, in order of preference (ties go to the earlier one). */
  readonly buyers: readonly Trader[];
  /** Eligible demo sellers of the key, in order of preference. */
  readonly sellers: readonly Trader[];
  /** dTok per lot of the series traded. */
  readonly lotDTok: bigint;
  /** Lots per trade (≥ 1). */
  readonly lots: bigint;
  /** The period should end with at least this many prints (sufficiency needs 5). */
  readonly minTrades: number;
  /** At most this many new trades. */
  readonly maxTrades: number;
  /** Largest lots per trade when prints of others need more volume to dilute (default 32 × lots). */
  readonly maxLots?: bigint;
  /** Lots of the period's `ordinal`-th print (counting the existing ones) for a base of `base` (default: base). */
  readonly lotsFor?: (ordinal: number, base: bigint) => bigint;
}

export interface PlannedTrade {
  readonly buyer: number;
  readonly seller: number;
  readonly lots: bigint;
}

export interface TradePlan {
  readonly trades: readonly PlannedTrade[];
  /** The period as recorded so far. */
  readonly before: Sufficiency;
  /** The period once every planned trade is recorded. */
  readonly after: Sufficiency;
  /** `after` is SUFFICIENT with at least minTrades prints. */
  readonly reached: boolean;
  /** Base lots per trade the plan settled on (larger than the input when others' prints needed dilution). */
  readonly lotsPerTrade: bigint;
}

const done = (s: Sufficiency, minTrades: number): boolean => s.sufficient && s.n >= minTrades;

function greedy(input: PlanInput, start: PeriodTally, base: bigint): { trades: PlannedTrade[]; tally: PeriodTally } {
  const tally = start.copy();
  const trades: PlannedTrade[] = [];
  const lotsFor = input.lotsFor ?? ((_: number, b: bigint) => b);
  while (trades.length < input.maxTrades && !done(tally.assess(), input.minTrades)) {
    // the buyer with the least volume this period, then the unrelated seller with the least volume
    // (fewest lots with this buyer on a tie): every share falls toward 1 / participants
    let buyer: Trader | undefined;
    for (const b of input.buyers) if (!buyer || tally.buyerVolume(b.entity) < tally.buyerVolume(buyer.entity)) buyer = b;
    if (!buyer) break;
    let seller: Trader | undefined;
    for (const s of input.sellers) {
      if (lower(s.entity) === lower(buyer.entity)) continue;
      if (!seller) {
        seller = s;
        continue;
      }
      const [vs, vb] = [tally.sellerVolume(s.entity), tally.sellerVolume(seller.entity)];
      if (vs < vb || (vs === vb && tally.pairVolume(buyer.entity, s.entity) < tally.pairVolume(buyer.entity, seller.entity))) seller = s;
    }
    if (!seller) break;
    let lots = lotsFor(tally.n, base);
    if (lots < 1n) lots = 1n;
    tally.add({ buyerEntity: buyer.entity, sellerEntity: seller.entity, volume: lots * input.lotDTok });
    trades.push({ buyer: buyer.index, seller: seller.index, lots });
  }
  return { trades, tally };
}

/**
 * The trades that make the period SUFFICIENT with at least minTrades prints, given what it already
 * holds: greedy on the least-loaded buyer and seller, with the lot size doubled (up to maxLots) while
 * others' prints are too large to dilute within maxTrades. Nothing when the period is already there, so
 * a plan made again from the chain after some of its trades landed holds only the rest.
 */
export function planTrades(input: PlanInput): TradePlan {
  if (input.lots < 1n) throw new RangeError('lots must be at least 1');
  if (input.lotDTok <= 0n) throw new RangeError('lotDTok must be positive');
  const start = new PeriodTally(input.existing);
  const before = start.assess();
  if (done(before, input.minTrades)) return { trades: [], before, after: before, reached: true, lotsPerTrade: input.lots };
  const maxLots = input.maxLots !== undefined && input.maxLots > input.lots ? input.maxLots : input.lots * (input.maxLots === undefined ? 32n : 1n);
  let best: { trades: PlannedTrade[]; tally: PeriodTally; base: bigint } | undefined;
  for (let base = input.lots; base <= maxLots; base *= 2n) {
    const g = greedy(input, start, base);
    best = { ...g, base };
    if (done(g.tally.assess(), input.minTrades)) break;
  }
  const after = best!.tally.assess();
  return { trades: best!.trades, before, after, reached: done(after, input.minTrades), lotsPerTrade: best!.base };
}

// ── Markets ────────────────────────────────────────────────────────────────────────────────

/** A DGT key the activity trades: its terms, the walk's base level and its eligible demo sellers. */
export interface ActivityMarket extends MarketKey {
  readonly base: bigint;
  readonly sellers: readonly number[];
}

/** Base levels of the walk ($/M dTok), the levels of the seed's history and open market (SPEC §9). */
export const BASE_LEVELS: Readonly<Record<string, bigint>> = {
  'DGT.G1.USE.D2': 4_800_000n,
  'DGT.G2.EUW.D2': 2_450_000n,
  'DGT.G3.EUW.D1': 1_150_000n,
  'DGT.G4.EUW.D0': 620_000n,
};

/** The four DGT keys with their eligible demo sellers (G1.USE.D2 5, G2.EUW.D2 4, G3.EUW.D1 5, G4.EUW.D0 6). */
export const ACTIVITY_MARKETS: readonly ActivityMarket[] = DGT_MARKETS.map((m) => ({ ...m, base: BASE_LEVELS[m.label]!, sellers: eligibleSellers(m) }));

/** The demo buyers the activity trades as. */
export const ACTIVITY_BUYERS: readonly number[] = BUYERS;

/** The markets named by `labels` (e.g. SIM_KEYS); all four when empty. Throws on an unknown label. */
export function selectMarkets(labels: readonly string[]): ActivityMarket[] {
  if (labels.length === 0) return [...ACTIVITY_MARKETS];
  return labels.map((l) => {
    const m = ACTIVITY_MARKETS.find((x) => x.label === l.trim());
    if (!m) throw new RangeError(`${JSON.stringify(l)} is not one of ${ACTIVITY_MARKETS.map((x) => x.label).join(', ')}`);
    return m;
  });
}

// ── Top-ups ────────────────────────────────────────────────────────────────────────────────

/** Largest MockUSDC.faucet draw (FAUCET_LIMIT). */
export const FAUCET_LIMIT = 10_000_000_000n;

/**
 * Faucet draws that lift `balance` to at least `need` + `floor` when it is below that: whole
 * FAUCET_LIMIT draws (fewer top-ups later), at most `maxDraws`. Empty when the balance suffices.
 */
export function faucetDraws(balance: bigint, need: bigint, floor: bigint, maxDraws = 5): bigint[] {
  const target = need + floor;
  if (balance >= target) return [];
  const count = Number((target - balance + FAUCET_LIMIT - 1n) / FAUCET_LIMIT);
  return Array.from({ length: Math.min(count, maxDraws) }, () => FAUCET_LIMIT);
}

/**
 * Default exposure a primary fill of `lots` at `price` adds to the seller's collateral requirement
 * (CapacityExchange._newFill): ⌈lots × lotDTok × (max(0, R − price) + max(α · R, A_floor) + 1) / 1e6⌉ at
 * the key's reference price R (`referencePrice(key)`: the index value, else the governance value).
 */
export function fillExposure(lots: bigint, lotDTok: bigint, price: bigint, reference: bigint, params: Pick<ExchangeParams, 'adderAlphaBps' | 'adderFloor'>): bigint {
  if (lots === 0n) return 0n;
  const { imbalancePrice } = imbalance(0n, price, reference, params.adderAlphaBps, params.adderFloor);
  return (lots * lotDTok * (imbalancePrice + 1n) + 999_999n) / 1_000_000n;
}

/**
 * CapacityExchange collateral requirement: 0 without open notional, else max(minimum, open notional ×
 * rate, open exposure), the minimum and the rate of the provider's kind.
 */
export function requiredCollateral(openNotional: bigint, kind: number, params: ExchangeParams, openExposure = 0n): bigint {
  if (openNotional === 0n) return 0n;
  const dc = kind === ProviderKind.DataCenter;
  const byRate = (openNotional * BigInt(dc ? params.collateralBpsDataCenter : params.collateralBpsLocal)) / BPS;
  const min = dc ? params.minCollateralDataCenter : params.minCollateralLocal;
  const required = byRate > min ? byRate : min;
  return openExposure > required ? openExposure : required;
}

/**
 * Collateral a seller deposits before asks adding `addNotional` whose fills add `addExposure` (on top of
 * the `openExposure` of its unsettled fills): none while what it holds covers the requirement once they
 * are all filled, else enough for it plus 20% headroom (so it does not top up every period).
 */
export function collateralDeposit(
  deposited: bigint,
  openNotional: bigint,
  addNotional: bigint,
  kind: number,
  params: ExchangeParams,
  openExposure = 0n,
  addExposure = 0n,
): bigint {
  const required = requiredCollateral(openNotional + addNotional, kind, params, openExposure + addExposure);
  if (deposited >= required) return 0n;
  return (required * 12n) / 10n - deposited;
}

/** Native gas sent to an account below `floor`: up to `target`. 0 when it holds enough. */
export function gasTopUp(balance: bigint, floor: bigint, target: bigint): bigint {
  return balance >= floor || target <= balance ? 0n : target - balance;
}
