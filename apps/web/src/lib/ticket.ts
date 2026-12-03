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
  readonly collateral: { readonly deposited: bigint; readonly required: bigint; readonly openNotional: bigint };
}

export interface TicketEnv {
  readonly now: bigint;
  readonly series: Series;
  readonly params: ExchangeParams;
  readonly paused: boolean;
  /** Undefined when no wallet is connected. */
  readonly account: TicketAccount | undefined;
  readonly tokenSymbol: string;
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
}

export interface TicketDecision {
  readonly ok: boolean;
  readonly reason: string | undefined;
  readonly steps: readonly TicketStep[];
  /** Exact amount to approve when 'approve-token' is a step. */
  readonly approveAmount: bigint | undefined;
  readonly figures: TicketFigures;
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

/** Collateral test for new primary notional, as CapacityExchange._reserve runs it. */
function collateralReason(env: TicketEnv, account: TicketAccount, added: bigint): { reason: string | undefined; after: bigint } {
  const kind = account.provider?.kind ?? 0;
  const after = collateralRequired(account.collateral.openNotional + added, kind, env.params);
  if (account.collateral.deposited < after) {
    return {
      reason: `Collateral ${moneyText(account.collateral.deposited)} is below the ${moneyText(after)} required after this order; deposit more on Provide`,
      after,
    };
  }
  return { reason: undefined, after };
}

/** Buy `lots` from resting ask `ask` (CapacityExchange.buy with maxCost = the quoted total). */
export function planBuy(env: TicketEnv, ask: BookOrder | undefined, lots: bigint | undefined): TicketDecision {
  if (!ask) return blocked('Pick an ask from the book');
  const lr = lotsReason(lots);
  if (lr) return blocked(lr);
  const n = lots!;
  const q = quoteBuy(ask.price, n, env.series.lotDTok, ask.source, env.params);
  const figures: TicketFigures = {
    notional: q.notional,
    fee: q.fee,
    feeBps: ask.source === Source.Resale ? env.params.resaleFeeBps : env.params.primaryBuyerFeeBps,
    total: q.total,
  };
  if (n > ask.remaining) return blocked(`Ask #${ask.id} has ${lotsText(ask.remaining)} left`, figures);
  const wr = windowReason(env, ask.source);
  if (wr) return blocked(wr, figures);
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
  const account = env.account;
  if (!account) return blocked('Connect a wallet to place an ask', figures);
  if (source === Source.Primary) {
    const er = eligibilityReason(account, env.series);
    if (er) return blocked(er, figures);
    const c = collateralReason(env, account, gross);
    const withCollateral = { ...figures, collateralAfter: c.after };
    if (c.reason) return blocked(c.reason, withCollateral);
    return { ok: true, reason: undefined, steps: ['act'], approveAmount: undefined, figures: withCollateral };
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
  return {
    ok: true,
    reason: undefined,
    steps: approve ? ['approve-token', 'act'] : ['act'],
    approveAmount: approve ? lock : undefined,
    figures,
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
