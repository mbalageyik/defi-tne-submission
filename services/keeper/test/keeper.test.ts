/** The keeper loop against an in-memory chain: listing, publication, broadcast, settlement, isolation. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { encodeErrorResult } from 'viem';
import { abis, indexKey } from '@tne/sdk';
import { silentLogger } from '../../shared/log.js';
import { Keeper, settlementFailureReason, type KeeperSettings } from '../src/keeper.js';
import { FakeCore, G2_EUW_D2, G4_EUW_D0, HOUR, KEY_G2, KEY_G4, ManualClock, SELLER_A, SELLER_B, SELLER_C, T0 } from './fakes.js';

const settings = (extra: Partial<KeeperSettings> = {}): KeeperSettings => ({
  listKeys: [G2_EUW_D2, G4_EUW_D0],
  listAhead: 3,
  settleVia: 'direct',
  ...extra,
});

function setup(extra: Partial<KeeperSettings> = {}, chain = new FakeCore()) {
  const clock = new ManualClock();
  const keeper = new Keeper(settings(extra), { core: chain, logger: silentLogger, wallNowMs: clock.now, retryBaseMs: 10_000, retryMaxMs: 60_000 });
  return { chain, clock, keeper };
}

describe('listing hourly series', () => {
  test('keeps the next three hours listed for each key, and adds one per key every hour', async () => {
    const { chain, keeper } = setup();
    const first = await keeper.runTick();
    assert.deepEqual(
      first.listed.map((l) => [l.label, l.start - T0]),
      [
        ['DGT.G2.EUW.D2', HOUR],
        ['DGT.G4.EUW.D0', HOUR],
        ['DGT.G2.EUW.D2', 2n * HOUR],
        ['DGT.G4.EUW.D0', 2n * HOUR],
        ['DGT.G2.EUW.D2', 3n * HOUR],
        ['DGT.G4.EUW.D0', 3n * HOUR],
      ],
    );
    assert.deepEqual(
      first.listed.map((l) => l.seriesId),
      [1n, 2n, 3n, 4n, 5n, 6n],
    );
    const again = await keeper.runTick();
    assert.equal(again.listed.length, 0);
    assert.equal(chain.reads.get('seriesIdOf'), 6, 'listed series are remembered, not looked up again');

    chain.time += HOUR;
    const later = await keeper.runTick();
    assert.deepEqual(
      later.listed.map((l) => [l.label, l.start - T0]),
      [
        ['DGT.G2.EUW.D2', 4n * HOUR],
        ['DGT.G4.EUW.D0', 4n * HOUR],
      ],
    );
    assert.equal(keeper.status().totals.listed, 8);
  });

  test('series someone else listed are skipped; a duplicate race and a passed start are not errors', async () => {
    const { chain, keeper } = setup({ listKeys: [G2_EUW_D2], listAhead: 2 });
    chain.addSeries(G2_EUW_D2, T0 + HOUR);
    chain.failNext.set('createSeries', 'DuplicateSeries');
    const tick = await keeper.runTick();
    assert.deepEqual(tick.listed, []);
    assert.deepEqual(tick.errors, []);
    assert.equal(chain.listedCount, 1);
    chain.failNext.set('createSeries', 'StartInPast');
    chain.time += HOUR;
    const next = await keeper.runTick();
    assert.deepEqual(next.errors, []);
    assert.deepEqual(next.listed, []);
    const retry = await keeper.runTick();
    assert.deepEqual(
      retry.listed.map((l) => l.start - T0),
      [3n * HOUR],
      'not remembered as listed, and no backoff: tried again while its start is ahead',
    );
  });

  test('without LISTER_ROLE nothing is listed, and the role is read again after five minutes', async () => {
    const { chain, clock, keeper } = setup();
    chain.listerRole = false;
    const tick = await keeper.runTick();
    assert.deepEqual(tick.listed, []);
    assert.equal(keeper.status().listing, 'lister-lacks-role');
    assert.equal(chain.reads.get('createSeries'), undefined);
    chain.listerRole = true;
    clock.advance(60_000);
    await keeper.runTick();
    assert.equal(chain.reads.get('listerAllowed'), 1, 'not read again within five minutes');
    clock.advance(5 * 60_000);
    const resumed = await keeper.runTick();
    assert.equal(resumed.listed.length, 6);
    assert.equal(keeper.status().listing, 'enabled');
  });

  test('a role revoked between checks stops listing at the first refusal', async () => {
    const { chain, keeper } = setup();
    await keeper.runTick();
    chain.listerRole = false;
    chain.time += HOUR;
    const tick = await keeper.runTick();
    assert.deepEqual(tick.listed, []);
    assert.equal(keeper.status().listing, 'lister-lacks-role');
    assert.equal(chain.reads.get('createSeries'), 7, 'one refused attempt, then none');
  });

  test('no lister key or nothing ahead disables listing', async () => {
    const chain = new FakeCore();
    chain.listerAddress = undefined;
    const { keeper } = setup({}, chain);
    await keeper.runTick();
    assert.equal(keeper.status().listing, 'no-lister-key');
    assert.equal(chain.listedCount, 0);
    const off = setup({ listAhead: 0 });
    await off.keeper.runTick();
    assert.equal(off.keeper.status().listing, 'disabled');
    assert.equal(off.chain.reads.get('listerAllowed'), undefined);
  });

  test('an unexpected listing failure is retried with backoff', async () => {
    const { chain, clock, keeper } = setup({ listKeys: [G2_EUW_D2], listAhead: 1 });
    chain.failNext.set('createSeries', new Error('connection reset'));
    const tick = await keeper.runTick();
    assert.equal(tick.errors.length, 1);
    assert.equal(tick.errors[0]!.stage, 'list');
    await keeper.runTick();
    assert.equal(chain.reads.get('createSeries'), 1, 'waits for the backoff');
    clock.advance(10_000);
    const retried = await keeper.runTick();
    assert.equal(retried.listed.length, 1);
  });
});

describe('publishing index periods', () => {
  test('publishes every ended period of every known key in sequence and broadcasts each point', async () => {
    const { chain, keeper } = setup({ listAhead: 0 });
    const open = chain.time / HOUR;
    chain.addKey(KEY_G2, open - 3n);
    chain.addKey(KEY_G4, open - 1n);
    const tick = await keeper.runTick();
    assert.deepEqual(
      tick.published.map((p) => [p.label, open - p.period]),
      [
        ['DGT.G2.EUW.D2', 3n],
        ['DGT.G4.EUW.D0', 1n],
        ['DGT.G2.EUW.D2', 2n],
        ['DGT.G2.EUW.D2', 1n],
      ],
    );
    assert.deepEqual(
      chain.writes.filter((w) => w.startsWith('publish') || w.startsWith('broadcast')),
      [
        `publish:G2:${open - 3n}`,
        'broadcast:G2',
        `publish:G4:${open - 1n}`,
        'broadcast:G4',
        `publish:G2:${open - 2n}`,
        'broadcast:G2',
        `publish:G2:${open - 1n}`,
        'broadcast:G2',
      ],
    );
    assert.equal(tick.broadcasts, 4);
    assert.equal(tick.more, false);
    assert.equal((await keeper.runTick()).published.length, 0, 'the open period waits until it ends');
    chain.time += HOUR;
    assert.deepEqual(
      (await keeper.runTick()).published.map((p) => p.period),
      [open, open],
    );
  });

  test('a period that ended moments ago waits for the safety margin', async () => {
    const { chain, keeper } = setup({ listAhead: 0, marginSeconds: 5 });
    chain.time = T0 + 3n;
    chain.addKey(KEY_G2, T0 / HOUR - 1n);
    assert.equal((await keeper.runTick()).published.length, 0);
    chain.time = T0 + 5n;
    assert.equal((await keeper.runTick()).published.length, 1);
  });

  test('a long backlog is published over several ticks, each asking for the next at once', async () => {
    const { chain, keeper } = setup({ listAhead: 0, maxPublishPerTick: 4 });
    const open = chain.time / HOUR;
    chain.addKey(KEY_G2, open - 10n);
    const first = await keeper.runTick();
    assert.equal(first.published.length, 4);
    assert.equal(first.more, true);
    await keeper.runTick();
    const third = await keeper.runTick();
    assert.equal(third.published.length, 2);
    assert.equal(third.more, false);
    assert.equal(chain.publishedThrough(KEY_G2), open - 1n);
  });

  test('a period published by someone else meanwhile is not an error', async () => {
    const { chain, keeper } = setup({ listAhead: 0 });
    const open = chain.time / HOUR;
    chain.addKey(KEY_G2, open - 2n);
    chain.publishElsewhere(KEY_G2);
    chain.failNext.set('keyProgress', new Error('stale read'));
    // the stale keyInfo read fails this tick's publish stage; the next tick reads fresh state
    const failed = await keeper.runTick();
    assert.equal(failed.errors[0]!.stage, 'publish');
    const tick = await keeper.runTick();
    assert.deepEqual(tick.errors, []);
    assert.deepEqual(
      tick.published.map((p) => p.period),
      [open - 1n],
    );
  });

  test('a race on the same period stops that key for the tick without an error', async () => {
    const { chain, keeper } = setup({ listAhead: 0 });
    const open = chain.time / HOUR;
    chain.addKey(KEY_G2, open - 2n);
    chain.addKey(KEY_G4, open - 1n);
    chain.failNext.set('publish', 'AlreadyPublished');
    const tick = await keeper.runTick();
    assert.deepEqual(tick.errors, []);
    assert.deepEqual(
      tick.published.map((p) => p.key),
      [KEY_G4],
    );
    const next = await keeper.runTick();
    assert.deepEqual(
      next.published.map((p) => p.period),
      [open - 2n, open - 1n],
    );
  });

  test('an unexpected publish failure backs off that key only', async () => {
    const { chain, clock, keeper } = setup({ listAhead: 0 });
    const open = chain.time / HOUR;
    chain.addKey(KEY_G2, open - 1n);
    chain.addKey(KEY_G4, open - 1n);
    chain.failNext.set('publish', new Error('execution reverted: out of gas'));
    const tick = await keeper.runTick();
    assert.equal(tick.errors.length, 1);
    assert.deepEqual(
      tick.published.map((p) => p.key),
      [KEY_G4],
    );
    assert.equal((await keeper.runTick()).published.length, 0, 'G2 waits for its backoff');
    clock.advance(10_000);
    assert.deepEqual(
      (await keeper.runTick()).published.map((p) => p.key),
      [KEY_G2],
    );
  });

  test('without permission to broadcast, broadcasting pauses, publishing goes on, and it is tried again 5 min later', async () => {
    const { chain, clock, keeper } = setup({ listAhead: 0 });
    chain.broadcasterAllowed = false;
    chain.addKey(KEY_G2, chain.time / HOUR - 2n);
    const tick = await keeper.runTick();
    assert.equal(tick.published.length, 2);
    assert.equal(tick.broadcasts, 0);
    assert.equal(chain.reads.get('broadcast'), 1);
    assert.equal(keeper.status().broadcast, 'keeper-lacks-role');

    chain.broadcasterAllowed = true;
    chain.time += HOUR;
    clock.advance(60_000);
    assert.equal((await keeper.runTick()).broadcasts, 0, 'still paused one minute later');
    assert.equal(chain.reads.get('broadcast'), 1);

    chain.time += HOUR;
    clock.advance(5 * 60_000);
    const resumed = await keeper.runTick();
    assert.equal(resumed.published.length, 1);
    assert.equal(resumed.broadcasts, 1);
    assert.equal(keeper.status().broadcast, 'enabled');
  });

  test('a broadcaster without a mirror pauses broadcasting until it has one', async () => {
    const { chain, clock, keeper } = setup({ listAhead: 0 });
    chain.broadcastDestinationSet = false;
    chain.addKey(KEY_G2, chain.time / HOUR - 2n);
    const tick = await keeper.runTick();
    assert.deepEqual([tick.published.length, tick.broadcasts, tick.errors.length], [2, 0, 0]);
    assert.equal(chain.reads.get('broadcast'), 1, 'one attempt, then paused');
    assert.equal(keeper.status().broadcast, 'destination-not-set');

    chain.broadcastDestinationSet = true;
    chain.time += HOUR;
    clock.advance(5 * 60_000);
    assert.equal((await keeper.runTick()).broadcasts, 1);
    assert.equal(keeper.status().broadcast, 'enabled');
  });

  test('a point someone else broadcast first is not an error', async () => {
    const { chain, keeper } = setup({ listAhead: 0 });
    chain.addKey(KEY_G2, chain.time / HOUR - 2n);
    chain.failNext.set('broadcast', 'AlreadyBroadcast');
    const tick = await keeper.runTick();
    assert.deepEqual([tick.published.length, tick.broadcasts, tick.errors.length], [2, 1, 0]);
    assert.equal(keeper.status().broadcast, 'enabled');
  });

  test('a failed broadcast is reported and the next point is broadcast again', async () => {
    const { chain, keeper } = setup({ listAhead: 0 });
    chain.addKey(KEY_G2, chain.time / HOUR - 2n);
    chain.failNext.set('broadcast', new Error('messenger fee'));
    const tick = await keeper.runTick();
    assert.equal(tick.published.length, 2);
    assert.equal(tick.broadcasts, 1);
    assert.match(tick.errors[0]!.message, /messenger fee/);
  });

  test('no IndexBroadcaster, or KEEPER_BROADCAST off: publish only', async () => {
    const chain = new FakeCore();
    chain.hasBroadcaster = false;
    chain.addKey(KEY_G2, chain.time / HOUR - 1n);
    const { keeper } = setup({ listAhead: 0 }, chain);
    const tick = await keeper.runTick();
    assert.equal(tick.published.length, 1);
    assert.equal(chain.reads.get('broadcast'), undefined);
    assert.equal(keeper.status().broadcast, 'not-deployed');
    const off = setup({ listAhead: 0, broadcast: false });
    off.chain.addKey(KEY_G2, off.chain.time / HOUR - 1n);
    await off.keeper.runTick();
    assert.equal(off.chain.reads.get('broadcast'), undefined);
    assert.equal(off.keeper.status().broadcast, 'disabled');
  });
});

describe('settling sellers directly', () => {
  /** A series that ended at T0 + 1 h with sellers A (reported), B (no report) and C (reported). */
  function endedSeries(chain: FakeCore): bigint {
    const id = chain.addSeries(G2_EUW_D2, T0);
    for (const s of [SELLER_A, SELLER_B, SELLER_C]) chain.addSeller(id, s);
    chain.addReport(id, SELLER_A);
    chain.addReport(id, SELLER_C);
    return id;
  }

  test('reported sellers settle when the window ends, the rest after the grace', async () => {
    const { chain, keeper } = setup({ listAhead: 0 });
    const id = endedSeries(chain);
    assert.deepEqual((await keeper.runTick()).settled, [], 'the window has not ended');
    chain.time = T0 + HOUR + 10n;
    const atEnd = await keeper.runTick();
    assert.deepEqual(
      atEnd.settled.map((s) => [s.seriesId, s.seller, s.via]),
      [
        [id, SELLER_A, 'direct'],
        [id, SELLER_C, 'direct'],
      ],
    );
    chain.time = T0 + 2n * HOUR + 10n;
    const afterGrace = await keeper.runTick();
    assert.deepEqual(
      afterGrace.settled.map((s) => s.seller),
      [SELLER_B],
    );
    await keeper.runTick();
    assert.equal(keeper.status().settleCursor, 2n, 'the settled series is behind the cursor');
    const reads = chain.reads.get('seriesBook');
    await keeper.runTick();
    assert.equal(chain.reads.get('seriesBook'), reads, 'done series are not read again');
  });

  test('series without sellers are passed over once ended; open series do not hold the cursor back for later ones', async () => {
    const { chain, keeper } = setup({ listAhead: 0 });
    const empty = chain.addSeries(G2_EUW_D2, T0 - HOUR);
    const open = chain.addSeries(G2_EUW_D2, T0 + 5n * HOUR);
    chain.addSeller(open, SELLER_A);
    const ended = endedSeries(chain);
    chain.time = T0 + 2n * HOUR + 10n;
    const tick = await keeper.runTick();
    assert.deepEqual(new Set(tick.settled.map((s) => s.seriesId)), new Set([ended]));
    assert.equal(keeper.status().settleCursor, open, 'the cursor stops at the first series still open');
    assert.equal(empty, 1n);
  });

  test('settled elsewhere, or a report still pending on chain, is not an error', async () => {
    const { chain, keeper } = setup({ listAhead: 0 });
    const id = endedSeries(chain);
    chain.time = T0 + HOUR + 10n;
    chain.failNext.set('settleSeller', 'AlreadySettled');
    const tick = await keeper.runTick();
    assert.deepEqual(tick.errors, []);
    assert.deepEqual(
      tick.settled.map((s) => s.seller),
      [SELLER_C],
    );
    chain.settleElsewhere(id, SELLER_A);
    chain.time = T0 + 2n * HOUR + 10n;
    chain.failNext.set('settleSeller', 'ReportPending');
    const pending = await keeper.runTick();
    assert.deepEqual(pending.errors, []);
    assert.deepEqual(pending.settled, []);
    assert.deepEqual(
      (await keeper.runTick()).settled.map((s) => s.seller),
      [SELLER_B],
    );
  });

  test('an unexpected settlement failure is retried after its backoff, other sellers go on', async () => {
    const { chain, clock, keeper } = setup({ listAhead: 0 });
    const id = endedSeries(chain);
    chain.time = T0 + HOUR + 10n;
    chain.failingPairs.set(`${id}:${SELLER_A.toLowerCase()}`, { name: 'InsufficientCover' });
    const tick = await keeper.runTick();
    assert.deepEqual(
      tick.settled.map((s) => s.seller),
      [SELLER_C],
    );
    assert.equal(tick.errors.length, 1);
    assert.match(tick.errors[0]!.message, /InsufficientCover/);
    chain.failingPairs.clear();
    assert.deepEqual((await keeper.runTick()).settled, [], 'waits for the backoff');
    clock.advance(10_000);
    assert.deepEqual(
      (await keeper.runTick()).settled.map((s) => s.seller),
      [SELLER_A],
    );
  });

  test('at most maxSettlePerTick settlements per tick; the rest follow at once', async () => {
    const { chain, keeper } = setup({ listAhead: 0, maxSettlePerTick: 2 });
    endedSeries(chain);
    chain.time = T0 + 2n * HOUR + 10n;
    const first = await keeper.runTick();
    assert.equal(first.settled.length, 2);
    assert.equal(first.more, true);
    const second = await keeper.runTick();
    assert.equal(second.settled.length, 1);
    assert.equal(second.more, false);
  });
});

describe('settling sellers through SettlementKeeper', () => {
  test('checkUpkeep from the first unsettled series, then performUpkeep', async () => {
    const { chain, keeper } = setup({ listAhead: 0, settleVia: 'upkeep' });
    const done = chain.addSeries(G2_EUW_D2, T0 - 2n * HOUR);
    const id = chain.addSeries(G2_EUW_D2, T0);
    for (const s of [SELLER_A, SELLER_B]) chain.addSeller(id, s);
    chain.addReport(id, SELLER_A);
    chain.time = T0 + HOUR + 10n;
    const tick = await keeper.runTick();
    assert.deepEqual(
      tick.settled.map((s) => [s.seriesId, s.seller, s.via]),
      [[id, SELLER_A, 'upkeep']],
    );
    assert.equal(tick.upkeeps, 1);
    assert.deepEqual(chain.upkeepChecks[0], { from: id, to: 0n, maxItems: 20 });
    assert.equal(chain.reads.get('settleSeller'), undefined, 'no direct settlement');
    assert.equal(done, 1n);
    chain.time = T0 + 2n * HOUR + 10n;
    assert.deepEqual(
      (await keeper.runTick()).settled.map((s) => s.seller),
      [SELLER_B],
    );
    const checks = chain.upkeepChecks.length;
    await keeper.runTick();
    assert.equal(chain.upkeepChecks.length, checks, 'nothing pending: checkUpkeep is not called');
  });

  test('pages of maxItems pairs until the upkeep is done', async () => {
    const { chain, keeper } = setup({ listAhead: 0, settleVia: 'upkeep', upkeepMaxItems: 2 });
    const a = chain.addSeries(G2_EUW_D2, T0);
    const b = chain.addSeries(G4_EUW_D0, T0);
    for (const s of [SELLER_A, SELLER_B, SELLER_C]) chain.addSeller(a, s);
    chain.addSeller(b, SELLER_A);
    chain.time = T0 + 2n * HOUR + 10n;
    const tick = await keeper.runTick();
    assert.equal(tick.upkeeps, 2);
    assert.equal(tick.settled.length, 4);
    // two full pages, then a check that finds nothing left
    assert.deepEqual(
      chain.upkeepChecks.map((c) => c.maxItems),
      [2, 2, 2],
    );
  });

  test('settlements reverting inside performUpkeep are named; an upkeep that settles nothing backs off', async () => {
    const { chain, clock, keeper } = setup({ listAhead: 0, settleVia: 'upkeep' });
    const id = chain.addSeries(G2_EUW_D2, T0);
    chain.addSeller(id, SELLER_A);
    chain.time = T0 + 2n * HOUR + 10n;
    chain.failingPairs.set(`${id}:${SELLER_A.toLowerCase()}`, { name: 'NoPosition', args: [id, SELLER_A] });
    const tick = await keeper.runTick();
    assert.deepEqual(tick.settled, []);
    assert.equal(tick.upkeepFailures, 1);
    assert.match(tick.errors[0]!.message, new RegExp(`settleSeller\\(${id}, ${SELLER_A}\\) failed in performUpkeep: NoPosition\\(${id}, ${SELLER_A}\\)`, 'i'));
    await keeper.runTick();
    assert.equal(chain.upkeepChecks.length, 1, 'backing off');
    chain.failingPairs.clear();
    clock.advance(10_000);
    assert.equal((await keeper.runTick()).settled.length, 1);
  });

  test('upkeep mode needs a SettlementKeeper', () => {
    const chain = new FakeCore();
    chain.hasUpkeep = false;
    assert.throws(() => setup({ settleVia: 'upkeep' }, chain), /needs a SettlementKeeper/);
  });
});

describe('the loop', () => {
  test('a failing stage does not stop the others', async () => {
    const { chain, keeper } = setup({ listKeys: [G2_EUW_D2], listAhead: 1 });
    chain.addKey(KEY_G2, chain.time / HOUR - 1n);
    const id = chain.addSeries(G4_EUW_D0, T0 - HOUR);
    chain.addSeller(id, SELLER_A);
    chain.addReport(id, SELLER_A);
    chain.failNext.set('indexKeys', new Error('RPC timeout'));
    const tick = await keeper.runTick();
    assert.deepEqual(
      tick.errors.map((e) => [e.stage, e.message]),
      [['publish', 'RPC timeout']],
    );
    assert.equal(tick.listed.length, 1);
    assert.equal(tick.settled.length, 1);
  });

  test('calls during a tick share one more tick after it', async () => {
    const { chain, keeper } = setup({ listAhead: 0 });
    chain.addKey(KEY_G2, chain.time / HOUR - 1n);
    const a = keeper.runTick();
    const b = keeper.runTick();
    const c = keeper.runTick();
    assert.equal(b, c);
    const [ra, rb] = await Promise.all([a, b]);
    assert.equal(ra.published.length, 1);
    assert.equal(rb.published.length, 0);
    assert.equal(keeper.status().ticks, 2);
  });

  test('start ticks at once and on the interval; stop waits for the running tick', async () => {
    const { chain, keeper } = setup({ listAhead: 0 });
    keeper.start(20);
    await new Promise((r) => setTimeout(r, 120));
    await keeper.stop();
    const ticks = keeper.status().ticks;
    assert.ok(ticks >= 2, `ticked ${ticks} times`);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(keeper.status().ticks, ticks, 'no tick after stop');
    assert.ok((chain.reads.get('now') ?? 0) >= ticks);
  });

  test('status reports totals, the last tick and the stage states', async () => {
    const { chain, keeper } = setup({ listKeys: [G2_EUW_D2], listAhead: 1 });
    chain.addKey(indexKey(1, 0, 2), chain.time / HOUR - 1n);
    await keeper.runTick();
    const s = keeper.status();
    assert.deepEqual(s.totals, { listed: 1, published: 1, broadcasts: 1, settled: 0, relayed: 0, errors: 0 });
    assert.equal(s.lastTick?.published[0]?.label, 'DGT.G1.USE.D2');
    assert.equal(s.settleVia, 'direct');
    assert.equal(s.relayPending, undefined);
    assert.equal(s.running, false);
  });
});

describe('settlement failure reasons', () => {
  test('revert data of SettlementFailed is decoded to the error name and arguments', () => {
    const data = encodeErrorResult({ abi: abis.CapacityExchange, errorName: 'WindowNotEnded', args: [7n] });
    assert.equal(settlementFailureReason(data), 'WindowNotEnded(7)');
    const generic = encodeErrorResult({ abi: [{ type: 'error', name: 'Error', inputs: [{ name: 'message', type: 'string' }] }], errorName: 'Error', args: ['boom'] });
    assert.equal(settlementFailureReason(generic), 'Error(boom)');
    assert.equal(settlementFailureReason('0x'), 'reverted without a reason');
    assert.equal(settlementFailureReason('0xdeadbeef'), 'unknown revert data 0xdeadbeef');
  });
});
