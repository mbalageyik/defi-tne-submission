import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ORDER_PAGE_SIZE, readActiveOrderIds, type ActiveOrderPager } from '../src/orders.js';

/** A fake exchange book: activeOrderCount and activeOrderIdsPage over `ids`, recording every call. */
function pager(ids: readonly bigint[], onPage?: (offset: bigint) => void): ActiveOrderPager & { readonly calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    count: async (seriesId) => {
      calls.push(`count(${seriesId})`);
      return BigInt(ids.length);
    },
    page: async (seriesId, offset, limit) => {
      calls.push(`page(${seriesId},${offset},${limit})`);
      onPage?.(offset);
      // CapacityExchange.activeOrderIdsPage: empty past the end, at most `limit` ids
      return offset >= BigInt(ids.length) ? [] : ids.slice(Number(offset), Number(offset + limit));
    },
  };
}

const range = (n: number, from = 1): bigint[] => Array.from({ length: n }, (_, i) => BigInt(from + i));

describe('readActiveOrderIds', () => {
  test('reads the count, then every page, never the unbounded view', async () => {
    const p = pager(range(5));
    assert.deepEqual(await readActiveOrderIds(p, 7n, 2n), range(5));
    assert.deepEqual(p.calls, ['count(7)', 'page(7,0,2)', 'page(7,2,2)', 'page(7,4,2)']);
  });

  test('an empty book is one call', async () => {
    const p = pager([]);
    assert.deepEqual(await readActiveOrderIds(p, 3n), []);
    assert.deepEqual(p.calls, ['count(3)']);
  });

  test('pages of 100 by default: 250 orders take three bounded reads', async () => {
    const p = pager(range(250));
    assert.equal(ORDER_PAGE_SIZE, 100n);
    const ids = await readActiveOrderIds(p, 1n);
    assert.equal(ids.length, 250);
    assert.deepEqual(p.calls, ['count(1)', 'page(1,0,100)', 'page(1,100,100)', 'page(1,200,100)']);
  });

  test('an id a fill moved between two page reads is returned once', async () => {
    // book [1, 2, 3, 4]: the second page is read first ([3, 4]); then order 1 is filled and the swap-remove
    // moves id 4 into its slot, so the first page reads [4, 2]
    const p: ActiveOrderPager = {
      count: async () => 4n,
      page: async (_s, offset) => (offset === 0n ? [4n, 2n] : [3n, 4n]),
    };
    assert.deepEqual(await readActiveOrderIds(p, 1n, 2n), [4n, 2n, 3n]);
  });

  test('refuses a page size of 0', async () => {
    await assert.rejects(readActiveOrderIds(pager(range(1)), 1n, 0n), RangeError);
  });
});
