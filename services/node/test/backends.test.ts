/** Ollama and OpenAI-compatible backends against scripted HTTP responses (no server needed). */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { modelDigest, type NodeJobRequest } from '@tne/sdk';
import { OllamaBackend } from '../src/backends/ollama.js';
import { OpenAIBackend } from '../src/backends/openai.js';
import { BackendError, normalizeBaseUrl } from '../src/backends/types.js';

interface Call {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

/** A fetch that answers from `routes` (path → response factory) and records the calls. */
function fakeFetch(routes: Record<string, () => Response>): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const path = new URL(url).pathname;
    const route = routes[path];
    if (!route) return new Response('not found', { status: 404 });
    return route();
  }) as typeof fetch;
  return { fetch: f, calls };
}

/** A streamed body that delivers `parts` as separate chunks (split anywhere, like a real socket). */
const streamOf = (parts: readonly string[]): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(controller) {
      for (const p of parts) controller.enqueue(new TextEncoder().encode(p));
      controller.close();
    },
  });

const job: NodeJobRequest = {
  model: 'llama3.1:8b',
  messages: [
    { role: 'developer', content: 'Be brief.' },
    { role: 'user', content: 'Hello' },
  ],
  max_tokens: 16,
  temperature: 0,
  seed: 7,
  stop: ['END'],
};

const run = async (backend: OllamaBackend | OpenAIBackend, request: NodeJobRequest = job) => {
  const deltas: string[] = [];
  const result = await backend.chat(request, (d) => deltas.push(d), new AbortController().signal);
  return { deltas, result };
};

describe('backend URLs', () => {
  test('a trailing slash or /v1 is dropped; only http(s)', () => {
    assert.equal(normalizeBaseUrl('http://127.0.0.1:8000/v1/'), 'http://127.0.0.1:8000');
    assert.equal(normalizeBaseUrl('https://gpu.example/'), 'https://gpu.example');
    assert.throws(() => normalizeBaseUrl('ws://x'), BackendError);
    assert.throws(() => normalizeBaseUrl('not a url'), BackendError);
  });
});

describe('Ollama backend', () => {
  const sha = 'a'.repeat(64);
  const tags = (): Response =>
    Response.json({
      models: [
        { name: 'llama3.1:8b', digest: sha },
        { name: 'qwen2.5:latest', digest: 'b'.repeat(64) },
      ],
    });

  test('lists pulled models with their weights digest, optionally only some', async () => {
    const { fetch } = fakeFetch({ '/api/tags': tags });
    const all = await new OllamaBackend({ fetch }).listModels();
    assert.deepEqual(all, [
      { id: 'llama3.1:8b', digest: modelDigest('llama3.1:8b', sha) },
      { id: 'qwen2.5:latest', digest: modelDigest('qwen2.5:latest', 'b'.repeat(64)) },
    ]);
    assert.deepEqual((await new OllamaBackend({ fetch, models: ['qwen2.5'] }).listModels()).map((m) => m.id), ['qwen2.5:latest']);
    await assert.rejects(new OllamaBackend({ fetch, models: ['mistral'] }).listModels(), /has not pulled mistral \(run `ollama pull mistral`\)/);
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof globalThis.fetch;
    await assert.rejects(new OllamaBackend({ fetch: down }).listModels(), /cannot reach Ollama at http:\/\/127\.0\.0\.1:11434: fetch failed\. Is `ollama serve` running\?/);
  });

  test('streams NDJSON deltas and reads usage and speed from the final line', async () => {
    const lines = [
      '{"message":{"role":"assistant","content":"Hel"},"done":false}\n{"message":{"content":"lo"},"done":false}\n',
      '{"message":{"content":" there"},"do',
      'ne":false}\n{"message":{"content":""},"done":true,"done_reason":"length","prompt_eval_count":21,"eval_count":3,"eval_duration":1500000000}\n',
    ];
    const { fetch, calls } = fakeFetch({ '/api/chat': () => new Response(streamOf(lines)) });
    const { deltas, result } = await run(new OllamaBackend({ fetch, url: 'http://gpu.local:11434/' }));
    assert.deepEqual(deltas, ['Hel', 'lo', ' there']);
    assert.deepEqual(result.usage, { prompt_tokens: 21, completion_tokens: 3 });
    assert.equal(result.finishReason, 'length');
    assert.equal(result.metrics?.tokPerSec, 2);
    const sent = JSON.parse(String(calls[0]!.init?.body)) as Record<string, unknown>;
    assert.equal(calls[0]!.url, 'http://gpu.local:11434/api/chat');
    assert.deepEqual(sent, {
      model: 'llama3.1:8b',
      messages: [
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: 'Hello' },
      ],
      stream: true,
      options: { num_predict: 16, temperature: 0, seed: 7, stop: ['END'] },
    });
  });

  test('server errors and truncated streams are backend errors', async () => {
    const error = fakeFetch({ '/api/chat': () => Response.json({ error: 'model "llama3.1:8b" not found, try pulling it first' }, { status: 404 }) });
    await assert.rejects(run(new OllamaBackend({ fetch: error.fetch })), /Ollama \/api\/chat: HTTP 404: model "llama3.1:8b" not found/);
    const midway = fakeFetch({ '/api/chat': () => new Response(streamOf(['{"message":{"content":"Hi"},"done":false}\n', '{"error":"out of memory"}\n'])) });
    await assert.rejects(run(new OllamaBackend({ fetch: midway.fetch })), /Ollama: out of memory/);
    const cut = fakeFetch({ '/api/chat': () => new Response(streamOf(['{"message":{"content":"Hi"},"done":false}\n'])) });
    await assert.rejects(run(new OllamaBackend({ fetch: cut.fetch })), /closed the stream before the final message/);
    const garbage = fakeFetch({ '/api/chat': () => new Response(streamOf(['<html>\n'])) });
    await assert.rejects(run(new OllamaBackend({ fetch: garbage.fetch })), /malformed line/);
  });
});

describe('OpenAI-compatible backend (vLLM, llama.cpp, LM Studio)', () => {
  const sse = (...events: string[]): Response =>
    new Response(streamOf(events.map((e) => `data: ${e}\n\n`)), { headers: { 'content-type': 'text/event-stream' } });
  const chunk = (content: string | null, finish: string | null = null, extra: Record<string, unknown> = {}): string =>
    JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content }, finish_reason: finish }], ...extra });

  test('lists served models and checks the requested ones', async () => {
    const { fetch, calls } = fakeFetch({ '/v1/models': () => Response.json({ object: 'list', data: [{ id: 'meta-llama/Llama-3.1-8B-Instruct' }, { id: 'other' }] }) });
    const backend = new OpenAIBackend({ fetch, url: 'http://127.0.0.1:8000/v1', apiKey: 'local-secret' });
    assert.deepEqual(await backend.listModels(), [
      { id: 'meta-llama/Llama-3.1-8B-Instruct', digest: null },
      { id: 'other', digest: null },
    ]);
    assert.equal((calls[0]!.init?.headers as Record<string, string>)['Authorization'], 'Bearer local-secret');
    await assert.rejects(new OpenAIBackend({ fetch, models: ['gpt-9'] }).listModels(), /does not serve gpt-9 \(it lists meta-llama\/Llama-3\.1-8B-Instruct, other\)/);
  });

  test('streams SSE deltas, skips reasoning text and takes usage from the usage chunk', async () => {
    const { fetch, calls } = fakeFetch({
      '/v1/chat/completions': () =>
        sse(
          JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: 'thinking…' } }] }),
          chunk('Hel'),
          chunk('lo'),
          chunk(null, 'stop'),
          JSON.stringify({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 9, completion_tokens_details: { reasoning_tokens: 7 } } }),
          '[DONE]',
        ),
    });
    const { deltas, result } = await run(new OpenAIBackend({ fetch }));
    assert.deepEqual(deltas, ['Hel', 'lo']);
    assert.deepEqual(result.usage, { prompt_tokens: 12, completion_tokens: 9, reasoning_tokens: 7 });
    assert.equal(result.finishReason, 'stop');
    const sent = JSON.parse(String(calls[0]!.init?.body)) as Record<string, unknown>;
    assert.deepEqual(sent['stream_options'], { include_usage: true });
    assert.deepEqual([sent['max_tokens'], sent['temperature'], sent['seed'], sent['stop']], [16, 0, 7, ['END']]);
    assert.deepEqual(sent['messages'], [
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'Hello' },
    ]);
  });

  test('servers without usage get an estimate, and the agent is told', async () => {
    const estimated: string[] = [];
    const { fetch } = fakeFetch({ '/v1/chat/completions': () => sse(chunk('Twelve chars'), chunk(null, 'length'), '[DONE]') });
    const { result } = await run(new OpenAIBackend({ fetch, onEstimatedUsage: (m) => estimated.push(m) }));
    // prompt: 3 + (⌈9/4⌉ + 4) + (⌈5/4⌉ + 4); completion: ⌈12/4⌉
    assert.deepEqual(result.usage, { prompt_tokens: 3 + 7 + 6, completion_tokens: 3 });
    assert.equal(result.finishReason, 'length');
    assert.deepEqual(estimated, ['llama3.1:8b']);
  });

  test('HTTP errors, error events and cut streams are backend errors', async () => {
    const http = fakeFetch({ '/v1/chat/completions': () => Response.json({ error: { message: 'The model `x` does not exist.' } }, { status: 404 }) });
    await assert.rejects(run(new OpenAIBackend({ fetch: http.fetch })), /HTTP 404: The model `x` does not exist\./);
    const event = fakeFetch({ '/v1/chat/completions': () => sse(chunk('a'), JSON.stringify({ error: { message: 'CUDA out of memory' } })) });
    await assert.rejects(run(new OpenAIBackend({ fetch: event.fetch })), /CUDA out of memory/);
    const cut = fakeFetch({ '/v1/chat/completions': () => sse(chunk('a')) });
    await assert.rejects(run(new OpenAIBackend({ fetch: cut.fetch })), /closed the stream before finishing/);
  });
});
