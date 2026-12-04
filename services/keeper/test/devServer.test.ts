/** The --time-travel HTTP endpoint against scripted chains and a scripted keeper. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { TimeMachine } from '../src/chain.js';
import { assertTimeTravelAllowed, createDevServer, followChainClock, MAX_ADVANCE_SECONDS, parseAdvanceBody, type DevKeeper, type DevServer } from '../src/devServer.js';
import type { KeeperStatus, TickSummary } from '../src/keeper.js';
import { silentLogger } from '../../shared/log.js';
import { FakeCore, T0 } from './fakes.js';

class FakeMachine implements TimeMachine {
  readonly chainId: number;
  timestamp: bigint;
  readonly advances: number[] = [];
  failNext = false;
  /** Resolves the next advance only when released (to test ordering). */
  gate: Promise<void> | undefined;

  constructor(chainId: number, timestamp: bigint) {
    this.chainId = chainId;
    this.timestamp = timestamp;
  }

  async advance(seconds: number): Promise<bigint> {
    if (this.gate) await this.gate;
    if (this.failNext) {
      this.failNext = false;
      throw new Error('method evm_increaseTime not found');
    }
    this.advances.push(seconds);
    this.timestamp += BigInt(seconds) + 1n;
    return this.timestamp;
  }

  async latestTimestamp(): Promise<bigint> {
    return this.timestamp;
  }
}

const summary = (extra: Partial<TickSummary> = {}): TickSummary => ({
  startedAtMs: 0,
  durationMs: 3,
  chainTime: T0,
  listed: [],
  published: [],
  broadcasts: 0,
  settled: [],
  upkeeps: 0,
  upkeepFailures: 0,
  relay: undefined,
  errors: [],
  more: false,
  ...extra,
});

class FakeKeeper implements DevKeeper {
  ticks = 0;
  async runTick(): Promise<TickSummary> {
    this.ticks++;
    return summary({ published: [{ key: '0x01', label: 'DGT.G2.EUW.D2', period: 500_000n, value: 2_450_000n, flags: 1, hash: '0x02' }] });
  }
  status(): KeeperStatus {
    return {
      ticks: this.ticks,
      running: false,
      lastTick: undefined,
      totals: { listed: 0, published: 0, broadcasts: 0, settled: 0, relayed: 0, errors: 0 },
      listing: 'enabled',
      broadcast: 'not-deployed',
      settleVia: 'upkeep',
      settleCursor: 4n,
      relayPending: undefined,
    };
  }
}

describe('time travel endpoint', () => {
  const l1 = new FakeMachine(202612, T0);
  const c = new FakeMachine(31337, T0 - 2n);
  const keeper = new FakeKeeper();
  let server: DevServer;
  let base: string;
  const wallMs = Number(T0) * 1000 - 3_600_000;

  before(async () => {
    server = createDevServer({ machines: [l1, c], keeper, chainNow: async () => l1.timestamp + 1n, logger: silentLogger, wallNowMs: () => wallMs });
    base = (await server.listen(0)).url;
  });
  after(() => server.close());

  const post = (path: string, body: unknown, raw = false): Promise<Response> =>
    fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw ? (body as string) : JSON.stringify(body) });

  test('listens on 127.0.0.1 only', () => {
    assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
  });

  test('advance moves every chain by the same amount and schedules a tick', async () => {
    const before = keeper.ticks;
    const res = await post('/dev/advance', { seconds: 3_600 });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    const body = (await res.json()) as { advancedSeconds: number; chainId: number; timestamp: number; chains: { chainId: number; timestamp: number }[]; tick: unknown };
    assert.equal(body.advancedSeconds, 3_600);
    assert.equal(body.chainId, 202612);
    assert.equal(body.timestamp, Number(T0) + 3_601);
    assert.deepEqual(
      body.chains.map((x) => x.chainId),
      [202612, 31337],
    );
    assert.equal(body.tick, 'scheduled');
    assert.deepEqual(l1.advances.at(-1), 3_600);
    assert.deepEqual(c.advances.at(-1), 3_600);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(keeper.ticks, before + 1);
  });

  test('with wait the answer carries the tick that followed', async () => {
    const res = await post('/dev/advance', { seconds: 60, wait: true });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { tick: { published: { label: string; period: string }[] } };
    assert.equal(body.tick.published[0]!.label, 'DGT.G2.EUW.D2');
    assert.equal(body.tick.published[0]!.period, '500000', 'bigints are decimal strings');
  });

  test('two advances sent together are applied one after the other', async () => {
    let release!: () => void;
    l1.gate = new Promise((r) => (release = r));
    const a = post('/dev/advance', { seconds: 10 });
    const b = post('/dev/advance', { seconds: 20 });
    await new Promise((r) => setTimeout(r, 20));
    release();
    l1.gate = undefined;
    const [ra, rb] = await Promise.all([a, b]);
    assert.equal(ra.status, 200);
    assert.equal(rb.status, 200);
    assert.deepEqual(l1.advances.slice(-2), [10, 20]);
    assert.deepEqual(c.advances.slice(-2), [10, 20]);
  });

  test('invalid requests are 400 with a reason', async () => {
    const cases: [unknown, boolean, RegExp][] = [
      [{ seconds: 0 }, false, /whole number from 1/],
      [{ seconds: 1.5 }, false, /whole number/],
      [{ seconds: '3600' }, false, /whole number/],
      [{ seconds: MAX_ADVANCE_SECONDS + 1 }, false, /365 days/],
      [{ seconds: 60, wait: 'yes' }, false, /wait must be true or false/],
      [[3600], false, /JSON object/],
      ['{"seconds": ', true, /not valid JSON/],
      ['', true, /JSON object/],
      ['x'.repeat(5_000), true, /larger than 4096 bytes/],
    ];
    for (const [body, raw, message] of cases) {
      const res = await post('/dev/advance', body, raw);
      assert.equal(res.status, 400, JSON.stringify(body).slice(0, 40));
      const json = (await res.json()) as { error: { code: string; message: string } };
      assert.equal(json.error.code, 'invalid_request');
      assert.match(json.error.message, message);
    }
  });

  test('a chain that cannot travel is a 502 naming the chains already moved', async () => {
    c.failNext = true;
    const res = await post('/dev/advance', { seconds: 5 });
    assert.equal(res.status, 502);
    const json = (await res.json()) as { error: { message: string } };
    assert.match(json.error.message, /advancing chain 31337 failed: method evm_increaseTime not found \(chain 202612 already moved 5 s\)/);
  });

  test('time shows each chain, the estimate and its distance from the wall clock', async () => {
    const res = await fetch(`${base}/dev/time`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body['chainId'], 202612);
    assert.equal(body['timestamp'], Number(l1.timestamp));
    assert.equal(body['now'], Number(l1.timestamp) + 1);
    assert.equal(body['wallClock'], wallMs / 1000);
    assert.equal(body['aheadOfWallClockSeconds'], Number(l1.timestamp) + 1 - wallMs / 1000);
    assert.deepEqual(body['chains'], [
      { chainId: 202612, timestamp: Number(l1.timestamp) },
      { chainId: 31337, timestamp: Number(c.timestamp) },
    ]);
  });

  test('status, health, CORS preflight, unknown routes and wrong methods', async () => {
    const status = (await (await fetch(`${base}/dev/status`)).json()) as { settleVia: string; settleCursor: string };
    assert.deepEqual([status.settleVia, status.settleCursor], ['upkeep', '4']);
    assert.deepEqual(await (await fetch(`${base}/health`)).json(), { ok: true });
    const pre = await fetch(`${base}/dev/advance`, { method: 'OPTIONS', headers: { origin: 'http://127.0.0.1:5173', 'access-control-request-method': 'POST' } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), '*');
    assert.match(pre.headers.get('access-control-allow-methods') ?? '', /POST/);
    assert.match(pre.headers.get('access-control-allow-headers') ?? '', /content-type/);
    const missing = await fetch(`${base}/dev/rewind`);
    assert.equal(missing.status, 404);
    const wrong = await fetch(`${base}/dev/advance`);
    assert.equal(wrong.status, 405);
    assert.equal(wrong.headers.get('allow'), 'POST, OPTIONS');
  });
});

describe('time travel guard', () => {
  test('only local devnets may travel', () => {
    assert.doesNotThrow(() => assertTimeTravelAllowed([31337, 202612]));
    assert.throws(() => assertTimeTravelAllowed([43113]), /local devnets only.*chain 43113/);
    assert.throws(() => assertTimeTravelAllowed([]), /at least one chain/);
    assert.throws(() => createDevServer({ machines: [new FakeMachine(43113, T0)], logger: silentLogger }), /local devnets only/);
  });

  test('without a keeper the advance answers tick "none" and status is 404', async () => {
    const m = new FakeMachine(31337, T0);
    const server = createDevServer({ machines: [m], logger: silentLogger });
    const { url } = await server.listen(0);
    try {
      const res = await fetch(`${url}/dev/advance`, { method: 'POST', body: JSON.stringify({ seconds: 30 }) });
      assert.equal(((await res.json()) as { tick: string }).tick, 'none');
      assert.equal((await fetch(`${url}/dev/status`)).status, 404);
      const time = (await (await fetch(`${url}/dev/time`)).json()) as { now: number; timestamp: number };
      assert.equal(time.now, time.timestamp, 'without an estimate, now is the latest block time');
    } finally {
      await server.close();
    }
  });

  test('the keeper learns the new block times before the tick that follows an advance', async () => {
    const a = new FakeMachine(202612, T0);
    const b = new FakeMachine(31337, T0 + 7n);
    const seen: { chainId: number; timestamp: bigint }[][] = [];
    const atTick: number[] = [];
    const keeper = new FakeKeeper();
    const runTick = keeper.runTick.bind(keeper);
    keeper.runTick = async () => {
      atTick.push(seen.length);
      return runTick();
    };
    const server = createDevServer({ machines: [a, b], keeper, logger: silentLogger, onAdvanced: (chains) => seen.push([...chains]) });
    const { url } = await server.listen(0);
    try {
      const res = await fetch(`${url}/dev/advance`, { method: 'POST', body: JSON.stringify({ seconds: 3_600, wait: true }) });
      assert.equal(res.status, 200);
      assert.deepEqual(seen, [
        [
          { chainId: 202612, timestamp: T0 + 3_601n },
          { chainId: 31337, timestamp: T0 + 7n + 3_601n },
        ],
      ]);
      assert.deepEqual(atTick, [1], 'the hook ran before the tick');

      b.failNext = true;
      const failed = await fetch(`${url}/dev/advance`, { method: 'POST', body: JSON.stringify({ seconds: 60, wait: true }) });
      assert.equal(failed.status, 502);
      assert.deepEqual(seen.at(-1), [{ chainId: 202612, timestamp: T0 + 3_601n + 61n }], 'a partial advance still reports the chain that moved');
      assert.deepEqual(atTick, [1], 'no tick after a failed advance');
    } finally {
      await server.close();
    }
  });

  test('the keeper clock follows the exchange chain, not the peer', async () => {
    const core = new FakeCore();
    const follow = followChainClock(core);
    const start = await core.now();
    follow([{ chainId: 202612, timestamp: start + 9_000n }]);
    assert.equal(await core.now(), start, 'another chain moving changes nothing');
    follow([
      { chainId: 202612, timestamp: start + 9_000n },
      { chainId: core.chainId, timestamp: start + 3_601n },
    ]);
    assert.equal(await core.now(), start + 3_601n);
    follow([{ chainId: core.chainId, timestamp: start + 10n }]);
    assert.equal(await core.now(), start + 3_601n, 'the estimate never goes back');
  });

  test('advance bodies', () => {
    assert.deepEqual(parseAdvanceBody({ seconds: 86_400 }), { seconds: 86_400, wait: false });
    assert.deepEqual(parseAdvanceBody({ seconds: 1, wait: true }), { seconds: 1, wait: true });
    assert.throws(() => parseAdvanceBody(null), /JSON object/);
  });
});
