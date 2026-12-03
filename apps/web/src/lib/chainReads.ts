/**
 * The chain reads the app shell needs on every page (the head for the footer and the chain clock, the
 * settlement token for the faucet), apart from the market loaders so the first load does not carry
 * the contracts' full ABIs.
 */
import type { Address, PublicClient } from 'viem';
import { shellUsdcAbi } from './shellAbi.js';

export interface ChainHead {
  readonly number: bigint;
  readonly timestamp: bigint;
}

/** Latest block number and timestamp. */
export async function readHead(client: PublicClient): Promise<ChainHead> {
  const block = await client.getBlock({ blockTag: 'latest' });
  return { number: block.number ?? 0n, timestamp: block.timestamp };
}

export interface TokenInfo {
  readonly symbol: string;
  readonly decimals: number;
  /** MockUSDC's per-call faucet limit; null for a token without a faucet. */
  readonly faucetLimit: bigint | null;
}

export async function loadToken(client: PublicClient, usdc: Address): Promise<TokenInfo> {
  const [symbol, decimals, faucetLimit] = await Promise.all([
    client.readContract({ address: usdc, abi: shellUsdcAbi, functionName: 'symbol' }),
    client.readContract({ address: usdc, abi: shellUsdcAbi, functionName: 'decimals' }),
    client.readContract({ address: usdc, abi: shellUsdcAbi, functionName: 'FAUCET_LIMIT' }).catch(() => null),
  ]);
  return { symbol, decimals: Number(decimals), faucetLimit };
}
