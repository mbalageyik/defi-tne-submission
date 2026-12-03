import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { privateKeyToAccount } from 'viem/accounts';
import type { Address } from 'viem';
import { devAccount } from '@tne/sdk';
import { localAccounts, localKey, localProviders, sellingProviders, type LocalProvider, type MarketReader, type ProviderRecord, type RestingOrder, type SeriesWindow } from '../lib/providers.js';

const STRANGER = '0x00000000000000000000000000000000000000aa' as Address;
const at = (index: number): Address => devAccount(index).address;
const provider = (index: number, name: string): LocalProvider => ({ index, name, address: at(index) });

const ask = (maker: Address, extra: Partial<RestingOrder> = {}): RestingOrder => ({ maker, side: 0, source: 0, active: true, remaining: 3n, ...extra });

function reader(
  now: bigint,
  series: readonly SeriesWindow[],
  sellers: Record<string, Address[]>,
  orders: Record<string, RestingOrder[]>,
  providers: readonly ProviderRecord[] = [],
): MarketReader & { readonly orderReads: bigint[] } {
  const orderReads: bigint[] = [];
  return {
    orderReads,
    now: async () => now,
    providers: async () => providers,
    series: async () => series,
    sellersOf: async (id) => sellers[String(id)] ?? [],
    orders: async (id) => {
      orderReads.push(id);
      return orders[String(id)] ?? [];
    },
  };
}

describe('local provider keys', () => {
  it('maps the first test-mnemonic accounts to their indices and gives their keys', () => {
    const accounts = localAccounts(25);
    assert.equal(accounts.size, 25);
    assert.equal(accounts.get('0x9965507d1a55bcc2695c58ba16fb37d819b0a4dc'), 5);
    assert.equal(accounts.get(at(21).toLowerCase()), 21);
    assert.equal(privateKeyToAccount(localKey(21)).address, at(21));
    assert.equal(localKey(1), '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
  });

  it('serves registered providers held by a local key, named by the demo list or their metadata', async () => {
    const r = reader(0n, [], {}, {}, [
      { address: at(21), name: 'Harborline Inference' },
      { address: STRANGER, name: 'Somebody with their own key' },
      { address: at(5), name: 'Metadata name' },
      { address: at(30), name: undefined },
    ]);
    const got = await localProviders(r, localAccounts(32));
    assert.deepEqual(got, [provider(5, 'Brightwater DC'), provider(21, 'Harborline Inference'), provider(30, 'test account #30')]);
  });
});

describe('sellingProviders', () => {
  const now = 1_000n;
  const ended: SeriesWindow = { id: 1n, start: 0n, end: 900n };
  const delivering: SeriesWindow = { id: 2n, start: 900n, end: 1_500n };
  const upcoming: SeriesWindow = { id: 3n, start: 1_200n, end: 1_800n };
  const candidates = [4, 5, 6, 7, 8, 9, 10, 21].map((i) => provider(i, `p${i}`));

  it('serves sellers with a position in a delivering or upcoming series, not in an ended one', async () => {
    const r = reader(now, [ended, delivering, upcoming], { '1': [at(4)], '2': [at(9)], '3': [at(5), at(21)] }, {});
    assert.deepEqual(
      (await sellingProviders(r, candidates)).map((p) => p.index),
      [5, 9, 21],
    );
  });

  it('serves makers of resting primary asks in upcoming series only', async () => {
    const r = reader(
      now,
      [delivering, upcoming],
      {},
      {
        '2': [ask(at(6))], // the series has started: its asks cannot be bought, and are not even read
        '3': [
          ask(at(7)),
          ask(at(8), { source: 1 }), // a resale ask is not new capacity
          ask(at(10), { side: 1 }), // a bid
          ask(at(4), { active: false }),
          ask(at(5), { remaining: 0n }),
          ask(STRANGER),
        ],
      },
    );
    assert.deepEqual(
      (await sellingProviders(r, candidates)).map((p) => p.index),
      [7],
    );
    assert.deepEqual(r.orderReads, [3n]);
  });

  it('keeps candidate order, matches addresses in any case and serves nobody on an empty market', async () => {
    const lower = at(10).toLowerCase() as Address;
    const r = reader(now, [upcoming], { '3': [lower, at(4)] }, {});
    assert.deepEqual(
      (await sellingProviders(r, candidates)).map((p) => p.index),
      [4, 10],
    );
    assert.deepEqual(await sellingProviders(reader(now, [], {}, {}), candidates), []);
    assert.deepEqual(await sellingProviders(r, []), []);
  });
});
