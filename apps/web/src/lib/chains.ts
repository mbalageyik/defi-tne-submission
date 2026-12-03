/**
 * The networks the app offers (SPEC §6): Local devnet, Avalanche Fuji, the Demo snapshot (a read-only
 * recording of a local run, lib/snapshot.ts) and the T&E L1 (local), from @tne/sdk, with RPC URLs from
 * the build environment. Order is the selector's order.
 */
import { avalancheFuji, FUJI_CHAIN_ID, isLocalChain, localhost, LOCALHOST_CHAIN_ID, TNE_L1_CHAIN_ID, tneL1Local, withRpcUrl } from '@tne/sdk';
import type { Chain } from 'viem';
import { appEnv, type AppEnv } from './env.js';
import { isDemoChain, SNAPSHOT_CHAIN_ID, snapshotChain } from './snapshot.js';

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
  [SNAPSHOT_CHAIN_ID]: 'SNAPSHOT',
};

/** The three chains with this build's RPC URLs, as a non-empty tuple (wagmi requires one). */
export function appChains(env: AppEnv = appEnv): readonly [Chain, ...Chain[]] {
  const withEnv = <C extends Chain>(chain: C): C => {
    const override = env.rpcUrls[chain.id];
    return override ? withRpcUrl(chain, override) : chain;
  };
  return [withEnv(localhost), withEnv(avalancheFuji), withEnv(tneL1Local)];
}

/** The networks the app offers: the three chains, with the Demo snapshot after Fuji. */
export function offeredChains(env: AppEnv = appEnv): readonly [Chain, ...Chain[]] {
  const [local, ...rest] = appChains(env);
  const at = rest.findIndex((c) => c.id === FUJI_CHAIN_ID) + 1;
  return [local, ...rest.slice(0, at), snapshotChain(env), ...rest.slice(at)];
}

export const CHAINS = offeredChains();

export function networkInfo(chainId: number): NetworkInfo {
  const chain = CHAINS.find((c) => c.id === chainId);
  return {
    id: chainId,
    name: chain?.name ?? `Chain ${chainId}`,
    short: `${SHORT[chainId] ?? 'CHAIN'} ${chainId}`,
    local: isLocalChain(chainId),
    tokenSymbol: chainId === FUJI_CHAIN_ID || isDemoChain(chainId) ? 'tUSDC' : 'USDC',
  };
}

/** RPC URL the app reads `chainId` from. */
export function rpcUrlOf(chainId: number): string | undefined {
  return CHAINS.find((c) => c.id === chainId)?.rpcUrls.default.http[0];
}
