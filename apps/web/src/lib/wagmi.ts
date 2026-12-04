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
import { createClient, http, type Chain } from 'viem';
import { createConfig, createStorage, injected, noopStorage } from 'wagmi';
import { isLocalChain } from '@tne/sdk';
import { CHAINS } from './chains.js';
import { demoAccounts } from './demoAccounts.js';
import { isSnapshotChain, snapshotTransport } from './snapshot.js';

/** Reads of `chain` batch into Multicall3 calls when the chain defines Multicall3 (and is not a local devnet). */
export const usesMulticall = (chain: Chain): boolean => !isLocalChain(chain.id) && chain.contracts?.multicall3 !== undefined;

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
      transport: http(chain.rpcUrls.default.http[0], { batch: local ? { batchSize: 100, wait: 4 } : false, retryCount: local ? 1 : 6, retryDelay: local ? 150 : 600 }),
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
