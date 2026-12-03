/**
 * React Query hooks over the loaders in market.ts. Keys start with the chain id so a network switch
 * never shows another chain's data; local chains refresh every 4 s, public ones every 15 s.
 */
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { usePublicClient } from 'wagmi';
import type { Address, PublicClient } from 'viem';
import { checkDeploymentLiveness, isLocalChain } from '@tne/sdk';
import { observeHead } from './clock.js';
import { fetchDelivery } from './devtools.js';
import { appEnv, gatewayUrlFor } from './env.js';
import {
  readHead,
  loadFund,
  loadIndexTiles,
  loadMarket,
  loadProviders,
  loadSeriesDetail,
  loadToken,
  nameBook,
  SeriesNotFoundError,
} from './market.js';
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

export function useMarket(protocol: DeployedProtocol) {
  const client = useClient(protocol.chainId);
  return useQuery({
    queryKey: [protocol.chainId, 'market', protocol.addresses.exchange],
    enabled: client !== undefined,
    refetchInterval: refreshMs(protocol.chainId),
    queryFn: () => loadMarket(client!, protocol, observeHead(protocol.chainId)),
  });
}

export function useIndexTiles(protocol: DeployedProtocol) {
  const client = useClient(protocol.chainId);
  return useQuery({
    queryKey: [protocol.chainId, 'index-tiles', protocol.addresses.index],
    enabled: client !== undefined,
    refetchInterval: refreshMs(protocol.chainId) * 2,
    queryFn: () => loadIndexTiles(client!, protocol),
  });
}

export function useProviders(protocol: DeployedProtocol) {
  const client = useClient(protocol.chainId);
  return useQuery({
    queryKey: [protocol.chainId, 'providers', protocol.addresses.registry],
    enabled: client !== undefined,
    refetchInterval: refreshMs(protocol.chainId) * 3,
    queryFn: () => loadProviders(client!, protocol),
  });
}

/** Display names by lowercase address (providers' metadata; demo names on local chains). */
export function useNames(protocol: DeployedProtocol): ReadonlyMap<string, string> {
  const providers = useProviders(protocol);
  return useMemo(() => nameBook(protocol.chainId, providers.data ?? []), [protocol.chainId, providers.data]);
}

export function useFund(protocol: DeployedProtocol) {
  const client = useClient(protocol.chainId);
  return useQuery({
    queryKey: [protocol.chainId, 'fund', protocol.addresses.vault],
    enabled: client !== undefined,
    refetchInterval: refreshMs(protocol.chainId) * 2,
    queryFn: () => loadFund(client!, protocol),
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

export function useSeriesDetail(protocol: DeployedProtocol, seriesId: bigint | undefined, account: Address | undefined) {
  const client = useClient(protocol.chainId);
  return useQuery({
    queryKey: [protocol.chainId, 'series', protocol.addresses.exchange, seriesId, account],
    enabled: client !== undefined && seriesId !== undefined,
    refetchInterval: refreshMs(protocol.chainId),
    retry: (count, error) => !(error instanceof SeriesNotFoundError) && count < 2,
    queryFn: () => loadSeriesDetail(client!, protocol, seriesId!, account, observeHead(protocol.chainId)),
  });
}

/**
 * Provisional delivery measurements from the gateway (local devnet, or when VITE_GATEWAY_URL is set).
 * `enabled` includes "the gateway answers" (lib/services.ts): a failed request stops the polling.
 */
export function useGatewayDelivery(protocol: DeployedProtocol, seriesId: bigint, enabled: boolean) {
  const base = gatewayUrlFor(appEnv, isLocalChain(protocol.chainId));
  return useQuery({
    queryKey: [protocol.chainId, 'gateway-delivery', base, seriesId],
    enabled: enabled && base !== null,
    refetchInterval: (q) => (q.state.status === 'error' ? false : refreshMs(protocol.chainId)),
    retry: false,
    queryFn: () => fetchDelivery(base!, seriesId),
  });
}

