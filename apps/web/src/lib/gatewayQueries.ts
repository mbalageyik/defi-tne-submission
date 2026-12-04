/**
 * React Query hooks over the metering gateway (lib/gateway.ts): the nodes connected to it and its probe
 * results, the models it serves and a key holder's usage. A module of its own, so the Overview reads the
 * gateway without pulling the other pages' loaders into its first load; lib/pageQueries.ts re-exports
 * these hooks. Keys start with the chain id, like every query of the app.
 */
import { useQuery } from '@tanstack/react-query';
import { refreshMs } from './chainQueries.js';
import { fetchModels, fetchProviders, fetchUsage } from './gateway.js';
import { untilFailure } from './services.js';
import { gatewayBaseFor } from './snapshot.js';

/** The gateway this page reads on `chainId` (configured, the local default on local chains, the Demo snapshot's recording), or null. */
export const gatewayBase = (chainId: number): string | null => gatewayBaseFor(chainId);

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
