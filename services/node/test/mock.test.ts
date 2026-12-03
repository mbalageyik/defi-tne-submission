import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { keccak256, stringToBytes } from 'viem';
import type { NodeJobRequest } from '@tne/sdk';
import { MockBackend, mockTokens } from '../src/backends/mock.js';
import { BackendError } from '../src/backends/types.js';

const request = (extra: Partial<NodeJobRequest> = {}): NodeJobRequest => ({
  model: 'mock-1',
  messages: [{ role: 'user', content: 'Count the lots.' }],
  ...extra,
});

/** A virtual clock: sleeping advances time instantly, so pacing is exact and the test is fast. */
function virtualClock(): { now: () => number; sleep: (ms: number, signal: AbortSignal) => Promise<void>; sleeps: number[] } {
  let t = 1_000;
  const sleeps: number[] = [];
  return {
    now: () => t,
    sleeps,
    sleep: async (ms, signal) => {
      if (signal.aborted) throw Object.assign(new Error('job cancelled'), { name: 'AbortError' });
      sleeps.push(ms);
      t += ms;
    },
  };
}

async function collect(backend: MockBackend, req: NodeJobRequest, signal = new AbortController().signal) {
  const deltas: string[] = [];
  const result = await backend.chat(req, (d) => deltas.push(d), signal);
  return { deltas, text: deltas.join(''), result };
}

describe('mock backend', () => {
  test('the same request always produces the same text; seed and model change it', () => {
    const a = mockTokens(request(), 12);
    assert.deepEqual(mockTokens(request(), 12), a);
    assert.notDeepEqual(mockTokens(request({ seed: 1 }), 12), a);
    assert.notDeepEqual(mockTokens(request({ model: 'mock-2' }), 12), a);
    assert.match(a[0]!, /^[A-Z][a-z]+ $/);
    assert.match(a[11]!, /^[a-z]+\.$/);
    assert.equal(a.length, 12);
  });

  test('lists its models with a stable weights digest', async () => {
    const models = await new MockBackend({ models: ['mock-1', 'mock-2'] }).listModels();
    assert.deepEqual(models, [
      { id: 'mock-1', digest: keccak256(stringToBytes('tne.mock-weights:mock-1')) },
      { id: 'mock-2', digest: keccak256(stringToBytes('tne.mock-weights:mock-2')) },
    ]);
    assert.deepEqual((await new MockBackend().listModels()).map((m) => m.id), ['mock-1']);
  });

  test('streams at the configured speed and reports usage, finish reason and that speed', async () => {
    const clock = virtualClock();
    const backend = new MockBackend({ tokPerSec: 50, ttftMs: 40, sleep: clock.sleep, nowMs: clock.now });
    const { deltas, text, result } = await collect(backend, request({ max_tokens: 10 }));
    assert.equal(text, mockTokens(request({ max_tokens: 10 }), 10).join(''));
    assert.equal(deltas.length, 10); // one token per tick below 100 tok/s
    assert.deepEqual(result.usage, { prompt_tokens: 3 + 4 + 4, completion_tokens: 10 });
    assert.equal(result.finishReason, 'length');
    // 40 ms to the first token, then 9 more tokens at 20 ms each
    assert.deepEqual(result.metrics, { tokPerSec: 50, ttftMs: 40, durationMs: 40 + 9 * 20 });
  });

  test('fast speeds send several tokens per tick', async () => {
    const clock = virtualClock();
    const backend = new MockBackend({ tokPerSec: 1_000, ttftMs: 0, sleep: clock.sleep, nowMs: clock.now });
    const { deltas, result } = await collect(backend, request({ max_tokens: 25 }));
    assert.deepEqual(deltas.length, 3); // 10 + 10 + 5
    assert.equal(result.usage.completion_tokens, 25);
    assert.equal(result.metrics?.durationMs, 20);
  });

  test('without max_tokens it writes its default length and stops naturally', async () => {
    const clock = virtualClock();
    const backend = new MockBackend({ tokPerSec: 10_000, defaultMaxTokens: 7, sleep: clock.sleep, nowMs: clock.now });
    const { result } = await collect(backend, request());
    assert.equal(result.usage.completion_tokens, 7);
    assert.equal(result.finishReason, 'stop');
  });

  test('stop sequences end the text before the sequence, also across ticks', async () => {
    const full = mockTokens(request({ max_tokens: 30 }), 30);
    const fullText = full.join('');
    // stop at the start of the 6th token's word
    const stop = full[5]!.trim().replace(/\.$/, '');
    const cut = fullText.indexOf(stop);
    let starts = 0;
    let used = 0;
    for (const t of full) {
      if (starts >= cut) break;
      starts += t.length;
      used++;
    }
    for (const tokPerSec of [50, 5_000]) {
      const clock = virtualClock();
      const backend = new MockBackend({ tokPerSec, sleep: clock.sleep, nowMs: clock.now });
      const { text, result } = await collect(backend, request({ max_tokens: 30, stop: [stop] }));
      assert.equal(text, fullText.slice(0, cut));
      assert.equal(result.finishReason, 'stop');
      assert.equal(result.usage.completion_tokens, used);
    }
  });

  test('failEvery fails every n-th job before its first token', async () => {
    const clock = virtualClock();
    const backend = new MockBackend({ failEvery: 2, tokPerSec: 10_000, sleep: clock.sleep, nowMs: clock.now });
    await collect(backend, request({ max_tokens: 2 }));
    const deltas: string[] = [];
    await assert.rejects(backend.chat(request({ max_tokens: 2 }), (d) => deltas.push(d), new AbortController().signal), (e: unknown) => e instanceof BackendError && /mock failure \(every 2 jobs\)/.test(e.message));
    assert.deepEqual(deltas, []);
    await collect(backend, request({ max_tokens: 2 }));
  });

  test('refuses unknown models and invalid settings; a cancelled job rejects', async () => {
    await assert.rejects(new MockBackend().chat(request({ model: 'gpt-9' }), () => undefined, new AbortController().signal), /model "gpt-9" is not served by this node/);
    assert.throws(() => new MockBackend({ tokPerSec: 0 }), RangeError);
    assert.throws(() => new MockBackend({ failEvery: -1 }), RangeError);
    const controller = new AbortController();
    const backend = new MockBackend({ tokPerSec: 20, ttftMs: 1 });
    const pending = backend.chat(request({ max_tokens: 100 }), () => controller.abort(), controller.signal);
    await assert.rejects(pending, (e: unknown) => (e as Error).name === 'AbortError');
  });
});
