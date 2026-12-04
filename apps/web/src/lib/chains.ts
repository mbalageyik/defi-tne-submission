/**
 * The networks the app offers (SPEC §6): Local devnet, Avalanche Fuji, the Demo snapshot (a read-only
 * recording of a local run, lib/snapshot.ts), the T&E L1 (local), from @tne/sdk, and every chain a bundled
 * deployment record describes (our Avalanche L1 on Fuji: its record carries the chain's name, gas token,
 * RPC and explorer, written by the deploy-l1 workflow), with RPC URLs from the build environment. Order is
 * the selector's order.
 */
import {
  avalancheFuji,
  FUJI_CHAIN_ID,
  isLocalChain,
  listDeploymentChains,
  listDeployments,
  localhost,
  LOCALHOST_CHAIN_ID,
  TNE_L1_CHAIN_ID,
  tneL1Local,
  withRpcUrl,
  type Deployment,
} from '@tne/sdk';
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

/**
 * The built-in chains, then the chains the deployment records describe (ascending by chain id), with this
 * build's RPC URLs, as a non-empty tuple (wagmi requires one).
 */
export function appChains(env: AppEnv = appEnv, deployments: readonly Deployment[] = listDeployments()): readonly [Chain, ...Chain[]] {
  const withEnv = <C extends Chain>(chain: C): C => {
    const override = env.rpcUrls[chain.id];
    return override ? withRpcUrl(chain, override) : chain;
  };
  return [withEnv(localhost), withEnv(avalancheFuji), withEnv(tneL1Local), ...listDeploymentChains(deployments).map(withEnv)];
}

/** The networks the app offers: the chains of appChains, with the Demo snapshot after Fuji. */
export function offeredChains(env: AppEnv = appEnv, deployments: readonly Deployment[] = listDeployments()): readonly [Chain, ...Chain[]] {
  const [local, ...rest] = appChains(env, deployments);
  const at = rest.findIndex((c) => c.id === FUJI_CHAIN_ID) + 1;
  return [local, ...rest.slice(0, at), snapshotChain(env), ...rest.slice(at)];
}

export const CHAINS = offeredChains();

/** Ids of the chains only deployment records describe (our Avalanche L1), in this build. */
export const DESCRIBED_CHAIN_IDS: readonly number[] = listDeploymentChains(listDeployments()).map((c) => c.id);

/**
 * What the app says about a network. `chains` and `deployments` default to this build's: the name comes
 * from the chain (an L1's from its record), the short label is "L1 <id>" for a chain a record describes,
 * and the settlement token is test USDC (tUSDC) on Fuji, the demo chains and wherever the deployment's
 * settlement token is the MockUSDC test token.
 */
export function networkInfo(
  chainId: number,
  chains: readonly Chain[] = CHAINS,
  deployments: readonly Deployment[] = listDeployments(),
): NetworkInfo {
  const chain = chains.find((c) => c.id === chainId);
  const deployment = deployments.find((d) => d.chainId === chainId);
  const described = deployment?.chain !== undefined && SHORT[chainId] === undefined;
  const testToken = chainId === FUJI_CHAIN_ID || isDemoChain(chainId) || deployment?.params['settlementToken'] === 'MockUSDC';
  return {
    id: chainId,
    name: chain?.name ?? `Chain ${chainId}`,
    short: `${SHORT[chainId] ?? (described ? 'L1' : 'CHAIN')} ${chainId}`,
    local: isLocalChain(chainId),
    tokenSymbol: testToken ? 'tUSDC' : 'USDC',
  };
}

/** RPC URL the app reads `chainId` from. */
export function rpcUrlOf(chainId: number): string | undefined {
  return CHAINS.find((c) => c.id === chainId)?.rpcUrls.default.http[0];
}
