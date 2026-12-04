/**
 * viem chain definitions for the three networks the stack runs on (SPEC §2, §5):
 *  - `localhost`  31337: local Hardhat node ("C-Chain" in multichain-local mode), http://127.0.0.1:8545
 *  - `avalancheFuji` 43113: Avalanche Fuji C-Chain (re-exported from viem/chains)
 *  - `tneL1Local` 202612: the T&E Compute L1 run locally (subnet-evm, or the second Hardhat node of
 *    multichain-local mode), gas token TNEG, default RPC http://127.0.0.1:8546
 * Override RPC URLs with `withRpcUrl` (e.g. from RPC_URL / L1_RPC_URL / VITE_* settings).
 *
 * Any other chain is described by its deployment record (`Deployment.chain`, written by the deploy-l1
 * workflow for our Avalanche L1 on Fuji): `deploymentChain` turns that description into a viem chain.
 */
import { defineChain, type Chain } from 'viem';
import { avalancheFuji } from 'viem/chains';
import type { Deployment } from './deployments/schema.js';

export { avalancheFuji };

export const LOCALHOST_CHAIN_ID = 31337;
export const FUJI_CHAIN_ID = 43113;
export const TNE_L1_CHAIN_ID = 202612;

export const localhost = defineChain({
  id: LOCALHOST_CHAIN_ID,
  name: 'Local devnet',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: ['http://127.0.0.1:8545'] } },
  testnet: true,
});

export const tneL1Local = defineChain({
  id: TNE_L1_CHAIN_ID,
  name: 'T&E Compute L1 (local)',
  nativeCurrency: { name: 'T&E Gas', symbol: 'TNEG', decimals: 18 },
  rpcUrls: { default: { http: ['http://127.0.0.1:8546'] } },
  testnet: true,
});

/** Every chain the SDK knows, in display order. */
export const chains = [localhost, avalancheFuji, tneL1Local] as const;
export type SupportedChain = (typeof chains)[number];
export type SupportedChainId = SupportedChain['id'];

export function isSupportedChainId(chainId: number): chainId is SupportedChainId {
  return chains.some((c) => c.id === chainId);
}

/** The chain with this id, or undefined. */
export function getChain(chainId: number): SupportedChain | undefined {
  return chains.find((c) => c.id === chainId);
}

/** Local development chains (no public explorer, time travel allowed). */
export function isLocalChain(chainId: number): boolean {
  return chainId === LOCALHOST_CHAIN_ID || chainId === TNE_L1_CHAIN_ID;
}

/**
 * The viem chain a deployment record describes (`chain`: name, gas token, RPC URLs, Multicall3; the
 * record's `explorer` as block explorer), or undefined when the record has no description. Chains the
 * SDK defines (`getChain`) keep their own definition: use this for the others.
 */
export function deploymentChain(deployment: Pick<Deployment, 'chainId' | 'explorer' | 'chain'>): Chain | undefined {
  const c = deployment.chain;
  if (!c) return undefined;
  const http = c.rpcUrls.filter((u) => /^https?:\/\//.test(u));
  const webSocket = c.rpcUrls.filter((u) => /^wss?:\/\//.test(u));
  return defineChain({
    id: deployment.chainId,
    name: c.name,
    nativeCurrency: { ...c.nativeCurrency },
    rpcUrls: { default: { http, ...(webSocket.length > 0 ? { webSocket } : {}) } },
    ...(deployment.explorer ? { blockExplorers: { default: { name: 'Explorer', url: deployment.explorer.replace(/\/+$/, '') } } } : {}),
    ...(c.multicall3 ? { contracts: { multicall3: { address: c.multicall3 } } } : {}),
    testnet: c.testnet,
  });
}

/** A copy of `chain` whose default (and public) RPC is `url`. */
export function withRpcUrl<C extends Chain>(chain: C, url: string): C {
  if (!/^(https?|wss?):\/\//.test(url)) throw new TypeError(`not an RPC URL: ${url}`);
  return { ...chain, rpcUrls: { ...chain.rpcUrls, default: { http: [url] } } };
}

export type ExplorerTarget = 'tx' | 'address' | 'block';

/**
 * Explorer link for a transaction, address or block, or null when the chain has no explorer.
 * `explorerBase` overrides the chain's explorer (deployments carry an `explorer` field).
 */
export function explorerUrl(
  chainId: number,
  target: ExplorerTarget,
  value: string | number | bigint,
  explorerBase?: string | null,
): string | null {
  const base = explorerBase ?? getChain(chainId)?.blockExplorers?.default.url ?? null;
  if (!base) return null;
  return `${base.replace(/\/+$/, '')}/${target}/${String(value)}`;
}
