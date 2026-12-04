/** Unit tests of the gateway's pure parts: delivery math, metering, routing, request parsing, spot rule. */
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import type { Address } from 'viem';
import { DTOK_SCALE, devAccount, vwap, type Deployment } from '@tne/sdk';
import { chooseSpot } from '../src/attestor.js';
import { Authenticator } from '../src/auth.js';
import { readGatewayEnv } from '../src/config.js';
import { DeliveryLedger, computeDelivery, formatScaledDTok, type ProbeRecord, type UsageReceipt } from '../src/delivery.js';
import { Market, phaseOf } from '../src/market.js';
import { Meter, TokenBucket, boundUsage, dTokOfUsage, estimateRequest, formatScaled, ratePerMinuteScaled, tokenAllowance, tokenCeiling, usageLimits } from '../src/metering.js';
import { measureTokPerSec, type JobOutcome, type NodeSession } from '../src/nodes.js';
import { OpenAIError, parseChatRequest, toNodeJob } from '../src/openai.js';
import { judgeProbe, probeRequest } from '../src/probes.js';
import { NodeRegistry, Router, normalizeModelId } from '../src/router.js';
import { DataStore, instanceId } from '../src/storage.js';
import { FakeChain, T0 } from './helpers.js';

const LOT = 600_000n; // dTok of one lot of an hourly series
const S = (dTok: bigint): bigint => dTok * DTOK_SCALE;

describe('computeDelivery (SPEC §5.1)', () => {
  const base = { contractedDTok: LOT, probesTotal: 0, probesPassed: 0, failedScaled: 0n, servedScaled: 0n };

  test('no probes and no failed requests: fully delivered, availability unknown', () => {
    const o = computeDelivery(base);
    assert.deepEqual([o.availabilityBps, o.deliveredBps, o.shortfallDTok, o.boundBy], [null, 10_000, 0n, 'none']);
  });

  test('availability shortfall: (1 − passed/total) × contracted, bps rounded down', () => {
    const o = computeDelivery({ ...base, probesTotal: 6, probesPassed: 4 });
    assert.equal(o.availabilityBps, 6_666);
    assert.equal(o.availabilityShortfallDTok, 200_000n);
    assert.equal(o.deliveredBps, 6_666);
    assert.equal(o.boundBy, 'availability');
  });

  test('traffic shortfall: failed dTok rounded up and capped at the contracted amount', () => {
    const tiny = computeDelivery({ ...base, failedScaled: 1n });
    assert.deepEqual([tiny.trafficShortfallDTok, tiny.deliveredBps, tiny.boundBy], [1n, 9_999, 'traffic']);
    const capped = computeDelivery({ ...base, failedScaled: S(LOT * 3n) });
    assert.deepEqual([capped.trafficShortfallDTok, capped.deliveredBps, capped.boundBy], [LOT, 0, 'traffic']);
  });

  test('S = max(S_avail, S_traffic): the larger shortfall sets deliveredBps', () => {
    // availability 9/10 → 60,000 short; traffic 70,000 short → traffic bound
    const t = computeDelivery({ ...base, probesTotal: 10, probesPassed: 9, failedScaled: S(70_000n) });
    assert.deepEqual([t.availabilityShortfallDTok, t.trafficShortfallDTok, t.shortfallDTok], [60_000n, 70_000n, 70_000n]);
    assert.equal(t.deliveredBps, Math.floor(((600_000 - 70_000) * 10_000) / 600_000));
    assert.equal(t.boundBy, 'traffic');
    // traffic 50,000 short → availability bound
    const a = computeDelivery({ ...base, probesTotal: 10, probesPassed: 9, failedScaled: S(50_000n) });
    assert.deepEqual([a.deliveredBps, a.boundBy, a.shortfallDTok], [9_000, 'availability', 60_000n]);
    // equal shortfalls are reported as availability
    const tie = computeDelivery({ ...base, probesTotal: 10, probesPassed: 9, failedScaled: S(60_000n) });
    assert.deepEqual([tie.deliveredBps, tie.boundBy], [9_000, 'availability']);
  });

  test('no contracted dTok: nothing can be short', () => {
    const o = computeDelivery({ ...base, contractedDTok: 0n, probesTotal: 2, probesPassed: 0, failedScaled: S(10n) });
    assert.deepEqual([o.deliveredBps, o.shortfallDTok, o.availabilityBps], [10_000, 0n, 0]);
  });

  test('served dTok is reported whole, rounded down', () => {
    assert.equal(computeDelivery({ ...base, servedScaled: S(12n) + 99_999n }).servedDTok, 12n);
    assert.equal(formatScaledDTok(S(12n) + 50_000n), '12.5');
  });

  test('rejects impossible inputs', () => {
    assert.throws(() => computeDelivery({ ...base, probesTotal: 1, probesPassed: 2 }), RangeError);
    assert.throws(() => computeDelivery({ ...base, contractedDTok: -1n }), RangeError);
    assert.throws(() => computeDelivery({ ...base, failedScaled: -1n }), RangeError);
  });
});

describe('DeliveryLedger', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tne-ledger-test-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const seller = devAccount(4).address;
  const buyer = devAccount(11).address;
  const receipt = (i: number, status: UsageReceipt['status'], dTok: bigint, failed = 0n): UsageReceipt => ({
    id: `rcpt_${i}`,
    requestId: `req_${i}`,
    attempt: 1,
    at: new Date(0).toISOString(),
    chainTime: String(T0),
    seriesId: '1',
    buyer,
    seller,
    node: 'node_1',
    backend: 'mock',
    model: 'mock-1',
    stream: false,
    status,
    dTok: dTok.toString(),
    dTokScaled: S(dTok).toString(),
    failedDTokScaled: S(failed).toString(),
    durationMs: 10,
  });
  const probe = (i: number, passed: boolean): ProbeRecord => ({
    kind: 'probe',
    id: `probe_${i}`,
    at: new Date(0).toISOString(),
    chainTime: String(T0 + BigInt(i)),
    seller,
    passed,
    completed: true,
    tokPerSec: passed ? 100 : 10,
    floorTokPerSec: 60,
    durationMs: 100,
    error: passed ? null : 'below the 60 tok/s floor of the series grade',
    node: 'node_1',
    backend: 'mock',
  });

  test('aggregates probes and receipts per seller and buyer, and replays them from disk', () => {
    const store = new DataStore(dir, 'unit');
    const ledger = new DeliveryLedger(store);
    ledger.markWatched(1n, T0);
    ledger.recordProbe(1n, probe(1, true));
    ledger.recordProbe(1n, probe(2, false));
    ledger.recordReceipt(receipt(1, 'ok', 150n));
    ledger.recordReceipt(receipt(2, 'failed', 0n, 3_000n));
    ledger.recordReceipt(receipt(3, 'cancelled', 20n));
    const check = (l: DeliveryLedger): void => {
      const st = l.sellerStats(1n, seller);
      assert.deepEqual([st.probesTotal, st.probesPassed, st.requests, st.ok, st.failed, st.cancelled], [2, 1, 3, 1, 1, 1]);
      assert.equal(st.servedScaled, S(170n));
      assert.equal(st.failedScaled, S(3_000n));
      const o = l.delivery(1n, seller, LOT);
      assert.deepEqual([o.availabilityBps, o.deliveredBps, o.boundBy], [5_000, 5_000, 'availability']);
      assert.equal(l.isWatched(1n), true);
      const usage = l.buyerUsage(buyer);
      assert.deepEqual(usage.series.map((u) => [u.seriesId, u.requests, u.failed, u.dTok]), [['1', 3, 1, '170']]);
      assert.equal(usage.recent.length, 3);
    };
    check(ledger);
    // a crash can leave a torn last line: it is skipped on replay
    appendFileSync(store.receiptsFile(1n), '{"id":"rcpt_torn","status":');
    const replayed = new DeliveryLedger(new DataStore(dir, 'unit'));
    replayed.replay();
    check(replayed);
    assert.deepEqual(replayed.watchedSeries(), [1n]);
  });

  test('tracks in-flight requests per series', () => {
    const ledger = new DeliveryLedger(new DataStore(dir, 'inflight'));
    ledger.begin(7n);
    ledger.begin(7n);
    ledger.end(7n);
    assert.equal(ledger.inflight(7n), 1);
    ledger.end(7n);
    ledger.end(7n);
    assert.equal(ledger.inflight(7n), 0);
  });

  test('data paths are namespaced by deployment instance and refuse unsafe segments', () => {
    const deployment = { chainId: 31337, deployedAt: '2026-01-01T00:00:00Z', contracts: { CapacityToken: '0x5FbDB2315678afecb367f032d93F642f64180aa3' } } as unknown as Deployment;
    const id = instanceId(deployment);
    assert.match(id, /^31337-[0-9a-f]{8}$/);
    assert.equal(instanceId(deployment), id);
    assert.notEqual(instanceId({ ...deployment, deployedAt: '2026-01-02T00:00:00Z' } as Deployment), id);
    assert.throws(() => new DataStore(dir, '../escape'), /unsafe instance/);
  });
});

describe('metering', () => {
  test('dTok of reported usage at the series grade (input ×1, output ×R_out)', () => {
    assert.equal(dTokOfUsage({ prompt_tokens: 100, completion_tokens: 10 }, 2).totalScaled, S(150n));
    assert.equal(dTokOfUsage({ prompt_tokens: 100, completion_tokens: 10 }, 3).totalScaled, S(140n));
    assert.equal(dTokOfUsage({ prompt_tokens: 100, completion_tokens: 10 }, 4).totalScaled, S(130n));
  });

  test('request estimates: prompt by length, output by max_tokens (512 when unset)', () => {
    const request = parseChatRequest({ messages: [{ role: 'user', content: 'Count the lots.' }], max_tokens: 4 });
    // 3 + (⌈15/4⌉ + 4) = 11 prompt tokens
    const e = estimateRequest(request, 2);
    assert.deepEqual([e.inputScaled, e.totalScaled, e.promptTokens], [S(11n), S(11n + 20n), 11]);
    // bounds of what a node may report: 15 bytes + 16 per message + 512 per request; billed at ⌈15/2⌉ + 16 + 512
    assert.deepEqual(e.limits, { promptCeiling: 543, promptAllowance: 536, maxTokens: 4, outputSlack: 16 });
    const open = parseChatRequest({ messages: [{ role: 'user', content: 'Count the lots.' }] });
    assert.equal(estimateRequest(open, 2).totalScaled, S(11n + 512n * 5n));
  });

  test('usage a node reports is billed at most at what the gateway observed; impossible reports are flagged', () => {
    const limits = usageLimits([{ role: 'user', content: 'Count the lots.' }], 8, ['STOP']);
    assert.equal(limits.outputSlack, 16 + 4);
    // honest: unchanged
    assert.deepEqual(boundUsage({ prompt_tokens: 11, completion_tokens: 8 }, 'one two three four five six seven eight', limits), {
      usage: { prompt_tokens: 11, completion_tokens: 8 },
      capped: false,
    });
    // more prompt tokens than the prompt can hold: impossible
    const lie = boundUsage({ prompt_tokens: Number.MAX_SAFE_INTEGER, completion_tokens: 1 }, 'x', limits);
    assert.match(lie.violation ?? '', /prompt_tokens .* exceed the 543 tokens the prompt can hold/);
    assert.equal(lie.usage.prompt_tokens, limits.promptAllowance);
    // more completion tokens than max_tokens: impossible; billed at most max_tokens
    const long = boundUsage({ prompt_tokens: 11, completion_tokens: 100 }, 'a'.repeat(400), limits);
    assert.match(long.violation ?? '', /exceed max_tokens 8/);
    assert.equal(long.usage.completion_tokens, 8);
    // more visible tokens than the streamed text holds: billed at what it holds (⌈3/2⌉ + slack)
    const padded = boundUsage({ prompt_tokens: 11, completion_tokens: 8 }, 'abc', usageLimits([{ role: 'user', content: 'x' }]));
    assert.deepEqual([padded.usage.completion_tokens, padded.capped, padded.violation], [8, false, undefined]);
    const inflated = boundUsage({ prompt_tokens: 11, completion_tokens: 900 }, 'abc', usageLimits([{ role: 'user', content: 'x' }]));
    assert.deepEqual([inflated.usage.completion_tokens, inflated.capped], [2 + 16, true]);
    // reasoning reported apart from visible output is kept (normalization caps it at ρ × visible)
    const reasoning = boundUsage({ prompt_tokens: 11, completion_tokens: 40, reasoning_tokens: 32 }, 'eight visible tokens here, honestly', usageLimits([{ role: 'user', content: 'x' }], 64));
    assert.deepEqual(reasoning.usage, { prompt_tokens: 11, completion_tokens: 40, reasoning_tokens: 32 });
    // non-ASCII text: a token per byte at most
    assert.deepEqual([tokenCeiling('日本'), tokenAllowance('日本'), tokenAllowance('abcd')], [6, 6, 2]);
  });

  test('formats scaled amounts exactly', () => {
    assert.equal(formatScaled(123_450_000n), '1234.5');
    assert.equal(formatScaled(0n), '0');
    assert.equal(formatScaled(-5n), '-0.00005');
    assert.equal(formatScaled(ratePerMinuteScaled(3n)), '30000');
  });

  test('a bucket admits up to its level, refills continuously without drift and reports the wait', () => {
    const rate = ratePerMinuteScaled(1n); // 10,000 dTok per minute
    const bucket = new TokenBucket(rate, 0);
    assert.deepEqual(bucket.tryTake(S(6_000n), 0), { ok: true });
    assert.equal(bucket.levelAt(0), S(4_000n));
    const refused = bucket.tryTake(S(5_000n), 0);
    assert.deepEqual(refused, { ok: false, retryAfterMs: 6_000 });
    // refill in uneven steps: exactly 1/2 minute of rate after 30 s
    bucket.adjust(-S(4_000n), 0);
    let t = 0;
    while (t < 29_995) {
      t += 7;
      bucket.levelAt(t);
    }
    assert.equal(bucket.levelAt(30_000), rate / 2n);
    assert.equal(bucket.levelAt(10_000_000), rate); // never above one minute of burst
  });

  test('a full bucket admits a request larger than itself; the level goes negative', () => {
    const bucket = new TokenBucket(S(10_000n), 0);
    assert.deepEqual(bucket.tryTake(S(12_000n), 0), { ok: true });
    assert.equal(bucket.levelAt(0), -S(2_000n));
    const r = bucket.tryTake(S(10n), 0);
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.retryAfterMs, Math.ceil((2_010 * 60_000) / 10_000));
  });

  test('the meter settles reservations at the measured dTok and refunds failures', () => {
    let now = 0;
    const meter = new Meter({ nowMs: () => now });
    const buyer = devAccount(11).address;
    const a = meter.admit(buyer, 1n, 1n, S(1_000n));
    assert.ok(a.ok);
    meter.settle(a.reservation, S(1_500n));
    assert.equal(meter.snapshot(buyer)[0]!.levelDTok, '8500');
    const b = meter.admit(buyer, 1n, 1n, S(2_000n));
    assert.ok(b.ok);
    meter.refund(b.reservation);
    assert.equal(meter.snapshot(buyer)[0]!.levelDTok, '8500');
    // a larger balance raises the rate; a smaller one caps the level
    now = 60_000;
    meter.admit(buyer, 1n, 2n, 0n);
    assert.equal(meter.capacityOf(buyer, 1n), ratePerMinuteScaled(2n));
    meter.admit(buyer, 1n, 1n, 0n);
    assert.equal(meter.snapshot(buyer)[0]!.levelDTok, '10000');
    assert.equal(meter.capacityOf(buyer, 2n), undefined);
    const refused = meter.admit(devAccount(12).address, 1n, 1n, S(10_000n));
    assert.ok(refused.ok);
    const again = meter.admit(devAccount(12).address, 1n, 1n, S(1n));
    assert.equal(again.ok, false);
    if (!again.ok) assert.equal(again.retryAfterSeconds, 1);
  });
});

/** A connected node as the router sees it. */
const session = (provider: Address, models: string[], extra: Partial<{ inflight: number; connectedAt: Date; backend: string }> = {}): NodeSession =>
  ({
    connectionId: `node_${provider.slice(2, 10)}_${models.join('_')}_${extra.inflight ?? 0}`,
    provider,
    models: models.map((id) => ({ id })),
    backend: extra.backend ?? 'mock',
    isOpen: true,
    inflight: extra.inflight ?? 0,
    connectedAt: extra.connectedAt ?? new Date(0),
  }) as unknown as NodeSession;

describe('routing', () => {
  const [p1, p2, p3] = [devAccount(4).address, devAccount(5).address, devAccount(6).address];
  const positions = [
    { seller: p1, lots: 3n, notional: 0n },
    { seller: p2, lots: 1n, notional: 0n },
  ];

  test('smooth weighted round-robin: exactly lots-proportional over each cycle', () => {
    const registry = new NodeRegistry();
    registry.add(session(p1, ['m']));
    registry.add(session(p2, ['m']));
    const router = new Router(registry);
    const picks: string[] = [];
    for (let i = 0; i < 8; i++) {
      const r = router.pick(1n, positions, 'm');
      assert.ok(r.ok);
      picks.push(r.route.seller === p1 ? 'A' : 'B');
    }
    assert.deepEqual(picks, ['A', 'A', 'B', 'A', 'A', 'A', 'B', 'A']);
    // series and models keep separate state
    const other = router.pick(2n, positions, 'm');
    assert.ok(other.ok && other.route.seller === p1);
  });

  test('skips excluded sellers, filters by model and tells "model not found" from "nobody connected"', () => {
    const registry = new NodeRegistry();
    registry.add(session(p1, ['m']));
    registry.add(session(p2, ['m', 'Other-Model:latest']));
    const router = new Router(registry);
    const excluded = router.pick(1n, positions, 'm', new Set([p1.toLowerCase()]));
    assert.ok(excluded.ok && excluded.route.seller === p2);
    const tagged = router.pick(1n, positions, 'other-model');
    assert.ok(tagged.ok && tagged.route.seller === p2 && tagged.route.model === 'Other-Model:latest');
    const auto = router.pick(1n, positions, 'auto');
    assert.ok(auto.ok && auto.route.model === 'm');
    assert.deepEqual(router.pick(1n, positions, 'nope'), { ok: false, reason: 'model_not_found', available: ['Other-Model:latest', 'm'] });
    assert.deepEqual(router.pick(1n, [{ seller: p3, lots: 5n, notional: 0n }], 'm'), { ok: false, reason: 'no_provider', available: [] });
    assert.equal(router.pick(1n, [{ seller: p1, lots: 0n, notional: 0n }], 'm').ok, false);
  });

  test('within a seller the least busy connection serves; registry lists models', () => {
    const registry = new NodeRegistry();
    const busy = session(p1, ['m'], { inflight: 3 });
    const idle = session(p1, ['m', 'n'], { inflight: 1, connectedAt: new Date(5) });
    registry.add(busy);
    registry.add(idle);
    assert.deepEqual(registry.byProvider(p1), [idle, busy]);
    const models = registry.models();
    assert.deepEqual([...models.keys()].sort(), ['m', 'n']);
    assert.deepEqual([...models.get('m')!.providers], [p1]);
    registry.remove(idle);
    assert.deepEqual(registry.byProvider(p1), [busy]);
  });

  test('forget drops the state of series that are no longer active', () => {
    const registry = new NodeRegistry();
    registry.add(session(p1, ['m']));
    registry.add(session(p2, ['m']));
    const router = new Router(registry);
    router.pick(1n, positions, 'm');
    router.forget(new Set(['2']));
    // state was dropped: the next pick starts a fresh cycle (A first)
    const r = router.pick(1n, positions, 'm');
    assert.ok(r.ok && r.route.seller === p1);
    assert.equal(normalizeModelId(' Llama3.1:8B '), 'llama3.1:8b');
    assert.equal(normalizeModelId('qwen2.5:latest'), 'qwen2.5');
  });
});

describe('request parsing', () => {
  const bad = (body: unknown, code: string, param?: string): void => {
    assert.throws(
      () => parseChatRequest(body),
      (e: unknown) => e instanceof OpenAIError && e.status === 400 && e.toJSON().error.code === code && (param === undefined || e.toJSON().error.param === param),
    );
  };

  test('defaults: model auto, no stream, no usage chunk', () => {
    const r = parseChatRequest({ messages: [{ role: 'user', content: 'hi' }] });
    assert.deepEqual(r, { model: 'auto', messages: [{ role: 'user', content: 'hi' }], stream: false, includeUsage: false });
  });

  test('accepts OpenAI shapes: text parts, max_completion_tokens, stop string, stream_options', () => {
    const r = parseChatRequest({
      model: 'llama3.1:8b',
      messages: [
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: [{ type: 'text', text: 'Hello ' }, { type: 'text', text: 'there' }], name: 'ana' },
      ],
      max_tokens: 10,
      max_completion_tokens: 20,
      stop: 'END',
      stream: true,
      stream_options: { include_usage: true },
      temperature: 0.2,
      top_p: 0.9,
      seed: 4,
      user: 'ignored',
    });
    assert.equal(r.messages[1]!.content, 'Hello there');
    assert.equal(r.messages[1]!.name, 'ana');
    assert.deepEqual([r.maxTokens, r.stop, r.stream, r.includeUsage, r.temperature, r.topP, r.seed], [20, ['END'], true, true, 0.2, 0.9, 4]);
    assert.deepEqual(toNodeJob(r, 'llama3.1:8b'), {
      model: 'llama3.1:8b',
      messages: r.messages,
      max_tokens: 20,
      temperature: 0.2,
      top_p: 0.9,
      stop: ['END'],
      seed: 4,
    });
  });

  test('rejects what the gateway cannot serve with OpenAI-style errors', () => {
    bad([], 'invalid_value');
    bad({ messages: [] }, 'invalid_value', 'messages');
    bad({ messages: [{ role: 'robot', content: 'x' }] }, 'invalid_value', 'messages[0].role');
    bad({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'x' } }] }] }, 'unsupported_content', 'messages[0].content');
    bad({ messages: [{ role: 'user', content: 'x' }], max_tokens: 1.5 }, 'invalid_value', 'max_tokens');
    bad({ messages: [{ role: 'user', content: 'x' }], temperature: 3 }, 'invalid_value', 'temperature');
    bad({ messages: [{ role: 'user', content: 'x' }], stop: ['a', 'b', 'c', 'd', 'e'] }, 'invalid_value', 'stop');
    bad({ messages: [{ role: 'user', content: 'x' }], tools: [{ type: 'function' }] }, 'unsupported_parameter', 'tools');
    bad({ messages: [{ role: 'user', content: 'x' }], stream: 'yes' }, 'invalid_value', 'stream');
  });
});

describe('spot price, probe speed and phases', () => {
  test('spot: the index value, else the seller’s VWAP (a single print never sets it)', () => {
    const position = { notional: 3_000_000n, lots: 3n };
    assert.deepEqual(chooseSpot({ indexValue: 7n }, position, LOT), { price: 7n, source: 'index' });
    assert.deepEqual(chooseSpot({ indexValue: 0n }, position, LOT), { price: vwap(3_000_000n, 3n, LOT), source: 'sellerVwap' });
  });

  test('probe speed: measured over the streamed generation, or the mock backend’s report when trusted', () => {
    const request = probeRequest('m', (min) => min); // 64 tokens
    const text = 'one hundred, '.repeat(40); // 520 ASCII characters: room for 260 tokens
    const outcome = (o: Partial<JobOutcome>): JobOutcome =>
      ({ content: text, usage: { prompt_tokens: 20, completion_tokens: 64 }, finishReason: 'length', metrics: { tokPerSec: 500 }, ttftMs: 200, durationMs: 1_200, chunks: 64, measuredTokPerSec: 64, ...o }) as JobOutcome;
    const mock = session(devAccount(4).address, ['m']);
    const real = session(devAccount(4).address, ['m'], { backend: 'ollama' });
    assert.deepEqual(judgeProbe(mock, outcome({}), request, true), { completed: true, tokPerSec: 500, error: null });
    assert.deepEqual(judgeProbe(mock, outcome({}), request, false), { completed: true, tokPerSec: 64, error: null });
    assert.deepEqual(judgeProbe(real, outcome({}), request, true), { completed: true, tokPerSec: 64, error: null });
    // the node's token count is capped by the streamed text and max_tokens
    assert.equal(judgeProbe(real, outcome({ content: 'one, two', usage: { prompt_tokens: 20, completion_tokens: 64 } }), request, false).error, 'too little output to time (20 tokens; at least 32)');
    assert.match(judgeProbe(real, outcome({ usage: { prompt_tokens: 20, completion_tokens: 1_000_000 } }), request, false).error ?? '', /exceed max_tokens 64/);
    assert.match(judgeProbe(real, outcome({ chunks: 1 }), request, false).error ?? '', /not streamed/);
    assert.equal(judgeProbe(real, outcome({ usage: { prompt_tokens: 20, completion_tokens: 0 } }), request, false).completed, false);
    // probes are unpredictable counting tasks of 64–96 tokens
    const a = probeRequest('m');
    assert.ok(a.max_tokens! >= 64 && a.max_tokens! <= 96);
    assert.match(a.messages[0]!.content, /^Write out every whole number from \d+ to \d+ in words/);
    // generation phase when it lasted 100 ms or more, else the whole job
    assert.equal(measureTokPerSec(100, 200, 1_200), 100);
    assert.equal(measureTokPerSec(10, 50, 100), 100);
    assert.equal(measureTokPerSec(0, 10, 100), undefined);
  });

  test('a series is upcoming before start, active in [start, end) and ended from end', () => {
    const chain = new FakeChain();
    const id = chain.addSeries(T0);
    const s = chain.series.get(id)!;
    assert.equal(phaseOf(s, T0 - 1n), 'upcoming');
    assert.equal(phaseOf(s, T0), 'active');
    assert.equal(phaseOf(s, T0 + 3_599n), 'active');
    assert.equal(phaseOf(s, T0 + 3_600n), 'ended');
  });
});

describe('market and entitlement caches', () => {
  test('series are read once; positions freeze a minute after the window opens', async () => {
    let now = 0;
    const chain = new FakeChain();
    const id = chain.addSeries(T0);
    chain.addPosition(id, devAccount(4).address, 2n);
    const market = new Market(chain, { seriesTtlMs: 5_000, sellersTtlMs: 15_000, nowMs: () => now });
    assert.equal((await market.allSeries()).length, 1);
    await market.allSeries();
    assert.equal(chain.calls.get('getSeries'), 1);
    assert.equal(chain.calls.get('seriesCount'), 1);
    // a new series appears after the TTL
    chain.addSeries(T0 + 3_600n);
    now = 5_000;
    assert.equal((await market.allSeries()).length, 2);
    assert.equal(chain.calls.get('getSeries'), 2);
    // an unknown id forces a refresh (at most once a second)
    chain.addSeries(T0 + 7_200n);
    now = 6_500;
    assert.ok(await market.getSeries(3n));
    assert.equal(await market.getSeries(99n), undefined);
    const entry = (await market.getSeries(id))!;
    // before start + 60 s positions are re-read after the TTL; afterwards they are frozen
    await market.positions(entry, T0 + 10n);
    now += 15_000;
    await market.positions(entry, T0 + 61n);
    assert.equal(chain.calls.get('sellersOf'), 2);
    chain.addPosition(id, devAccount(5).address, 1n);
    now += 60_000;
    assert.equal((await market.positions(entry, T0 + 600n)).length, 1);
    assert.equal(chain.calls.get('sellersOf'), 2);
  });

  test('holdings are cached for the TTL and re-read when a new series opens', async () => {
    let now = 0;
    const chain = new FakeChain();
    const s1 = chain.addSeries(T0);
    const buyer = devAccount(11).address;
    chain.setBalance(buyer, s1, 2n);
    const market = new Market(chain, { seriesTtlMs: 0, nowMs: () => now });
    const auth = new Authenticator(chain, market, { cacheMs: 15_000, nowMs: () => now });
    assert.deepEqual((await auth.holdings(buyer, T0 + 10n)).map((h) => h.lots), [2n]);
    chain.setBalance(buyer, s1, 5n);
    now = 10_000;
    assert.deepEqual((await auth.holdings(buyer, T0 + 10n)).map((h) => h.lots), [2n]);
    now = 15_000;
    assert.deepEqual((await auth.holdings(buyer, T0 + 10n)).map((h) => h.lots), [5n]);
    const s2 = chain.addSeries(T0 + 3_600n);
    chain.setBalance(buyer, s2, 1n);
    assert.deepEqual((await auth.holdings(buyer, T0 + 3_600n)).map((h) => [h.entry.id, h.lots]), [[s2, 1n]]);
    assert.equal(chain.calls.get('balancesOf'), 3);
  });
});

describe('configuration', () => {
  test('defaults and validation of gateway variables', () => {
    const env = readGatewayEnv({ TNE_DATA_DIR: '/var/tne' }, '/');
    assert.deepEqual([env.port, env.host, env.rpcUrl, env.chainId, env.attestorEnabled, env.attestIntervalSeconds], [8787, '127.0.0.1', 'http://127.0.0.1:8545', undefined, true, 5]);
    assert.deepEqual(env.corsOrigins, ['*']);
    assert.equal(env.dataDir, '/var/tne/gateway');
    assert.equal(env.trustMockSpeed, undefined);
    const key = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
    const custom = readGatewayEnv(
      { GATEWAY_PORT: '0', ATTESTOR_KEY: `${key},${key}`, TRUST_MOCK_SPEED: 'false', GATEWAY_CORS_ORIGINS: 'http://a.test, http://b.test', REVOKED_KEY_NONCES: 'FEEDFACEFEEDFACE' },
      '/',
    );
    assert.deepEqual([custom.port, custom.attestorKeys, custom.trustMockSpeed, custom.corsOrigins, custom.revokedNonces], [0, [key], false, ['http://a.test', 'http://b.test'], ['feedfacefeedface']]);
    assert.deepEqual(env.publicUrls, []);
    assert.deepEqual(readGatewayEnv({ GATEWAY_PUBLIC_URL: 'https://gw.example, wss://gw2.example' }, '/').publicUrls, ['https://gw.example', 'wss://gw2.example']);
    assert.throws(() => readGatewayEnv({ GATEWAY_PUBLIC_URL: 'gw.example' }), /GATEWAY_PUBLIC_URL/);
    assert.throws(() => readGatewayEnv({ GATEWAY_PORT: 'eighty' }), /GATEWAY_PORT must be an integer/);
    assert.throws(() => readGatewayEnv({ RPC_URL: 'ftp://x' }), /RPC_URL/);
    assert.throws(() => readGatewayEnv({ ATTESTOR_KEY: '0x1234' }), /ATTESTOR_KEY/);
    assert.throws(() => readGatewayEnv({ REVOKED_KEY_NONCES: 'xyz' }), /REVOKED_KEY_NONCES/);
    assert.throws(() => readGatewayEnv({ LOG_LEVEL: 'loud' }), /LOG_LEVEL|log level/);
  });
});
