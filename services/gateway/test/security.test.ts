/**
 * Security regressions of the gateway, the node protocol and the attestor (audit findings of
 * 3 Dec 2026). Each block reproduces the attack against a real gateway on a random port, real or
 * scripted node agents over WebSocket and an in-memory chain, and asserts that it no longer works.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createApiKey, devAccount, vwap } from '@tne/sdk';
import { chooseSpot, type Evidence } from '../src/attestor.js';
import type { SpotInputs } from '../src/chain.js';
import { FakeChain, T0, startHarness, type Harness } from './helpers.js';

const SELLER = devAccount(4);
const ATTESTOR = devAccount(1);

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
