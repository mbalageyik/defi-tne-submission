/**
 * The Wallet page's rules (docs/DESIGN.md §4.12): what each asset the connected wallet holds is worth in
 * the settlement token, how much of a capacity unit's delivery window is left, the estimated total, and
 * the checks and plan of a withdrawal (an ERC-20 transfer of the settlement token to another address).
 * The market is non-custodial: every balance here sits in the wallet or in a contract the wallet controls,
 * so "deposit" is receiving tokens at the wallet's address and "withdraw" is sending them away.
 */
import { getAddress, isAddress, zeroAddress, type Address } from 'viem';
import { dTokPerMinute, formatDecimal, mockUsdcAbi, notional } from '@tne/sdk';
import { moneyText, relativeText } from './format.js';
import { parseDecimalInput } from './input.js';
import type { SeriesRow } from './market.js';
import type { DeployedProtocol } from './protocol.js';
import type { TxPlan } from './tx.js';
import type { Holding } from './use.js';

// ── What a holding of capacity units is worth ─────────────────────────────────────────────

/**
 * Where an estimate comes from: the redemption payout of a finalized series (exact), the best resting bid
 * (what selling into the book would bring before fees), the last print, or nothing to go on.
 */
export type EstimateBasis = 'payout' | 'best-bid' | 'last-print' | 'none';

export interface UnitEstimate {
  /** Settlement-token base units; null when nothing prices the units. */
  readonly amount: bigint | null;
  readonly basis: EstimateBasis;
  /** The price used ($/M dTok, token base units), for best bid and last print. */
  readonly price: bigint | null;
  /** Why there is no amount (the em dash's reason). */
  readonly why?: string | undefined;
}

/** Can the units still change hands on the book? Resale runs until the end of the delivery window. */
export const tradable = (phase: Holding['phase']): boolean => phase === 'trading' || phase === 'delivering';

/**
 * The units of `h` in the settlement token: a finalized series by its payout; a series that still trades
 * at its best bid, else at its last print (`row` is the series' Markets row); nothing for a series whose
 * payout waits on settlement.
 */
export function unitEstimate(
  h: Pick<Holding, 'phase' | 'payout' | 'units' | 'series'>,
  row: Pick<SeriesRow, 'bestBid' | 'lastPrint'> | undefined,
): UnitEstimate {
  if (h.phase === 'finalized') return { amount: h.payout ?? 0n, basis: 'payout', price: null };
  if (h.phase === 'closed') return { amount: 0n, basis: 'payout', price: null };
  if (!tradable(h.phase)) return { amount: null, basis: 'none', price: null, why: 'known once every seller settles' };
  const price = row?.bestBid ?? row?.lastPrint?.price ?? null;
  if (price === null) return { amount: null, basis: 'none', price: null, why: 'no bid and no print yet' };
  return {
    amount: notional(price, h.units, h.series.lotDTok),
    basis: row?.bestBid != null ? 'best-bid' : 'last-print',
    price,
  };
}

/** The estimate's basis in words, for the cell under the amount. */
export function basisText(e: Pick<UnitEstimate, 'basis'>): string {
  switch (e.basis) {
    case 'payout':
      return 'redemption payout';
    case 'best-bid':
      return 'at best bid';
    case 'last-print':
      return 'at last print';
    case 'none':
      return '';
  }
}

// ── How much of the window is left ─────────────────────────────────────────────────────────

export interface TimeLeft {
  /** One line: "ends in 42 min", "starts in 3 h", "ended 2 h ago". */
  readonly text: string;
  /** dTok the units can still draw (the whole window before it starts, the rest of it while it runs). */
  readonly dTokLeft: bigint;
  /** Share of the delivery window already gone, 0 to 1. */
  readonly elapsed: number;
  /** The window is running now. */
  readonly live: boolean;
}

/** What is left of the delivery window of `h` at chain time `now`. */
export function timeLeft(h: Pick<Holding, 'phase' | 'units' | 'series'>, now: bigint): TimeLeft {
  const { start, end } = h.series;
  const span = end > start ? end - start : 1n;
  const perMinute = dTokPerMinute(h.units);
  if (now < start) {
    return { text: `starts ${relativeText(start, now)}`, dTokLeft: perMinute * (span / 60n), elapsed: 0, live: false };
  }
  if (now < end) {
    const left = end - now;
    return {
      text: `ends ${relativeText(end, now)}`,
      dTokLeft: perMinute * (left / 60n),
      elapsed: Number(((now - start) * 10_000n) / span) / 10_000,
      live: h.phase === 'delivering',
    };
  }
  if (h.phase === 'finalized') return { text: 'window over · finalized', dTokLeft: 0n, elapsed: 1, live: false };
  if (h.phase === 'closed') return { text: 'window over · closed', dTokLeft: 0n, elapsed: 1, live: false };
  return { text: `ended ${relativeText(end, now)}`, dTokLeft: 0n, elapsed: 1, live: false };
}

// ── The total ──────────────────────────────────────────────────────────────────────────────

export interface WalletTotals {
  /** The sum of every part that is known. */
  readonly total: bigint;
  /** The capacity units' part of it. */
  readonly units: bigint;
  /** Holdings that no price covers (left out of the total). */
  readonly unpriced: number;
  /** Every part was read (the total is not missing a balance still being read). */
  readonly complete: boolean;
}

/**
 * The estimated total in the settlement token: the wallet's balance, the fund shares at the share price,
 * the deposited collateral and the units at their estimates. A part still being read is `undefined`.
 */
export function walletTotals(parts: {
  readonly wallet: bigint | undefined;
  readonly fund: bigint | undefined;
  readonly collateral: bigint | undefined;
  readonly units: readonly UnitEstimate[] | undefined;
}): WalletTotals {
  const units = (parts.units ?? []).reduce((t, e) => t + (e.amount ?? 0n), 0n);
  const unpriced = (parts.units ?? []).filter((e) => e.amount === null).length;
  const total = (parts.wallet ?? 0n) + (parts.fund ?? 0n) + (parts.collateral ?? 0n) + units;
  const complete = parts.wallet !== undefined && parts.fund !== undefined && parts.collateral !== undefined && parts.units !== undefined;
  return { total, units, unpriced, complete };
}

// ── Withdraw: send the settlement token to another address ──────────────────────────────────

export type SendCheck =
  | { readonly ok: true; readonly to: Address; readonly amount: bigint }
  | { readonly ok: false; readonly field: 'to' | 'amount' | null; readonly reason: string };

/** The protocol's contracts by name, so a withdrawal never sends tokens to one by mistake. */
export function contractNames(protocol: DeployedProtocol): ReadonlyMap<string, string> {
  const a = protocol.addresses;
  const named: [Address | undefined, string][] = [
    [a.usdc, 'settlement token'],
    [a.registry, 'ProviderRegistry'],
    [a.token, 'CapacityToken'],
    [a.oracle, 'DeliveryOracle'],
    [a.index, 'ComputePriceIndex'],
    [a.vault, 'AssuranceVault'],
    [a.exchange, 'CapacityExchange'],
    [a.desk, 'CommitmentDesk'],
    [a.keeper, 'SettlementKeeper'],
  ];
  return new Map(named.filter((n): n is [Address, string] => n[0] !== undefined).map(([addr, name]) => [addr.toLowerCase(), name]));
}

/**
 * Checks a withdrawal: a well-formed address that is not the zero address, the sender itself or one of
 * the protocol's contracts (a transfer there is not credited to anyone: deposits go through each
 * contract's own page), and an amount above zero within the balance.
 */
export function checkSend(input: {
  readonly to: string;
  readonly amount: string;
  readonly balance: bigint | undefined;
  readonly self: Address;
  readonly contracts: ReadonlyMap<string, string>;
  readonly symbol: string;
}): SendCheck {
  const to = input.to.trim();
  if (to === '') return { ok: false, field: null, reason: 'Enter the address to send to' };
  if (!isAddress(to, { strict: false })) return { ok: false, field: 'to', reason: 'Not an address: 0x followed by 40 hex characters' };
  const lower = to.toLowerCase();
  if (lower === zeroAddress) return { ok: false, field: 'to', reason: 'The zero address burns what it receives; enter another address' };
  if (lower === input.self.toLowerCase()) return { ok: false, field: 'to', reason: 'That is the connected wallet itself' };
  const contract = input.contracts.get(lower);
  if (contract) return { ok: false, field: 'to', reason: `That is the ${contract} contract: a plain transfer there is credited to no one` };
  const parsed = parseDecimalInput(input.amount, 6);
  if (parsed.error) return { ok: false, field: 'amount', reason: parsed.error };
  if (parsed.value === undefined) return { ok: false, field: null, reason: 'Enter an amount' };
  if (parsed.value === 0n) return { ok: false, field: 'amount', reason: 'Enter an amount above zero' };
  if (input.balance === undefined) return { ok: false, field: null, reason: 'Reading your balance' };
  if (parsed.value > input.balance) return { ok: false, field: 'amount', reason: `More than your balance of ${moneyText(input.balance)} in ${input.symbol}` };
  return { ok: true, to: getAddress(to), amount: parsed.value };
}

/** One transfer of the settlement token from the wallet to `to`. */
export function planSend(protocol: DeployedProtocol, to: Address, amount: bigint, symbol: string): TxPlan {
  return {
    steps: [
      {
        label: `Send ${moneyText(amount)} in ${symbol} to ${to.slice(0, 6)}…${to.slice(-4)}`,
        request: { address: protocol.addresses.usdc, abi: mockUsdcAbi, functionName: 'transfer', args: [to, amount] },
      },
    ],
  };
}

/** The amount field's text for "Max": the whole balance as a plain decimal ("1316.06"). */
export const maxText = (balance: bigint): string =>
  formatDecimal(balance, { decimals: 6, dp: 6 })
    .replace(/,/g, '')
    .replace(/\.?0+$/, '');
