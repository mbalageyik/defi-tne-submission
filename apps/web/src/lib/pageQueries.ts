/**
 * React Query hooks of the Provide, Use, Desk, Index, Assurance and Network pages, over the loaders in
 * provide.ts, use.ts, desk.ts, indexData.ts, assurance.ts, networkInfo.ts and the gateway and keeper
 * clients. Like queries.ts: keys start with the chain id, local chains refresh every 4 s.
 */
import { useQuery } from '@tanstack/react-query';
import type { Address } from 'viem';
import { isLocalChain, type Deployment } from '@tne/sdk';
import { loadVault } from './assurance.js';
import { observeHead } from './clock.js';
import { loadDesk, loadSliceDetail, SLICE_PAGE, SliceNotFoundError } from './desk.js';
import { fetchKeeperStatus, fetchKeeperTime } from './devtools.js';
import { appEnv } from './env.js';
import { fetchModels, fetchProviders, fetchUsage } from './gateway.js';
import { IndexKeyNotFoundError, loadIndexKeys, loadKeyDetail } from './indexData.js';
import { loadNetworkLive } from './networkInfo.js';
import type { DeployedProtocol } from './protocol.js';
import { loadProviderConsole } from './provide.js';
import { refreshMs, useClient } from './queries.js';
import { untilFailure, useKeeperService } from './services.js';
import { gatewayBaseFor } from './snapshot.js';
import { loadHoldings } from './use.js';

/** The gateway this page reads on `chainId` (configured, the local default on local chains, the Demo snapshot's recording), or null. */
export const gatewayBase = (chainId: number): string | null => gatewayBaseFor(chainId);

export function useProviderConsole(protocol: DeployedProtocol, account: Address | undefined) {
  const client = useClient(protocol.chainId);
  return useQuery({
    queryKey: [protocol.chainId, 'provider-console', protocol.addresses.exchange, account],
    enabled: client !== undefined && account !== undefined,
    refetchInterval: refreshMs(protocol.chainId),
    queryFn: () => loadProviderConsole(client!, protocol, account!, observeHead(protocol.chainId)),
  });
}

/**
 * Nodes connected to the gateway and its probe results. `up`: the gateway answers its health check
 * (lib/services.ts); a failed read stops the polling until the next check.
 */
export function useGatewayProviders(chainId: number, up: boolean) {
  const base = gatewayBase(chainId);
  return useQuery({
    queryKey: [chainId, 'gateway-providers', base],
    enabled: base !== null && up,
    refetchInterval: untilFailure(refreshMs(chainId) * 2),
    retry: false,
    queryFn: () => fetchProviders(base!),
  });
}

export function useGatewayModels(chainId: number, up: boolean) {
  const base = gatewayBase(chainId);
  return useQuery({
    queryKey: [chainId, 'gateway-models', base],
    enabled: base !== null && up,
    refetchInterval: untilFailure(refreshMs(chainId) * 4),
    retry: false,
    queryFn: () => fetchModels(base!),
  });
}

/** The key holder's entitlements, rate buckets and receipts (the key never leaves this tab's memory). */
export function useGatewayUsage(chainId: number, key: string | undefined, up: boolean) {
  const base = gatewayBase(chainId);
  return useQuery({
    queryKey: [chainId, 'gateway-usage', base, key],
    enabled: base !== null && key !== undefined && up,
    refetchInterval: untilFailure(refreshMs(chainId)),
    retry: false,
    queryFn: () => fetchUsage(base!, key!),
  });
}

export function useHoldings(protocol: DeployedProtocol, account: Address | undefined) {
  const client = useClient(protocol.chainId);
  return useQuery({
    queryKey: [protocol.chainId, 'holdings', protocol.addresses.token, account],
    enabled: client !== undefined && account !== undefined,
    refetchInterval: refreshMs(protocol.chainId),
    queryFn: () => loadHoldings(client!, protocol, account!, observeHead(protocol.chainId)),
  });
}

/** The desk with its newest `limit` slices (a page; the Desk page reads older ones on request). */
export function useDesk(protocol: DeployedProtocol, account: Address | undefined, limit: number = SLICE_PAGE) {
  const client = useClient(protocol.chainId);
  return useQuery({
    queryKey: [protocol.chainId, 'desk', protocol.addresses.desk, account, limit],
    enabled: client !== undefined && protocol.addresses.desk !== undefined,
    refetchInterval: refreshMs(protocol.chainId),
    placeholderData: (previous) => previous,
    queryFn: () => loadDesk(client!, protocol, observeHead(protocol.chainId), account, limit),
  });
}

export function useSliceDetail(protocol: DeployedProtocol, sliceId: bigint | undefined, account: Address | undefined) {
  const client = useClient(protocol.chainId);
  return useQuery({
    queryKey: [protocol.chainId, 'slice', protocol.addresses.desk, sliceId, account],
    enabled: client !== undefined && sliceId !== undefined && protocol.addresses.desk !== undefined,
    refetchInterval: refreshMs(protocol.chainId),
    retry: (count, error) => !(error instanceof SliceNotFoundError) && count < 2,
    queryFn: () => loadSliceDetail(client!, protocol, sliceId!, account, observeHead(protocol.chainId)),
  });
}

export function useIndexKeys(protocol: DeployedProtocol) {
  const client = useClient(protocol.chainId);
  return useQuery({
    queryKey: [protocol.chainId, 'index-keys', protocol.addresses.index],
    enabled: client !== undefined,
    refetchInterval: refreshMs(protocol.chainId) * 2,
    queryFn: () => loadIndexKeys(client!, protocol),
  });
}

export function useKeyDetail(protocol: DeployedProtocol, label: string | undefined) {
  const client = useClient(protocol.chainId);
  return useQuery({
    queryKey: [protocol.chainId, 'index-key', protocol.addresses.index, label],
    enabled: client !== undefined && label !== undefined,
    refetchInterval: refreshMs(protocol.chainId) * 2,
    retry: (count, error) => !(error instanceof IndexKeyNotFoundError) && count < 2,
    queryFn: () => loadKeyDetail(client!, protocol, label!),
  });
}

export function useVault(protocol: DeployedProtocol, account: Address | undefined) {
  const client = useClient(protocol.chainId);
  return useQuery({
    queryKey: [protocol.chainId, 'vault', protocol.addresses.vault, account],
    enabled: client !== undefined,
    refetchInterval: refreshMs(protocol.chainId) * 2,
    queryFn: () => loadVault(client!, protocol, account, observeHead(protocol.chainId)),
  });
}

/** Head, contract code and ICM state of `chainId` (works on networks without a market deployment). */
export function useNetworkLive(chainId: number, deployment: Deployment | undefined) {
  const client = useClient(chainId);
  return useQuery({
    queryKey: [chainId, 'network-live', deployment?.deployedAt],
    enabled: client !== undefined,
    refetchInterval: refreshMs(chainId) * 2,
    retry: false,
    queryFn: () => loadNetworkLive(client!, deployment),
  });
}

/** Chain time as the keeper's dev server sees it (local chains, while it answers). */
export function useKeeperTime(chainId: number) {
  const keeper = useKeeperService(chainId);
  return useQuery({
    queryKey: [chainId, 'keeper-time', appEnv.keeperUrl],
    enabled: isLocalChain(chainId) && keeper.state === 'up',
    refetchInterval: untilFailure(5_000),
    retry: false,
    queryFn: () => fetchKeeperTime(appEnv.keeperUrl),
  });
}

export function useKeeperStatus(chainId: number) {
  const keeper = useKeeperService(chainId);
  return useQuery({
    queryKey: [chainId, 'keeper-status', appEnv.keeperUrl],
    enabled: isLocalChain(chainId) && keeper.state === 'up',
    refetchInterval: untilFailure(5_000),
    retry: false,
    queryFn: () => fetchKeeperStatus(appEnv.keeperUrl),
  });
}
