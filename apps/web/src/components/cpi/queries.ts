/**
 * The Index page's own query: the recent published points of every key, for the keys board's step lines
 * and changes. Keyed on each key's latest published point, so it reads again when a period is published
 * (or a point released), not on every block.
 */
import { useQuery } from '@tanstack/react-query';
import { loadKeyHistories, type IndexKeyRow } from '../../lib/indexData.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { refreshMs, useClient } from '../../lib/queries.js';

export function useKeyHistories(protocol: DeployedProtocol, rows: readonly IndexKeyRow[] | undefined) {
  const client = useClient(protocol.chainId);
  const keys = rows?.map((r) => r.key) ?? [];
  const latest = rows?.map((r) => (r.latest ? `${r.key}@${r.latest.period}:${r.latest.value}:${r.latest.flags}` : `${r.key}@-`)).join(',') ?? '';
  return useQuery({
    queryKey: [protocol.chainId, 'index-histories', protocol.addresses.index, latest],
    enabled: client !== undefined && keys.length > 0,
    refetchInterval: refreshMs(protocol.chainId) * 15,
    placeholderData: (previous) => previous,
    queryFn: () => loadKeyHistories(client!, protocol, keys),
  });
}
