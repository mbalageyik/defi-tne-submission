/**
 * The trade ticket's rules (docs/DESIGN.md §9.3), as pure functions of the series, the chain time and
 * the connected account. Each gives the figures to show, the steps to run (approve first when the
 * allowance or the ERC-1155 approval is missing) and, when the action cannot run, the first reason why,
 * in the order the contract would reject it. Mirrors CapacityExchange's checks; the contract stays the
 * judge (every write is simulated before the wallet opens).
 */
import {
  bidLockAmount,
  collateralRequired,
  dataClassCode,
  gradeCode,
  notional as notionalOf,
  ProviderStatus,
  quoteBuy,
  regionCode,
  Source,
  type ExchangeParams,
  type Series,
} from '@tne/sdk';
import type { Address } from 'viem';
import type { BookOrder } from './book.js';
import {
  clearsPriceFloor,
  fillableLots,
  fillExposure,
  floorShareText,
  primaryPriceFloor,
  requiredAfter,
  type ReferencePrice,
  type SellerCollateral,
} from './collateral.js';
import { lotsText, moneyText, priceText, timeText } from './format.js';

export interface TicketAccount {
  readonly address: Address;
  readonly balance: bigint;
  readonly allowance: bigint;
  readonly units: bigint;
  readonly approvedForAll: boolean;
  readonly eligible: boolean;
  readonly provider:
    | { readonly kind: number; readonly status: number; readonly grade: number; readonly region: number; readonly dataClass: number }
    | undefined;
  /** `exposure`: open default exposure (absent or 0 before the default-exposure rule). */
  readonly collateral: { readonly deposited: bigint; readonly required: bigint; readonly openNotional: bigint; readonly exposure?: bigint };
}

export interface TicketEnv {
  readonly now: bigint;
  readonly series: Series;
  readonly params: ExchangeParams;
  readonly paused: boolean;
  /** Undefined when no wallet is connected. */
  readonly account: TicketAccount | undefined;
  readonly tokenSymbol: string;
  /** The reference price of the series' key; undefined on a deployment without the primary price floor. */
  readonly reference?: ReferencePrice | undefined;
  /** Collateral of the makers of resting primary asks (lowercase address), where the deployment reports exposure. */
  readonly makers?: ReadonlyMap<string, SellerCollateral> | undefined;
}

export type TicketStep = 'approve-token' | 'approve-units' | 'act';

export interface TicketFigures {
  readonly notional?: bigint;
  readonly fee?: bigint;
  readonly feeBps?: number;
  /** What the taker pays (buy) or what a bid locks (place bid). */
  readonly total?: bigint;
  /** Seller's proceeds now (resale) or the gross notional paid at settlement (primary). */
  readonly proceeds?: bigint;
  /** Collateral required after the order (primary selling). */
  readonly collateralAfter?: bigint;
  /** Default exposure the primary fill adds to its seller (a sale now, or a resting ask filled in full). */
  readonly exposure?: bigint;
  /** Collateral a resting primary ask needs for buyers to fill all of it. */
  readonly collateralToFill?: bigint;
  /** Lots of the ask the maker's collateral lets a buyer fill now. */
  readonly fillable?: bigint;
}

export interface TicketDecision {
  readonly ok: boolean;
  readonly reason: string | undefined;
  readonly steps: readonly TicketStep[];
  /** Exact amount to approve when 'approve-token' is a step. */
  readonly approveAmount: bigint | undefined;
  readonly figures: TicketFigures;
  /** Something to know before sending an order the contract accepts (an ask buyers cannot fill in full yet). */
  readonly warning?: string;
}

/** Why primary trading on the series' key is refused for want of a reference price. */
export const NO_REFERENCE =
  "This series' index key has no reference price yet (no index value, no governance value): primary trading opens once it has one";

/**
 * The allowed primary prices in words: "at least $0.700, 70% of the reference price $1.000 (the key's
 * official index value)"; undefined where the deployment has no floor.
 */
export function primaryBandText(reference: ReferencePrice | undefined, tick: bigint): string | undefined {
  if (!reference) return undefined;
  const floor = primaryPriceFloor(reference, tick);
  if (floor === null) return 'no reference price yet: primary trading waits for one';
  const source = reference.source === 'index' ? "the key's official index value" : 'set by governance until the key has an index value';
  return `at least ${priceText(floor)}, ${floorShareText(reference)} of the reference price ${priceText(reference.price)} (${source})`;
}

const blocked = (reason: string, figures: TicketFigures = {}): TicketDecision => ({
  ok: false,
  reason,
  steps: [],
  approveAmount: undefined,
  figures,
});

const terms = (t: { readonly grade: number; readonly region: number; readonly dataClass: number }): string =>
  `${gradeCode(t.grade)} · ${regionCode(t.region)} · ${dataClassCode(t.dataClass)}`;

/** Why the account may not sell primary capacity in this series, or undefined when it may. */
export function eligibilityReason(account: TicketAccount, series: Series): string | undefined {
  if (account.eligible) return undefined;
  const p = account.provider;
  if (!p) return 'Only registered providers sell new capacity; holders can resell units';
  if (p.status === ProviderStatus.Provisional) return 'This provider is provisional: qualification probes have not passed yet';
  if (p.status === ProviderStatus.Suspended) return 'This provider is suspended: no new selling';
  return `Qualified for ${terms(p)}; this series needs ${terms(series)}`;
}

const lotsReason = (lots: bigint | undefined, min = 1n): string | undefined => {
  if (lots === undefined || lots <= 0n) return 'Enter a whole number of lots';
  if (lots < min) return `The minimum order in this series is ${lotsText(min)}`;
  return undefined;
};

const priceReason = (price: bigint | undefined, series: Series): string | undefined => {
  if (price === undefined || price <= 0n) return 'Enter a price above zero';
  if (price % series.tick !== 0n) return `The price must be a multiple of ${priceText(series.tick)}`;
  return undefined;
};

/** Primary trading closes at delivery start; resale and bids at delivery end. */
function windowReason(env: TicketEnv, source: number): string | undefined {
  if (env.paused) return 'Trading is paused by governance';
  if (source === Source.Primary && env.now >= env.series.start) {
    return `Primary trading closed at delivery start (${timeText(env.series.start)})`;
  }
  if (env.now >= env.series.end) return `Trading closed at delivery end (${timeText(env.series.end)})`;
  return undefined;
}

/**
 * Collateral test for new primary notional (and, with the reference price, the default exposure the
 * order adds), as CapacityExchange._reserve runs it.
 */
function collateralReason(env: TicketEnv, account: TicketAccount, added: bigint, exposure?: bigint): { reason: string | undefined; after: bigint } {
  const kind = account.provider?.kind ?? 0;
  const after =
    exposure === undefined
      ? collateralRequired(account.collateral.openNotional + added, account.collateral.exposure ?? 0n, kind, env.params)
      : requiredAfter({ openNotional: account.collateral.openNotional, exposure: account.collateral.exposure ?? 0n }, kind, env.params, added, exposure);
  if (account.collateral.deposited < after) {
    const why = exposure !== undefined && exposure > 0n ? ` (this sale adds ${moneyText(exposure)} of default exposure)` : '';
    return {
      reason: `Collateral ${moneyText(account.collateral.deposited)} is below the ${moneyText(after)} required after this order${why}; deposit more on Provide`,
      after,
    };
  }
  return { reason: undefined, after };
}

/**
 * Whether a resting ask can be filled now, as buy() tests a primary fill: the key has a reference
 * price, the ask's price still clears its floor, and the maker's collateral covers the fill's default
 * exposure (`fillable` lots of it). Undefined for resale asks and where the deployment has no such rules.
 */
export function askFill(env: Pick<TicketEnv, 'reference' | 'makers' | 'series' | 'params'>, ask: Pick<BookOrder, 'source' | 'maker' | 'price' | 'remaining'>):
  | { readonly blocker: string | undefined; readonly fillable: bigint | undefined }
  | undefined {
  const ref = env.reference;
  if (ask.source !== Source.Primary || !ref) return undefined;
  if (ref.price === 0n) return { blocker: NO_REFERENCE, fillable: undefined };
  if (!clearsPriceFloor(ask.price, ref)) {
    return { blocker: `This ask is below ${floorShareText(ref)} of the reference price ${priceText(ref.price)} now: it cannot be filled until the seller reprices`, fillable: undefined };
  }
  const maker = env.makers?.get(ask.maker.toLowerCase());
  if (!maker) return { blocker: undefined, fillable: undefined };
  const fillable = fillableLots(maker, ask.remaining, env.series.lotDTok, ask.price, ref.price, env.params);
  return { blocker: fillable === 0n ? "The seller's collateral does not cover the default exposure of a fill: this ask cannot be filled now" : undefined, fillable };
}

/** Buy `lots` from resting ask `ask` (CapacityExchange.buy with maxCost = the quoted total). */
export function planBuy(env: TicketEnv, ask: BookOrder | undefined, lots: bigint | undefined): TicketDecision {
  if (!ask) return blocked('Pick an ask from the book');
  const lr = lotsReason(lots);
  if (lr) return blocked(lr);
  const n = lots!;
  const q = quoteBuy(ask.price, n, env.series.lotDTok, ask.source, env.params);
  const fill = askFill(env, ask);
  const figures: TicketFigures = {
    notional: q.notional,
    fee: q.fee,
    feeBps: ask.source === Source.Resale ? env.params.resaleFeeBps : env.params.primaryBuyerFeeBps,
    total: q.total,
    ...(fill?.fillable !== undefined ? { fillable: fill.fillable } : {}),
  };
  if (n > ask.remaining) return blocked(`Ask #${ask.id} has ${lotsText(ask.remaining)} left`, figures);
  const wr = windowReason(env, ask.source);
  if (wr) return blocked(wr, figures);
  // every primary fill is tested again: the price against the reference of now, the maker's collateral against the fill's exposure
  if (fill?.blocker) return blocked(fill.blocker, figures);
  if (fill?.fillable !== undefined && n > fill.fillable) return blocked(`The seller's collateral covers ${lotsText(fill.fillable)} of this ask now: buy at most that`, figures);
  const account = env.account;
  if (!account) return blocked('Connect a wallet to buy', figures);
  if (account.address.toLowerCase() === ask.maker.toLowerCase()) return blocked('This is your own ask; cancel it instead', figures);
  if (account.balance < q.total) {
    return blocked(`Balance ${moneyText(account.balance)} ${env.tokenSymbol} is below the total ${moneyText(q.total)}`, figures);
  }
  const approve = account.allowance < q.total;
  return {
    ok: true,
    reason: undefined,
    steps: approve ? ['approve-token', 'act'] : ['act'],
    approveAmount: approve ? q.total : undefined,
    figures,
  };
}

/** Sell `lots` into resting bid `bid` as `source` (CapacityExchange.sell). */
export function planSell(env: TicketEnv, bid: BookOrder | undefined, lots: bigint | undefined, source: number): TicketDecision {
  if (!bid) return blocked('Pick a bid from the book');
  const lr = lotsReason(lots);
  if (lr) return blocked(lr);
  const n = lots!;
  const gross = notionalOf(bid.price, n, env.series.lotDTok);
  const resaleFee = (gross * BigInt(env.params.resaleFeeBps)) / 10_000n;
  const figures: TicketFigures =
    source === Source.Resale
      ? { notional: gross, fee: resaleFee, feeBps: env.params.resaleFeeBps, proceeds: gross - resaleFee }
      : { notional: gross, feeBps: env.params.primarySellerFeeBps, proceeds: gross };
  if (n > bid.remaining) return blocked(`Bid #${bid.id} has ${lotsText(bid.remaining)} left`, figures);
  const wr = windowReason(env, source);
  if (wr) return blocked(wr, figures);
  const account = env.account;
  if (!account) return blocked('Connect a wallet to sell', figures);
  if (account.address.toLowerCase() === bid.maker.toLowerCase()) return blocked('This is your own bid; cancel it instead', figures);
  if (source === Source.Primary) {
    const er = eligibilityReason(account, env.series);
    if (er) return blocked(er, figures);
    const ref = env.reference;
    if (ref) {
      if (ref.price === 0n) return blocked(NO_REFERENCE, figures);
      if (!clearsPriceFloor(bid.price, ref)) {
        return blocked(`This bid is below ${floorShareText(ref)} of the reference price ${priceText(ref.price)}: new capacity cannot fill it, only units resold`, figures);
      }
      const exposure = fillExposure(n, env.series.lotDTok, bid.price, ref.price, env.params);
      const c = collateralReason(env, account, gross, exposure);
      const withCollateral = { ...figures, collateralAfter: c.after, exposure };
      if (c.reason) return blocked(c.reason, withCollateral);
      return { ok: true, reason: undefined, steps: ['act'], approveAmount: undefined, figures: withCollateral };
    }
    const c = collateralReason(env, account, gross);
    const withCollateral = { ...figures, collateralAfter: c.after };
    if (c.reason) return blocked(c.reason, withCollateral);
    return { ok: true, reason: undefined, steps: ['act'], approveAmount: undefined, figures: withCollateral };
  }
  if (account.units < n) return blocked(`You hold ${lotsText(account.units)} of this series`, figures);
  return {
    ok: true,
    reason: undefined,
    steps: account.approvedForAll ? ['act'] : ['approve-units', 'act'],
    approveAmount: undefined,
    figures,
  };
}

/** Rest an ask (CapacityExchange.placeAsk). */
export function planPlaceAsk(env: TicketEnv, price: bigint | undefined, lots: bigint | undefined, source: number): TicketDecision {
  const pr = priceReason(price, env.series);
  if (pr) return blocked(pr);
  const lr = lotsReason(lots, BigInt(env.series.minLots));
  if (lr) return blocked(lr);
  const gross = notionalOf(price!, lots!, env.series.lotDTok);
  const figures: TicketFigures = { notional: gross };
  const wr = windowReason(env, source);
  if (wr) return blocked(wr, figures);
  const ref = env.reference;
  if (source === Source.Primary && ref) {
    if (ref.price === 0n) return blocked(NO_REFERENCE, figures);
    if (!clearsPriceFloor(price!, ref)) return blocked(`Primary asks in this series must be ${primaryBandText(ref, env.series.tick)}`, figures);
  }
  const account = env.account;
  if (!account) return blocked('Connect a wallet to place an ask', figures);
  if (source === Source.Primary) {
    const er = eligibilityReason(account, env.series);
    if (er) return blocked(er, figures);
    const c = collateralReason(env, account, gross);
    if (!ref) {
      const withCollateral = { ...figures, collateralAfter: c.after };
      if (c.reason) return blocked(c.reason, withCollateral);
      return { ok: true, reason: undefined, steps: ['act'], approveAmount: undefined, figures: withCollateral };
    }
    // placing reserves notional only; each fill then adds its default exposure, tested at the buyer's fill
    const open = account.collateral.exposure ?? 0n;
    const exposure = fillExposure(lots!, env.series.lotDTok, price!, ref.price, env.params);
    const toFill = c.after > open + exposure ? c.after : open + exposure;
    const withCollateral = { ...figures, collateralAfter: c.after, exposure, collateralToFill: toFill };
    if (c.reason) return blocked(c.reason, withCollateral);
    const deposited = account.collateral.deposited;
    let warning: string | undefined;
    if (deposited < toFill) {
      const fillable = fillableLots({ deposited, required: c.after, exposure: open }, lots!, env.series.lotDTok, price!, ref.price, env.params);
      warning = `Buyers can fill ${fillable === 0n ? 'none' : lotsText(fillable)} of it until you deposit ${moneyText(toFill - deposited)} more: each fill adds its default exposure to your requirement`;
    }
    return { ok: true, reason: undefined, steps: ['act'], approveAmount: undefined, figures: withCollateral, ...(warning ? { warning } : {}) };
  }
  if (account.units < lots!) return blocked(`You hold ${lotsText(account.units)} of this series`, figures);
  return {
    ok: true,
    reason: undefined,
    steps: account.approvedForAll ? ['act'] : ['approve-units', 'act'],
    approveAmount: undefined,
    figures,
  };
}

/** Rest a bid (CapacityExchange.placeBid locks notional + the primary buyer fee). */
export function planPlaceBid(env: TicketEnv, price: bigint | undefined, lots: bigint | undefined): TicketDecision {
  const pr = priceReason(price, env.series);
  if (pr) return blocked(pr);
  const lr = lotsReason(lots, BigInt(env.series.minLots));
  if (lr) return blocked(lr);
  const gross = notionalOf(price!, lots!, env.series.lotDTok);
  const lock = bidLockAmount(price!, lots!, env.series.lotDTok, env.params);
  const figures: TicketFigures = { notional: gross, fee: lock - gross, feeBps: env.params.primaryBuyerFeeBps, total: lock };
  const wr = windowReason(env, Source.Resale);
  if (wr) return blocked(wr, figures);
  const account = env.account;
  if (!account) return blocked('Connect a wallet to place a bid', figures);
  if (account.balance < lock) {
    return blocked(`Balance ${moneyText(account.balance)} ${env.tokenSymbol} is below the ${moneyText(lock)} the bid locks`, figures);
  }
  const approve = account.allowance < lock;
  const ref = env.reference;
  const low = ref !== undefined && ref.price > 0n && !clearsPriceFloor(price!, ref);
  return {
    ok: true,
    reason: undefined,
    steps: approve ? ['approve-token', 'act'] : ['act'],
    approveAmount: approve ? lock : undefined,
    figures,
    ...(low ? { warning: `Below ${floorShareText(ref)} of the reference price ${priceText(ref.price)}: only holders reselling units can fill this bid, not providers with new capacity` } : {}),
  };
}

/** Sources the account could sell from right now (Primary needs eligibility; Resale needs units). */
export function sellSources(env: TicketEnv): readonly number[] {
  const out: number[] = [];
  const a = env.account;
  if (env.now < env.series.start && (!a || a.eligible)) out.push(Source.Primary);
  if (env.now < env.series.end && (!a || a.units > 0n)) out.push(Source.Resale);
  return out;
}
