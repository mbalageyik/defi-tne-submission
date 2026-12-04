/**
 * The local stack's services as the pages see them (src/lib/services.ts): the gateway health check
 * over a fake fetch, polling only while a service answers (a closed port is asked once, then on
 * request), "down" kept until "Check again", and the status a page renders: none (not in this build),
 * checking, up, down, with a local chain that does not answer taking its services down with it.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { composeStatus, gatewayHealth, keepDown, serviceState, untilFailure, whileUp } from '../src/lib/services.js';

const respond = (status: number, body: unknown) => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

describe('gateway health', () => {
  it('is up only for a 200 answer with status ok', async () => {
    assert.equal(await gatewayHealth('http://gw', respond(200, { status: 'ok', chainId: 31337 })), true);
    assert.equal(await gatewayHealth('http://gw', respond(200, { status: 'starting' })), false);
    assert.equal(await gatewayHealth('http://gw', respond(503, { error: { message: 'chain_unavailable' } })), false);
    assert.equal(await gatewayHealth('http://gw', respond(200, 'not json')), false);
  });

  it('treats a refused connection as down without throwing', async () => {
    const refused = async () => {
      throw new TypeError('Failed to fetch');
    };
    assert.equal(await gatewayHealth('http://127.0.0.1:1', refused), false);
  });

  it('asks GET <base>/health', async () => {
    const asked: string[] = [];
    await gatewayHealth('http://127.0.0.1:8787', async (url, init) => {
      asked.push(`${init?.method} ${String(url)}`);
      return new Response('{"status":"ok"}');
    });
    assert.deepEqual(asked, ['GET http://127.0.0.1:8787/health']);
  });
});

describe('polling rules', () => {
  it('polls a health check only while the service answers', () => {
    assert.equal(whileUp(15_000)({ state: { data: true } }), 15_000);
    assert.equal(whileUp(15_000)({ state: { data: false } }), false);
    assert.equal(whileUp(15_000)({ state: { data: undefined } }), false);
  });

  it('keeps a "not answering" result until asked again, and an answering one fresh for 10 s', () => {
    assert.equal(keepDown({ state: { data: false } }), Number.POSITIVE_INFINITY);
    assert.equal(keepDown({ state: { data: true } }), 10_000);
  });

  it('stops polling a data query after a failed request', () => {
    assert.equal(untilFailure(4_000)({ state: { status: 'success' } }), 4_000);
    assert.equal(untilFailure(4_000)({ state: { status: 'pending' } }), 4_000);
    assert.equal(untilFailure(4_000)({ state: { status: 'error' } }), false);
  });
});

describe('service status', () => {
  it('names the state from the health query', () => {
    assert.equal(serviceState(null, { data: undefined, isFetching: false }), 'none');
    assert.equal(serviceState('http://gw', { data: undefined, isFetching: true }), 'checking');
    assert.equal(serviceState('http://gw', { data: true, isFetching: false }), 'up');
    assert.equal(serviceState('http://gw', { data: false, isFetching: false }), 'down');
    assert.equal(serviceState('http://gw', { data: false, isFetching: true }), 'checking');
  });

  it('reports the services of a local chain that does not answer as down, and asks the chain again on recheck', () => {
    const calls: string[] = [];
    const health = { data: undefined, isFetching: false, refetch: () => calls.push('health') };
    const chainDown = { answers: false, down: true, recheck: () => calls.push('chain') };
    const s = composeStatus('http://127.0.0.1:8787', health, chainDown);
    assert.equal(s.state, 'down');
    s.recheck();
    assert.deepEqual(calls, ['chain']);
    const chainUp = { answers: true, down: false, recheck: () => calls.push('chain') };
    const up = composeStatus('http://127.0.0.1:8787', { ...health, data: true as never }, chainUp);
    assert.equal(up.state, 'up');
    up.recheck();
    assert.deepEqual(calls, ['chain', 'health']);
    // No service in this build: nothing to ask, whatever the chain does.
    assert.equal(composeStatus(null, health, chainDown).state, 'none');
  });
});
