/**
 * Candles of a key's prints (src/lib/candles.ts): the index's PrintRecorded events of one key, bucketed
 * by hour of chain time in chain order (open the first print, close the last, volume in dTok); the
 * ranges the chart offers, each only when it adds candles; and the loader over a scripted chain, which
 * keeps the key's prints and reads no block timestamps.
 */
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { indexKey } from '@tne/sdk';
import { candlesInRange, hourlyCandles, loadKeyPrints, offeredRanges, rangeHours, rangeWords, type KeyPrint } from '../src/lib/candles.js';
import { resetLogCache } from '../src/lib/logs.js';
import { ADDR, CONTRACTS, protocol, START } from './fixtures.js';
import { eventLog, scriptedClient } from './scriptedChain.js';

const HOUR = 3_600n;
const P0 = START / HOUR; // the index period of START (4 Dec 2026 11:00 UTC)

const print = (period: bigint, price: bigint, volume: bigint, blockNumber: bigint, logIndex = 0): KeyPrint => ({ period, price, volume, blockNumber, logIndex });

describe('hourly candles', () => {
  it('opens with the first print of the hour and closes with the last, in chain order', () => {
    const candles = hourlyCandles(
      [
        print(P0, 4_820_000n, 600_000n, 12n, 3),
        print(P0, 4_790_000n, 1_200_000n, 11n, 0),
        print(P0, 4_805_000n, 600_000n, 12n, 1),
        print(P0 + 2n, 4_830_000n, 600_000n, 20n),
      ],
      HOUR,
    );
    assert.deepEqual(candles, [
      { t: Number(START), o: 4.79, h: 4.82, l: 4.79, c: 4.82, v: 2_400_000 },
      { t: Number(START + 2n * HOUR), o: 4.83, h: 4.83, l: 4.83, c: 4.83, v: 600_000 },
    ]);
  });

  it('puts a period on the hour it starts in, whatever the period length', () => {
    const half = hourlyCandles([print(P0 * 2n + 1n, 1_000_000n, 1n, 1n), print(P0 * 2n, 2_000_000n, 1n, 2n)], 1_800n);
    assert.equal(half.length, 1);
    assert.deepEqual([half[0]!.t, half[0]!.o, half[0]!.c], [Number(START), 1, 2]);
    assert.deepEqual(hourlyCandles([], HOUR), []);
  });
});

describe('chart ranges', () => {
  const now = Number(START) + 1_800; // 11:30, inside the 11:00 hour
  const at = (hoursAgo: number) => ({ t: Number(START) - hoursAgo * 3_600, o: 1, h: 1, l: 1, c: 1 });

  it('keeps the last hours of chain time, the hour in progress included', () => {
    const candles = [at(30), at(23), at(0)];
    assert.deepEqual(candlesInRange(candles, now, 24).map((c) => c.t), [at(23).t, at(0).t]);
    assert.equal(candlesInRange(candles, now, 72).length, 3);
    assert.equal(rangeHours('3D'), 72);
    assert.equal(rangeWords('1W'), 'the last week');
  });

  it('offers a longer range only when it adds candles', () => {
    assert.deepEqual(offeredRanges([at(1), at(5), at(9)], now), ['24H'], 'nine hours of prints: 3D and 1W would show the same');
    assert.deepEqual(offeredRanges([at(1), at(30)], now), ['24H', '3D']);
    assert.deepEqual(offeredRanges([at(1), at(30), at(100)], now), ['24H', '3D', '1W']);
    assert.deepEqual(offeredRanges([at(30)], now), ['3D'], 'nothing in the last day: the first range offered is the one with prints');
    assert.deepEqual(offeredRanges([at(400)], now), []);
    assert.deepEqual(offeredRanges([], now), []);
  });
});

describe('loadKeyPrints', () => {
  beforeEach(() => resetLogCache());
  const G1 = indexKey(1, 0, 2);
  const G2 = indexKey(2, 1, 2);
  const recorded = (block: bigint, key: string, period: bigint, price: bigint) =>
    eventLog(CONTRACTS.ComputePriceIndex, 'PrintRecorded', block, { key, period, price, volume: 600_000n, buyer: ADDR.indie, seller: ADDR.brightwater, recorder: CONTRACTS.CapacityExchange });

  it("keeps the key's prints, oldest first, and reads no block timestamps", async () => {
    const { client, calls } = scriptedClient({
      head: { number: 40n, timestamp: START + 1_800n },
      reads: { ComputePriceIndex: { periodLength: 3_600n } },
      logs: [recorded(10n, G1, P0 - 1n, 4_800_000n), recorded(11n, G2, P0 - 1n, 2_450_000n), recorded(30n, G1, P0, 4_810_000n)],
    });
    const out = await loadKeyPrints(client, protocol(31337), G1);
    assert.equal(out.periodLength, 3_600n);
    assert.deepEqual(
      out.prints.map((p) => [p.period, p.price, p.volume, p.blockNumber]),
      [
        [P0 - 1n, 4_800_000n, 600_000n, 10n],
        [P0, 4_810_000n, 600_000n, 30n],
      ],
    );
    assert.equal(calls.filter((c) => c === 'getLogs').length, 1);
    // the head, and the scan's end block for the log cache: never a block per print
    assert.ok(calls.filter((c) => c === 'getBlock').length <= 2, calls.join(', '));
  });
});
