/**
 * The primary-ask rules of CapacityExchange that `tne-node ask` checks before it sends anything (SPEC §3,
 * §4.3), as pure functions over what the chain reports:
 *
 * - the series' index key needs a reference price R (the index value, else a governance value), and a
 *   primary price below 70% of R is refused (NoReferencePrice, PriceBelowReference);
 * - placeAsk adds the ask's notional to the seller's open notional and tests
 *   max(minimum, rate × open notional, open default exposure) against the deposit (@tne/sdk
 *   collateralRequired, which mirrors CapacityExchange._requiredOf);
 * - every fill of the ask then adds its default exposure at the R of that moment (@tne/sdk fillExposure)
 *   and the buyer's fill tests the requirement again, so an ask the deposit cannot back is refused to its
 *   buyers lot by lot (InsufficientCollateral) until the seller deposits more.
 */
import { collateralRequired, fillExposure, imbalance, notional as notionalOf, PRICE_SCALE, type ExchangeParams } from '@tne/sdk';

/** CapacityExchange.PRIMARY_PRICE_FLOOR_BPS: a primary price below this share of R is refused. */
export const PRIMARY_PRICE_FLOOR_BPS = 7_000n;

/** True when `price` clears the floor as the exchange tests it: price × 1e4 ≥ R × 7,000. */
export const clearsPriceFloor = (price: bigint, reference: bigint): boolean => reference > 0n && price * 10_000n >= reference * PRIMARY_PRICE_FLOOR_BPS;

/** The lowest primary price the exchange accepts for reference `reference`, on the tick (rounded up). */
export function primaryPriceFloor(reference: bigint, tick: bigint): bigint {
  const min = (reference * PRIMARY_PRICE_FLOOR_BPS + 9_999n) / 10_000n;
  return tick > 0n ? ((min + tick - 1n) / tick) * tick : min;
}

export interface AskCollateralInput {
  /** collateralOf: deposited, openNotional; exposureOf. */
  readonly deposited: bigint;
  readonly openNotional: bigint;
  readonly openExposure: bigint;
  /** ProviderKind of the seller in the registry. */
  readonly kind: number;
  readonly params: ExchangeParams;
  /** The ask: price ($/M dTok), lots, and the series' dTok per lot. */
  readonly price: bigint;
  readonly lots: bigint;
  readonly lotDTok: bigint;
  /** CapacityExchange.referencePrice of the series' key now (must be positive). */
  readonly reference: bigint;
}

export interface AskCollateral {
  readonly notional: bigint;
  /** What placeAsk requires: the ask's notional joins the open notional, the open exposure stays. */
  readonly requiredToPlace: bigint;
  /** Default exposure of the whole ask filled at once, at today's reference price. */
  readonly exposure: bigint;
  /** What the deposit must cover once the whole ask is filled. */
  readonly requiredToFill: bigint;
  /** Lots a buyer can take in one fill with what is deposited now (0 when the ask cannot even be placed). */
  readonly fillableLots: bigint;
}

/** The collateral figures of a primary ask (see the module notice). */
export function askCollateral(a: AskCollateralInput): AskCollateral {
  const notional = notionalOf(a.price, a.lots, a.lotDTok);
  const open = a.openNotional + notional;
  const requiredToPlace = collateralRequired(open, a.openExposure, a.kind, a.params);
  const exposure = fillExposure(a.lots, a.lotDTok, a.price, a.reference, a.params);
  const requiredToFill = collateralRequired(open, a.openExposure + exposure, a.kind, a.params);
  let fillableLots = 0n;
  if (a.deposited >= requiredToPlace && a.deposited > a.openExposure) {
    // the rate and minimum terms already pass, so only the exposure can bind: ⌈n × k / 1e6⌉ ≤ room ⇔ n × k ≤ room × 1e6
    const perLot = a.lotDTok * (imbalance(0n, a.price, a.reference, a.params.adderAlphaBps, a.params.adderFloor).imbalancePrice + 1n);
    const n = ((a.deposited - a.openExposure) * PRICE_SCALE) / perLot;
    fillableLots = n < a.lots ? n : a.lots;
  }
  return { notional, requiredToPlace, exposure, requiredToFill, fillableLots };
}
