/**
 * Gateway end to end: a real HTTP server on a random port, real node agents (the node agent's client
 * and mock backend) over WebSocket, and an in-memory chain.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { WebSocket } from 'ws';
import { keccak256, stringToBytes, type Address } from 'viem';
import {
  NODE_CONNECT_PATH,
  NodeCloseCode,
  createApiKey,
  deliveryOracleDomain,
  devAccount,
  encodeApiKey,
  encodeNodeMessage,
  gatewayOrigin,
  nodeLoginMessage,
  recoverDeliveryReportSigner,
  vwap,
} from '@tne/sdk';
import { mockTokens } from '../../node/src/backends/mock.js';
import type { Evidence, ReportState } from '../src/attestor.js';
import { parseChatRequest, toNodeJob } from '../src/openai.js';
import { FakeChain, T0, sseData, startHarness, type Harness } from './helpers.js';

// Providers 4–7, buyers 11–13, an unregistered account and the attestor of the dev seed.
const A = devAccount(4);
const B = devAccount(5);
const C = devAccount(6);
const D = devAccount(7);
const E = devAccount(9);
const BUYER = devAccount(11);
const SMALL_BUYER = devAccount(12);
const STRANDED_BUYER = devAccount(13);
const OUTSIDER = devAccount(8);
const ATTESTOR = devAccount(1);

const MESSAGES = [{ role: 'user', content: 'Count the lots.' }];

interface ErrorBody {
  readonly error: { readonly message: string; readonly type: string; readonly code: string | null; readonly param: string | null };
}

interface Tne {
  readonly seriesId: string;
  readonly provider: Address;
  readonly dTok: string;
  readonly receiptId: string;
}

interface Usage {
  readonly prompt_tokens: number;
  readonly completion_tokens: number;
  readonly total_tokens: number;
}

interface Completion {
  readonly id: string;
  readonly object: string;
  readonly model: string;
  readonly choices: readonly { readonly message: { readonly role: string; readonly content: string }; readonly finish_reason: string }[];
  readonly usage: Usage;
  readonly tne: Tne;
}

interface Chunk {
  readonly id: string;
  readonly object: string;
  readonly model: string;
  readonly choices: readonly { readonly delta: { readonly role?: string; readonly content?: string }; readonly finish_reason: string | null }[];
  readonly usage?: Usage;
  readonly tne?: Tne;
}

interface SellerDelivery {
  readonly seller: Address;
  readonly lots: string;
  readonly contractedDTok: string;
  readonly availabilityBps: number | null;
  readonly probes: { readonly total: number; readonly passed: number };
  readonly requests: { readonly total: number; readonly ok: number; readonly failed: number; readonly excused: number; readonly cancelled: number };
  readonly availabilityShortfallDTok: string;
  readonly trafficShortfallDTok: string;
  readonly shortfallDTok: string;
  readonly boundBy: string;
  readonly deliveredBps: number;
  readonly provisional: boolean;
  readonly report: { readonly status: string; readonly deliveredBps: number; readonly evidenceHash: string } | null;
}

const keyOf = async (account: { address: Address; signMessage: (a: { message: string }) => Promise<`0x${string}`> }): Promise<string> =>
  (await createApiKey({ signer: account })).key;

function post(h: Harness, key: string | undefined, body: unknown, headers: Record<string, string> = {}, signal?: AbortSignal): Promise<Response> {
  return fetch(`${h.url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
}

async function get<T>(h: Harness, path: string, key?: string): Promise<{ status: number; body: T; headers: Headers }> {
  const res = await fetch(`${h.url}${path}`, key ? { headers: { authorization: `Bearer ${key}` } } : {});
  return { status: res.status, body: (await res.json()) as T, headers: res.headers };
}

async function expectError(res: Response, status: number, code: string): Promise<ErrorBody> {
  const body = (await res.json()) as ErrorBody;
  assert.equal(res.status, status, `expected ${status} ${code}, got ${res.status}: ${JSON.stringify(body)}`);
  assert.equal(body.error.code, code);
  assert.equal(typeof body.error.message, 'string');
  return body;
}

async function waitFor(check: () => boolean, timeoutMs = 3_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > until) throw new Error('condition not reached in time');
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** Series 1 (active): A 3 lots, B 1 lot. Series 2 (active): C only. Series 3: upcoming. Series 4 (active): D only. */
function standardMarket(): FakeChain {
  const chain = new FakeChain();
  const s1 = chain.addSeries(T0);
  const s2 = chain.addSeries(T0);
  const s3 = chain.addSeries(T0 + 3_600n);
  const s4 = chain.addSeries(T0);
  chain.addPosition(s1, A.address, 3n);
  chain.addPosition(s1, B.address, 1n);
  chain.addPosition(s2, C.address, 2n);
  chain.addPosition(s4, D.address, 1n);
  chain.setBalance(BUYER.address, s1, 2n);
  chain.setBalance(BUYER.address, s3, 1n);
  chain.setBalance(SMALL_BUYER.address, s1, 1n);
  chain.setBalance(STRANDED_BUYER.address, s4, 1n);
  return chain;
}

describe('authentication and entitlement', () => {
  let h: Harness;
  let key: string;
  before(async () => {
    h = await startHarness(standardMarket(), { auth: { revokedNonces: ['feedfacefeedface'] } });
    await h.connectNode(A);
    await h.connectNode(B);
    key = await keyOf(BUYER);
  });
  after(() => h.close());

  test('accepts a key signed by a holder of an active series', async () => {
    const res = await post(h, key, { model: 'mock-1', messages: MESSAGES, max_tokens: 4 });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-tne-series'), '1');
    const body = (await res.json()) as Completion;
    assert.equal(body.tne.seriesId, '1');
  });

  test('rejects missing, malformed, forged, expired and revoked keys with 401', async () => {
    const body = { messages: MESSAGES };
    await expectError(await post(h, undefined, body), 401, 'missing_api_key');
    await expectError(await post(h, 'tne_not-a-key', body), 401, 'invalid_api_key');
    await expectError(await post(h, 'sk-openai-style-key', body), 401, 'invalid_api_key');

    const genuine = await createApiKey({ signer: BUYER });
    const forged = encodeApiKey(genuine.payload, await OUTSIDER.signMessage({ message: genuine.message }));
    await expectError(await post(h, forged, body), 401, 'invalid_api_key');

    const expired = await createApiKey({ signer: BUYER, now: Math.floor(Date.now() / 1000) - 3_600, ttlSeconds: 60 });
    const e = await expectError(await post(h, expired.key, body), 401, 'expired_api_key');
    assert.match(e.error.message, /expired/);

    const revoked = await createApiKey({ signer: BUYER, nonce: 'feedfacefeedface' });
    await expectError(await post(h, revoked.key, body), 401, 'revoked_api_key');
  });

  test('refuses buyers without units of an active series and validates X-TNE-Series', async () => {
    const body = { messages: MESSAGES, max_tokens: 2 };
    const none = await expectError(await post(h, await keyOf(OUTSIDER), body), 403, 'no_active_capacity');
    assert.match(none.error.message, /holds no units/);
    await expectError(await post(h, key, body, { 'X-TNE-Series': 'abc' }), 400, 'invalid_series');
    await expectError(await post(h, key, body, { 'X-TNE-Series': '99' }), 404, 'series_not_found');
    const upcoming = await expectError(await post(h, key, body, { 'X-TNE-Series': '3' }), 403, 'series_not_active');
    assert.match(upcoming.error.message, /starts at/);
    await expectError(await post(h, key, body, { 'X-TNE-Series': '2' }), 403, 'no_units');
    const ok = await post(h, key, body, { 'X-TNE-Series': '1' });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('x-tne-series'), '1');
  });

  test('rejects malformed request bodies with OpenAI-style 400 errors', async () => {
    await expectError(await post(h, key, '{not json'), 400, 'invalid_json');
    await expectError(await post(h, key, { messages: [] }), 400, 'invalid_value');
    await expectError(await post(h, key, { messages: MESSAGES, max_tokens: 0 }), 400, 'invalid_value');
    await expectError(await post(h, key, { messages: MESSAGES, n: 2 }), 400, 'unsupported_value');
  });

  test('GET /v1/usage needs a key and lists the buyer’s entitlements, buckets and receipts', async () => {
    await expectError(await fetch(`${h.url}/v1/usage`), 401, 'missing_api_key');
    const { status, body } = await get<{
      buyer: string;
      entitlements: { seriesId: string; lots: string; ratePerMinuteDTok: string }[];
      buckets: { seriesId: string; ratePerMinuteDTok: string }[];
      series: { seriesId: string; requests: number; dTok: string }[];
      recent: { status: string }[];
    }>(h, '/v1/usage', key);
    assert.equal(status, 200);
    assert.equal(body.buyer, BUYER.address);
    assert.deepEqual(
      body.entitlements.map((e) => [e.seriesId, e.lots, e.ratePerMinuteDTok]),
      [['1', '2', '20000']],
    );
    assert.deepEqual(body.buckets.map((b) => [b.seriesId, b.ratePerMinuteDTok]), [['1', '20000']]);
    assert.equal(body.series[0]!.seriesId, '1');
    assert.equal(body.series[0]!.requests, 2);
    assert.ok(body.recent.every((r) => r.status === 'ok'));
  });
});

describe('completions and routing', () => {
  let h: Harness;
  let key: string;
  before(async () => {
    h = await startHarness(standardMarket());
    await h.connectNode(A);
    await h.connectNode(B, { models: ['mock-1', 'mock-2'] });
    await h.connectNode(C);
    key = await keyOf(BUYER);
  });
  after(() => h.close());

  test('non-streaming: OpenAI body, deterministic content, exact dTok and a receipt', async () => {
    const body = { model: 'mock-1', messages: MESSAGES, max_tokens: 8, seed: 3 };
    const res = await post(h, key, body);
    assert.equal(res.status, 200);
    const c = (await res.json()) as Completion;
    assert.equal(c.object, 'chat.completion');
    assert.match(c.id, /^chatcmpl-[0-9a-f]{24}$/);
    assert.equal(c.model, 'mock-1');
    assert.equal(c.choices[0]!.message.role, 'assistant');
    assert.equal(c.choices[0]!.message.content, mockTokens(toNodeJob(parseChatRequest(body), 'mock-1'), 8).join(''));
    assert.equal(c.choices[0]!.finish_reason, 'length');
    assert.equal(c.usage.completion_tokens, 8);
    assert.equal(c.usage.total_tokens, c.usage.prompt_tokens + 8);
    // G2: input ×1, output ×5 (SPEC §3)
    assert.equal(c.tne.dTok, String(c.usage.prompt_tokens + 5 * 8));
    assert.equal(c.tne.seriesId, '1');
    assert.ok([A.address, B.address].includes(c.tne.provider));
    assert.equal(res.headers.get('x-tne-provider'), c.tne.provider);
    assert.equal(res.headers.get('x-tne-receipt'), c.tne.receiptId);
    assert.equal(res.headers.get('x-tne-dtok'), c.tne.dTok);
    assert.match(res.headers.get('x-request-id') ?? '', /^req_[0-9a-f]{16}$/);

    const receipt = h.ledger.receiptsOf(1n, c.tne.provider).find((r) => r.id === c.tne.receiptId);
    assert.ok(receipt);
    assert.equal(receipt.status, 'ok');
    assert.equal(receipt.buyer, BUYER.address);
    assert.equal(receipt.dTok, c.tne.dTok);
    assert.equal(receipt.dTokScaled, String(BigInt(c.tne.dTok) * 100_000n));
    const persisted = readFileSync(h.store.receiptsFile(1n), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { id: string });
    assert.ok(persisted.some((r) => r.id === c.tne.receiptId));
  });

  test('streaming: role chunk, content deltas, final chunk with tne, usage chunk and [DONE]', async () => {
    const body = { model: 'mock-1', messages: MESSAGES, max_tokens: 12, seed: 5, stream: true, stream_options: { include_usage: true } };
    const res = await post(h, key, body);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /^text\/event-stream/);
    assert.equal(res.headers.get('x-tne-series'), '1');
    const events = sseData(await res.text());
    assert.equal(events.at(-1), '[DONE]');
    const chunks = events.slice(0, -1).map((e) => JSON.parse(e) as Chunk);
    assert.ok(chunks.every((c) => c.object === 'chat.completion.chunk' && c.id === chunks[0]!.id));
    assert.deepEqual(chunks[0]!.choices[0]!.delta, { role: 'assistant', content: '' });
    const content = chunks
      .filter((c) => c.choices.length > 0 && c.choices[0]!.delta.content)
      .map((c) => c.choices[0]!.delta.content)
      .join('');
    assert.equal(content, mockTokens(toNodeJob(parseChatRequest(body), 'mock-1'), 12).join(''));
    const final = chunks.at(-2)!;
    assert.equal(final.choices[0]!.finish_reason, 'length');
    assert.equal(final.tne?.seriesId, '1');
    const usage = chunks.at(-1)!;
    assert.deepEqual(usage.choices, []);
    assert.equal(usage.usage?.completion_tokens, 12);
    assert.equal(usage.tne?.dTok, String(usage.usage!.prompt_tokens + 5 * 12));
    assert.equal(usage.tne?.receiptId, final.tne?.receiptId);
  });

  test('routes only to sellers of the buyer’s series, in proportion to their lots', async () => {
    const counts = new Map<string, number>();
    for (let i = 0; i < 8; i++) {
      const res = await post(h, key, { model: 'mock-1', messages: MESSAGES, max_tokens: 2 });
      assert.equal(res.status, 200);
      const c = (await res.json()) as Completion;
      counts.set(c.tne.provider, (counts.get(c.tne.provider) ?? 0) + 1);
    }
    // A holds 3 lots and B 1: exactly 3 of every 4 requests go to A; C sells another series
    assert.deepEqual(Object.fromEntries(counts), { [A.address]: 6, [B.address]: 2 });
  });

  test('filters sellers by model; "auto" takes any', async () => {
    for (let i = 0; i < 3; i++) {
      const res = await post(h, key, { model: 'mock-2', messages: MESSAGES, max_tokens: 2 });
      const c = (await res.json()) as Completion;
      assert.equal(c.tne.provider, B.address);
      assert.equal(c.model, 'mock-2');
    }
    const tagged = (await (await post(h, key, { model: 'MOCK-2:latest', messages: MESSAGES, max_tokens: 2 })).json()) as Completion;
    assert.equal(tagged.model, 'mock-2');
    const missing = await expectError(await post(h, key, { model: 'gpt-9', messages: MESSAGES }), 404, 'model_not_found');
    assert.match(missing.error.message, /mock-1, mock-2/);
    const auto = await post(h, key, { model: 'auto', messages: MESSAGES, max_tokens: 2 });
    assert.equal(auto.status, 200);
    const noModel = await post(h, key, { messages: MESSAGES, max_tokens: 2 });
    assert.equal(noModel.status, 200);
  });

  test('answers 503 with Retry-After when no seller of the series is connected', async () => {
    const res = await post(h, await keyOf(STRANDED_BUYER), { messages: MESSAGES });
    await expectError(res, 503, 'no_provider_available');
    assert.equal(res.headers.get('retry-after'), '10');
  });

  test('rate-limits each buyer and series at lots × 10,000 dTok per minute', async () => {
    const smallKey = await keyOf(SMALL_BUYER);
    // ≈12,000 prompt tokens against a 1-unit bucket of 10,000 dTok: admitted (full bucket), then the level is negative
    const big = await post(h, smallKey, { model: 'mock-1', messages: [{ role: 'user', content: 'x'.repeat(48_000) }], max_tokens: 4 });
    assert.equal(big.status, 200);
    const limited = await post(h, smallKey, { model: 'mock-1', messages: MESSAGES, max_tokens: 4 });
    const err = await expectError(limited, 429, 'rate_limit_exceeded');
    assert.match(err.error.message, /1 unit\(s\) of series 1/);
    const retry = Number(limited.headers.get('retry-after'));
    assert.ok(retry >= 1 && retry <= 60, `Retry-After ${retry}`);
    // another buyer's bucket is separate
    assert.equal((await post(h, key, { model: 'mock-1', messages: MESSAGES, max_tokens: 2 })).status, 200);
    const usage = await get<{ buckets: { seriesId: string; ratePerMinuteDTok: string; levelDTok: string }[] }>(h, '/v1/usage', smallKey);
    assert.equal(usage.body.buckets[0]!.ratePerMinuteDTok, '10000');
    assert.ok(Number(usage.body.buckets[0]!.levelDTok) < 0);
  });

  test('GET /health, /v1/models and /v1/providers describe the network', async () => {
    const health = await get<{ status: string; chainId: number; nodes: number; chainTime: string }>(h, '/health');
    assert.equal(health.status, 200);
    assert.equal(health.body.status, 'ok');
    assert.equal(health.body.chainId, 31337);
    assert.equal(health.body.nodes, 3);
    assert.equal(health.body.chainTime, String(T0 + 600n));

    const models = await get<{ object: string; data: { id: string; tne: { providers: string[]; series: string[]; backends: string[] } }[] }>(h, '/v1/models');
    assert.equal(models.body.object, 'list');
    const m1 = models.body.data.find((m) => m.id === 'mock-1')!;
    assert.deepEqual(m1.tne.providers, [A.address, B.address, C.address].sort());
    assert.deepEqual(m1.tne.series, ['1', '2']);
    assert.deepEqual(m1.tne.backends, ['mock']);
    assert.deepEqual(models.body.data.find((m) => m.id === 'mock-2')!.tne.series, ['1']);

    const providers = await get<{ nodes: { provider: string; jobsCompleted: number }[]; series: { seriesId: string; sellers: { seller: string; lots: string; connected: boolean }[] }[] }>(
      h,
      '/v1/providers',
    );
    assert.equal(providers.body.nodes.length, 3);
    const s4 = providers.body.series.find((s) => s.seriesId === '4')!;
    assert.deepEqual(s4.sellers.map((s) => [s.seller, s.lots, s.connected]), [[D.address, '1', false]]);
    const s1 = providers.body.series.find((s) => s.seriesId === '1')!;
    assert.ok(s1.sellers.every((s) => s.connected));
  });

  test('unknown routes, CORS preflight and request ids', async () => {
    await expectError(await fetch(`${h.url}/v1/nope`), 404, 'not_found');
    const pre = await fetch(`${h.url}/v1/chat/completions`, {
      method: 'OPTIONS',
      headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type,x-tne-series' },
    });
    assert.ok(pre.status === 204 || pre.status === 200);
    assert.equal(pre.headers.get('access-control-allow-origin'), '*');
    assert.match(pre.headers.get('access-control-allow-headers') ?? '', /x-tne-series/i);
    const res = await fetch(`${h.url}/health`, { headers: { 'x-request-id': 'trace-123' } });
    assert.equal(res.headers.get('x-request-id'), 'trace-123');
  });
});

describe('failover and failed requests', () => {
  let h: Harness;
  let key: string;
  before(async () => {
    const chain = new FakeChain();
    const s1 = chain.addSeries(T0);
    chain.addPosition(s1, A.address, 3n);
    chain.addPosition(s1, B.address, 1n);
    chain.setBalance(BUYER.address, s1, 2n);
    h = await startHarness(chain);
    await h.connectNode(A);
    await h.connectNode(B, { models: ['mock-1', 'mock-2'], failEvery: 1 });
    key = await keyOf(BUYER);
  });
  after(() => h.close());

  test('a failed attempt is a receipt against the seller and the request moves to another seller', async () => {
    const providers: string[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await post(h, key, { model: 'mock-1', messages: MESSAGES, max_tokens: 4 });
      assert.equal(res.status, 200);
      providers.push(((await res.json()) as Completion).tne.provider);
    }
    // the third request was routed to B (1 of every 4), failed there and was served by A
    assert.deepEqual(providers, [A.address, A.address, A.address, A.address]);
    const failed = h.ledger.receiptsOf(1n, B.address);
    assert.equal(failed.length, 1);
    assert.equal(failed[0]!.status, 'failed');
    assert.match(failed[0]!.error ?? '', /mock failure/);
    assert.equal(failed[0]!.dTok, '0');
    // estimate of the failed request: prompt (11) + max_tokens × 5
    assert.equal(failed[0]!.failedDTokScaled, String((11n + 4n * 5n) * 100_000n));
    const retried = h.ledger.receiptsOf(1n, A.address).find((r) => r.requestId === failed[0]!.requestId);
    assert.equal(retried?.attempt, 2);
    assert.equal(retried?.status, 'ok');
  });

  test('a stream fails over before its first delta', async () => {
    for (let i = 0; i < 4; i++) {
      const res = await post(h, key, { model: 'mock-1', messages: MESSAGES, max_tokens: 4, stream: true });
      const events = sseData(await res.text());
      assert.equal(events.at(-1), '[DONE]');
      const final = JSON.parse(events.at(-2)!) as Chunk;
      assert.equal(final.tne?.provider, A.address);
    }
    assert.equal(h.ledger.receiptsOf(1n, B.address).filter((r) => r.status === 'failed').length, 2);
  });

  test('when no other seller serves the model the buyer gets 502 and is not charged', async () => {
    const before = h.meter.snapshot(BUYER.address)[0]!.levelDTok;
    const res = await post(h, key, { model: 'mock-2', messages: MESSAGES, max_tokens: 4 });
    const err = await expectError(res, 502, 'provider_failed');
    assert.match(err.error.message, /mock failure/);
    // the reservation was refunded: the level only refilled meanwhile
    assert.ok(Number(h.meter.snapshot(BUYER.address)[0]!.levelDTok) >= Number(before));

    const streamed = await post(h, key, { model: 'mock-2', messages: MESSAGES, max_tokens: 4, stream: true });
    assert.equal(streamed.status, 200);
    const events = sseData(await streamed.text());
    const error = JSON.parse(events.at(-1)!) as ErrorBody;
    assert.equal(error.error.code, 'provider_failed');
  });

  test('a client that disconnects cancels the job and pays for what was streamed', async () => {
    const chain = new FakeChain();
    const s1 = chain.addSeries(T0);
    chain.addPosition(s1, A.address, 1n);
    chain.setBalance(BUYER.address, s1, 1n);
    const slow = await startHarness(chain);
    try {
      const node = await slow.connectNode(A, { tokPerSec: 20 });
      const controller = new AbortController();
      const res = await post(slow, key, { model: 'mock-1', messages: MESSAGES, max_tokens: 200, stream: true }, {}, controller.signal);
      const reader = res.body!.getReader();
      let text = '';
      while (!/"content":"[^"]/.test(text)) {
        const { value, done } = await reader.read();
        if (done) break;
        text += new TextDecoder().decode(value);
      }
      controller.abort();
      await waitFor(() => slow.ledger.receiptsOf(1n, A.address).some((r) => r.status === 'cancelled'));
      const receipt = slow.ledger.receiptsOf(1n, A.address)[0]!;
      assert.equal(receipt.status, 'cancelled');
      assert.ok(BigInt(receipt.dTokScaled) > 0n);
      await waitFor(() => slow.ledger.inflight(1n) === 0);
      // the node dropped the job without reporting done or error
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(node.jobsDone, 0);
      assert.equal(node.jobsFailed, 0);
    } finally {
      await slow.close();
    }
  });
});

describe('probes', () => {
  let h: Harness;
  before(async () => {
    const chain = new FakeChain();
    const g2 = chain.addSeries(T0, 2);
    const g4 = chain.addSeries(T0, 4);
    chain.addPosition(g2, A.address, 1n);
    chain.addPosition(g2, B.address, 1n);
    chain.addPosition(g2, D.address, 1n);
    chain.addPosition(g2, E.address, 1n);
    chain.addPosition(g4, A.address, 1n);
    chain.addPosition(g4, E.address, 1n);
    h = await startHarness(chain);
    await h.connectNode(A); // 5,000 tok/s
    await h.connectNode(B, { tokPerSec: 50 }); // below the G2 floor of 60
    await h.connectNode(E, { tokPerSec: 200 }); // above G2 (60), below G4 (400); D has no node
  });
  after(() => h.close());

  test('one probe per seller is judged against the floor of each series grade', async () => {
    const round = await h.prober.tick();
    assert.ok(round);
    assert.deepEqual({ series: round.series, sellers: round.sellers, passed: round.passed, failed: round.failed }, { series: 2, sellers: 4, passed: 3, failed: 3 });
    const one = (series: bigint, seller: Address) => {
      const p = h.ledger.probesOf(series, seller);
      assert.equal(p.length, 1);
      return p[0]!;
    };
    assert.equal(one(1n, A.address).passed, true);
    assert.equal(one(2n, A.address).passed, true);
    const slow = one(1n, B.address);
    assert.deepEqual([slow.completed, slow.passed, slow.tokPerSec, slow.floorTokPerSec, slow.error], [true, false, 50, 60, 'below the 60 tok/s floor of the series grade']);
    const absent = one(1n, D.address);
    assert.deepEqual([absent.completed, absent.passed, absent.error, absent.node], [false, false, 'no node connected', null]);
    assert.equal(one(1n, E.address).passed, true);
    const e4 = one(2n, E.address);
    assert.deepEqual([e4.passed, e4.floorTokPerSec], [false, 400]);
    // probes mark the series as observed (so they are attested after their end)
    assert.deepEqual(h.ledger.watchedSeries(), [1n, 2n]);
  });

  test('availability is visible per seller while the series runs', async () => {
    const { body } = await get<{ phase: string; observed: boolean; sellers: SellerDelivery[] }>(h, '/v1/series/1/delivery');
    assert.equal(body.phase, 'active');
    assert.equal(body.observed, true);
    const bySeller = new Map(body.sellers.map((s) => [s.seller, s]));
    assert.equal(bySeller.get(A.address)!.availabilityBps, 10_000);
    assert.equal(bySeller.get(B.address)!.availabilityBps, 0);
    assert.equal(bySeller.get(D.address)!.availabilityBps, 0);
    assert.equal(bySeller.get(B.address)!.provisional, true);
  });
});

describe('delivery accounting and attestation', () => {
  let h: Harness;
  let chain: FakeChain;
  let key: string;
  let delivery: Map<string, SellerDelivery>;
  before(async () => {
    chain = new FakeChain();
    const s1 = chain.addSeries(T0); // T0 … T0+1h, observed
    const s2 = chain.addSeries(T0 + 3_600n); // upcoming while the gateway runs: never observed
    chain.addPosition(s1, A.address, 3n);
    chain.addPosition(s1, B.address, 1n);
    chain.addPosition(s1, C.address, 1n);
    chain.addPosition(s1, D.address, 1n);
    chain.addPosition(s2, A.address, 1n);
    chain.setBalance(BUYER.address, s1, 5n);
    chain.attestors.add(ATTESTOR.address.toLowerCase());
    h = await startHarness(chain, { signers: [ATTESTOR] });
    await h.connectNode(A);
    await h.connectNode(B, { models: ['mock-b'], failEvery: 3 }); // probes 1 and 2 pass, job 3 (a request) fails
    await h.connectNode(C, { tokPerSec: 50 }); // completes, but below the G2 floor
    key = await keyOf(BUYER);
  });
  after(() => h.close());

  test('probes, a late node and a failed request give each seller its shortfall', async () => {
    await h.prober.tick(); // D has no node yet
    await h.connectNode(D);
    await h.prober.tick();
    const failed = await post(h, key, { model: 'mock-b', messages: MESSAGES, max_tokens: 1_000 });
    await expectError(failed, 502, 'provider_failed');
    const served = await post(h, key, { model: 'mock-1', messages: MESSAGES, max_tokens: 3 }, { 'X-TNE-Series': '1' });
    assert.equal(served.status, 200);

    const { body } = await get<{ lotDTok: string; sellers: SellerDelivery[] }>(h, '/v1/series/1/delivery');
    assert.equal(body.lotDTok, '600000');
    delivery = new Map(body.sellers.map((s) => [s.seller, s]));
    const a = delivery.get(A.address)!;
    assert.deepEqual([a.contractedDTok, a.availabilityBps, a.deliveredBps, a.boundBy], ['1800000', 10_000, 10_000, 'none']);

    // traffic: the failed request's estimate, 11 + 1,000 × 5 = 5,011 dTok, is short of 600,000 contracted
    const b = delivery.get(B.address)!;
    assert.equal(b.availabilityBps, 10_000);
    assert.deepEqual(b.probes, { total: 2, passed: 2 });
    assert.deepEqual(b.requests, { total: 1, ok: 0, failed: 1, excused: 0, cancelled: 0 });
    assert.equal(b.trafficShortfallDTok, '5011');
    assert.equal(b.availabilityShortfallDTok, '0');
    assert.equal(b.deliveredBps, Math.floor(((600_000 - 5_011) * 10_000) / 600_000)); // 9916
    assert.equal(b.deliveredBps, 9_916);
    assert.equal(b.boundBy, 'traffic');

    // availability: every probe of the slow node failed
    const c = delivery.get(C.address)!;
    assert.deepEqual([c.availabilityBps, c.availabilityShortfallDTok, c.deliveredBps, c.boundBy], [0, '600000', 0, 'availability']);

    // availability: one of two probes (no node in the first round)
    const d = delivery.get(D.address)!;
    assert.deepEqual([d.availabilityBps, d.availabilityShortfallDTok, d.deliveredBps, d.boundBy], [5_000, '300000', 5_000, 'availability']);
    assert.ok(body.sellers.every((s) => s.provisional && s.report === null));
  });

  test('nothing is attested before the series ends', async () => {
    const round = await h.attestor.tick();
    assert.equal(round.reports.length, 0);
    assert.equal(chain.submissions, 0);
    await expectError(await fetch(`${h.url}/v1/evidence/1/${B.address}`), 404, 'evidence_not_found');
  });

  test('after the end each seller gets an EIP-712 report signed by the attestor and submitted on chain', async () => {
    chain.time = T0 + 7_200n; // series 1 and the unobserved series 2 have both ended
    const round = await h.attestor.tick();
    assert.equal(round.reports.length, 4);
    assert.ok(round.reports.every((r) => r.status === 'onchain' && r.submittedBy === 'gateway' && r.txHash !== null));
    assert.equal(chain.reports.size, 4);
    const domain = deliveryOracleDomain(chain.chainId, chain.oracle);
    for (const seller of [A, B, C, D]) {
      const onchain = chain.reports.get(`1:${seller.address.toLowerCase()}`);
      assert.ok(onchain, `report for ${seller.address}`);
      assert.equal(onchain.report.deliveredBps, delivery.get(seller.address)!.deliveredBps);
      assert.equal(onchain.signatures.length, 1);
      assert.equal(await recoverDeliveryReportSigner(domain, onchain.report, onchain.signatures[0]!), ATTESTOR.address);
    }
    // the unobserved series is not attested
    assert.equal([...chain.reports.keys()].some((k) => k.startsWith('2:')), false);
  });

  test('the evidence bundle hashes to the report’s evidenceHash and explains the number', async () => {
    const onchain = chain.reports.get(`1:${B.address.toLowerCase()}`)!;
    const res = await fetch(`${h.url}/v1/evidence/1/${B.address.toLowerCase()}`);
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.equal(keccak256(stringToBytes(text)), onchain.report.evidenceHash);
    assert.equal(res.headers.get('x-tne-evidence-hash'), onchain.report.evidenceHash);
    const evidence = JSON.parse(text) as Evidence;
    assert.equal(evidence.kind, 'tne.delivery-evidence');
    assert.equal(evidence.seller, B.address);
    assert.equal(evidence.deliveredBps, 9_916);
    assert.equal(evidence.shortfall.boundBy, 'traffic');
    assert.equal(evidence.shortfall.trafficDTok, '5011');
    assert.equal(evidence.availability.probes, 2);
    assert.equal(evidence.traffic.failed, 1);
    assert.equal(evidence.gateway.attestors[0], ATTESTOR.address);
    // no index value or print yet: the seller's own VWAP
    assert.deepEqual(evidence.spot, { price: vwap(1_000_000n, 1n, 600_000n).toString(), source: 'sellerVwap' });
    assert.equal(onchain.report.spotPrice, vwap(1_000_000n, 1n, 600_000n));
    assert.equal(onchain.report.servedDTok, 0n);

    // the one served request went to A (3 of the 5 lots serving mock-1)
    assert.ok(chain.reports.get(`1:${A.address.toLowerCase()}`)!.report.servedDTok > 0n);

    const state = await get<ReportState>(h, `/v1/evidence/1/${B.address}/report`);
    assert.equal(state.body.status, 'onchain');
    assert.equal(state.body.report.evidenceHash, onchain.report.evidenceHash);
    assert.deepEqual(state.body.signatures.map((s) => s.signer), [ATTESTOR.address]);
  });

  test('later rounds do not submit again and the delivery view shows the final reports', async () => {
    const submissions = chain.submissions;
    const round = await h.attestor.tick();
    assert.equal(round.reports.length, 0);
    assert.equal(chain.submissions, submissions);
    const { body } = await get<{ phase: string; sellers: SellerDelivery[] }>(h, '/v1/series/1/delivery');
    assert.equal(body.phase, 'ended');
    for (const s of body.sellers) {
      assert.equal(s.provisional, false);
      assert.equal(s.report?.status, 'onchain');
      assert.equal(s.deliveredBps, delivery.get(s.seller)!.deliveredBps);
    }
  });
});

describe('attestation edge cases', () => {
  const setup = async (signers = [ATTESTOR], threshold = 1): Promise<{ h: Harness; chain: FakeChain }> => {
    const chain = new FakeChain();
    const s1 = chain.addSeries(T0);
    chain.addPosition(s1, A.address, 2n);
    chain.attestors.add(ATTESTOR.address.toLowerCase());
    chain.threshold = threshold;
    const h = await startHarness(chain, { signers });
    h.ledger.markWatched(1n, chain.time);
    chain.time = T0 + 3_600n;
    return { h, chain };
  };

  test('waits for enough attestor signatures', async () => {
    const { h, chain } = await setup([ATTESTOR], 2);
    try {
      const [state] = (await h.attestor.tick()).reports;
      assert.equal(state?.status, 'awaiting_signatures');
      assert.equal(state?.error, 'holds 1 of 2 attestor signatures');
      assert.equal(chain.submissions, 0);
      // with no probes and no traffic the seller is not short
      assert.equal(state?.report.deliveredBps, 10_000);
    } finally {
      await h.close();
    }
  });

  test('keys that are not DeliveryOracle attestors do not sign', async () => {
    const { h, chain } = await setup([OUTSIDER], 1);
    try {
      const [state] = (await h.attestor.tick()).reports;
      assert.equal(state?.status, 'awaiting_signatures');
      assert.deepEqual(state?.signatures, []);
      assert.equal(chain.submissions, 0);
    } finally {
      await h.close();
    }
  });

  test('retries WindowNotEnded next round, backs off on other errors and accepts a report put on chain by others', async () => {
    const { h, chain } = await setup();
    try {
      chain.submitErrors.push('WindowNotEnded');
      let [state] = (await h.attestor.tick()).reports;
      assert.equal(state?.status, 'signed');
      [state] = (await h.attestor.tick()).reports;
      assert.equal(state?.status, 'onchain');
      assert.equal(state?.attempts, 2);
      assert.equal(chain.submissions, 2);
    } finally {
      await h.close();
    }

    const second = await setup();
    try {
      second.chain.submitErrors.push('AccessControlUnauthorizedAccount');
      let [state] = (await second.h.attestor.tick()).reports;
      assert.equal(state?.status, 'failed');
      assert.match(state?.error ?? '', /AccessControlUnauthorizedAccount/);
      assert.ok(state?.nextAttemptAt && Date.parse(state.nextAttemptAt) > Date.now());
      [state] = (await second.h.attestor.tick()).reports;
      assert.equal(state?.status, 'failed'); // still backing off: not sent again
      assert.equal(second.chain.submissions, 1);
    } finally {
      await second.h.close();
    }

    const third = await setup();
    try {
      third.chain.submitErrors.push('ReportExists');
      const [state] = (await third.h.attestor.tick()).reports;
      assert.equal(state?.status, 'onchain');
      assert.equal(state?.submittedBy, 'other');
    } finally {
      await third.h.close();
    }
  });

  test('evidence is written once and later rounds sign the same bytes', async () => {
    const { h, chain } = await setup([ATTESTOR], 2);
    try {
      const [first] = (await h.attestor.tick()).reports;
      const evidence = readFileSync(h.store.evidenceFile(1n, A.address), 'utf8');
      chain.threshold = 1;
      const [second] = (await h.attestor.tick()).reports;
      assert.equal(second?.status, 'onchain');
      assert.equal(second?.report.evidenceHash, first?.report.evidenceHash);
      assert.equal(readFileSync(h.store.evidenceFile(1n, A.address), 'utf8'), evidence);
    } finally {
      await h.close();
    }
  });
});

describe('node login', () => {
  let h: Harness;
  before(async () => {
    const chain = new FakeChain();
    const s1 = chain.addSeries(T0);
    chain.addPosition(s1, A.address, 1n);
    h = await startHarness(chain, { config: { node: { helloTimeoutMs: 300 } } });
  });
  after(() => h.close());

  /** Opens a raw socket, answers the challenge with `answer` and resolves with the close code and reason. */
  const login = (answer: (nonce: string) => Promise<string | undefined>): Promise<{ code: number; reason: string; challenge: Record<string, unknown> }> =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(`${h.wsUrl}${NODE_CONNECT_PATH}`);
      let challenge: Record<string, unknown> = {};
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString()) as Record<string, unknown>;
        if (msg['type'] === 'challenge') {
          challenge = msg;
          void answer(msg['nonce'] as string).then((reply) => reply && ws.send(reply));
        }
      });
      ws.on('close', (code, reason) => resolve({ code, reason: reason.toString(), challenge }));
      ws.on('error', reject);
    });

  const origin = (): string => gatewayOrigin(h.wsUrl);
  const hello = (provider: Address, signature: string, gateway = origin()): string =>
    encodeNodeMessage({ type: 'hello', provider, gateway, signature: signature as `0x${string}`, models: [{ id: 'mock-1', digest: null }], backend: 'mock', version: 'test' });
  const sign = (account: typeof A, nonce: string, gateway = origin(), chainId = 31337): Promise<`0x${string}`> =>
    account.signMessage({ message: nodeLoginMessage({ gateway, chainId, nonce }) });

  test('the challenge names the protocol and chain', async () => {
    const r = await login(async () => undefined);
    assert.equal(r.challenge['protocol'], 2);
    assert.equal(r.challenge['chainId'], 31337);
    assert.match(String(r.challenge['nonce']), /^[0-9a-f]{32,}$/);
    assert.equal(r.code, NodeCloseCode.HelloTimeout);
  });

  test('refuses a provider that is not registered', async () => {
    const r = await login(async (nonce) => hello(OUTSIDER.address, await sign(OUTSIDER, nonce)));
    assert.equal(r.code, NodeCloseCode.AuthFailed);
    assert.match(r.reason, /not registered in ProviderRegistry/);
  });

  test('refuses a signature that does not recover to the claimed provider', async () => {
    const r = await login(async (nonce) => hello(A.address, await sign(OUTSIDER, nonce)));
    assert.equal(r.code, NodeCloseCode.AuthFailed);
    assert.match(r.reason, /does not recover/);
  });

  test('refuses a login signed for another gateway or another chain', async () => {
    const elsewhere = await login(async (nonce) => hello(A.address, await sign(A, nonce, 'wss://evil.example'), 'wss://evil.example'));
    assert.equal(elsewhere.code, NodeCloseCode.AuthFailed);
    assert.match(elsewhere.reason, /signed for another gateway \(wss:\/\/evil\.example\)/);
    // the right origin in the hello, but the signature names another one
    const mismatch = await login(async (nonce) => hello(A.address, await sign(A, nonce, 'wss://evil.example')));
    assert.equal(mismatch.code, NodeCloseCode.AuthFailed);
    const otherChain = await login(async (nonce) => hello(A.address, await sign(A, nonce, origin(), 43113)));
    assert.equal(otherChain.code, NodeCloseCode.AuthFailed);
    assert.match(otherChain.reason, /does not recover/);
  });

  test('accepts a registered provider and drops it from routing when it disconnects', async () => {
    const node = await h.connectNode(A);
    assert.equal(h.registry.byProvider(A.address).length, 1);
    await node.stop();
    await waitFor(() => h.registry.byProvider(A.address).length === 0);
  });

  test('other upgrade paths are refused', async () => {
    const result = await new Promise<string>((resolve) => {
      const ws = new WebSocket(`${h.wsUrl}/v1/other`);
      ws.on('error', (e) => resolve(e.message));
      ws.on('open', () => resolve('open'));
    });
    assert.match(result, /404/);
  });
});
