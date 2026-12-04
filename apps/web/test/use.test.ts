/**
 * The Use page's rules and reads (src/lib/use.ts) and the gateway client (src/lib/gateway.ts): units
 * held per series with their payout once finalized, the redeem plan, API keys signed by a local test
 * account, checked and masked, the in-memory key store, the quickstart snippets, the validated
 * /v1/providers, /v1/usage and /v1/models bodies, and a streamed chat completion over a fake fetch.
 */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { createApiKey, createKeyRevocation, DEFAULT_EXCHANGE_PARAMS, MAX_API_KEY_TTL_SECONDS, parseKeyRevocation, redeemPayout, seriesTicker, verifyApiKey, verifyKeyRevocation } from '@tne/sdk';
import {
  fetchModels,
  fetchProviders,
  fetchUsage,
  GatewayError,
  measurementOf,
  nodeSocketUrl,
  parseModels,
  parseProviders,
  parseUsage,
  revokeKeys,
  streamChat,
} from '../src/lib/gateway.js';
import { resetLogCache } from '../src/lib/logs.js';
import {
  checkApiKey,
  GATEWAY_PLACEHOLDER,
  groupHoldings,
  holdingsSummary,
  holdingStage,
  issueTimeAfter,
  KEY_LIFETIMES,
  keyBinding,
  keyStore,
  loadHoldings,
  maskKey,
  MAX_KEY_DAYS,
  placeholderNote,
  planRedeem,
  quickstart,
  SNIPPET_WIDTH,
  sampleGateway,
  signApiKey,
  type Holding,
} from '../src/lib/use.js';
import { ADDR, CONTRACTS, END, HOUR, protocol, SERIES, START } from './fixtures.js';
import { scriptedClient } from './scriptedChain.js';

const P = protocol(31337);
/** Hardhat account #0: a public test key. */
const ACCOUNT = privateKeyToAccount('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80');
const NOW = Number(START);

describe('holdings', () => {
  beforeEach(() => resetLogCache());

  const book = (finalized: boolean) => ({ primaryLots: 10n, settledLots: 0n, redeemedLots: 0n, sellerCount: 2, settledSellers: finalized ? 2 : 0, escrow: 0n, buyerPool: finalized ? 14_000_000n : 0n, redeemedAmount: 0n, finalized });
  const later = { ...SERIES, start: START + 24n * HOUR, end: START + 25n * HOUR };

  it('lists the series the account holds units of, open series first, with the rate and the payout once finalized', async () => {
    let batch: readonly unknown[] = [];
    const { client, calls } = scriptedClient({
      head: { number: 50n, timestamp: START + 2n * HOUR },
      reads: {
        CapacityToken: {
          seriesCount: 3n,
          balanceOfBatch: (args: readonly unknown[]) => {
            batch = args;
            return [2n, 0n, 5n];
          },
          getSeries: ([id]: readonly unknown[]) => (id === 1n ? SERIES : later),
        },
        CapacityExchange: { params: DEFAULT_EXCHANGE_PARAMS, seriesBook: ([id]: readonly unknown[]) => book(id === 1n) },
      },
    });
    const v = await loadHoldings(client, P, ADDR.indie);
    assert.deepEqual(batch, [[ADDR.indie, ADDR.indie, ADDR.indie], [1n, 2n, 3n]]);
    assert.equal(v.seriesCount, 3);
    assert.equal(v.now, START + 2n * HOUR);
    assert.deepEqual(
      v.holdings.map((h) => [h.seriesId, h.phase, h.units, h.ratePerMinute, h.payout]),
      [
        [3n, 'trading', 5n, 50_000n, null],
        [1n, 'finalized', 2n, 20_000n, redeemPayout(14_000_000n, 2n, 10n)],
      ],
    );
    assert.equal(v.holdings[0]?.ticker, seriesTicker(later));
    // Series the account holds nothing of are not read.
    assert.equal(calls.filter((c) => c === 'CapacityToken.getSeries').length, 2);
  });

  it('reads no balances when no series is listed', async () => {
    const { client, calls } = scriptedClient({
      head: { number: 5n, timestamp: END },
      reads: { CapacityToken: { seriesCount: 0n }, CapacityExchange: { params: DEFAULT_EXCHANGE_PARAMS } },
    });
    const v = await loadHoldings(client, P, ADDR.indie, () => END + HOUR);
    assert.deepEqual([v.seriesCount, v.holdings, v.now], [0, [], END + HOUR]);
    assert.ok(!calls.includes('CapacityToken.balanceOfBatch'));
  });

  it('redeems every unit held', () => {
    const plan = planRedeem(P, { seriesId: 4n, units: 3n });
    assert.deepEqual(
      plan.steps.map((s) => [s.label, s.request.address, s.request.functionName, s.request.args]),
      [['Redeem 3 units of #4', CONTRACTS.CapacityExchange, 'redeem', [4n, 3n]]],
    );
    assert.equal(planRedeem(P, { seriesId: 4n, units: 1n }).steps[0]?.label, 'Redeem 1 unit of #4');
  });
});

describe('holdings by what needs the holder', () => {
  const BOOK = { primaryLots: 10n, settledLots: 0n, redeemedLots: 0n, sellerCount: 1, settledSellers: 0, escrow: 0n, buyerPool: 0n, redeemedAmount: 0n, finalized: false };
  const h = (seriesId: bigint, phase: Holding['phase'], startHours: bigint, over: Partial<Holding> = {}): Holding => ({
    seriesId,
    ticker: `S${seriesId}`,
    series: { ...SERIES, start: START + startHours * HOUR, end: START + (startHours + 1n) * HOUR },
    book: BOOK,
    phase,
    units: 2n,
    ratePerMinute: 20_000n,
    payout: null,
    ...over,
  });

  it('names the stage of every phase', () => {
    assert.equal(holdingStage({ phase: 'delivering', payout: null }), 'drawing');
    assert.equal(holdingStage({ phase: 'finalized', payout: 1n }), 'redeem');
    assert.equal(holdingStage({ phase: 'finalized', payout: 0n }), 'done');
    assert.equal(holdingStage({ phase: 'finalized', payout: null }), 'done');
    assert.equal(holdingStage({ phase: 'awaiting-reports', payout: null }), 'settling');
    assert.equal(holdingStage({ phase: 'settling', payout: null }), 'settling');
    assert.equal(holdingStage({ phase: 'trading', payout: null }), 'upcoming');
    assert.equal(holdingStage({ phase: 'closed', payout: null }), 'done');
  });

  it('orders drawing, redeemable, settling, upcoming, and keeps the finalized rest apart with correct totals', () => {
    const all = [
      h(1n, 'finalized', -30n, { payout: 0n }),
      h(2n, 'trading', 5n),
      h(3n, 'finalized', -10n, { payout: 1_500_000n }),
      h(4n, 'delivering', 0n),
      h(5n, 'settling', -2n),
      h(6n, 'finalized', -20n, { payout: 0n, units: 5n }),
      h(7n, 'trading', 2n),
      h(8n, 'finalized', -5n, { payout: 2_000_000n }),
      h(9n, 'awaiting-reports', -1n),
    ];
    const g = groupHoldings(all);
    assert.deepEqual(
      g.active.map((x) => x.seriesId),
      [4n, 8n, 3n, 5n, 9n, 7n, 2n],
    );
    assert.deepEqual(
      g.done.map((x) => x.seriesId),
      [6n, 1n],
    );
    assert.deepEqual(g.totals, { series: 9, units: 21n, doneUnits: 7n, redeemable: 3_500_000n, redeemableSeries: 2 });
    // Every holding lands in exactly one group.
    assert.equal(g.active.length + g.done.length, all.length);
    assert.deepEqual(groupHoldings([]), { active: [], done: [], totals: { series: 0, units: 0n, doneUnits: 0n, redeemable: 0n, redeemableSeries: 0 } });
  });

  it('sums what the holder has now: the rate it draws, what it can redeem, what settles, and the next start', () => {
    const all = [
      h(1n, 'finalized', -30n, { payout: 0n }),
      h(2n, 'trading', 5n),
      h(3n, 'finalized', -10n, { payout: 1_500_000n }),
      h(4n, 'delivering', 0n, { ratePerMinute: 30_000n }),
      h(5n, 'settling', -2n),
      h(7n, 'trading', 2n),
      h(9n, 'awaiting-reports', -1n),
      h(10n, 'delivering', 0n),
    ];
    assert.deepEqual(holdingsSummary(all), {
      drawing: { series: 2, rate: 50_000n },
      redeem: { series: 1, amount: 1_500_000n },
      settling: 2,
      upcoming: { series: 2, nextStart: START + 2n * HOUR },
    });
    assert.deepEqual(holdingsSummary([]), { drawing: { series: 0, rate: 0n }, redeem: { series: 0, amount: 0n }, settling: 0, upcoming: { series: 0, nextStart: null } });
  });
});

describe('API keys', () => {
  afterEach(() => {
    keyStore.set(null);
    keyStore.noteRevocation(null);
  });
  const LOCAL_GW = keyBinding(31337, 'http://127.0.0.1:8787/');
  const sign = (days: number, binding = LOCAL_GW, now = NOW) => signApiKey(ACCOUNT.address, ({ message }) => ACCOUNT.signMessage({ message }), days, binding, now);

  it('offers lifetimes up to the 90 days a gateway accepts', () => {
    assert.deepEqual(KEY_LIFETIMES.map((l) => l.label), ['1 day', '7 days', '30 days', '90 days']);
    assert.ok(KEY_LIFETIMES.every((l) => l.days * 86_400 <= MAX_API_KEY_TTL_SECONDS));
    assert.equal(MAX_KEY_DAYS, 90);
  });

  it('binds keys to the origin of the gateway and its chain; only local devnets take keys that name no gateway', () => {
    assert.deepEqual(LOCAL_GW, { gateway: 'http://127.0.0.1:8787', chainId: 31337, unboundAccepted: true });
    assert.deepEqual(keyBinding(43113, 'https://gw.example/v1'), { gateway: 'https://gw.example', chainId: 43113, unboundAccepted: false });
  });

  it('signs a version 2 key the gateway of its binding accepts, and only that gateway', async () => {
    const days = KEY_LIFETIMES.find((l) => l.label === '7 days')?.days ?? 0;
    const k = await sign(days);
    assert.equal(k.payload.v, 2);
    assert.equal(k.payload.buyer, ACCOUNT.address);
    assert.equal(k.payload.exp, NOW + 7 * 86_400);
    assert.ok(k.payload.v === 2 && k.payload.gateway === 'http://127.0.0.1:8787' && k.payload.chainId === 31337 && k.payload.iat === NOW);
    assert.match(k.message, /^Gateway: http:\/\/127\.0\.0\.1:8787$/m);
    assert.match(k.key, /^tne_/);
    const expect = (origin: string, chainId = 31337) => ({ chainId, acceptsGateway: (o: string) => o === origin, allowUnbound: false });
    const verified = await verifyApiKey(k.key, { now: NOW + 60, expect: expect('http://127.0.0.1:8787') });
    assert.ok(verified.ok);
    assert.equal(verified.buyer, ACCOUNT.address);
    const elsewhere = await verifyApiKey(k.key, { now: NOW + 60, expect: expect('https://gw.example') });
    assert.ok(!elsewhere.ok && elsewhere.code === 'wrong_gateway');
    const otherChain = await verifyApiKey(k.key, { now: NOW + 60, expect: expect('http://127.0.0.1:8787', 43113) });
    assert.ok(!otherChain.ok && otherChain.code === 'wrong_gateway');
    await assert.rejects(sign(91), /lifetime|at most/);
  });

  it('checks a key against the connected wallet, the clock and the gateway it names', async () => {
    const { key } = await sign(1);
    const ok = { ok: true, buyer: ACCOUNT.address, exp: NOW + 86_400, iat: NOW, gateway: 'http://127.0.0.1:8787', chainId: 31337 };
    assert.deepEqual(checkApiKey(` ${key} `, ACCOUNT.address.toLowerCase() as `0x${string}`, NOW, LOCAL_GW), ok);
    assert.deepEqual(checkApiKey(key, undefined, NOW), ok);
    assert.deepEqual(checkApiKey(key, undefined, NOW + 86_400), { ok: false, reason: 'This key has expired; sign a new one', buyer: ACCOUNT.address });
    const other = checkApiKey(key, ADDR.indie, NOW);
    assert.equal(other.ok, false);
    assert.match(other.ok ? '' : other.reason, new RegExp(`belongs to ${ACCOUNT.address}, not the connected wallet`));
    const bad = checkApiKey('sk-not-ours', ACCOUNT.address, NOW);
    assert.equal(bad.ok, false);
    assert.match(bad.ok ? '' : bad.reason, /^Not a valid key: /);
    const elsewhere = checkApiKey(key, ACCOUNT.address, NOW, keyBinding(31337, 'http://127.0.0.1:9999'));
    assert.deepEqual(elsewhere, {
      ok: false,
      reason: 'This key is for http://127.0.0.1:8787 on chain 31337, not http://127.0.0.1:9999 on chain 31337; sign a new key here',
      buyer: ACCOUNT.address,
    });
  });

  it('accepts a key that names no gateway only where the gateway does (local devnets)', async () => {
    const v1 = await createApiKey({ signer: ACCOUNT, ttlSeconds: 86_400, now: NOW });
    const local = checkApiKey(v1.key, ACCOUNT.address, NOW, LOCAL_GW);
    assert.ok(local.ok && local.gateway === null && local.iat === null);
    const fuji = checkApiKey(v1.key, ACCOUNT.address, NOW, keyBinding(43113, 'https://gw.example'));
    assert.match(fuji.ok ? '' : fuji.reason, /names no gateway, which this gateway does not accept/);
  });

  it('forgets a held key once a revocation covers it, and issues the next key after the revocation', async () => {
    const k = await sign(30);
    keyStore.set({ key: k.key, buyer: ACCOUNT.address, exp: k.payload.exp, iat: NOW, revealed: false });
    keyStore.noteRevocation({ buyer: ADDR.indie, gateway: LOCAL_GW.gateway, chainId: 31337, before: NOW + 5 });
    assert.ok(keyStore.get(), 'another wallet’s revocation leaves the key');
    keyStore.noteRevocation({ buyer: ACCOUNT.address, gateway: LOCAL_GW.gateway, chainId: 31337, before: NOW });
    assert.equal(keyStore.get(), null, 'issued at the revocation time: revoked');
    const record = keyStore.revocation();
    assert.equal(issueTimeAfter(NOW, record, ACCOUNT.address, LOCAL_GW), NOW + 1);
    assert.equal(issueTimeAfter(NOW + 50, record, ACCOUNT.address, LOCAL_GW), NOW + 50);
    assert.equal(issueTimeAfter(NOW, record, ADDR.indie, LOCAL_GW), NOW, 'another wallet');
    assert.equal(issueTimeAfter(NOW, record, ACCOUNT.address, keyBinding(31337, 'http://127.0.0.1:9999')), NOW, 'another gateway');
  });

  it('hides the middle of a key', () => {
    assert.equal(maskKey('tne_eyJ2IjoxLCJidXllciI6IjB4.abcdk3Qw'), 'tne_eyJ2Ijo…k3Qw');
    assert.equal(maskKey('tne_short'), '…');
  });

  it('holds the key in memory, tells subscribers and hides it on request', () => {
    let changes = 0;
    const stop = keyStore.subscribe(() => changes++);
    keyStore.hide();
    assert.equal(changes, 0, 'hiding nothing changes nothing');
    keyStore.set({ key: 'tne_x', buyer: ACCOUNT.address, exp: NOW, iat: NOW, revealed: true });
    assert.equal(keyStore.get()?.revealed, true);
    keyStore.hide();
    assert.deepEqual(keyStore.get(), { key: 'tne_x', buyer: ACCOUNT.address, exp: NOW, iat: NOW, revealed: false });
    assert.equal(changes, 2);
    stop();
    keyStore.set(null);
    assert.equal(changes, 2);
    assert.equal(keyStore.get(), null);
  });

  it('sends a signed revocation the gateway can verify, and reads its answer or its refusal', async () => {
    const revocation = await createKeyRevocation({ signer: ACCOUNT, chainId: 31337, gateway: 'http://127.0.0.1:8787', now: NOW });
    const ok = fakeFetch(200, { buyer: ACCOUNT.address.toLowerCase(), revokedBefore: NOW, revokedBeforeIso: '2026-12-04T11:00:00Z' });
    assert.deepEqual(await revokeKeys('http://gw', revocation, ok.impl), { buyer: ACCOUNT.address, revokedBefore: NOW });
    assert.equal(ok.calls[0]!.url, 'http://gw/v1/keys/revoke');
    const sent = JSON.parse(String(ok.calls[0]!.init.body)) as Record<string, unknown>;
    assert.deepEqual(Object.keys(sent).sort(), ['before', 'buyer', 'chainId', 'gateway', 'signature']);
    const { revocation: parsed, signature } = parseKeyRevocation(sent);
    assert.ok(await verifyKeyRevocation(parsed, signature), 'the body is what the gateway verifies');
    const refused = fakeFetch(400, { error: { message: 'This revocation is for http://x on chain 1, not this gateway', code: 'invalid_revocation' } });
    await assert.rejects(revokeKeys('http://gw', revocation, refused.impl), (e: unknown) => e instanceof GatewayError && e.status === 400 && e.code === 'invalid_revocation');
  });
});

describe('quickstart', () => {
  it('reads the key from the environment and pins the series only when asked', () => {
    const q = quickstart('http://127.0.0.1:8787');
    const lines = q.curl.split('\n');
    assert.equal(lines[0], 'curl -N http://127.0.0.1:8787/v1/chat/completions \\');
    assert.match(q.curl, /-H "Authorization: Bearer \$TNE_API_KEY"/);
    // every line before the request body continues; the body is one quoted JSON document over several lines
    const body = lines.findIndex((l) => l.startsWith("  -d '"));
    assert.ok(body > 0 && lines.slice(0, body).every((l) => l.endsWith(' \\')), 'every curl line before the body continues');
    assert.deepEqual(JSON.parse(/ -d '([^']*)'$/.exec(q.curl)?.[1] ?? ''), { model: 'auto', stream: true, messages: [{ role: 'user', content: 'Hello' }] });
    assert.match(q.javascript, /new OpenAI\(\{\n  baseURL: 'http:\/\/127\.0\.0\.1:8787\/v1',\n  apiKey: process\.env\.TNE_API_KEY,\n\}\)/);
    assert.match(q.python, /OpenAI\(\n    base_url="http:\/\/127\.0\.0\.1:8787\/v1",\n    api_key=os\.environ\["TNE_API_KEY"\],\n\)/);
    for (const s of [q.curl, q.javascript, q.python]) {
      assert.doesNotMatch(s, /X-TNE-Series/);
      assert.doesNotMatch(s, /tne_/);
    }
    const pinned = quickstart('https://gateway.example', 25n);
    assert.match(pinned.curl, /-H "X-TNE-Series: 25" \\\n/);
    assert.match(pinned.javascript, /\{ headers: \{ 'X-TNE-Series': '25' \} \}/);
    assert.match(pinned.python, /extra_headers=\{"X-TNE-Series": "25"\}/);
  });

  it('keeps every line short enough for the code card from 1024 px, the base URL aside', () => {
    const q = quickstart('https://<your-gateway>', 25n);
    for (const s of [q.curl, q.javascript, q.python]) {
      for (const l of s.split('\n')) assert.ok(l.replace('https://<your-gateway>', '').length <= SNIPPET_WIDTH, l);
    }
  });

  it('puts a placeholder where this build names no gateway people can call, never a local address', () => {
    assert.equal(sampleGateway('https://gateway.example'), 'https://gateway.example');
    assert.equal(sampleGateway(null), GATEWAY_PLACEHOLDER);
    const q = quickstart(sampleGateway(null));
    for (const s of [q.curl, q.javascript, q.python]) {
      assert.match(s, /https:\/\/<your-gateway>\/v1/);
      assert.doesNotMatch(s, /127\.0\.0\.1|localhost/);
    }
    assert.match(placeholderNote(true), /^The Demo snapshot replays a gateway it recorded; there is none to call\. Put the address of a running gateway in place of https:\/\/<your-gateway>/);
    assert.match(placeholderNote(false), /^This build hosts no gateway for this network\./);
    for (const note of [placeholderNote(true), placeholderNote(false)]) assert.doesNotMatch(note, /127\.0\.0\.1|localhost/);
  });
});

// ── Gateway ───────────────────────────────────────────────────────────────────────────────

const SELLER = ADDR.brightwater;

/** GET /v1/providers as the gateway sends it (bigints as strings, probe records with extra fields). */
const PROVIDERS = {
  chainTime: '1796516515',
  chainTimeIso: '2026-12-06T00:21:55Z',
  probeIntervalSeconds: 10,
  nodes: [
    {
      connectionId: 'node_177d45f5901aab08',
      provider: SELLER.toLowerCase(),
      backend: 'mock',
      version: 'tne-node/0.1.0',
      models: [{ id: 'mock-1', digest: `0x${'0e'.repeat(32)}` }],
      connectedAt: '2026-12-03T13:28:27.855Z',
      inflight: 0,
      jobsCompleted: 58,
      jobsFailed: 1,
      tokPerSec: 120,
    },
    { connectionId: 'node_2', provider: ADDR.lisbon, backend: 'ollama', version: 'tne-node/0.1.0', models: [{ id: 'llama3.1:8b' }], connectedAt: '2026-12-03T13:28:27.898Z', inflight: 1, jobsCompleted: 0, jobsFailed: 0, tokPerSec: null },
  ],
  series: [
    {
      seriesId: '25',
      ticker: 'DGT.G2.EUW.D2.D.2026-12-06',
      start: '1796515200',
      end: '1796601600',
      sellers: [
        {
          seller: SELLER,
          lots: '10',
          connected: true,
          probes: 58,
          probesPassed: 57,
          availabilityBps: 9_827,
          lastProbe: { kind: 'probe', id: 'probe_1', at: '2026-12-03T13:42:52.202Z', chainTime: '1796516514', passed: true, completed: true, tokPerSec: 120, floorTokPerSec: 60, durationMs: 538, error: null },
        },
        { seller: ADDR.lisbon, lots: '5', connected: false, probes: 0, probesPassed: 0, availabilityBps: 0 },
      ],
    },
    {
      seriesId: '29',
      ticker: 'DGT.G3.EUW.D1.D.2026-12-06',
      start: '1796515200',
      end: '1796601600',
      sellers: [
        {
          seller: SELLER,
          lots: '10',
          connected: true,
          probes: 58,
          probesPassed: 0,
          availabilityBps: 0,
          lastProbe: { at: '2026-12-03T13:42:52.202Z', passed: false, tokPerSec: 120, floorTokPerSec: 150, error: 'below the 150 tok/s floor of the series grade' },
        },
      ],
    },
  ],
};

const USAGE = {
  buyer: ADDR.indie.toLowerCase(),
  keyExpiresAt: '2026-12-10T00:00:00.000Z',
  chainTime: '1796516515',
  entitlements: [{ seriesId: '25', ticker: 'DGT.G2.EUW.D2.D.2026-12-06', lots: '2', ratePerMinuteDTok: '20000', start: '1796515200', end: '1796601600' }],
  buckets: [{ seriesId: '25', lots: '2', ratePerMinuteDTok: '20000', levelDTok: '19874.12345' }],
  series: [{ seriesId: '25', requests: 3, failed: 1, dTok: '125.87655' }],
  recent: [
    { id: 'rcpt_1', at: '2026-12-03T13:40:00.000Z', chainTime: '1796516400', seriesId: '25', seller: SELLER, model: 'mock-1', status: 'ok', dTok: '62.9', durationMs: 540, tokPerSec: 118.5, error: null },
    { id: 'rcpt_2', at: '2026-12-03T13:41:00.000Z', seriesId: 25, seller: SELLER, model: 'mock-1', status: 'failed', dTok: '0', durationMs: 12, error: 'node disconnected' },
  ],
};

const MODELS = {
  object: 'list',
  data: [{ id: 'mock-1', object: 'model', created: 1796304507, owned_by: 'tne-network', tne: { providers: [SELLER.toLowerCase(), ADDR.lisbon], digests: [], backends: ['mock'], series: ['25', 29] } }],
};

type Call = { url: string; init: RequestInit };

/** A fetch that answers with `status` and `body` (strings are sent as is), recording each request. */
function fakeFetch(status: number, body: unknown, headers: Record<string, string> = { 'content-type': 'application/json' }) {
  const calls: Call[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(typeof body === 'string' || body instanceof ReadableStream ? body : JSON.stringify(body), { status, headers });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

/** A text/event-stream body delivered in pieces of `size` characters, so events straddle reads. */
function sse(events: readonly (object | string)[], size = 17): ReadableStream<Uint8Array> {
  const text = events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('');
  const bytes = new TextEncoder().encode(text);
  let at = 0;
  return new ReadableStream({
    pull(controller) {
      if (at >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(at, at + size));
      at += size;
    },
  });
}

const chunk = (content: string | null, extra: Record<string, unknown> = {}, finish: string | null = null) => ({
  id: 'chatcmpl-1',
  object: 'chat.completion.chunk',
  created: 1,
  model: 'mock-1',
  choices: [{ index: 0, delta: content === null ? {} : { content }, finish_reason: finish }],
  ...extra,
});

describe('gateway: /v1/providers', () => {
  it('validates the body, turning decimal strings into integers and checksumming addresses', () => {
    const v = parseProviders(PROVIDERS);
    assert.equal(v.chainTime, 1_796_516_515n);
    assert.equal(v.probeIntervalSeconds, 10);
    assert.equal(v.nodes[0]?.provider, getAddress(SELLER));
    assert.deepEqual(v.nodes[0]?.models, [{ id: 'mock-1', digest: `0x${'0e'.repeat(32)}` }]);
    assert.deepEqual(v.nodes[1]?.models, [{ id: 'llama3.1:8b', digest: null }]);
    assert.equal(v.nodes[1]?.tokPerSec, null);
    const s = v.series[0]!;
    assert.deepEqual([s.seriesId, s.start, s.end], [25n, 1_796_515_200n, 1_796_601_600n]);
    // the probe's chain time (what the pages show), apart from the gateway's wall time
    assert.deepEqual(s.sellers[0]?.lastProbe, { at: '2026-12-03T13:42:52.202Z', chainTime: 1_796_516_514n, passed: true, tokPerSec: 120, floorTokPerSec: 60, error: null });
    assert.equal(v.series[1]?.sellers[0]?.lastProbe?.chainTime, null, 'a probe without a chain time reads as unknown, never as its wall time');
    assert.deepEqual([s.sellers[0]?.lots, s.sellers[0]?.availabilityBps], [10n, 9_827]);
    assert.equal(s.sellers[1]?.lastProbe, null);
    assert.equal(s.sellers[1]?.connected, false);
  });

  it('rejects a malformed body, naming the field', () => {
    const bad = (patch: (b: typeof PROVIDERS) => unknown, message: RegExp) => assert.throws(() => parseProviders(patch(structuredClone(PROVIDERS))), message);
    bad(() => null, /providers is not an object/);
    bad((b) => ({ ...b, nodes: {} }), /nodes is not an array/);
    bad((b) => ({ ...b, chainTime: '1.5' }), /chainTime is not an integer/);
    bad((b) => ({ ...b, nodes: [{ ...b.nodes[0], provider: '0x1234' }] }), /nodes\[0\]\.provider is not an address/);
    bad((b) => ({ ...b, series: [{ ...b.series[0], sellers: [{ ...b.series[0]!.sellers[0], availabilityBps: 10_001 }] }] }), /availabilityBps is outside 0–10,000/);
    bad((b) => ({ ...b, nodes: [{ ...b.nodes[0], tokPerSec: 'fast' }] }), /nodes\[0\]\.tokPerSec is not a number/);
    bad(
      (b) => ({ ...b, series: [{ ...b.series[0], sellers: [{ ...b.series[0]!.sellers[0], lastProbe: { ...b.series[0]!.sellers[0]!.lastProbe, chainTime: '2026-12-03' } }] }] }),
      /lastProbe\.chainTime is not an integer/,
    );
  });

  it("picks out one provider's nodes and seats in series in delivery, in any letter case", () => {
    const m = measurementOf(parseProviders(PROVIDERS), SELLER.toUpperCase().replace('0X', '0x'));
    assert.deepEqual(
      m.nodes.map((n) => n.connectionId),
      ['node_177d45f5901aab08'],
    );
    assert.deepEqual(
      m.seats.map((s) => [s.series.seriesId, s.seller.availabilityBps]),
      [
        [25n, 9_827],
        [29n, 0],
      ],
    );
    assert.deepEqual(measurementOf(parseProviders(PROVIDERS), ADDR.fjord), { nodes: [], seats: [] });
  });

  it('fetches GET /v1/providers and GET /v1/models', async () => {
    const providers = fakeFetch(200, PROVIDERS);
    assert.equal((await fetchProviders('http://gw', providers.impl)).nodes.length, 2);
    assert.equal(providers.calls[0]?.url, 'http://gw/v1/providers');
    const models = fakeFetch(200, MODELS);
    assert.deepEqual(await fetchModels('http://gw', models.impl), [{ id: 'mock-1', providers: [getAddress(SELLER), ADDR.lisbon], backends: ['mock'], series: [25n, 29n] }]);
    assert.equal(models.calls[0]?.url, 'http://gw/v1/models');
    assert.throws(() => parseModels({ data: [{ id: 'x' }] }), /data\[0\]\.tne is not an object/);
  });
});

describe('gateway: /v1/usage', () => {
  it('keeps decimal amounts exact as strings and validates receipts', () => {
    const u = parseUsage(USAGE);
    assert.equal(u.buyer, ADDR.indie);
    assert.deepEqual(u.entitlements[0], { seriesId: 25n, ticker: 'DGT.G2.EUW.D2.D.2026-12-06', lots: 2n, ratePerMinuteDTok: '20000', start: 1_796_515_200n, end: 1_796_601_600n });
    assert.equal(u.buckets[0]?.levelDTok, '19874.12345');
    assert.deepEqual(u.series[0], { seriesId: 25n, requests: 3, failed: 1, dTok: '125.87655' });
    assert.deepEqual(
      u.recent.map((r) => [r.id, r.status, r.seriesId, r.dTok, r.tokPerSec, r.error]),
      [
        ['rcpt_1', 'ok', 25n, '62.9', 118.5, null],
        ['rcpt_2', 'failed', 25n, '0', null, 'node disconnected'],
      ],
    );
    // a receipt's time is the chain time the gateway routed it at; without one it is unknown
    assert.deepEqual(
      u.recent.map((r) => r.chainTime),
      [1_796_516_400n, null],
    );
    assert.throws(() => parseUsage({ ...USAGE, recent: [{ ...USAGE.recent[0], chainTime: 'soon' }] }), /recent\[0\]\.chainTime is not an integer/);
    assert.throws(() => parseUsage({ ...USAGE, recent: [{ ...USAGE.recent[0], status: 'pending' }] }), /recent\[0\]\.status is pending/);
    assert.throws(() => parseUsage({ ...USAGE, series: [{ ...USAGE.series[0], dTok: '-1' }] }), /series\[0\]\.dTok is not a decimal amount/);
    assert.throws(() => parseUsage({ ...USAGE, buckets: [{ ...USAGE.buckets[0], levelDTok: '1e3' }] }), /levelDTok is not a decimal amount/);
  });

  it("sends the key as a bearer token and raises the gateway's own error", async () => {
    const ok = fakeFetch(200, USAGE);
    await fetchUsage('http://gw', 'tne_key', ok.impl);
    assert.equal(ok.calls[0]?.url, 'http://gw/v1/usage');
    assert.deepEqual(ok.calls[0]?.init.headers, { authorization: 'Bearer tne_key' });
    const refused = fakeFetch(401, { error: { message: 'API key expired', code: 'expired' } });
    await assert.rejects(fetchUsage('http://gw', 'tne_key', refused.impl), /API key expired/);
  });
});

describe('gateway: streamed chat', () => {
  const request = { model: 'auto', messages: [{ role: 'user', content: 'Hello' }] } as const;
  const tne = { seriesId: '25', provider: SELLER.toLowerCase(), dTok: '62.9', receiptId: 'rcpt_1' };

  it('posts the request and hands each piece of text over as it arrives', async () => {
    const stream = sse([chunk(null, { choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] }), chunk('Hel'), chunk('lo, '), chunk('world'), chunk(null, { tne }, 'stop'), '[DONE]']);
    const f = fakeFetch(200, stream, { 'content-type': 'text/event-stream', 'x-tne-series': '25' });
    const pieces: string[] = [];
    const result = await streamChat('http://gw', 'tne_key', { ...request, seriesId: 25n, maxTokens: 64 }, { fetchImpl: f.impl, onDelta: (t) => pieces.push(t) });
    assert.deepEqual(pieces, ['Hel', 'lo, ', 'world']);
    assert.deepEqual(result, { content: 'Hello, world', model: 'mock-1', finishReason: 'stop', tne: { seriesId: 25n, provider: getAddress(SELLER), dTok: '62.9', receiptId: 'rcpt_1' }, seriesId: 25n });
    const call = f.calls[0]!;
    assert.equal(call.url, 'http://gw/v1/chat/completions');
    assert.equal(call.init.method, 'POST');
    assert.deepEqual(call.init.headers, { authorization: 'Bearer tne_key', 'content-type': 'application/json', accept: 'text/event-stream', 'x-tne-series': '25' });
    assert.deepEqual(JSON.parse(String(call.init.body)), { model: 'auto', messages: [{ role: 'user', content: 'Hello' }], stream: true, max_tokens: 64 });
  });

  it('takes the series from the metering block when the header is absent', async () => {
    const f = fakeFetch(200, sse([chunk('Hi'), chunk(null, { tne: { ...tne, seriesId: '29' } }, 'length'), '[DONE]'], 5), { 'content-type': 'text/event-stream' });
    const result = await streamChat('http://gw', 'k', request, { fetchImpl: f.impl });
    assert.deepEqual([result.content, result.finishReason, result.seriesId], ['Hi', 'length', 29n]);
    assert.equal((f.calls[0]?.init.headers as Record<string, string>)['x-tne-series'], undefined);
    assert.equal(JSON.parse(String(f.calls[0]?.init.body)).max_tokens, undefined);
  });

  it('raises the refusal the gateway answers with, with its status and code', async () => {
    const refused = fakeFetch(403, { error: { message: 'holds no units of series 25', code: 'no_units' } });
    await assert.rejects(streamChat('http://gw', 'k', request, { fetchImpl: refused.impl }), (e: unknown) => {
      assert.ok(e instanceof GatewayError);
      assert.deepEqual([e.message, e.status, e.code], ['holds no units of series 25', 403, 'no_units']);
      return true;
    });
    const down = fakeFetch(503, 'Service Unavailable');
    await assert.rejects(streamChat('http://gw', 'k', request, { fetchImpl: down.impl }), /the gateway answered HTTP 503/);
  });

  it('fails on an error chunk, a chunk that is not JSON, or a stream cut before [DONE]', async () => {
    const midway = fakeFetch(200, sse([chunk('Hel'), { error: { message: 'the node disconnected', code: 'node_failed' } }]));
    await assert.rejects(streamChat('http://gw', 'k', request, { fetchImpl: midway.impl }), (e: unknown) => e instanceof GatewayError && e.status === 502 && e.code === 'node_failed');
    const garbled = fakeFetch(200, sse(['{not json']));
    await assert.rejects(streamChat('http://gw', 'k', request, { fetchImpl: garbled.impl }), /not JSON/);
    const cut = fakeFetch(200, sse([chunk('Hel')]));
    await assert.rejects(streamChat('http://gw', 'k', request, { fetchImpl: cut.impl }), /the stream ended before the gateway finished/);
  });

  it('derives the node socket from the gateway URL', () => {
    assert.equal(nodeSocketUrl('http://127.0.0.1:8787'), 'ws://127.0.0.1:8787/v1/nodes/connect');
    assert.equal(nodeSocketUrl('https://gateway.example/'), 'wss://gateway.example/v1/nodes/connect');
  });
});
