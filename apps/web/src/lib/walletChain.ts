/**
 * Adding a network to a browser wallet (EIP-3085 wallet_addEthereumChain) and finding the injected
 * wallet: shared by the header's wallet helpers and the Network page, kept apart from the Network
 * page's reads so the app shell does not carry them.
 */
import type { Chain, Hex } from 'viem';

export interface AddChainParams {
  readonly chainId: Hex;
  readonly chainName: string;
  readonly nativeCurrency: { readonly name: string; readonly symbol: string; readonly decimals: number };
  readonly rpcUrls: readonly string[];
  readonly blockExplorerUrls?: readonly string[];
}

/** EIP-3085 wallet_addEthereumChain parameters for `chain` (its RPC as this build reads it). */
export function addChainParams(chain: Chain): AddChainParams {
  const explorer = chain.blockExplorers?.default.url;
  return {
    chainId: `0x${chain.id.toString(16)}`,
    chainName: chain.name,
    nativeCurrency: { name: chain.nativeCurrency.name, symbol: chain.nativeCurrency.symbol, decimals: chain.nativeCurrency.decimals },
    rpcUrls: [...chain.rpcUrls.default.http],
    ...(explorer ? { blockExplorerUrls: [explorer] } : {}),
  };
}

/** The EIP-1193 surface the add-network button needs. */
export interface Eip1193 {
  request(args: { method: string; params?: readonly unknown[] }): Promise<unknown>;
}

/** The browser wallet (window.ethereum), when one is injected. */
export function injectedWallet(): Eip1193 | undefined {
  const w = (globalThis as { ethereum?: unknown }).ethereum;
  return typeof w === 'object' && w !== null && typeof (w as Eip1193).request === 'function' ? (w as Eip1193) : undefined;
}

/** Asks `wallet` to add (or switch to) `chain`. */
export async function addChainToWallet(wallet: Eip1193, chain: Chain): Promise<void> {
  await wallet.request({ method: 'wallet_addEthereumChain', params: [addChainParams(chain)] });
}
