/**
 * wagmi configuration: the three networks from @tne/sdk (RPC URLs from the build environment), the
 * injected connector for browser wallets (Core and MetaMask announce themselves through EIP-6963 and
 * appear by name; plain window.ethereum is the "Browser wallet" fallback) and, for the local devnet,
 * the demo-accounts connector over the Hardhat node's default accounts (the node holds their keys).
 *
 * Reads batch into JSON-RPC batches on local chains (a Hardhat node has no Multicall3) and into
 * Multicall3 where the chain has it (Fuji, and our Avalanche L1 when its genesis preinstalled it and its
 * record says so). The Demo snapshot reads from its recording (lib/snapshot.ts), where the demo
 * accounts connector views as a seed account without signing anything.
 */
import { createClient, fallback, http, type Chain, type Transport } from 'viem';
import { createConfig, createStorage, injected, noopStorage } from 'wagmi';
import { isLocalChain } from '@tne/sdk';
import { CHAINS } from './chains.js';
import { demoAccounts } from './demoAccounts.js';
import { isSnapshotChain, snapshotTransport } from './snapshot.js';

/** Reads of `chain` batch into Multicall3 calls when the chain defines Multicall3 (and is not a local devnet). */
export const usesMulticall = (chain: Chain): boolean => !isLocalChain(chain.id) && chain.contracts?.multicall3 !== undefined;

/**
 * Public Fuji RPCs tried in turn after the configured one: the official endpoint rate-limits or drops
 * bursts of browser requests, and a visitor's page must not depend on a single public node.
 */
export const FUJI_FALLBACK_RPCS: readonly string[] = [
  'https://avalanche-fuji-c-chain-rpc.publicnode.com',
  'https://api.avax-test.network/ext/bc/C/rpc',
  'https://ava-testnet.public.blastapi.io/ext/bc/C/rpc',
];

/** The read transport of a public chain: its RPC, then (on Fuji) the fallbacks, each with a short retry. */
function publicTransport(chain: Chain): Transport {
  const first = chain.rpcUrls.default.http[0];
  const urls = [...new Set([first, ...(chain.id === 43113 ? FUJI_FALLBACK_RPCS : [])].filter((u): u is string => !!u))];
  if (urls.length === 1) return http(urls[0], { batch: false, retryCount: 6, retryDelay: 600 });
  return fallback(
    urls.map((u) => http(u, { batch: false, retryCount: 1, retryDelay: 400 })),
    { retryCount: 3, retryDelay: 800 },
  );
}

const storage = createStorage({
  key: 'tne.wagmi',
  storage: typeof globalThis.localStorage === 'undefined' ? noopStorage : globalThis.localStorage,
});

export const wagmiConfig = createConfig({
  chains: CHAINS,
  connectors: [injected({ shimDisconnect: true }), demoAccounts()],
  multiInjectedProviderDiscovery: true,
  storage,
  client({ chain }) {
    if (isSnapshotChain(chain.id)) return createClient({ chain, transport: snapshotTransport(), pollingInterval: 4_000, cacheTime: 2_000 });
    const local = isLocalChain(chain.id);
    return createClient({
      chain,
      transport: local ? http(chain.rpcUrls.default.http[0], { batch: { batchSize: 100, wait: 4 }, retryCount: 1, retryDelay: 150 }) : publicTransport(chain),
      batch: usesMulticall(chain) ? { multicall: { wait: 8 } } : undefined,
      pollingInterval: local ? 1_000 : 4_000,
      cacheTime: local ? 500 : 2_000,
    });
  },
});

declare module 'wagmi' {
  interface Register {
    config: typeof wagmiConfig;
  }
}
