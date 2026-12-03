/**
 * React Query hooks over the loaders in market.ts. Keys start with the chain id so a network switch
 * never shows another chain's data; local chains refresh every 4 s, public ones every 15 s.
 */
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import type { Address } from 'viem';
import { isLocalChain } from '@tne/sdk';
import { refreshMs, useClient } from './chainQueries.js';
import { observeHead } from './clock.js';
import { fetchDelivery } from './devtools.js';
import { appEnv, gatewayUrlFor } from './env.js';
import { loadFund, loadIndexTiles, loadMarket, loadProviders, loadSeriesDetail, nameBook, SeriesNotFoundError } from './market.js';
import type { DeployedProtocol } from './protocol.js';

export { refreshMs, useClient, useHead, useLiveness, useToken, useTokenSymbol, type Liveness } from './chainQueries.js';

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

