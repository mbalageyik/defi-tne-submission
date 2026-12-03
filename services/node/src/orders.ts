/**
 * Resting orders of a series, read in pages (security review C8): CapacityExchange.activeOrderIds returns
 * the whole active set in one call, which a book bloated with dust orders can push past an RPC's eth_call
 * gas cap. The agent reads activeOrderCount and then activeOrderIdsPage, bounded calls whatever the
 * book's size (the web app pages the same way, apps/web/src/lib/market.ts).
 */
import { abis } from '@tne/sdk';
import type { Address, PublicClient } from 'viem';

/** Ids read per activeOrderIdsPage call. */
export const ORDER_PAGE_SIZE = 100n;

/** The two bounded views of CapacityExchange the paging needs (a viem client in the agent, a fake in tests). */
export interface ActiveOrderPager {
  /** CapacityExchange.activeOrderCount(seriesId). */
  count(seriesId: bigint): Promise<bigint>;
  /** CapacityExchange.activeOrderIdsPage(seriesId, offset, limit): at most `limit` ids from `offset`. */
  page(seriesId: bigint, offset: bigint, limit: bigint): Promise<readonly bigint[]>;
}

/**
 * Ids of the resting orders of `seriesId`: the count, then every page of `pageSize` ids (read in
 * parallel). The set is unordered and swap-removed, so a fill or cancel between two pages can move an id
 * into a page already read: each id is returned once, and an order that left meanwhile may be missing
 * (callers read each order with getOrder and check `active` anyway).
 */
export async function readActiveOrderIds(pager: ActiveOrderPager, seriesId: bigint, pageSize: bigint = ORDER_PAGE_SIZE): Promise<bigint[]> {
  if (pageSize <= 0n) throw new RangeError('pageSize must be positive');
  const count = await pager.count(seriesId);
  const pages = Number((count + pageSize - 1n) / pageSize);
  const ids = await Promise.all(Array.from({ length: pages }, (_, i) => pager.page(seriesId, BigInt(i) * pageSize, pageSize)));
  return [...new Set(ids.flat())];
}

/** An ActiveOrderPager over a deployed CapacityExchange. */
export function exchangePager(client: Pick<PublicClient, 'readContract'>, exchange: Address): ActiveOrderPager {
  return {
    count: (seriesId) => client.readContract({ address: exchange, abi: abis.CapacityExchange, functionName: 'activeOrderCount', args: [seriesId] }),
    page: (seriesId, offset, limit) =>
      client.readContract({ address: exchange, abi: abis.CapacityExchange, functionName: 'activeOrderIdsPage', args: [seriesId, offset, limit] }),
  };
}
