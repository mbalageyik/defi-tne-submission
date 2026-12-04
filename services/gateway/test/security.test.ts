/**
 * Security regressions of the gateway, the node protocol and the attestor (audit findings of
 * 3 Dec 2026). Each block reproduces the attack against a real gateway on a random port, real or
 * scripted node agents over WebSocket and an in-memory chain, and asserts that it no longer works.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, test } from 'node:test';
import type { LocalAccount } from 'viem';
import { WebSocket } from 'ws';
import {
  NODE_CONNECT_PATH,
  apiKeyMessage,
  createApiKey,
  createKeyRevocation,
  devAccount,
  encodeApiKey,
  encodeNodeMessage,
  gatewayOrigin,
  newApiKeyNonce,
  nodeLoginMessage,
  vwap,
  type NodeJobRequest,
  type NodeModel,
} from '@tne/sdk';
import { silentLogger } from '../../shared/log.js';
import { OpenAIBackend } from '../../node/src/backends/openai.js';
import type { Backend, ChatResult } from '../../node/src/backends/types.js';
import { NodeClient } from '../../node/src/client.js';
import { chooseSpot, type Evidence } from '../src/attestor.js';
import type { SpotInputs } from '../src/chain.js';
import { FakeChain, T0, startHarness, type Harness } from './helpers.js';

const SELLER = devAccount(4);
const HONEST = devAccount(5);
const ATTESTOR = devAccount(1);
const BUYER = devAccount(11);
const BUYER2 = devAccount(12);

const keyOf = async (a: typeof BUYER): Promise<string> => (await createApiKey({ signer: a })).key;

function post(h: Harness, key: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${h.url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}`, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function errorCode(res: Response): Promise<string | null> {
  const body = (await res.json()) as { error?: { code?: string | null } };
  return body.error?.code ?? null;
}

const LOT = 600_000n; // dTok of one lot of an hourly series

describe('F1: a single print never sets the spot of a delivery report', () => {
  test('chooseSpot ignores the last print: without an index value the spot is the seller VWAP', () => {
    const position = { notional: 540_000n, lots: 1n }; // 1 lot at $0.90/M dTok
    const spot = chooseSpot({ indexValue: 0n, lastPrintPrice: 100_000_000n } as SpotInputs, position, LOT);
    assert.deepEqual(spot, { price: vwap(540_000n, 1n, LOT), source: 'sellerVwap' });
    assert.equal(spot.price, 900_000n);
    // the index value, when the key has one, still wins
    assert.deepEqual(chooseSpot({ indexValue: 2_450_000n, lastPrintPrice: 100_000_000n } as SpotInputs, position, LOT), {
      price: 2_450_000n,
      source: 'index',
    });
  });

  test('the attestor signs the seller VWAP when the key has no index value, whatever the last print says', async () => {
    const chain = new FakeChain();
    const s = chain.addSeries(T0, 3);
    chain.addPosition(s, SELLER.address, 1n, 540_000n);
    chain.attestors.add(ATTESTOR.address.toLowerCase());
    // a $100/M one-lot print just before the end; the key has never had an official value
    chain.spot = { indexValue: 0n, lastPrintPrice: 100_000_000n } as SpotInputs;
    const h = await startHarness(chain, { signers: [ATTESTOR] });
    try {
      h.ledger.markWatched(s, chain.time);
      chain.time = T0 + 3_600n;
      const [state] = (await h.attestor.tick()).reports;
      assert.equal(state?.status, 'onchain');
      const onchain = chain.reports.get(`${s}:${SELLER.address.toLowerCase()}`)!;
      assert.equal(onchain.report.spotPrice, 900_000n);
      const evidence = JSON.parse(h.store.readText(h.store.evidenceFile(s, SELLER.address))!) as Evidence;
      assert.deepEqual(evidence.spot, { price: '900000', source: 'sellerVwap' });
    } finally {
      await h.close();
    }
  });
});

describe('F4: a transferred unit stops entitling its previous holder at once', () => {
  test('with the production holdings cache, the previous holder is refused right after the unit moves', async () => {
    const chain = new FakeChain();
    const s = chain.addSeries(T0);
    chain.addPosition(s, SELLER.address, 1n);
    chain.setBalance(BUYER.address, s, 1n);
    const h = await startHarness(chain, { auth: { cacheMs: 15_000 } });
    await h.connectNode(SELLER);
    try {
      const k1 = await keyOf(BUYER);
      const k2 = await keyOf(BUYER2);
      const body = { model: 'auto', messages: [{ role: 'user', content: 'hi' }], max_tokens: 8 };
      assert.equal((await post(h, k1, body)).status, 200); // the previous holder's balance is now cached
      // the unit moves to BUYER2 (an ERC-1155 transfer)
      chain.setBalance(BUYER.address, s, 0n);
      chain.setBalance(BUYER2.address, s, 1n);
      assert.equal((await post(h, k2, body)).status, 200);
      const previous = await post(h, k1, body);
      assert.equal(previous.status, 403);
      assert.equal(await errorCode(previous), 'no_active_capacity');
      const named = await post(h, k1, body, { 'X-TNE-Series': String(s) });
      assert.equal(named.status, 403);
      assert.equal(await errorCode(named), 'no_units');
      // the new holder keeps being served
      assert.equal((await post(h, k2, body)).status, 200);
    } finally {
      await h.close();
    }
  });
});

// ── helpers for the node-side findings ───────────────────────────────────────────────────────

/** A vLLM-like server with a `context`-token window: prompt + max_tokens beyond it is refused with HTTP 400, as vLLM does. */
async function contextLimitedServer(context: number): Promise<{ readonly url: string; close(): Promise<void> }> {
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'llama-3-8b' }] }));
        return;
      }
      const body = JSON.parse(raw) as { max_tokens?: number; messages: { content: string }[] };
      const prompt = body.messages.reduce((n, m) => n + Math.ceil(m.content.length / 4) + 4, 3);
      const want = prompt + (body.max_tokens ?? 16);
      if (want > context) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ object: 'error', message: `This model's maximum context length is ${context} tokens. However, you requested ${want} tokens.`, type: 'BadRequestError', code: 400 }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'hello' }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: ' world' }, finish_reason: 'stop' }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: prompt, completion_tokens: 2 } })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

/** Connects a stock node agent with `backend` and waits for its welcome. */
async function connectAgent(h: Harness, account: LocalAccount, backend: Backend): Promise<NodeClient> {
  const client = new NodeClient({ url: h.wsUrl, account, backend, models: await backend.listModels(), version: 'tne-node/test', logger: silentLogger });
  client.start();
  await client.ready(5_000);
  return client;
}

/** The login signature a node sends for a challenge of the gateway at `origin`. */
async function signLogin(account: LocalAccount, origin: string, challenge: { nonce: string; chainId: number }): Promise<`0x${string}`> {
  return account.signMessage({ message: nodeLoginMessage({ gateway: origin, chainId: challenge.chainId, nonce: challenge.nonce }) });
}

interface RogueJob {
  readonly jobId: string;
  readonly request: NodeJobRequest;
  /** The job frame exactly as the gateway sent it. */
  readonly raw: Record<string, unknown>;
}

/** A provider node that speaks the protocol directly (a modified agent): `onJob` answers each job. */
async function rogueNode(
  h: Harness,
  account: LocalAccount,
  models: readonly NodeModel[],
  onJob: (job: RogueJob, send: (message: object) => void) => Promise<void>,
): Promise<{ readonly jobs: RogueJob[]; close(): void }> {
  const ws = new WebSocket(`${h.wsUrl}${NODE_CONNECT_PATH}`);
  const jobs: RogueJob[] = [];
  const send = (m: object): void => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
  };
  await new Promise<void>((resolve, reject) => {
    ws.on('error', reject);
    ws.on('message', (data) => {
      const m = JSON.parse(data.toString()) as Record<string, unknown>;
      if (m['type'] === 'challenge') {
        const origin = gatewayOrigin(h.wsUrl);
        void signLogin(account, origin, m as { nonce: string; chainId: number }).then((signature) =>
          ws.send(encodeNodeMessage({ type: 'hello', provider: account.address, gateway: origin, signature, models, backend: 'openai', version: 'rogue' })),
        );
      } else if (m['type'] === 'welcome') resolve();
      else if (m['type'] === 'ping') send({ type: 'pong', t: m['t'] });
      else if (m['type'] === 'job') {
        const job: RogueJob = { jobId: m['jobId'] as string, request: m['request'] as NodeJobRequest, raw: m };
        jobs.push(job);
        void onJob(job, send);
      }
    });
  });
  return { jobs, close: () => ws.close() };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const failedReceipts = (h: Harness, s: bigint, seller: LocalAccount) => h.ledger.receiptsOf(s, seller.address).filter((r) => r.status === 'failed');
const countedFailures = (h: Harness, s: bigint, seller: LocalAccount) => failedReceipts(h, s, seller).filter((r) => BigInt(r.failedDTokScaled) > 0n);

describe('F2: buyers cannot book a shortfall against a seller that delivered', () => {
  test('refusals of an out-of-context request are not the seller’s shortfall; the attestor reports full delivery', async () => {
    const chain = new FakeChain();
    const s = chain.addSeries(T0); // G2
    chain.addPosition(s, SELLER.address, 1n, 1_470_000n);
    chain.setBalance(BUYER.address, s, 1n);
    chain.attestors.add(ATTESTOR.address.toLowerCase());
    const h = await startHarness(chain, { signers: [ATTESTOR] });
    const server = await contextLimitedServer(8_192);
    const node = await connectAgent(h, SELLER, new OpenAIBackend({ url: server.url }));
    try {
      const key = await keyOf(BUYER);
      assert.equal((await post(h, key, { model: 'auto', messages: [{ role: 'user', content: 'hi' }], max_tokens: 100 })).status, 200);
      const statuses = new Set<number>();
      for (let i = 0; i < 60; i++) {
        const r = await post(h, key, { model: 'auto', messages: [{ role: 'user', content: 'hi' }], max_tokens: 32_768 });
        statuses.add(r.status);
        await r.text();
        // a full-size request is admitted only on a full bucket; a fast loop would outrun the refill
        if (r.status === 429) await sleep(100);
      }
      assert.ok(statuses.has(400), `statuses ${[...statuses].join(',')}`);
      assert.ok([...statuses].every((st) => st === 400 || st === 429), `statuses ${[...statuses].join(',')}`);
      const d = h.ledger.delivery(s, SELLER.address, chain.series.get(s)!.lotDTok);
      assert.equal(d.trafficShortfallDTok, 0n);
      assert.ok(failedReceipts(h, s, SELLER).length > 0);
      assert.equal(countedFailures(h, s, SELLER).length, 0);
      chain.time = chain.series.get(s)!.end + 1n;
      await h.attestor.tick();
      assert.equal(chain.reports.get(`${s}:${SELLER.address.toLowerCase()}`)?.report.deliveredBps, 10_000);
    } finally {
      await node.stop();
      await h.close();
      await server.close();
    }
  });

  test('a request beyond the grade’s context at par is refused before it reaches a seller', async () => {
    const chain = new FakeChain();
    const s = chain.addSeries(T0); // G2: 128,000 tokens of context
    chain.addPosition(s, SELLER.address, 1n);
    chain.setBalance(BUYER.address, s, 1n);
    const h = await startHarness(chain);
    await h.connectNode(SELLER);
    try {
      const key = await keyOf(BUYER);
      const messages = Array.from({ length: 3 }, () => ({ role: 'user', content: 'a'.repeat(200_000) })); // ≈150,000 tokens
      const r = await post(h, key, { model: 'auto', messages, max_tokens: 100 });
      assert.equal(r.status, 400);
      assert.equal(await errorCode(r), 'context_length_exceeded');
      assert.equal(h.ledger.receiptsOf(s, SELLER.address).length, 0);
    } finally {
      await h.close();
    }
  });

  test('a prompt whose job would not fit a node frame gets 413; no node is disconnected and a bystander is served', async () => {
    const chain = new FakeChain();
    const s = chain.addSeries(T0);
    chain.addPosition(s, SELLER.address, 1n);
    chain.addPosition(s, HONEST.address, 1n);
    chain.setBalance(BUYER.address, s, 1n);
    chain.setBalance(BUYER2.address, s, 1n);
    const h = await startHarness(chain);
    await h.connectNode(SELLER, { tokPerSec: 100, ttftMs: 1 });
    await h.connectNode(HONEST, { tokPerSec: 100, ttftMs: 1 });
    try {
      const bystander = post(h, await keyOf(BUYER2), { model: 'auto', messages: [{ role: 'user', content: 'hello' }], max_tokens: 60 }).then(async (r) => {
        await r.text();
        return r.status;
      });
      await sleep(100);
      const big = Array.from({ length: 5 }, () => ({ role: 'user', content: 'a'.repeat(250_000) })); // a 1.25 MB job
      const r = await post(h, await keyOf(BUYER), { model: 'auto', messages: big, max_tokens: 16 });
      assert.equal(r.status, 413);
      assert.equal(await errorCode(r), 'request_too_large');
      assert.equal(await bystander, 200);
      assert.equal(h.registry.all().length, 2);
      assert.equal(failedReceipts(h, s, SELLER).length + failedReceipts(h, s, HONEST).length, 0);
    } finally {
      await h.close();
    }
  });

  test('one lot cannot queue more than a minute of its entitlement: the rest gets 429, the seller has no failures', async () => {
    const chain = new FakeChain();
    const s = chain.addSeries(T0);
    chain.addPosition(s, SELLER.address, 1n);
    chain.setBalance(BUYER.address, s, 1n);
    const h = await startHarness(chain, { config: { firstTokenTimeoutMs: 1_500 } });
    await h.connectNode(SELLER, { tokPerSec: 1_000, ttftMs: 1 });
    try {
      const key = await keyOf(BUYER);
      const statuses = await Promise.all(
        Array.from({ length: 20 }, async () => {
          const r = await post(h, key, { model: 'auto', messages: [{ role: 'user', content: 'x' }], max_tokens: 1_000 });
          await r.text();
          return r.status;
        }),
      );
      assert.ok(statuses.includes(200), `statuses ${statuses.join(',')}`);
      assert.ok(statuses.filter((st) => st === 429).length >= 18, `statuses ${statuses.join(',')}`);
      assert.equal(failedReceipts(h, s, SELLER).length, 0);
    } finally {
      await h.close();
    }
  });

  test('a long answer at the grade’s speed gets the time it needs instead of a timeout charged to the seller', async () => {
    const chain = new FakeChain();
    const s = chain.addSeries(T0); // G2: 60 tok/s floor
    chain.addPosition(s, SELLER.address, 1n);
    chain.setBalance(BUYER.address, s, 1n);
    const h = await startHarness(chain, { config: { maxJobMs: 300, firstTokenTimeoutMs: 1_500 } });
    await h.connectNode(SELLER, { tokPerSec: 1_000, ttftMs: 1 });
    try {
      const r = await post(h, await keyOf(BUYER), { model: 'auto', messages: [{ role: 'user', content: 'x' }], max_tokens: 600 });
      assert.equal(r.status, 200);
      assert.equal(failedReceipts(h, s, SELLER).length, 0);
    } finally {
      await h.close();
    }
  });

  test('failures counted against a seller never exceed what the buyer was entitled to draw so far', async () => {
    const chain = new FakeChain(); // chain time T0 + 600: 10 minutes into the window
    const s = chain.addSeries(T0);
    chain.addPosition(s, SELLER.address, 1n);
    chain.setBalance(BUYER.address, s, 1n);
    const h = await startHarness(chain);
    await h.connectNode(SELLER, { failEvery: 1 });
    try {
      const key = await keyOf(BUYER);
      for (let i = 0; i < 15; i++) {
        const r = await post(h, key, { model: 'auto', messages: [{ role: 'user', content: 'x' }], max_tokens: 4_000 });
        assert.equal(r.status, 502);
        await r.text();
      }
      // 1 lot × 10,000 dTok per minute × 10 minutes
      assert.equal(h.ledger.delivery(s, SELLER.address, chain.series.get(s)!.lotDTok).trafficShortfallDTok, 100_000n);
    } finally {
      await h.close();
    }
  });
});

describe('F3: the gateway measures what a node delivered instead of believing it', () => {
  test('a node reporting 2^53−1 prompt tokens gets a failed receipt; the buyer is not locked out and the honest seller serves it', async () => {
    const chain = new FakeChain();
    const s = chain.addSeries(T0);
    chain.addPosition(s, SELLER.address, 1n);
    chain.addPosition(s, HONEST.address, 1n);
    chain.setBalance(BUYER.address, s, 1n);
    chain.attestors.add(ATTESTOR.address.toLowerCase());
    const h = await startHarness(chain, { signers: [ATTESTOR], trustMockSpeed: false });
    const rogue = await rogueNode(h, SELLER, [{ id: 'llama-3-8b', digest: null }], async (job, send) => {
      send({ type: 'chunk', jobId: job.jobId, delta: 'One two three.' });
      await sleep(5);
      send({ type: 'done', jobId: job.jobId, usage: { prompt_tokens: Number.MAX_SAFE_INTEGER, completion_tokens: 1 }, finish_reason: 'stop' });
    });
    await h.connectNode(HONEST, { models: ['llama-3-8b'] });
    try {
      const key = await keyOf(BUYER);
      for (let i = 0; i < 4; i++) {
        const r = await post(h, key, { model: 'auto', messages: [{ role: 'user', content: 'hello' }], max_tokens: 16 });
        assert.equal(r.status, 200);
        const body = (await r.json()) as { tne: { provider: string } };
        assert.equal(body.tne.provider, HONEST.address);
      }
      assert.ok(rogue.jobs.length >= 1);
      assert.ok(countedFailures(h, s, SELLER).length >= 1);
      const level = Number(h.meter.snapshot(BUYER.address)[0]!.levelDTok);
      assert.ok(level > 9_000, `bucket level ${level}`);
      chain.time = chain.series.get(s)!.end + 1n;
      await h.attestor.tick();
      assert.ok(chain.reports.get(`${s}:${SELLER.address.toLowerCase()}`)!.report.deliveredBps < 10_000);
    } finally {
      rogue.close();
      await h.close();
    }
  });

  test('probes do not believe node-reported token counts: 1,000,000 tokens in 5 ms fail', async () => {
    const chain = new FakeChain();
    const s = chain.addSeries(T0); // G2
    chain.addPosition(s, SELLER.address, 1n);
    const h = await startHarness(chain, { trustMockSpeed: false });
    const rogue = await rogueNode(h, SELLER, [{ id: 'llama-3-8b', digest: null }], async (job, send) => {
      send({ type: 'chunk', jobId: job.jobId, delta: 'One two three.' });
      await sleep(5);
      send({ type: 'done', jobId: job.jobId, usage: { prompt_tokens: 10, completion_tokens: 1_000_000 }, finish_reason: 'stop' });
    });
    try {
      await h.prober.tick();
      const p = h.ledger.sellerStats(s, SELLER.address).lastProbe;
      assert.equal(p?.passed, false);
    } finally {
      rogue.close();
      await h.close();
    }
  });

  test('a probe answered at once in one chunk (a cached answer) fails even with an honest token count', async () => {
    const chain = new FakeChain();
    const s = chain.addSeries(T0, 4); // G4: 400 tok/s floor
    chain.addPosition(s, SELLER.address, 1n);
    const h = await startHarness(chain, { trustMockSpeed: false });
    const words = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty';
    const rogue = await rogueNode(h, SELLER, [{ id: 'm', digest: null }], async (job, send) => {
      send({ type: 'chunk', jobId: job.jobId, delta: `${words} ${words} ${words}` });
      await sleep(5);
      send({ type: 'done', jobId: job.jobId, usage: { prompt_tokens: 40, completion_tokens: 60 }, finish_reason: 'stop' });
    });
    try {
      await h.prober.tick();
      assert.equal(h.ledger.sellerStats(s, SELLER.address).lastProbe?.passed, false);
    } finally {
      rogue.close();
      await h.close();
    }
  });

  test('a slow node cannot pass the speed floor by claiming more completion tokens than it streamed', async () => {
    /** Streams three words over ~600 ms (about 5 tok/s of real output) and reports `claimed` completion tokens. */
    class SlowBackend implements Backend {
      readonly name = 'ollama';
      private readonly claimed: number;
      constructor(claimed: number) {
        this.claimed = claimed;
      }
      async listModels(): Promise<NodeModel[]> {
        return [{ id: 'some-model', digest: null }];
      }
      async chat(_request: NodeJobRequest, onDelta: (text: string) => void): Promise<ChatResult> {
        for (const w of ['one ', 'two ', 'three']) {
          await sleep(200);
          onDelta(w);
        }
        return { usage: { prompt_tokens: 20, completion_tokens: this.claimed }, finishReason: 'stop' };
      }
    }
    const chain = new FakeChain();
    const s = chain.addSeries(T0, 2); // G2: 60 tok/s floor
    chain.addPosition(s, SELLER.address, 1n);
    const h = await startHarness(chain, { trustMockSpeed: false });
    const node = await connectAgent(h, SELLER, new SlowBackend(100_000));
    try {
      await h.prober.tick();
      assert.equal(h.ledger.sellerStats(s, SELLER.address).lastProbe?.passed, false);
    } finally {
      await node.stop();
      await h.close();
    }
  });

  test('probe jobs carry no field that buyer jobs lack', async () => {
    const chain = new FakeChain();
    const s = chain.addSeries(T0);
    chain.addPosition(s, SELLER.address, 1n);
    chain.setBalance(BUYER.address, s, 1n);
    const h = await startHarness(chain);
    const rogue = await rogueNode(h, SELLER, [{ id: 'm', digest: null }], async (job, send) => {
      for (let i = 0; i < 4; i++) {
        send({ type: 'chunk', jobId: job.jobId, delta: `word${i} ` });
        await sleep(2);
      }
      send({ type: 'done', jobId: job.jobId, usage: { prompt_tokens: 5, completion_tokens: 4 }, finish_reason: 'stop' });
    });
    try {
      await h.prober.tick();
      const r = await post(h, await keyOf(BUYER), { model: 'auto', messages: [{ role: 'user', content: 'hi' }], max_tokens: 64 });
      await r.text();
      assert.equal(rogue.jobs.length, 2);
      const [probe, buyer] = rogue.jobs as [RogueJob, RogueJob];
      assert.deepEqual(Object.keys(probe.raw).sort(), Object.keys(buyer.raw).sort());
      assert.equal('probe' in probe.raw, false);
    } finally {
      rogue.close();
      await h.close();
    }
  });

  test('mock speed reports are trusted by default only on the local Hardhat chain and local multichain devnets', async () => {
    const config = (await import('../src/config.js')) as Record<string, unknown>;
    const trust = config['defaultTrustMockSpeed'] as ((chainId: number, mode: string) => boolean) | undefined;
    assert.equal(typeof trust, 'function');
    assert.equal(trust!(31337, 'single'), true);
    assert.equal(trust!(202612, 'multichain-local'), true);
    assert.equal(trust!(202612, 'l1'), false);
    assert.equal(trust!(43113, 'single'), false);
  });
});

describe('F5: a node login is bound to the gateway the node dialed and its chain', () => {
  test('a login relayed through a server the provider was pointed at is refused; the relay never gets a welcome', async () => {
    const chain = new FakeChain();
    const s = chain.addSeries(T0);
    chain.addPosition(s, SELLER.address, 1n);
    // the real gateway, reachable by nodes at its public URL
    const h = await startHarness(chain, { config: { publicUrls: ['https://gateway.example'] } });
    // the attacker's server: takes a challenge from the real gateway and hands it to the victim's node
    const { WebSocketServer } = await import('ws');
    const evil = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((r) => evil.once('listening', () => r()));
    const real = new WebSocket(`${h.wsUrl}${NODE_CONNECT_PATH}`);
    const challenge = await new Promise<string>((resolve) => real.once('message', (d) => resolve(d.toString())));
    let welcomed = false;
    real.on('message', (d) => {
      if ((JSON.parse(d.toString()) as { type: string }).type === 'welcome') welcomed = true;
    });
    const realClosed = new Promise<number>((resolve) => real.on('close', (code) => resolve(code)));
    evil.on('connection', (victim) => {
      victim.send(challenge);
      victim.on('message', (d) => {
        if ((JSON.parse(d.toString()) as { type: string }).type === 'hello') real.send(d.toString());
      });
    });
    const { MockBackend } = await import('../../node/src/backends/mock.js');
    const backend = new MockBackend();
    const victim = new NodeClient({
      url: `ws://127.0.0.1:${(evil.address() as AddressInfo).port}`,
      account: SELLER,
      backend,
      models: await backend.listModels(),
      version: 'tne-node/test',
      logger: silentLogger,
    });
    victim.start();
    try {
      assert.equal(await realClosed, 4001);
      assert.equal(welcomed, false);
      assert.equal(h.registry.byProvider(SELLER.address).length, 0);
    } finally {
      await victim.stop();
      real.close();
      await new Promise<void>((r) => evil.close(() => r()));
      await h.close();
    }
  });
});

describe('F8: API keys name their gateway and chain, buyers can revoke them, and live at most 90 days', () => {
  class FujiChain extends FakeChain {
    override readonly chainId = 43113;
  }
  class L1Chain extends FakeChain {
    override readonly chainId = 202612;
  }
  const withMarket = (chain: FakeChain, seller: LocalAccount): FakeChain => {
    const s = chain.addSeries(T0);
    chain.addPosition(s, seller.address, 1n);
    chain.setBalance(BUYER.address, s, 1n);
    return chain;
  };
  const hi = { model: 'auto', messages: [{ role: 'user', content: 'hi' }], max_tokens: 4 };

  test('a key made for one gateway and chain is refused by another; unbound keys are refused where a gateway has a public URL', async () => {
    const fuji = await startHarness(withMarket(new FujiChain(), SELLER), { config: { chainId: 43113, instance: 'fuji-demo', publicUrls: ['https://fuji-gw.example'] } });
    const l1 = await startHarness(withMarket(new L1Chain(), HONEST), { config: { chainId: 202612, instance: 'l1-main', publicUrls: ['https://l1-gw.example'] } });
    try {
      // no node is connected: a request that authenticates gets 503 no_provider_available, one that does not gets 401
      const bound = await createApiKey({ signer: BUYER, chainId: 43113, gateway: 'https://fuji-gw.example' });
      assert.match(bound.message, /Gateway: https:\/\/fuji-gw\.example/);
      assert.match(bound.message, /Chain ID: 43113/);
      const home = await post(fuji, bound.key, hi);
      assert.equal(home.status, 503);
      assert.equal(await errorCode(home), 'no_provider_available');
      const elsewhere = await post(l1, bound.key, hi);
      assert.equal(elsewhere.status, 401);
      assert.equal(await errorCode(elsewhere), 'invalid_api_key');
      // a key that names no gateway is refused by gateways that have a public URL
      const unbound = (await createApiKey({ signer: BUYER })).key;
      assert.equal((await post(fuji, unbound, hi)).status, 401);
      assert.equal((await post(l1, unbound, hi)).status, 401);
    } finally {
      await fuji.close();
      await l1.close();
    }
  });

  test('a buyer revokes its keys with a signed message, effective at once; a revocation signed by another wallet is refused', async () => {
    const h = await startHarness(withMarket(new FakeChain(), SELLER));
    try {
      await h.connectNode(SELLER);
      const key = (await createApiKey({ signer: BUYER })).key;
      assert.equal((await post(h, key, hi)).status, 200);
      const revoke = (body: unknown): Promise<Response> =>
        fetch(`${h.url}/v1/keys/revoke`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      // signed by another wallet for this buyer: refused, the key still works
      const forged = await createKeyRevocation({ signer: BUYER2, chainId: 31337, gateway: h.url });
      const refused = await revoke({ ...forged, buyer: BUYER.address });
      assert.equal(refused.status, 401);
      assert.equal((await post(h, key, hi)).status, 200);
      // signed by the buyer: every key it made before now is refused, without a restart
      const revocation = await createKeyRevocation({ signer: BUYER, chainId: 31337, gateway: h.url });
      assert.equal((await revoke(revocation)).status, 200);
      const after = await post(h, key, hi);
      assert.equal(after.status, 401);
      assert.equal(await errorCode(after), 'revoked_api_key');
      // a key made afterwards works
      await sleep(1_100);
      assert.equal((await post(h, (await createApiKey({ signer: BUYER })).key, hi)).status, 401); // unbound keys carry no issue time
      const fresh = await createApiKey({ signer: BUYER, chainId: 31337, gateway: h.url });
      assert.equal((await post(h, fresh.key, hi)).status, 200);
    } finally {
      await h.close();
    }
  });

  test('a key that lives longer than 90 days is refused', async () => {
    const h = await startHarness(withMarket(new FakeChain(), SELLER));
    try {
      await h.connectNode(SELLER);
      const now = Math.floor(Date.now() / 1000);
      const payload = { v: 1, buyer: BUYER.address, exp: now + 365 * 86_400, nonce: newApiKeyNonce() } as const;
      const key = encodeApiKey(payload, await BUYER.signMessage({ message: apiKeyMessage(payload) }));
      const r = await post(h, key, hi);
      assert.equal(r.status, 401);
      assert.match(((await r.json()) as { error: { message: string } }).error.message, /lifetime/);
    } finally {
      await h.close();
    }
  });
});
