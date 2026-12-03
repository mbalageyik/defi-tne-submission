/**
 * The Delivery Assurance Fund (IAssuranceVault, ERC-4626 over the settlement token): its totals, the
 * cover cap, the levies by source, the cover log (each claim traced back to the series and seller it
 * settled) and an account's shares, with the deposit and withdrawal plans. The share figures use the
 * vault's own rounding (OpenZeppelin ERC-4626 with a decimals offset of 6), so previews match the chain.
 */
import { encodeAbiParameters, keccak256, type Address, type Hex, type PublicClient } from 'viem';
import { assuranceVaultAbi, capacityExchangeAbi, capacityTokenAbi, coverCap, mockUsdcAbi, seriesTicker } from '@tne/sdk';
import { bytes32Text } from './bytes.js';
import { moneyText } from './format.js';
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

export interface VaultAccount {
  readonly address: Address;
  readonly shares: bigint;
  /** The shares' worth in the settlement token now. */
  readonly assets: bigint;
  readonly maxWithdraw: bigint;
  /** Settlement-token balance and allowance to the fund. */
  readonly balance: bigint;
  readonly allowance: bigint;
}

export interface VaultView {
  readonly head: ChainHead;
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

/** The fund's totals, levies by source, cover log and (optionally) one account's position. */
export async function loadVault(client: PublicClient, protocol: DeployedProtocol, account: Address | undefined): Promise<VaultView> {
  const { vault, exchange, token, usdc } = protocol.addresses;
  const head = await readHead(client);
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
  const [sharePrice, vaultLogs, settledLogs] = await Promise.all([
    client.readContract({ address: vault, abi: assuranceVaultAbi, functionName: 'convertToAssets', args: [shareUnit] }),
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

  let accountView: VaultAccount | undefined;
  if (account) {
    const [shares, maxWithdraw, balance, allowance] = await Promise.all([
      client.readContract({ address: vault, abi: assuranceVaultAbi, functionName: 'balanceOf', args: [account] }),
      client.readContract({ address: vault, abi: assuranceVaultAbi, functionName: 'maxWithdraw', args: [account] }),
      client.readContract({ address: usdc, abi: mockUsdcAbi, functionName: 'balanceOf', args: [account] }),
      client.readContract({ address: usdc, abi: mockUsdcAbi, functionName: 'allowance', args: [account, vault] }),
    ]);
    const assets = shares === 0n ? 0n : await client.readContract({ address: vault, abi: assuranceVaultAbi, functionName: 'convertToAssets', args: [shares] });
    accountView = { address: account, shares, assets, maxWithdraw, balance, allowance };
  }

  return {
    head,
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

// ── Plans ─────────────────────────────────────────────────────────────────────────────────

export interface VaultDecision {
  readonly plan: TxPlan | null;
  readonly reason: string | undefined;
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

/** Withdraw `amount` of the settlement token to the account (up to maxWithdraw). */
export function planVaultWithdraw(
  protocol: DeployedProtocol,
  input: { readonly amount: bigint | undefined; readonly account: Pick<VaultAccount, 'address' | 'maxWithdraw'> | undefined; readonly symbol: string },
): VaultDecision {
  const { amount, account, symbol } = input;
  if (amount === undefined || amount === 0n) return deny('Enter an amount');
  if (!account) return deny('Connect a wallet');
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

/** Redeem every share the account holds (withdraws everything, including the last fractions of a cent). */
export function planVaultRedeemAll(protocol: DeployedProtocol, account: Pick<VaultAccount, 'address' | 'shares' | 'assets'> | undefined, symbol: string): VaultDecision {
  if (!account) return deny('Connect a wallet');
  if (account.shares === 0n) return deny('This account holds no shares');
  return {
    plan: {
      steps: [
        {
          label: `Redeem all shares (≈ ${moneyText(account.assets)} ${symbol})`,
          request: { address: protocol.addresses.vault, abi: assuranceVaultAbi, functionName: 'redeem', args: [account.shares, account.address, account.address] },
        },
      ],
    },
    reason: undefined,
  };
}
