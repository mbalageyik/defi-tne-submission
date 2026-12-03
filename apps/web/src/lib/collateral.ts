/**
 * CapacityExchange's collateral and primary-price rules since the security review (C1, C2, C4, C5), as pure
 * functions the ticket, the order book and the Provide page share. CapacityExchange stays the judge;
 * these mirror it so the app can say before a wallet opens what the contract would refuse.
 *
 * - Every primary trade needs a reference price R for the series' index key: the key's official index
 *   value, else a value governance set; without one, primary asks and fills revert NoReferencePrice.
 * - A primary price below 70% of R reverts PriceBelowReference, at placeAsk and again at every fill
 *   (against R at that moment), so a resting ask can fall below the floor when R rises.
 * - Each primary fill adds its default exposure at R, ceil(lots × lotDTok × (max(0, R - P) +
 *   max(alpha × R, A_floor) + 1) / 1e6), to the seller's open exposure, until the position settles; the
 *   requirement is max(minimum, rate × open notional, open exposure), tested at every fill, a buy of a
 *   resting ask included: a maker whose collateral does not cover a fill's exposure cannot be filled.
 */
import { collateralRequired, imbalance, PRICE_SCALE, type ExchangeParams } from '@tne/sdk';

/** CapacityExchange.PRIMARY_PRICE_FLOOR_BPS: the share of R below which primary prices are refused. */
export const PRIMARY_PRICE_FLOOR_BPS = 7_000n;

/** Where a key's reference price comes from. */
export type ReferenceSource = 'index' | 'governance';

/**
 * The reference price of a series' index key as the market applies it: `price` 0 means none (no index
 * value and no governance value), so primary trading on the key is refused.
 */
export interface ReferencePrice {
  /** $/M dTok; 0 when the key has none. */
  readonly price: bigint;
  readonly source: ReferenceSource | null;
  /** Bps of the reference below which primary prices are refused (7,000). */
  readonly floorBps: bigint;
}

/** The reference of a key from CapacityExchange.referencePrice and the index's own latest value. */
export function toReference(referencePrice: bigint, indexValue: bigint, floorBps: bigint = PRIMARY_PRICE_FLOOR_BPS): ReferencePrice {
  return { price: referencePrice, source: referencePrice === 0n ? null : indexValue !== 0n && indexValue === referencePrice ? 'index' : 'governance', floorBps };
}

const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

/** The lowest valid primary price: floorBps of R rounded up, then up to the series tick; null without a reference. */
export function primaryPriceFloor(reference: Pick<ReferencePrice, 'price' | 'floorBps'>, tick: bigint): bigint | null {
  if (reference.price === 0n) return null;
  const min = ceilDiv(reference.price * reference.floorBps, 10_000n);
  return tick > 0n ? ceilDiv(min, tick) * tick : min;
}

/** True when `price` clears the floor (price × 1e4 ≥ R × floorBps, as the contract tests it). */
export const clearsPriceFloor = (price: bigint, reference: Pick<ReferencePrice, 'price' | 'floorBps'>): boolean =>
  reference.price !== 0n && price * 10_000n >= reference.price * reference.floorBps;

/** "70%": the floor as a share. */
export const floorShareText = (reference: Pick<ReferencePrice, 'floorBps'>): string => `${Number(reference.floorBps) / 100}%`;

/** Imbalance price per M dTok of a total default at R of a fill at `price`, plus the 1 the contract adds for rounding. */
const exposurePerMillion = (price: bigint, reference: bigint, params: Pick<ExchangeParams, 'adderAlphaBps' | 'adderFloor'>): bigint =>
  imbalance(0n, price, reference, params.adderAlphaBps, params.adderFloor).imbalancePrice + 1n;

/** The default exposure a primary fill of `lots` at `price` adds to its seller (CapacityExchange._newFill). */
export function fillExposure(lots: bigint, lotDTok: bigint, price: bigint, reference: bigint, params: Pick<ExchangeParams, 'adderAlphaBps' | 'adderFloor'>): bigint {
  if (lots === 0n || reference === 0n) return 0n;
  return ceilDiv(lots * lotDTok * exposurePerMillion(price, reference, params), PRICE_SCALE);
}

/** A seller's collateral as CapacityExchange reports it (collateralOf, exposureOf). */
export interface SellerCollateral {
  readonly deposited: bigint;
  /** max(minimum, rate × open notional, open exposure). */
  readonly required: bigint;
  readonly openNotional: bigint;
  /** Open default exposure of unsettled primary positions. */
  readonly exposure: bigint;
}

/**
 * Lots of a primary ask at `price` a buyer can fill now: the most whose exposure fits in the maker's
 * collateral beside its open exposure (none when it is below its requirement already), at most `remaining`.
 */
export function fillableLots(
  maker: Pick<SellerCollateral, 'deposited' | 'required' | 'exposure'>,
  remaining: bigint,
  lotDTok: bigint,
  price: bigint,
  reference: bigint,
  params: Pick<ExchangeParams, 'adderAlphaBps' | 'adderFloor'>,
): bigint {
  if (reference === 0n) return remaining;
  if (maker.deposited < maker.required || maker.deposited <= maker.exposure) return 0n;
  // ceil(n × k / 1e6) ≤ room exactly when n × k ≤ room × 1e6
  const perLot = lotDTok * exposurePerMillion(price, reference, params);
  const n = ((maker.deposited - maker.exposure) * PRICE_SCALE) / perLot;
  return n < remaining ? n : remaining;
}

/** The requirement after a primary sale of `notional` with `exposure` added (the collateral test of placeAsk and sell). */
export function requiredAfter(collateral: Pick<SellerCollateral, 'openNotional' | 'exposure'>, kind: number, params: ExchangeParams, notional: bigint, exposure: bigint): bigint {
  const byRate = collateralRequired(collateral.openNotional + notional, kind, params);
  const exposed = collateral.exposure + exposure;
  return byRate > exposed ? byRate : exposed;
}
