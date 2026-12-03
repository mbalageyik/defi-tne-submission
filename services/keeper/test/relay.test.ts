/** The ICM relay between two mock messengers: scanning, delivery, persistence, retries. */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { encodeAbiParameters, type Address, type Hex } from 'viem';
import { devAccount } from '@tne/sdk';
import { silentLogger } from '../../shared/log.js';
import { Keeper } from '../src/keeper.js';
import { parseRelayState, Relay, RelayStore, type RelayOptions } from '../src/relay.js';
import { FakeCore, FakeMessenger, HOUR, KEY_G2, ManualClock } from './fakes.js';

const L1_ID = `0x${'aa'.repeat(32)}` as Hex;
const CCHAIN_ID = `0x${'cc'.repeat(32)}` as Hex;
const OTHER_ID = `0x${'ee'.repeat(32)}` as Hex;
const MIRROR = devAccount(18).address;
const BROADCASTER = devAccount(19).address;
const HOME = devAccount(20).address;
const REMOTE = devAccount(21).address;

const point = (period: bigint): Hex => encodeAbiParameters([{ type: 'uint8' }, { type: 'bytes32' }, { type: 'uint64' }], [1, KEY_G2, period]);

describe('ICM relay', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tne-keeper-relay-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  let n = 0;

  function setup(extra: Partial<RelayOptions> = {}) {
    const file = join(dir, `relay-${++n}.json`);
    const l1 = new FakeMessenger(202612, L1_ID, devAccount(22).address, 10n);
    const c = new FakeMessenger(31337, CCHAIN_ID, devAccount(23).address, 3n);
    const clock = new ManualClock();
    const make = (): Relay =>
      new Relay({ endpoints: [l1, c], store: new RelayStore(file), logger: silentLogger, wallNowMs: clock.now, retryBaseMs: 1_000, ...extra });
    return { file, l1, c, clock, relay: make(), make };
  }

  test('delivers messages both ways with the source blockchain ID, oldest first, each once', async () => {
    const { l1, c, relay } = setup();
    const m1 = l1.send(CCHAIN_ID, MIRROR, point(1n), BROADCASTER);
    const m2 = l1.send(CCHAIN_ID, MIRROR, point(2n), BROADCASTER);
    const back = c.send(L1_ID, REMOTE, '0x02', HOME);
    l1.send(OTHER_ID, MIRROR, '0x01', BROADCASTER); // for a third chain: ignored
    const tick = await relay.tick();
    assert.deepEqual(
      tick.delivered.map((d) => [d.messageID, d.fromChainId, d.toChainId]),
      [
        [back, 31337, 202612],
        [m1, 202612, 31337],
        [m2, 202612, 31337],
      ],
    );
    assert.deepEqual(c.delivered.get(m1), { sourceBlockchainID: L1_ID, originSender: BROADCASTER, destination: MIRROR, message: point(1n) });
    assert.deepEqual(l1.delivered.get(back), { sourceBlockchainID: CCHAIN_ID, originSender: HOME, destination: REMOTE, message: '0x02' });
    assert.equal(c.delivered.size, 2);
    assert.equal(tick.pending, 0);
    assert.equal(tick.queued, 3);

    const again = await relay.tick();
    assert.deepEqual(again.delivered, []);
    assert.equal(c.deliverCalls.length, 2, 'nothing delivered twice');
    // scanning starts at the deployment block and continues after the cursor
    assert.equal(l1.queries[0]!.fromBlock, 10n);
    assert.equal(l1.queries.at(-1)!.fromBlock, l1.queries[0]!.toBlock + 1n);
  });

  test('cursors and the queue survive a restart; nothing is scanned or delivered twice', async () => {
    const { file, l1, c, make } = setup();
    const m1 = l1.send(CCHAIN_ID, MIRROR, point(1n), BROADCASTER);
    c.failDeliveries = 1;
    const first = await make().tick();
    assert.equal(first.failures.length, 1);
    assert.equal(first.pending, 1);
    const saved = parseRelayState(JSON.parse(readFileSync(file, 'utf8')));
    assert.equal(saved.queue[0]!.messageID, m1);
    assert.equal(saved.cursors['202612'], l1.block.toString());

    const m2 = l1.send(CCHAIN_ID, MIRROR, point(2n), BROADCASTER);
    const queries = l1.queries.length;
    const restarted = make();
    const tick = await restarted.tick();
    assert.deepEqual(
      tick.delivered.map((d) => d.messageID),
      [m2],
      'the new message goes through; m1 still waits for its retry time',
    );
    assert.equal(l1.queries[queries]!.fromBlock, BigInt(saved.cursors['202612']!) + 1n, 'scan resumes after the saved cursor');
    assert.equal(tick.queued, 1);
    assert.equal(tick.pending, 1);
    assert.deepEqual(c.deliverCalls, [m1, m2]);
  });

  test('failed deliveries are retried with backoff and given up on after maxAttempts', async () => {
    const { file, l1, c, clock, relay } = setup({ maxAttempts: 3 });
    const m = l1.send(CCHAIN_ID, MIRROR, point(1n), BROADCASTER);
    c.failDeliveries = 10;
    const t1 = await relay.tick();
    assert.deepEqual(
      t1.failures.map((f) => [f.messageID, f.gaveUp]),
      [[m, false]],
    );
    assert.match(t1.failures[0]!.error, /ReceiverReverted/);
    await relay.tick();
    assert.equal(c.deliverCalls.length, 1, 'waits 1 s before the second attempt');
    clock.advance(1_000);
    await relay.tick();
    assert.equal(c.deliverCalls.length, 2);
    clock.advance(1_999);
    await relay.tick();
    assert.equal(c.deliverCalls.length, 2, 'the second retry waits 2 s');
    clock.advance(1);
    const last = await relay.tick();
    assert.deepEqual(
      last.failures.map((f) => f.gaveUp),
      [true],
    );
    assert.equal(last.pending, 0);
    const state = parseRelayState(JSON.parse(readFileSync(file, 'utf8')));
    assert.equal(state.failed.length, 1);
    assert.equal(state.failed[0]!.attempts, 3);
    assert.match(state.failed[0]!.lastError ?? '', /ReceiverReverted/);
    clock.advance(60_000);
    await relay.tick();
    assert.equal(c.deliverCalls.length, 3, 'a message given up on is not tried again');
  });

  test('a message the messenger reports as already delivered counts as delivered', async () => {
    const { l1, c, relay } = setup();
    const m = l1.send(CCHAIN_ID, MIRROR, point(1n), BROADCASTER);
    c.delivered.set(m, { sourceBlockchainID: L1_ID, originSender: BROADCASTER, destination: MIRROR, message: point(1n) });
    c.duplicateError = 'MessageAlreadyDelivered';
    const tick = await relay.tick();
    assert.deepEqual(tick.failures, []);
    assert.deepEqual(tick.delivered, []);
    assert.equal(tick.pending, 0);
  });

  test('long ranges are scanned in pieces within the per-tick budget', async () => {
    const { l1, relay } = setup({ blockSpan: 10n, blocksPerTick: 25n });
    l1.mine(40n);
    const m = l1.send(CCHAIN_ID, MIRROR, point(1n), BROADCASTER); // block 51
    const first = await relay.tick();
    assert.equal(first.more, true);
    assert.deepEqual(
      l1.queries.map((q) => [q.fromBlock, q.toBlock]),
      [
        [10n, 19n],
        [20n, 29n],
        [30n, 34n],
      ],
    );
    const second = await relay.tick();
    assert.equal(second.more, false);
    assert.deepEqual(
      second.delivered.map((d) => d.messageID),
      [m],
    );
  });

  test('a cursor ahead of the chain (a restarted devnet) scans again from the deployment block', async () => {
    const { file, l1, c, make } = setup();
    writeFileSync(file, JSON.stringify({ version: 1, cursors: { '202612': '9999' }, queue: [], failed: [], delivered: 0 }));
    const m = l1.send(CCHAIN_ID, MIRROR, point(1n), BROADCASTER);
    const tick = await make().tick();
    assert.deepEqual(
      tick.delivered.map((d) => d.messageID),
      [m],
    );
    assert.equal(c.delivered.size, 1);
  });

  test('without RELAYER_ROLE on one messenger only the other direction is relayed', async () => {
    const { l1, c, relay } = setup();
    c.relayer = false;
    assert.deepEqual(await relay.init(), [{ fromChainId: 31337, toChainId: 202612 }]);
    l1.send(CCHAIN_ID, MIRROR, point(1n), BROADCASTER);
    const back = c.send(L1_ID, REMOTE, '0x02', HOME);
    const tick = await relay.tick();
    assert.deepEqual(
      tick.delivered.map((d) => d.messageID),
      [back],
    );
    assert.equal(l1.queries.length, 0, 'the refused direction is not scanned');
  });

  test('an unreadable state file is moved aside and the relay starts over', () => {
    const file = join(dir, 'corrupt.json');
    writeFileSync(file, '{"version": 1, "cursors": ');
    const store = new RelayStore(file);
    assert.equal(store.cursor(31337), undefined);
    assert.equal(existsSync(file), false);
    assert.ok(readdirSync(dir).some((f) => f.startsWith('corrupt.json.corrupt-')));
  });

  test('state documents are validated', () => {
    assert.throws(() => parseRelayState({ version: 2 }), /unsupported version/);
    assert.throws(() => parseRelayState({ version: 1, cursors: { x: '1' }, queue: [], failed: [], delivered: 0 }), /invalid cursor/);
    assert.throws(() => parseRelayState({ version: 1, cursors: {}, queue: [{ messageID: 'nope' }], failed: [], delivered: 0 }), /invalid queue/);
    assert.throws(() => parseRelayState({ version: 1, cursors: {}, queue: [], failed: [], delivered: -1 }), /invalid delivered/);
    assert.deepEqual(parseRelayState({ version: 1, cursors: { '1': '5' }, queue: [], failed: [], delivered: 3 }).delivered, 3);
  });

  test('two endpoints on one chain are refused', () => {
    const a = new FakeMessenger(1, L1_ID, devAccount(22).address);
    assert.throws(() => new Relay({ endpoints: [a, new FakeMessenger(1, CCHAIN_ID, devAccount(23).address)], store: new RelayStore(join(dir, 'x.json')), logger: silentLogger }), /two different chains/);
    assert.throws(() => new Relay({ endpoints: [a, new FakeMessenger(2, L1_ID, devAccount(23).address)], store: new RelayStore(join(dir, 'y.json')), logger: silentLogger }), /same blockchain ID/);
  });
});

describe('keeper with the relay (multichain-local)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tne-keeper-mc-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  test('a published point is broadcast and relayed to the mirror in the same tick', async () => {
    const core = new FakeCore(202612);
    const l1 = new FakeMessenger(202612, L1_ID, devAccount(22).address, 1n);
    const c = new FakeMessenger(31337, CCHAIN_ID, devAccount(23).address, 1n);
    core.onBroadcast = (key: Hex) => {
      l1.send(CCHAIN_ID, MIRROR, encodeAbiParameters([{ type: 'uint8' }, { type: 'bytes32' }], [1, key]), BROADCASTER as Address);
    };
    core.addKey(KEY_G2, core.time / HOUR - 2n);
    const relay = new Relay({ endpoints: [l1, c], store: new RelayStore(join(dir, 'state.json')), logger: silentLogger });
    const keeper = new Keeper({ listKeys: [], listAhead: 0, settleVia: 'direct' }, { core, relay, logger: silentLogger });
    const tick = await keeper.runTick();
    assert.equal(tick.published.length, 2);
    assert.equal(tick.broadcasts, 2);
    assert.equal(tick.relay?.delivered.length, 2);
    assert.equal(c.delivered.size, 2);
    assert.deepEqual(
      [...c.delivered.values()].map((d) => [d.sourceBlockchainID, d.destination]),
      [
        [L1_ID, MIRROR],
        [L1_ID, MIRROR],
      ],
    );
    assert.equal(keeper.status().totals.relayed, 2);
    assert.equal(keeper.status().relayPending, 0);
  });

  test('relay failures are reported as relay-stage errors', async () => {
    const core = new FakeCore(202612);
    const l1 = new FakeMessenger(202612, L1_ID, devAccount(22).address, 1n);
    const c = new FakeMessenger(31337, CCHAIN_ID, devAccount(23).address, 1n);
    const m = l1.send(CCHAIN_ID, MIRROR, '0x01', BROADCASTER);
    c.failDeliveries = 1;
    const relay = new Relay({ endpoints: [l1, c], store: new RelayStore(join(dir, 'state2.json')), logger: silentLogger });
    const keeper = new Keeper({ listKeys: [], listAhead: 0, settleVia: 'direct' }, { core, relay, logger: silentLogger });
    const tick = await keeper.runTick();
    assert.equal(tick.errors.length, 1);
    assert.equal(tick.errors[0]!.stage, 'relay');
    assert.ok(tick.errors[0]!.message.startsWith(`${m} → chain 31337`));
  });
});
