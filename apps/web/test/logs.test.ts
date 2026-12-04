/** Chunked log scanning with the incremental, reset-aware cache (lib/logs.ts). */
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Hex } from 'viem';
import { capacityExchangeAbi } from '@tne/sdk';
import { blockTimestamps, chunkSizeFor, eventsOf, readLogs, resetLogCache, scanChunked, type EventLog, type LogClient } from '../src/lib/logs.js';
import { CONTRACTS } from './fixtures.js';

describe('scanChunked', () => {
  it('splits the range into chunks and keeps block order', async () => {
    const calls: [bigint, bigint][] = [];
    const out = await scanChunked(
      async (a, b) => {
        calls.push([a, b]);
        return [a];
      },
      0n,
      24n,
      { chunk: 10n, concurrency: 3 },
    );
    assert.deepEqual(
      calls.sort((x, y) => Number(x[0] - y[0])),
      [
        [0n, 9n],
        [10n, 19n],
        [20n, 24n],
      ],
    );
    assert.deepEqual(out, [0n, 10n, 20n]);
  });

  it('halves a chunk the RPC rejects as too large', async () => {
    const calls: [bigint, bigint][] = [];
    const out = await scanChunked(
      async (a, b) => {
        calls.push([a, b]);
        if (b - a + 1n > 4n) throw new Error('query returned more than 10000 results');
        return [`${a}-${b}`];
      },
      0n,
      15n,
      { chunk: 16n },
    );
    assert.deepEqual(out, ['0-3', '4-7', '8-11', '12-15']);
    assert.equal(calls.length, 7);
  });

  it('rethrows other errors and errors at the minimum chunk', async () => {
    await assert.rejects(
      scanChunked(
        async () => {
          throw new Error('connection refused');
        },
        0n,
        9n,
        { chunk: 10n },
      ),
      /connection refused/,
    );
    await assert.rejects(
      scanChunked(
        async () => {
          throw new Error('block range too large');
        },
        0n,
        3n,
        { chunk: 4n, minChunk: 2n },
      ),
      /too large/,
    );
  });

  it('returns nothing for an empty range and refuses a zero chunk', async () => {
    assert.deepEqual(await scanChunked(async () => [1], 5n, 4n, { chunk: 10n }), []);
    await assert.rejects(scanChunked(async () => [1], 0n, 4n, { chunk: 0n }), RangeError);
  });

  it('uses wide chunks on local chains and 2,000 blocks elsewhere', () => {
    assert.equal(chunkSizeFor(31337), 100_000n);
    assert.equal(chunkSizeFor(43113), 2_000n);
  });
});

describe('eventsOf', () => {
  it('finds ABI events by name and refuses unknown names', () => {
    assert.deepEqual(
      eventsOf(capacityExchangeAbi, ['Trade']).map((e) => e.name),
      ['Trade'],
    );
    assert.throws(() => eventsOf(capacityExchangeAbi, ['Nope']), /no event Nope/);
  });
});

/** A fake chain: blocks with hashes, Trade logs at given blocks, and call counters. */
function fakeChain(head: bigint, logBlocks: readonly bigint[], salt = 'a') {
  const calls = { getLogs: [] as [bigint, bigint][], getBlock: 0 };
  const hash = (n: bigint): Hex => `0x${salt.repeat(2)}${n.toString(16).padStart(62, '0')}` as Hex;
  const client: LogClient & { head: bigint } = {
    head,
    async getBlockNumber() {
      return client.head;
    },
    async getBlock({ blockNumber }) {
      calls.getBlock++;
      if (blockNumber > client.head) throw new Error(`no block ${blockNumber}`);
      return { hash: hash(blockNumber), timestamp: 1_000n + blockNumber * 2n, number: blockNumber };
    },
    async getLogs({ fromBlock, toBlock }) {
      calls.getLogs.push([fromBlock, toBlock]);
      return logBlocks
        .filter((b) => b >= fromBlock && b <= toBlock)
        .map(
          (b): EventLog => ({
            eventName: 'Trade',
            args: { seriesId: 1n, at: b },
            address: CONTRACTS.CapacityExchange,
            blockNumber: b,
            blockHash: hash(b),
            logIndex: 0,
            transactionHash: hash(b),
          }),
        );
    },
  };
  return { client, calls };
}

const params = (toBlock: bigint) => ({
  chainId: 31337,
  address: CONTRACTS.CapacityExchange,
  abi: capacityExchangeAbi,
  eventNames: ['Trade'],
  fromBlock: 1n,
  toBlock,
});

describe('readLogs', () => {
  beforeEach(() => resetLogCache());

  it('scans from the deployment block, then only the new blocks', async () => {
    const { client, calls } = fakeChain(10n, [3n, 7n, 12n]);
    const first = await readLogs(client, params(10n));
    assert.deepEqual(
      first.map((l) => l.blockNumber),
      [3n, 7n],
    );
    client.head = 15n;
    const second = await readLogs(client, params(15n));
    assert.deepEqual(
      second.map((l) => l.blockNumber),
      [3n, 7n, 12n],
    );
    assert.deepEqual(calls.getLogs, [
      [1n, 10n],
      [11n, 15n],
    ]);
  });

  it('shares one scan between concurrent callers', async () => {
    const { client, calls } = fakeChain(10n, [3n]);
    const [a, b] = await Promise.all([readLogs(client, params(10n)), readLogs(client, params(10n))]);
    assert.equal(a, b);
    assert.equal(calls.getLogs.length, 1);
  });

  it('starts over when the chain no longer has the block it stopped at (a restarted devnet)', async () => {
    const before = fakeChain(10n, [3n, 7n], 'a');
    await readLogs(before.client, params(10n));
    const after = fakeChain(12n, [5n], 'b');
    const logs = await readLogs(after.client, params(12n));
    assert.deepEqual(
      logs.map((l) => l.blockNumber),
      [5n],
    );
    assert.deepEqual(after.calls.getLogs, [[1n, 12n]]);
  });

  it('starts over when the chain is shorter than the last scan', async () => {
    const before = fakeChain(10n, [3n, 7n], 'a');
    await readLogs(before.client, params(10n));
    const after = fakeChain(4n, [2n], 'a');
    const logs = await readLogs(after.client, params(4n));
    assert.deepEqual(
      logs.map((l) => l.blockNumber),
      [2n],
    );
  });
});

describe('blockTimestamps', () => {
  beforeEach(() => resetLogCache());

  it('reads each block once and caches it per chain', async () => {
    const { client, calls } = fakeChain(20n, []);
    const first = await blockTimestamps(client, 31337, [5n, 6n, 5n]);
    assert.equal(first.get(5n), 1_010n);
    assert.equal(first.get(6n), 1_012n);
    assert.equal(calls.getBlock, 2);
    await blockTimestamps(client, 31337, [6n]);
    assert.equal(calls.getBlock, 2);
    await blockTimestamps(client, 43113, [6n]);
    assert.equal(calls.getBlock, 3);
  });
});
