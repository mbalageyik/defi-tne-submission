/**
 * The Delivery Assurance Fund (IAssuranceVault, ERC-4626 over the settlement token): its totals, the
 * cover cap, the levies by source, the cover log (each claim traced back to the series and seller it
 * settled) and an account's shares, with the deposit and withdrawal plans. The share figures use the
 * vault's own rounding (OpenZeppelin ERC-4626 with a decimals offset of 6), so previews match the chain.
 *
 * Exits take two steps (security review C3, C18, C21): requestExit covers the shares the account holds
 * then; after the cooldown a window opens in which at most those shares can be withdrawn or redeemed.
 * Shares received later need a request of their own, and a new request replaces a pending one. Every
 * deployed fund has these rules, so their reads are required: a failed read fails the fund's read (the
 * page's error with Retry) rather than turn it into a fund that lets shares out at any time.
 */
import { encodeAbiParameters, keccak256, type Address, type Hex, type PublicClient } from 'viem';
import { assuranceVaultAbi, capacityExchangeAbi, capacityTokenAbi, coverCap, mockUsdcAbi, seriesTicker } from '@tne/sdk';
import { bytes32Text } from './bytes.js';
import { moneyText, relativeText, timeText } from './format.js';
import { blockTimestamps, readLogs } from './logs.js';
import { readHead, toSeries, type ChainHead } from './market.js';
import type { DeployedProtocol } from './protocol.js';
import type { TxPlan, TxStep } from './tx.js';

/** OpenZeppelin ERC-4626 virtual offset of the fund: shares carry 6 more decimals than the asset. */
export const DECIMALS_OFFSET = 6;
const VIRTUAL_SHARES = 10n ** BigInt(DECIMALS_OFFSET);

/** Shares minted for `assets` (previewDeposit): assets × (supply + 10^6) / (totalAssets + 1), rounded down. */
export function previewDepositShares(assets: bigint, totalAssets: bigint, totalSupply: bigint): bigint {
  return (assets * (totalSupply + VIRTUAL_SHARES)) / (totalAssets + 1n);
}

/** Shares burned to withdraw `assets` (previewWithdraw): the same ratio, rounded up. */
export function previewWithdrawShares(assets: bigint, totalAssets: bigint, totalSupply: bigint): bigint {
  const num = assets * (totalSupply + VIRTUAL_SHARES);
  const den = totalAssets + 1n;
  return (num + den - 1n) / den;
}

/** Assets paid for `shares` (previewRedeem): shares × (totalAssets + 1) / (supply + 10^6), rounded down. */
export function previewRedeemAssets(shares: bigint, totalAssets: bigint, totalSupply: bigint): bigint {
  return (shares * (totalAssets + 1n)) / (totalSupply + VIRTUAL_SHARES);
}

/** CapacityExchange.claimIdOf: the fund's claim id of a seller's settlement in a series, keccak256(abi.encode(seriesId, seller)). */
export function claimIdOf(seriesId: bigint, seller: Address): Hex {
  return keccak256(encodeAbiParameters([{ type: 'uint256' }, { type: 'address' }], [seriesId, seller]));
}

/** Plain names of the levy source tags CapacityExchange sends with each levy. */
export const LEVY_SOURCES: Readonly<Record<string, string>> = {
  PRIMARY_BUYER_FEE: 'Primary buyer fee',
  PRIMARY_SELLER_FEE: 'Primary seller fee',
  RESALE_FEE: 'Resale fee',
};

export interface LevySource {
  /** The tag as text ("PRIMARY_BUYER_FEE"), or the raw bytes32 when it is not text. */
  readonly tag: string;
  readonly label: string;
  readonly count: number;
  readonly amount: bigint;
}

export interface CoverEntry {
  readonly claimId: Hex;
  readonly to: Address;
  readonly requested: bigint;
  readonly paid: bigint;
  /** requested - paid: what the cap or the fund's idle assets left uncovered. */
  readonly shortfall: bigint;
  readonly blockNumber: bigint;
  readonly timestamp: bigint;
  readonly transactionHash: Hex;
  /** The settlement the claim paid for, when it was found among SellerSettled events. */
  readonly seriesId: bigint | undefined;
  readonly seller: Address | undefined;
  readonly ticker: string | undefined;
}

/** An account's exit request: its window [opensAt, closesAt) and the shares it still covers. */
export interface ExitRequest {
  readonly opensAt: bigint;
  readonly closesAt: bigint;
  /** Shares the request covers: those held at the request less those that left since (null on a vault without exitSharesOf). */
  readonly shares: bigint | null;
}

/** The fund's exit timing: the wait from a request to its window, and the window's length (seconds). */
export interface ExitRules {
  readonly cooldown: bigint;
  readonly window: bigint;
}

export interface VaultAccount {
  readonly address: Address;
  readonly shares: bigint;
  /** The shares' worth in the settlement token now. */
  readonly assets: bigint;
  /** What the account can withdraw now (0 outside its exit window). */
  readonly maxWithdraw: bigint;
  /** Shares the account can redeem now (0 outside its exit window). */
  readonly maxRedeem: bigint;
  /** The account's exit request, or null without one (and on a vault without two-step exits). */
  readonly exit: ExitRequest | null;
  /** Settlement-token balance and allowance to the fund. */
  readonly balance: bigint;
  readonly allowance: bigint;
}

export interface VaultView {
  readonly head: ChainHead;
  /** Chain time of the read. */
  readonly now: bigint;
  /** Two-step exits: cooldown and window; null on a vault without them (withdrawals open at any time). */
  readonly exitRules: ExitRules | null;
  readonly address: Address;
  readonly name: string;
  readonly symbol: string;
  /** Share decimals (asset decimals + 6). */
  readonly decimals: number;
  readonly totalAssets: bigint;
  readonly totalSupply: bigint;
  readonly totalLevies: bigint;
  readonly totalCovered: bigint;
  readonly coverCap: bigint;
  readonly capAbsolute: bigint;
  readonly capBps: number;
  /** Settlement-token value of one whole share (10^decimals base units). */
  readonly sharePrice: bigint;
  readonly levies: readonly LevySource[];
  readonly levyCount: number;
  /** Newest first. */
  readonly covers: readonly CoverEntry[];
  readonly account: VaultAccount | undefined;
}

/** The fund's totals, levies by source, cover log, exit rules and (optionally) one account's position. */
export async function loadVault(
  client: PublicClient,
  protocol: DeployedProtocol,
  account: Address | undefined,
  now: (head: ChainHead) => bigint = (h) => h.timestamp,
): Promise<VaultView> {
  const { vault, exchange, token, usdc } = protocol.addresses;
  const head = await readHead(client);
  const t = now(head);
  const read = <F extends 'name' | 'symbol' | 'decimals' | 'totalAssets' | 'totalSupply' | 'totalLevies' | 'totalCovered' | 'coverCap' | 'capAbsolute' | 'capBps'>(functionName: F) =>
    client.readContract({ address: vault, abi: assuranceVaultAbi, functionName });
  const [name, symbol, decimals, totalAssets, totalSupply, totalLevies, totalCovered, cap, capAbsolute, capBps] = await Promise.all([
    read('name'),
    read('symbol'),
    read('decimals'),
    read('totalAssets'),
    read('totalSupply'),
    read('totalLevies'),
    read('totalCovered'),
    read('coverCap'),
    read('capAbsolute'),
    read('capBps'),
  ]);
  const shareUnit = 10n ** BigInt(decimals);
  const [sharePrice, cooldown, window, vaultLogs, settledLogs] = await Promise.all([
    client.readContract({ address: vault, abi: assuranceVaultAbi, functionName: 'convertToAssets', args: [shareUnit] }),
    client.readContract({ address: vault, abi: assuranceVaultAbi, functionName: 'exitCooldown' }),
    client.readContract({ address: vault, abi: assuranceVaultAbi, functionName: 'exitWindow' }),
    readLogs(client as never, { chainId: protocol.chainId, address: vault, abi: assuranceVaultAbi, eventNames: ['LevyReceived', 'Covered'], fromBlock: protocol.fromBlock, toBlock: head.number }),
    readLogs(client as never, { chainId: protocol.chainId, address: exchange, abi: capacityExchangeAbi, eventNames: ['SellerSettled'], fromBlock: protocol.fromBlock, toBlock: head.number }),
  ]);

  const bySource = new Map<string, { count: number; amount: bigint }>();
  let levyCount = 0;
  for (const l of vaultLogs) {
    if (l.eventName !== 'LevyReceived') continue;
    levyCount++;
    const raw = l.args['source'] as Hex;
    const tag = bytes32Text(raw) ?? raw;
    const s = bySource.get(tag) ?? { count: 0, amount: 0n };
    bySource.set(tag, { count: s.count + 1, amount: s.amount + BigInt(l.args['amount'] as bigint) });
  }
  const levies = [...bySource.entries()]
    .map(([tag, s]): LevySource => ({ tag, label: LEVY_SOURCES[tag] ?? tag, count: s.count, amount: s.amount }))
    .sort((a, b) => (a.amount === b.amount ? a.tag.localeCompare(b.tag) : a.amount > b.amount ? -1 : 1));

  const claims = new Map<string, { seriesId: bigint; seller: Address }>();
  for (const l of settledLogs) {
    const seriesId = BigInt(l.args['seriesId'] as bigint);
    const seller = l.args['seller'] as Address;
    claims.set(claimIdOf(seriesId, seller), { seriesId, seller });
  }
  const coverLogs = vaultLogs.filter((l) => l.eventName === 'Covered');
  const times = await blockTimestamps(client as never, protocol.chainId, coverLogs.map((l) => l.blockNumber));
  const seriesIds = [...new Set(coverLogs.map((l) => claims.get((l.args['claimId'] as Hex).toLowerCase())?.seriesId).filter((x): x is bigint => x !== undefined))];
  const tickers = new Map(
    await Promise.all(
      seriesIds.map(async (id) => [id, seriesTicker(toSeries(await client.readContract({ address: token, abi: capacityTokenAbi, functionName: 'getSeries', args: [id] })))] as const),
    ),
  );
  const covers = coverLogs
    .map((l): CoverEntry => {
      const claimId = l.args['claimId'] as Hex;
      const requested = BigInt(l.args['requested'] as bigint);
      const paid = BigInt(l.args['paid'] as bigint);
      const claim = claims.get(claimId.toLowerCase());
      return {
        claimId,
        to: l.args['to'] as Address,
        requested,
        paid,
        shortfall: requested > paid ? requested - paid : 0n,
        blockNumber: l.blockNumber,
        timestamp: times.get(l.blockNumber) ?? 0n,
        transactionHash: l.transactionHash,
        seriesId: claim?.seriesId,
        seller: claim?.seller,
        ticker: claim ? tickers.get(claim.seriesId) : undefined,
      };
    })
    .reverse();

  const exitRules: ExitRules = { cooldown: BigInt(cooldown), window: BigInt(window) };

  let accountView: VaultAccount | undefined;
  if (account) {
    // the exit reads are required too: a failed one would otherwise say "no exit requested" or overstate what the window covers
    const [shares, maxWithdraw, maxRedeem, balance, allowance, exitWindow, exitShares] = await Promise.all([
      client.readContract({ address: vault, abi: assuranceVaultAbi, functionName: 'balanceOf', args: [account] }),
      client.readContract({ address: vault, abi: assuranceVaultAbi, functionName: 'maxWithdraw', args: [account] }),
      client.readContract({ address: vault, abi: assuranceVaultAbi, functionName: 'maxRedeem', args: [account] }),
      client.readContract({ address: usdc, abi: mockUsdcAbi, functionName: 'balanceOf', args: [account] }),
      client.readContract({ address: usdc, abi: mockUsdcAbi, functionName: 'allowance', args: [account, vault] }),
      client.readContract({ address: vault, abi: assuranceVaultAbi, functionName: 'exitWindowOf', args: [account] }),
      client.readContract({ address: vault, abi: assuranceVaultAbi, functionName: 'exitSharesOf', args: [account] }),
    ]);
    const assets = shares === 0n ? 0n : await client.readContract({ address: vault, abi: assuranceVaultAbi, functionName: 'convertToAssets', args: [shares] });
    const [opensAt, closesAt] = exitWindow;
    const exit: ExitRequest | null = BigInt(closesAt) === 0n ? null : { opensAt: BigInt(opensAt), closesAt: BigInt(closesAt), shares: BigInt(exitShares) };
    accountView = { address: account, shares, assets, maxWithdraw, maxRedeem, exit, balance, allowance };
  }

  return {
    head,
    now: t,
    exitRules,
    address: vault,
    name,
    symbol,
    decimals: Number(decimals),
    totalAssets,
    totalSupply,
    totalLevies,
    totalCovered,
    coverCap: cap,
    capAbsolute,
    capBps: Number(capBps),
    sharePrice,
    levies,
    levyCount,
    covers,
    account: accountView,
  };
}

/** The cap rule in words with the figures of now: "min($250,000.00, 15.00% of $1,000.00) = $150.00". */
export function capText(v: Pick<VaultView, 'capAbsolute' | 'capBps' | 'totalAssets'>): string {
  const now = coverCap(v.totalAssets, v.capAbsolute, v.capBps);
  return `min(${moneyText(v.capAbsolute)}, ${(v.capBps / 100).toFixed(2)}% of ${moneyText(v.totalAssets)}) = ${moneyText(now)}`;
}

// ── Exits ─────────────────────────────────────────────────────────────────────────────────

/**
 * Where an account's exit stands at `now`: none requested, cooling down, window open or window
 * closed. `free`: a vault without two-step exits (withdrawals open at any time).
 */
export type ExitPhase = 'free' | 'none' | 'cooldown' | 'open' | 'closed';

export interface ExitStatus {
  readonly phase: ExitPhase;
  readonly opensAt: bigint | null;
  readonly closesAt: bigint | null;
  /** Shares the request still covers (all the account's shares on a vault without two-step exits). */
  readonly covered: bigint;
  /** Shares the request does not cover (received after it, or never requested). */
  readonly uncovered: bigint;
}

export function exitStatus(view: Pick<VaultView, 'exitRules'>, account: Pick<VaultAccount, 'shares' | 'exit'>, now: bigint): ExitStatus {
  if (!view.exitRules) return { phase: 'free', opensAt: null, closesAt: null, covered: account.shares, uncovered: 0n };
  const e = account.exit;
  if (!e) return { phase: 'none', opensAt: null, closesAt: null, covered: 0n, uncovered: account.shares };
  const requested = e.shares ?? account.shares;
  const covered = requested < account.shares ? requested : account.shares;
  const phase: ExitPhase = now < e.opensAt ? 'cooldown' : now < e.closesAt ? 'open' : 'closed';
  return { phase, opensAt: e.opensAt, closesAt: e.closesAt, covered, uncovered: account.shares - covered };
}

/** No-break spaces in a short phrase (a date, a countdown, a span), so a line never splits it (DESIGN §6.5). */
const unbroken = (text: string): string => text.replace(/ /g, '\u00a0');

/**
 * A span of chain time in words, the one form the fund's pages use for the exit rules: "1 day",
 * "2 days", "6 hours"; the number and its unit never apart.
 */
export function spanText(seconds: bigint): string {
  const [n, unit] =
    seconds > 0n && seconds % 86_400n === 0n
      ? [seconds / 86_400n, 'day']
      : seconds > 0n && seconds % 3_600n === 0n
        ? [seconds / 3_600n, 'hour']
        : seconds > 0n && seconds % 60n === 0n
          ? [seconds / 60n, 'minute']
          : [seconds, 'second'];
  return unbroken(`${n} ${unit}${n === 1n ? '' : 's'}`);
}

/** Where the exit stands, in a sentence with its times (chain time, UTC) and the next step. */
export function exitText(status: ExitStatus, rules: ExitRules | null, now: bigint): string {
  const at = (ts: bigint | null): string => (ts === null ? '' : `${unbroken(timeText(ts))} (${unbroken(relativeText(ts, now))})`);
  switch (status.phase) {
    case 'free':
      return 'This fund lets shares out at any time.';
    case 'none':
      return rules
        ? `No exit requested. Request one: a cooldown of ${spanText(rules.cooldown)}, then a window of ${spanText(rules.window)} in which you can withdraw.`
        : 'No exit requested.';
    case 'cooldown':
      return `Exit requested: your window opens ${at(status.opensAt)} and closes ${at(status.closesAt)}. Until then your shares keep bearing cover the fund pays.`;
    case 'open':
      return status.covered === 0n
        ? `Your window is open until ${at(status.closesAt)}, but the shares it covered have left. Request a new exit for the shares you hold now.`
        : `Your exit window is open until ${at(status.closesAt)}: withdraw or redeem the shares it covers before then.`;
    case 'closed':
      return `Your exit window closed ${at(status.closesAt)}. Request a new exit to withdraw: a new cooldown starts.`;
  }
}

/** A station of an exit on chain time (unix seconds), for the exit's time rail. */
export interface ExitStation {
  readonly key: 'requested' | 'opens' | 'closes';
  readonly label: string;
  readonly at: bigint;
  /** The window is open and about to close: drawn in caution. */
  readonly caution: boolean;
}

/**
 * The stations of an account's exit: when it was requested, when its window opens and when it closes.
 * With no request they show what a request made now would give. The request
 * time is not stored on chain: it is the window's opening less the cooldown (never later than now). The
 * closing station turns to caution in the last quarter of an open window (at least the last hour). Null
 * on a fund without two-step exits.
 */
export function exitStations(rules: ExitRules | null, status: ExitStatus, now: bigint): ExitStation[] | null {
  if (!rules || status.phase === 'free') return null;
  if (status.phase === 'none' || status.opensAt === null || status.closesAt === null) {
    const opens = now + rules.cooldown;
    return [
      { key: 'requested', label: 'Request now', at: now, caution: false },
      { key: 'opens', label: 'Window opens', at: opens, caution: false },
      { key: 'closes', label: 'Window closes', at: opens + rules.window, caution: false },
    ];
  }
  const requested = status.opensAt - rules.cooldown < now ? status.opensAt - rules.cooldown : now;
  const lastStretch = rules.window / 4n > 3_600n ? rules.window / 4n : 3_600n;
  const closing = status.phase === 'open' && status.closesAt - now <= lastStretch;
  return [
    { key: 'requested', label: 'Requested', at: requested, caution: false },
    { key: 'opens', label: 'Window opens', at: status.opensAt, caution: false },
    { key: 'closes', label: 'Window closes', at: status.closesAt, caution: closing },
  ];
}

/** Why the account cannot withdraw now, by its exit phase; undefined when the window is open with shares in it. */
function exitBlocker(status: ExitStatus): string | undefined {
  switch (status.phase) {
    case 'none':
      return 'Request an exit first: withdrawals open in its window after the cooldown';
    case 'cooldown':
      return `Your exit window opens ${status.opensAt !== null ? unbroken(timeText(status.opensAt)) : 'after the cooldown'}`;
    case 'closed':
      return 'Your exit window has closed: request a new exit';
    case 'open':
      return status.covered === 0n ? 'The shares your request covered have left: request a new exit' : undefined;
    case 'free':
      return undefined;
  }
}

// ── Plans ─────────────────────────────────────────────────────────────────────────────────

export interface VaultDecision {
  readonly plan: TxPlan | null;
  readonly reason: string | undefined;
  /** A warning to show with the action (a new request replaces a pending one). */
  readonly note?: string;
}

const deny = (reason: string): VaultDecision => ({ plan: null, reason });

/** Deposit `amount` for the account's own shares; approve the fund first when the allowance is short. */
export function planVaultDeposit(
  protocol: DeployedProtocol,
  input: { readonly amount: bigint | undefined; readonly account: Pick<VaultAccount, 'address' | 'balance' | 'allowance'> | undefined; readonly symbol: string },
): VaultDecision {
  const { amount, account, symbol } = input;
  if (amount === undefined || amount === 0n) return deny('Enter an amount');
  if (!account) return deny('Connect a wallet');
  if (account.balance < amount) return deny(`Balance ${moneyText(account.balance)} ${symbol} is below the amount`);
  const steps: TxStep[] = [];
  if (account.allowance < amount) {
    steps.push({
      label: `Approve ${moneyText(amount)} ${symbol}`,
      request: { address: protocol.addresses.usdc, abi: mockUsdcAbi, functionName: 'approve', args: [protocol.addresses.vault, amount] },
    });
  }
  steps.push({
    label: `Deposit ${moneyText(amount)} ${symbol}`,
    request: { address: protocol.addresses.vault, abi: assuranceVaultAbi, functionName: 'deposit', args: [amount, account.address] },
  });
  return { plan: { steps }, reason: undefined };
}

/** Request an exit for every share the account holds now (the first of the two steps). */
export function planRequestExit(protocol: DeployedProtocol, account: Pick<VaultAccount, 'shares'> | undefined, status: ExitStatus | undefined): VaultDecision {
  if (!account) return deny('Connect a wallet');
  if (account.shares === 0n) return deny('This account holds no shares');
  if (!status || status.phase === 'free') return deny('This fund lets shares out without a request');
  const note =
    status.phase === 'open'
      ? 'A new request closes your open window and starts a new cooldown.'
      : status.phase === 'cooldown'
        ? 'A new request restarts the cooldown, covering every share you hold now.'
        : undefined;
  return {
    plan: { steps: [{ label: 'Request exit', request: { address: protocol.addresses.vault, abi: assuranceVaultAbi, functionName: 'requestExit', args: [] } }] },
    reason: undefined,
    ...(note ? { note } : {}),
  };
}

/** Withdraw `amount` of the settlement token to the account (inside the exit window, up to maxWithdraw). */
export function planVaultWithdraw(
  protocol: DeployedProtocol,
  input: { readonly amount: bigint | undefined; readonly account: Pick<VaultAccount, 'address' | 'maxWithdraw'> | undefined; readonly symbol: string; readonly status?: ExitStatus | undefined },
): VaultDecision {
  const { amount, account, symbol, status } = input;
  if (!account) return deny('Connect a wallet');
  const blocker = status ? exitBlocker(status) : undefined;
  if (blocker) return deny(blocker);
  if (amount === undefined || amount === 0n) return deny('Enter an amount');
  if (amount > account.maxWithdraw) return deny(`At most ${moneyText(account.maxWithdraw)} ${symbol} can be withdrawn now`);
  return {
    plan: {
      steps: [
        {
          label: `Withdraw ${moneyText(amount)} ${symbol}`,
          request: { address: protocol.addresses.vault, abi: assuranceVaultAbi, functionName: 'withdraw', args: [amount, account.address, account.address] },
        },
      ],
    },
    reason: undefined,
  };
}

/**
 * Redeem every share the window lets out (maxRedeem: the shares the exit request covers), including the
 * last fractions of a cent; on a vault without two-step exits, every share.
 */
export function planVaultRedeemAll(
  protocol: DeployedProtocol,
  account: Pick<VaultAccount, 'address' | 'shares' | 'assets' | 'maxRedeem'> | undefined,
  symbol: string,
  status?: ExitStatus,
): VaultDecision {
  if (!account) return deny('Connect a wallet');
  if (account.shares === 0n) return deny('This account holds no shares');
  const blocker = status ? exitBlocker(status) : undefined;
  if (blocker) return deny(blocker);
  const shares = account.maxRedeem < account.shares ? account.maxRedeem : account.shares;
  if (shares === 0n) return deny('Nothing can be redeemed now');
  const worth = shares === account.shares ? account.assets : (account.assets * shares) / account.shares;
  return {
    plan: {
      steps: [
        {
          label: `Redeem ${shares === account.shares ? 'all shares' : 'the covered shares'} (about ${moneyText(worth)} ${symbol})`,
          request: { address: protocol.addresses.vault, abi: assuranceVaultAbi, functionName: 'redeem', args: [shares, account.address, account.address] },
        },
      ],
    },
    reason: undefined,
  };
}
