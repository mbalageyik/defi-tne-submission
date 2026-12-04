/**
 * React Query hooks the app shell needs on every page: the public client, the chain head (footer,
 * chain clock), the deployment's liveness (the protocol gate) and the settlement token (faucet). Kept
 * apart from the market hooks (queries.ts) so the first load does not carry the market loaders.
 * Keys start with the chain id; local chains refresh every 4 s, public ones every 15 s.
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import type { Address, PublicClient } from 'viem';
import { checkDeploymentLiveness, isLocalChain } from '@tne/sdk';
import { loadToken, readHead } from './chainReads.js';
import { observeHead } from './clock.js';
import { MARKET_CONTRACTS, type DeployedProtocol } from './protocol.js';

export const refreshMs = (chainId: number): number => (isLocalChain(chainId) ? 4_000 : 15_000);

/** The app's public client for `chainId` (undefined until wagmi has one). */
export function useClient(chainId: number): PublicClient | undefined {
  return usePublicClient({ chainId: chainId as never }) as PublicClient | undefined;
}

/** Is the deployment live on the RPC? ('down' = the RPC did not answer). */
export type Liveness =
  | { readonly state: 'ok' }
  | { readonly state: 'down'; readonly error: unknown }
  | { readonly state: 'stale'; readonly missing: readonly { readonly name: string; readonly address: Address }[] }
  | { readonly state: 'wrong-chain'; readonly rpcChainId: number };

export function useLiveness(protocol: DeployedProtocol) {
  const client = useClient(protocol.chainId);
  return useQuery({
    queryKey: [protocol.chainId, 'liveness', protocol.deployment.deployedAt],
    enabled: client !== undefined,
    // Once the RPC is down, the notice's Retry asks again (no polling of a closed local port).
    refetchInterval: (q) => (q.state.data?.state === 'down' ? false : isLocalChain(protocol.chainId) ? 10_000 : 60_000),
    retry: false,
    queryFn: async (): Promise<Liveness> => {
      try {
        const r = await checkDeploymentLiveness(client!, protocol.deployment, MARKET_CONTRACTS);
        if (r.rpcChainId !== protocol.chainId) return { state: 'wrong-chain', rpcChainId: r.rpcChainId };
        if (r.missingCode.length > 0) return { state: 'stale', missing: r.missingCode };
        return { state: 'ok' };
      } catch (error) {
        return { state: 'down', error };
      }
    },
  });
}

/** Latest block of `chainId` (footer provenance; feeds the chain clock). */
export function useHead(chainId: number) {
  const client = useClient(chainId);
  return useQuery({
    queryKey: [chainId, 'head'],
    enabled: client !== undefined,
    // A local chain that does not answer is not running: asked again on Retry, not every few seconds.
    refetchInterval: (q) => (q.state.status === 'error' && isLocalChain(chainId) ? false : refreshMs(chainId)),
    retry: false,
    queryFn: async () => {
      const head = await readHead(client!);
      return { ...head, now: observeHead(chainId)(head) };
    },
  });
}

export function useToken(protocol: DeployedProtocol) {
  const client = useClient(protocol.chainId);
  return useQuery({
    queryKey: [protocol.chainId, 'token', protocol.addresses.usdc],
    enabled: client !== undefined,
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: () => loadToken(client!, protocol.addresses.usdc),
  });
}

/** Token symbol of the deployment, with the network's usual symbol until it is read. */
export function useTokenSymbol(protocol: DeployedProtocol): string {
  return useToken(protocol).data?.symbol ?? protocol.network.tokenSymbol;
}
