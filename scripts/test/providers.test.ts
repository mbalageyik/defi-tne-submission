import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Address } from 'viem';
import { seededProviders, sellingProviders, type MarketReader, type RestingOrder, type SeriesWindow } from '../lib/providers.js';

const providers = seededProviders();
const addr = (index: number): Address => providers.find((p) => p.index === index)!.address;
const STRANGER = '0x00000000000000000000000000000000000000aa' as Address;

const ask = (maker: Address, extra: Partial<RestingOrder> = {}): RestingOrder => ({ maker, side: 0, source: 0, active: true, remaining: 3n, ...extra });

function reader(now: bigint, series: readonly SeriesWindow[], sellers: Record<string, Address[]>, orders: Record<string, RestingOrder[]>): MarketReader & { readonly orderReads: bigint[] } {
  const orderReads: bigint[] = [];
  return {
    orderReads,
    now: async () => now,
    series: async () => series,
    sellersOf: async (id) => sellers[String(id)] ?? [],
    orders: async (id) => {
      orderReads.push(id);
      return orders[String(id)] ?? [];
    },
  };
}

describe('seededProviders', () => {
  it('are the seven provider accounts of SPEC §9 with their local addresses', () => {
    assert.deepEqual(
      providers.map((p) => p.index),
      [4, 5, 6, 7, 8, 9, 10],
    );
    assert.equal(providers[1]!.name, 'Brightwater DC');
    assert.equal(providers[1]!.address, '0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc');
  });
});

describe('sellingProviders', () => {
  const now = 1_000n;
  const ended: SeriesWindow = { id: 1n, start: 0n, end: 900n };
  const delivering: SeriesWindow = { id: 2n, start: 900n, end: 1_500n };
  const upcoming: SeriesWindow = { id: 3n, start: 1_200n, end: 1_800n };

  it('serves sellers with a position in a delivering or upcoming series, not in an ended one', async () => {
    const r = reader(now, [ended, delivering, upcoming], { '1': [addr(4)], '2': [addr(9)], '3': [addr(5)] }, {});
    const got = await sellingProviders(r, providers);
    assert.deepEqual(
      got.map((p) => p.index),
      [5, 9],
    );
  });

  it('serves makers of resting primary asks in upcoming series only', async () => {
    const r = reader(
      now,
      [delivering, upcoming],
      {},
      {
        '2': [ask(addr(6))], // the series has started: its asks cannot be bought, and are not even read
        '3': [
          ask(addr(7)),
          ask(addr(8), { source: 1 }), // a resale ask is not new capacity
          ask(addr(10), { side: 1 }), // a bid
          ask(addr(4), { active: false }),
          ask(addr(5), { remaining: 0n }),
          ask(STRANGER),
        ],
      },
    );
    const got = await sellingProviders(r, providers);
    assert.deepEqual(
      got.map((p) => p.index),
      [7],
    );
    assert.deepEqual(r.orderReads, [3n]);
  });

  it('keeps candidate order, matches addresses in any case and serves nobody on an empty market', async () => {
    const lower = addr(10).toLowerCase() as Address;
    const r = reader(now, [upcoming], { '3': [lower, addr(4)] }, {});
    assert.deepEqual(
      (await sellingProviders(r, providers)).map((p) => p.index),
      [4, 10],
    );
    assert.deepEqual(await sellingProviders(reader(now, [], {}, {}), providers), []);
  });
});
