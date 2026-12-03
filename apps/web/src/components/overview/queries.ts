/**
 * React Query hooks of the Overview over the loaders in lib/overview.ts. Keys start with the chain id
 * (a network switch never shows another chain's data); local chains refresh every few seconds.
 */
import { useQuery } from '@tanstack/react-query';
import { refreshMs, useClient } from '../../lib/chainQueries.js';
import { readHead } from '../../lib/chainReads.js';
import { observeHead } from '../../lib/clock.js';
import { readTrades, type SeriesRow } from '../../lib/market.js';
import { loadBusiestBook, loadHourly, loadPeriodPrints, loadStory } from '../../lib/overview.js';
import type { DeployedProtocol } from '../../lib/protocol.js';

/** Notional per hour over the last 24 hours of chain time. */
export function useHourly(protocol: DeployedProtocol) {
  const client = useClient(protocol.chainId);
  return useQuery({
    queryKey: [protocol.chainId, 'overview-hourly', protocol.addresses.exchange],
    enabled: client !== undefined,
    refetchInterval: refreshMs(protocol.chainId) * 2,
    queryFn: () => loadHourly(client!, protocol, observeHead(protocol.chainId)),
  });
}

/** Every trade so far (the incremental log cache makes a refresh read only the new blocks). */
export function useTrades(protocol: DeployedProtocol) {
  const client = useClient(protocol.chainId);
  return useQuery({
    queryKey: [protocol.chainId, 'overview-trades', protocol.addresses.exchange],
    enabled: client !== undefined,
    refetchInterval: refreshMs(protocol.chainId) * 2,
    queryFn: async () => readTrades(client!, protocol, (await readHead(client!)).number),
  });
}

const isOpen = (r: SeriesRow): boolean => r.phase === 'trading' || r.phase === 'delivering';

/** The open series with the most resting lots (`rows`: the market's series, once read). */
export function useBusiestBook(protocol: DeployedProtocol, rows: readonly SeriesRow[] | undefined) {
  const client = useClient(protocol.chainId);
  const open = rows?.filter(isOpen).map((r) => String(r.id)).join(',');
  return useQuery({
    queryKey: [protocol.chainId, 'overview-busiest', protocol.addresses.exchange, open],
    enabled: client !== undefined && rows !== undefined,
    refetchInterval: refreshMs(protocol.chainId) * 2,
    queryFn: () => loadBusiestBook(client!, protocol, rows!),
  });
}

/** The series the story sheet follows, read again when another series finalizes. */
export function useStory(protocol: DeployedProtocol, rows: readonly SeriesRow[] | undefined) {
  const client = useClient(protocol.chainId);
  const finalized = rows?.filter((r) => r.book.finalized).length;
  return useQuery({
    queryKey: [protocol.chainId, 'overview-story', protocol.addresses.exchange, finalized],
    enabled: client !== undefined && rows !== undefined,
    staleTime: 60_000,
    queryFn: () => loadStory(client!, protocol, rows!),
  });
}

/**
 * Who printed in the current index period (live flows). Not asked on a recording, where nothing is
 * live: `enabled` false.
 */
export function usePeriodPrints(protocol: DeployedProtocol, now: bigint, periodLength: bigint | undefined, labels: ReadonlyMap<string, string>, enabled: boolean) {
  const client = useClient(protocol.chainId);
  const period = periodLength && periodLength > 0n ? now / periodLength : undefined;
  return useQuery({
    queryKey: [protocol.chainId, 'overview-prints', protocol.addresses.index, period === undefined ? null : String(period)],
    enabled: enabled && client !== undefined && periodLength !== undefined && period !== undefined,
    refetchInterval: refreshMs(protocol.chainId) * 2,
    queryFn: () => loadPeriodPrints(client!, protocol, now, periodLength!, labels),
  });
}
