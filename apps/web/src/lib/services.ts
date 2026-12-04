/**
 * The local stack's HTTP services besides the chain (the metering gateway and the keeper's dev server)
 * as the pages see them: not part of this build ('none': the static site on Fuji has no hosted
 * gateway or keeper), being checked, answering, or not answering. A service that does not answer is
 * asked once and then only on request ("Check again"), so a closed port costs one console line, not
 * one every few seconds; local services are not asked at all while the local chain itself is down.
 */
import { useQuery } from '@tanstack/react-query';
import { isLocalChain } from '@tne/sdk';
import { getJson, keeperHealth, type Fetch } from './devtools.js';
import { appEnv } from './env.js';
import { useHead } from './chainQueries.js';
import { gatewayBaseFor } from './snapshot.js';

export type ServiceState = 'none' | 'checking' | 'up' | 'down';

export interface ServiceStatus {
  /** Base URL the app asks, or null when this build has none for the network. */
  readonly base: string | null;
  readonly state: ServiceState;
  /** Ask again now (after `pnpm dev` was started, for example). */
  readonly recheck: () => void;
}

/** A refetch interval that polls every `ms` while the last answer was `true`, and stops otherwise. */
export const whileUp =
  (ms: number) =>
  (query: { readonly state: { readonly data: unknown } }): number | false =>
    query.state.data === true ? ms : false;

/** A "not answering" result stays until "Check again" (no new request on every page that mounts it). */
export const keepDown = (query: { readonly state: { readonly data: unknown } }): number => (query.state.data === false ? Number.POSITIVE_INFINITY : 10_000);

/** A refetch interval that polls every `ms` until a request fails, then waits for a manual refetch. */
export const untilFailure =
  (ms: number) =>
  (query: { readonly state: { readonly status: string } }): number | false =>
    query.state.status === 'error' ? false : ms;

/** True when the gateway answers GET /health with {"status": "ok"}. */
export async function gatewayHealth(base: string, fetchImpl: Fetch = fetch, timeoutMs = 2_500): Promise<boolean> {
  try {
    const body = await getJson(`${base}/health`, { method: 'GET' }, fetchImpl, timeoutMs);
    return (body as { status?: unknown } | null)?.status === 'ok';
  } catch {
    return false;
  }
}

/** The state of a health query: none without a base, else checking, up or down. */
export function serviceState(base: string | null, health: { readonly data: boolean | undefined; readonly isFetching: boolean }): ServiceState {
  if (base === null) return 'none';
  if (health.data === true) return 'up';
  if (health.data === false) return health.isFetching ? 'checking' : 'down';
  return 'checking';
}

/**
 * Whether the services of a local chain may be asked: its RPC answers. A local chain that does not
 * answer means the local stack is not running, so its services are reported down without asking.
 */
function useChainGate(chainId: number): { readonly answers: boolean; readonly down: boolean; readonly recheck: () => void } {
  const head = useHead(chainId);
  const local = isLocalChain(chainId);
  return { answers: !local || head.isSuccess, down: local && head.isError, recheck: () => void head.refetch() };
}

/** A service's status from its health query and the chain gate: a local chain that is down takes its services down with it. */
export function composeStatus(
  base: string | null,
  health: { readonly data: boolean | undefined; readonly isFetching: boolean; readonly refetch: () => unknown },
  chain: { readonly answers: boolean; readonly down: boolean; readonly recheck: () => void },
): ServiceStatus {
  return {
    base,
    state: base !== null && chain.down ? 'down' : serviceState(base, health),
    recheck: () => {
      if (chain.down) chain.recheck();
      else void health.refetch();
    },
  };
}

/** The metering gateway of `chainId` (the configured one, else the local default on local chains; the Demo snapshot's recording). */
export function useGatewayStatus(chainId: number): ServiceStatus {
  const base = gatewayBaseFor(chainId);
  const chain = useChainGate(chainId);
  const health = useQuery({
    queryKey: [chainId, 'gateway-health', base],
    enabled: base !== null && chain.answers,
    refetchInterval: whileUp(30_000),
    staleTime: keepDown,
    retry: false,
    queryFn: () => gatewayHealth(base!),
  });
  return composeStatus(base, health, chain);
}

/** The keeper's dev server (fast-forward), on local chains only. */
export function useKeeperService(chainId: number): ServiceStatus {
  const base = isLocalChain(chainId) ? appEnv.keeperUrl : null;
  const chain = useChainGate(chainId);
  const health = useQuery({
    queryKey: [chainId, 'keeper-health', base],
    enabled: base !== null && chain.answers,
    refetchInterval: whileUp(15_000),
    staleTime: keepDown,
    retry: false,
    queryFn: () => keeperHealth(base!),
  });
  return composeStatus(base, health, chain);
}
