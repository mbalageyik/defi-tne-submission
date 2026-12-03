/**
 * The market-activity simulator's shell: its configuration, and the loop that follows chain time (a
 * pass per index period, retries after a pass left work undone, rechecks within the period, one summary
 * line per period) against a scripted engine.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ActivityPass, KeyActivity } from '../../../contracts/scripts/lib/activityRunner.js';
import { formatActivityPass, formatNative } from '../../../contracts/scripts/lib/activityRunner.js';
import { ConfigError } from '../../shared/env.js';
import { createLogger, type LogLevel } from '../../shared/log.js';
import { passIncomplete, simActivityConfig, Simulator, type SimEngine } from '../src/sim.js';
import { parseSimArgs, readSimEnv } from '../src/simConfig.js';
import { IndexFlag } from '@tne/sdk';

describe('simulator configuration', () => {
  it('defaults to the local devnet, all four keys and the test mnemonic', () => {
    const env = readSimEnv({});
    assert.equal(env.rpcUrl, 'http://127.0.0.1:8545');
    assert.equal(env.chainId, undefined);
    assert.equal(env.rootKey, undefined);
    assert.equal(env.seed, 'tne-demo');
    assert.deepEqual(env.keys, []);
    assert.equal(env.lots, undefined);
    assert.equal(env.recheckSeconds, 60);
    assert.equal(env.depth, undefined);
    const local = simActivityConfig(env, true);
    assert.equal(local.markets.length, 4);
    assert.equal(local.lots, 2n);
    assert.equal(local.jitter, true);
    assert.ok(local.depthOrders > 0 && local.cleanup);
    const live = simActivityConfig(env, false);
    assert.equal(live.lots, 1n);
    assert.equal(live.jitter, false);
    assert.equal(live.depthOrders, 0, 'no resting orders off local devnets unless SIM_DEPTH=true');
  });

  it('reads SIM_SEED, SIM_KEYS, SIM_LOTS, SIM_DEPTH and the intervals', () => {
    const env = readSimEnv({
      SIM_SEED: 'judging-week',
      SIM_KEYS: 'DGT.G2.EUW.D2, DGT.G4.EUW.D0,DGT.G2.EUW.D2',
      SIM_LOTS: '3',
      SIM_DEPTH: 'false',
      SIM_INTERVAL_SECONDS: '10',
      SIM_RECHECK_SECONDS: '120',
      CHAIN_ID: '43113',
      DEPLOYMENTS_FILE: '/tmp/43113.json',
    });
    assert.deepEqual([env.seed, env.keys, env.lots, env.depth, env.intervalSeconds, env.recheckSeconds, env.chainId], [
      'judging-week',
      ['DGT.G2.EUW.D2', 'DGT.G4.EUW.D0'],
      3n,
      false,
      10,
      120,
      43113,
    ]);
    const c = simActivityConfig(env, true);
    assert.deepEqual(c.markets.map((m) => m.label), ['DGT.G2.EUW.D2', 'DGT.G4.EUW.D0']);
    assert.equal(c.lots, 3n);
    assert.equal(c.depthOrders, 0);
    assert.equal(c.seed, 'judging-week');
  });

  it('derives the demo accounts from SIM_KEY, else DEPLOYER_KEY', () => {
    const a = `0x${'ab'.repeat(32)}`;
    const b = `0x${'cd'.repeat(32)}`;
    assert.deepEqual([readSimEnv({ SIM_KEY: a, DEPLOYER_KEY: b }).rootKey, readSimEnv({ SIM_KEY: a }).rootKeyVariable], [a, 'SIM_KEY']);
    assert.deepEqual([readSimEnv({ DEPLOYER_KEY: b }).rootKey, readSimEnv({ DEPLOYER_KEY: b }).rootKeyVariable], [b, 'DEPLOYER_KEY']);
  });

  it('rejects unknown keys, bad numbers and bad keys with the variable named', () => {
    assert.throws(() => readSimEnv({ SIM_KEYS: 'DGT.G9.EUW.D2' }), (e: unknown) => e instanceof ConfigError && /SIM_KEYS/.test(e.message));
    assert.throws(() => readSimEnv({ SIM_LOTS: '0' }), /SIM_LOTS/);
    assert.throws(() => readSimEnv({ SIM_LOTS: 'two' }), /SIM_LOTS/);
    assert.throws(() => readSimEnv({ SIM_INTERVAL_SECONDS: '0' }), /SIM_INTERVAL_SECONDS/);
    assert.throws(() => readSimEnv({ SIM_DEPTH: 'maybe' }), /SIM_DEPTH/);
    assert.throws(() => readSimEnv({ SIM_KEY: '0x1234' }), /SIM_KEY must be a 32-byte hex private key/);
    assert.throws(() => readSimEnv({ RPC_URL: 'ws://127.0.0.1:8545' }), /RPC_URL/);
  });

  it('parses --once and --help and nothing else', () => {
    assert.deepEqual(parseSimArgs([]), { once: false, help: false });
    assert.deepEqual(parseSimArgs(['--', '--once']), { once: true, help: false });
    assert.deepEqual(parseSimArgs(['-h']), { once: false, help: true });
    assert.throws(() => parseSimArgs(['--fast']), ConfigError);
  });
});

// ── the loop ───────────────────────────────────────────────────────────────────────────────

const key = (over: Partial<KeyActivity> = {}): KeyActivity => ({
  label: 'DGT.G2.EUW.D2',
  period: 10n,
  seriesId: 7n,
  level: 2_455_000n,
  after: { n: 6, pairs: 6, vwap: 2_455_000n, flags: IndexFlag.SUFFICIENT },
  trades: 6,
  lots: 12n,
  asks: 4,
  depth: 2,
  reached: true,
  errors: [],
  ...over,
});

const pass = (period: bigint, over: Partial<ActivityPass> = {}): ActivityPass => ({
  chainTime: period * 3_600n + 60n,
  period,
  periodLength: 3_600n,
  keys: [key({ period })],
  cancelled: 0,
  topUps: { usdc: 0, collateral: 0, gas: 0 },
  txs: 12,
  gasUsed: 3_000_000n,
  fees: 3_000_000_000_000_000n,
  nativeSymbol: 'AVAX',
  errors: [],
  dryRun: false,
  ...over,
});

/** A scripted engine: chain time is set by the test, each pass returns the next scripted result. */
function engine(results: ActivityPass[]): SimEngine & { time: bigint; passes: number } {
  const e = {
    time: 36_000n,
    passes: 0,
    now: async () => e.time,
    periodLength: async () => 3_600n,
    pass: async () => {
      const r = results[e.passes] ?? pass(e.time / 3_600n, { txs: 0, keys: [key({ period: e.time / 3_600n, trades: 0 })] });
      e.passes++;
      return r;
    },
  };
  return e;
}

function capture(): { lines: { level: LogLevel; line: string }[]; logger: ReturnType<typeof createLogger> } {
  const lines: { level: LogLevel; line: string }[] = [];
  return { lines, logger: createLogger('sim', { level: 'debug', sink: (line, level) => lines.push({ level, line }) }) };
}

describe('simulator loop', () => {
  it('runs a pass at once, then only when the period changes or the recheck is due', async () => {
    const e = engine([pass(10n), pass(10n, { txs: 0 }), pass(11n)]);
    let wall = 0;
    const { lines, logger } = capture();
    const sim = new Simulator(e, { intervalMs: 1_000, recheckMs: 60_000, logger, wallNowMs: () => wall });
    assert.equal((await sim.poll())?.period, 10n, 'first poll passes');
    wall += 5_000;
    assert.equal(await sim.poll(), undefined, 'same period, nothing left to do: no pass');
    wall += 60_000;
    assert.equal((await sim.poll())?.period, 10n, 'the recheck within the period');
    e.time = 11n * 3_600n + 5n; // a fast-forward or the wall clock moved the chain into the next period
    wall += 1_000;
    assert.equal((await sim.poll())?.period, 11n, 'a new period passes at once');
    assert.equal(e.passes, 3);
    // one info line per period; the empty recheck is debug only
    assert.deepEqual(
      lines.map((l) => [l.level, /period (\d+)/.exec(l.line)?.[1]]),
      [
        ['info', '10'],
        ['debug', '10'],
        ['info', '11'],
      ],
    );
    assert.match(lines[0]!.line, /simulated demo activity/);
  });

  it('retries a pass that left work undone after retryMs, not on every poll', async () => {
    const undone = pass(10n, { keys: [key({ skipped: 'no hourly series listed from 10:02Z on', reached: false, trades: 0 })], txs: 0 });
    assert.equal(passIncomplete(undone), true);
    assert.equal(passIncomplete(pass(10n)), false);
    const e = engine([undone, pass(10n)]);
    let wall = 0;
    const { logger } = capture();
    const sim = new Simulator(e, { intervalMs: 1_000, recheckMs: 600_000, retryMs: 15_000, logger, wallNowMs: () => wall });
    await sim.poll();
    wall += 3_000;
    assert.equal(await sim.poll(), undefined);
    wall += 15_000;
    assert.equal((await sim.poll())?.keys[0]?.trades, 6, 'retried once the keeper listed the series');
    assert.equal(sim.passes, 2);
  });

  it('logs failed actions as warnings', async () => {
    const failed = pass(10n, { errors: ['DGT.G2.EUW.D2: Halden Compute asks 2 lots of series 7 at 2.455 failed: TradingClosed(7)'] });
    const { lines, logger } = capture();
    const sim = new Simulator(engine([failed]), { intervalMs: 1_000, recheckMs: 60_000, logger, wallNowMs: () => 0 });
    await sim.poll();
    assert.equal(lines.filter((l) => l.level === 'warn').length, 2);
    assert.ok(lines.some((l) => /TradingClosed/.test(l.line)));
  });

  it('backs off while the RPC does not answer, and says when it recovers', async () => {
    let calls = 0;
    let down = true;
    const e: SimEngine = {
      now: async () => {
        calls++;
        if (down) throw new Error('fetch failed');
        return 36_000n;
      },
      periodLength: async () => 3_600n,
      pass: async () => pass(10n),
    };
    const { lines, logger } = capture();
    const sim = new Simulator(e, { intervalMs: 5, recheckMs: 60_000, logger });
    sim.start();
    await new Promise((r) => setTimeout(r, 120));
    const failedCalls = calls;
    assert.ok(failedCalls >= 1 && failedCalls <= 6, `${failedCalls} polls in 120 ms while failing: 5, 10, 20, 40, 80 ms apart`);
    down = false;
    for (let waited = 0; sim.last === undefined && waited < 3_000; waited += 20) await new Promise((r) => setTimeout(r, 20));
    await sim.stop();
    assert.ok(lines.some((l) => l.level === 'error' && /simulator pass failed/.test(l.line)));
    assert.ok(lines.some((l) => /simulator recovered/.test(l.line)));
    assert.equal(sim.last?.period, 10n);
  });

  it('starts, polls on its interval and stops cleanly', async () => {
    const e = engine([pass(10n)]);
    const { logger } = capture();
    const sim = new Simulator(e, { intervalMs: 5, recheckMs: 60_000, logger });
    sim.start();
    await new Promise((r) => setTimeout(r, 40));
    await sim.stop();
    const passes = e.passes;
    assert.ok(passes >= 1);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(e.passes, passes, 'no pass after stop');
  });
});

describe('pass summary', () => {
  it('says per key what was traded, what the period holds and at what level, and what it cost', () => {
    const line = formatActivityPass(
      pass(499_019n, {
        keys: [
          key({ label: 'DGT.G1.USE.D2', trades: 5, level: 4_885_000n, after: { n: 5, pairs: 5, vwap: 4_885_000n, flags: IndexFlag.SUFFICIENT } }),
          { label: 'DGT.G3.EUW.D1', period: 499_019n, trades: 0, lots: 0n, asks: 0, depth: 0, reached: false, skipped: 'no hourly series listed from 11:02Z on', errors: [] },
        ],
        cancelled: 3,
        topUps: { usdc: 1, collateral: 0, gas: 2 },
        txs: 17,
        gasUsed: 4_321_000n,
        fees: 108_025_000_000_000n,
      }),
    );
    assert.equal(
      line,
      'period 499019 (2026-12-05T11:00Z, simulated demo activity) · G1.USE.D2 +5 trades n 5 SUFFICIENT @ 4.885 · ' +
        'G3.EUW.D1 skipped (no hourly series listed from 11:02Z on) · 2 depth orders · 3 stale orders cancelled · ' +
        'top-ups: 1 tUSDC, 0 collateral, 2 gas · 17 tx, 4,321,000 gas, 0.000108 AVAX',
    );
    assert.match(formatActivityPass(pass(1n, { dryRun: true })), /would trade 6/);
    assert.equal(formatNative(1_234_567_890_123_456_789n), '1.234567');
    assert.equal(formatNative(2_000_000_000_000_000_000n), '2');
  });

  it('names the flags of a period that is not sufficient yet', () => {
    const line = formatActivityPass(pass(3n, { keys: [key({ trades: 0, after: { n: 2, pairs: 2, vwap: 1n, flags: IndexFlag.LOW_N | IndexFlag.LOW_PAIRS } })] }));
    assert.match(line, /n 2 LOW_N\|LOW_PAIRS/);
  });
});
