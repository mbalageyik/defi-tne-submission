/**
 * The networks the app offers (SPEC §6): Local devnet, Avalanche Fuji and the T&E L1 (local), from
 * @tne/sdk, with RPC URLs from the build environment. Order is the selector's order.
 */
import { avalancheFuji, FUJI_CHAIN_ID, isLocalChain, localhost, LOCALHOST_CHAIN_ID, TNE_L1_CHAIN_ID, tneL1Local, withRpcUrl } from '@tne/sdk';
import type { Chain } from 'viem';
import { appEnv, type AppEnv } from './env.js';

export interface NetworkInfo {
  readonly id: number;
  readonly name: string;
  /** Header label, e.g. "LOCAL 31337". */
  readonly short: string;
  readonly local: boolean;
  /** Settlement token symbol on this network's test deployment. */
  readonly tokenSymbol: string;
}

const SHORT: Readonly<Record<number, string>> = {
  [LOCALHOST_CHAIN_ID]: 'LOCAL',
  [FUJI_CHAIN_ID]: 'FUJI',
  [TNE_L1_CHAIN_ID]: 'T&E L1',
};

/** The three chains with this build's RPC URLs, as a non-empty tuple (wagmi requires one). */
export function appChains(env: AppEnv = appEnv): readonly [Chain, ...Chain[]] {
  const withEnv = <C extends Chain>(chain: C): C => {
    const override = env.rpcUrls[chain.id];
    return override ? withRpcUrl(chain, override) : chain;
  };
  return [withEnv(localhost), withEnv(avalancheFuji), withEnv(tneL1Local)];
}

export const CHAINS = appChains();

export function networkInfo(chainId: number): NetworkInfo {
  const chain = CHAINS.find((c) => c.id === chainId);
  return {
    id: chainId,
    name: chain?.name ?? `Chain ${chainId}`,
    short: `${SHORT[chainId] ?? 'CHAIN'} ${chainId}`,
    local: isLocalChain(chainId),
    tokenSymbol: chainId === FUJI_CHAIN_ID || isLocalChain(chainId) ? 'tUSDC' : 'USDC',
  };
}

/** RPC URL the app reads `chainId` from. */
export function rpcUrlOf(chainId: number): string | undefined {
  return CHAINS.find((c) => c.id === chainId)?.rpcUrls.default.http[0];
}
