import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DeliveryWindow, indexKey } from '@tne/sdk';
import { advanceCursor, dueSellers, firstOpenPeriod, graceEndsAt, hourlyTargets, publishPlan, RetryGate, scanRanges, seriesDone } from '../src/plan.js';
import { G2_EUW_D2, G4_EUW_D0, HOUR, SELLER_A, SELLER_B, SELLER_C, T0 } from './fakes.js';

describe('hourly listing targets', () => {
  test('the next N whole hours after now, for every key, ordered by start', () => {
    const targets = hourlyTargets(T0 + 600n, [G2_EUW_D2, G4_EUW_D0], 3);
    assert.deepEqual(
      targets.map((t) => [t.label, t.start - T0]),
      [
        ['DGT.G2.EUW.D2', HOUR],
        ['DGT.G4.EUW.D0', HOUR],
        ['DGT.G2.EUW.D2', 2n * HOUR],
        ['DGT.G4.EUW.D0', 2n * HOUR],
        ['DGT.G2.EUW.D2', 3n * HOUR],
        ['DGT.G4.EUW.D0', 3n * HOUR],
      ],
    );
    for (const t of targets) {
      assert.equal(t.window, DeliveryWindow.H);
      assert.equal(t.end - t.start, HOUR);
    }
  });

  test('an hour starting within the lead time is skipped; exactly on the hour counts as started', () => {
    // 59:30 past T0: the next hour starts in 30 s (< 60 s lead), so listing starts one hour later
    assert.equal(hourlyTargets(T0 + HOUR - 30n, [G2_EUW_D2], 1)[0]!.start, T0 + 2n * HOUR);
    // 61 s before the hour: still listed
    assert.equal(hourlyTargets(T0 + HOUR - 61n, [G2_EUW_D2], 1)[0]!.start, T0 + HOUR);
    // on the hour boundary itself: that hour has begun; the next one is the first target
    assert.equal(hourlyTargets(T0, [G2_EUW_D2], 1)[0]!.start, T0 + HOUR);
    assert.equal(hourlyTargets(T0, [G2_EUW_D2], 1, 0n)[0]!.start, T0 + HOUR);
  });

  test('nothing to list without keys or with zero ahead', () => {
    assert.deepEqual(hourlyTargets(T0, [], 3), []);
    assert.deepEqual(hourlyTargets(T0, [G2_EUW_D2], 0), []);
  });
});

describe('index publication plan', () => {
  const k1 = indexKey(2, 1, 2);
  const k2 = indexKey(4, 1, 0);
  const k3 = indexKey(1, 0, 2);

  test('the open period is floor(now / length)', () => {
    assert.equal(firstOpenPeriod(T0, HOUR), T0 / HOUR);
    assert.equal(firstOpenPeriod(T0 + HOUR - 1n, HOUR), T0 / HOUR);
    assert.equal(firstOpenPeriod(-5n, HOUR), 0n);
    assert.throws(() => firstOpenPeriod(T0, 0n), RangeError);
  });

  test('every ended period from nextPeriod on, interleaved across keys, unknown keys skipped', () => {
    const plan = publishPlan(
      [
        { key: k1, known: true, nextPeriod: 10n },
        { key: k2, known: true, nextPeriod: 12n },
        { key: k3, known: false, nextPeriod: 0n },
      ],
      13n,
      100,
    );
    assert.deepEqual(
      plan.items.map((i) => [i.key, i.period]),
      [
        [k1, 10n],
        [k2, 12n],
        [k1, 11n],
        [k1, 12n],
      ],
    );
    assert.equal(plan.backlog, 4n);
  });

  test('the cap keeps the sequence per key and every key advances', () => {
    const plan = publishPlan(
      [
        { key: k1, known: true, nextPeriod: 0n },
        { key: k2, known: true, nextPeriod: 5n },
      ],
      1_000n,
      5,
    );
    assert.deepEqual(
      plan.items.map((i) => [i.key, i.period]),
      [
        [k1, 0n],
        [k2, 5n],
        [k1, 1n],
        [k2, 6n],
        [k1, 2n],
      ],
    );
    assert.equal(plan.backlog, 1_000n + 995n);
  });

  test('up to date keys and a zero cap plan nothing', () => {
    assert.deepEqual(publishPlan([{ key: k1, known: true, nextPeriod: 13n }], 13n, 10).items, []);
    assert.deepEqual(publishPlan([{ key: k1, known: true, nextPeriod: 3n }], 13n, 0), { items: [], backlog: 10n });
  });
});

describe('settlement rules', () => {
  const end = T0 + HOUR;
  const grace = HOUR;
  const sellers = [
    { seller: SELLER_A, settled: false, reported: true },
    { seller: SELLER_B, settled: false, reported: false },
    { seller: SELLER_C, settled: true, reported: true },
  ];

  test('nobody is due before the window ends', () => {
    assert.deepEqual(dueSellers(end, grace, end - 1n, sellers), []);
  });

  test('reported sellers are due once the window ends; the rest once the grace has passed', () => {
    assert.deepEqual(dueSellers(end, grace, end, sellers), [SELLER_A]);
    assert.deepEqual(dueSellers(end, grace, end + grace - 1n, sellers), [SELLER_A]);
    assert.deepEqual(dueSellers(end, grace, end + grace, sellers), [SELLER_A, SELLER_B]);
    assert.equal(graceEndsAt(end, grace), end + grace);
  });

  test('a series is done once ended with every seller settled (or none at all)', () => {
    assert.equal(seriesDone(end, end - 1n, 0, 0), false);
    assert.equal(seriesDone(end, end, 0, 0), true);
    assert.equal(seriesDone(end, end, 3, 2), false);
    assert.equal(seriesDone(end, end, 3, 3), true);
  });

  test('the cursor moves past contiguous done series only', () => {
    const done = new Set([1n, 2n, 4n]);
    assert.equal(advanceCursor(1n, done), 3n);
    assert.deepEqual([...done], [4n]);
    done.add(3n);
    assert.equal(advanceCursor(3n, done), 5n);
    assert.equal(done.size, 0);
  });
});

describe('log scan ranges', () => {
  test('consecutive ranges of at most `span` blocks, within the budget', () => {
    assert.deepEqual(scanRanges(10n, 14n, 2n, 100n), [
      { fromBlock: 10n, toBlock: 11n },
      { fromBlock: 12n, toBlock: 13n },
      { fromBlock: 14n, toBlock: 14n },
    ]);
    assert.deepEqual(scanRanges(10n, 1_000n, 2n, 5n), [
      { fromBlock: 10n, toBlock: 11n },
      { fromBlock: 12n, toBlock: 13n },
      { fromBlock: 14n, toBlock: 14n },
    ]);
    assert.deepEqual(scanRanges(10n, 9n, 2n, 5n), []);
    assert.throws(() => scanRanges(1n, 2n, 0n, 5n), RangeError);
  });
});

describe('retry gate', () => {
  test('backoff doubles per consecutive failure up to the cap; success forgets', () => {
    const gate = new RetryGate(1_000, 5_000);
    assert.equal(gate.ready('a', 0), true);
    assert.equal(gate.failure('a', 0), 1);
    assert.equal(gate.ready('a', 999), false);
    assert.equal(gate.ready('a', 1_000), true);
    gate.failure('a', 1_000); // 2 s
    assert.equal(gate.ready('a', 2_999), false);
    assert.equal(gate.ready('a', 3_000), true);
    gate.failure('a', 3_000); // 4 s
    gate.failure('a', 7_000); // capped at 5 s
    assert.equal(gate.failures('a'), 4);
    assert.equal(gate.ready('a', 11_999), false);
    assert.equal(gate.ready('a', 12_000), true);
    assert.equal(gate.ready('b', 0), true);
    gate.success('a');
    assert.equal(gate.failures('a'), 0);
    assert.equal(gate.size, 0);
    assert.throws(() => new RetryGate(0, 10), RangeError);
  });
});
