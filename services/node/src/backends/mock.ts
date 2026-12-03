/**
 * Mock backend for CI and demos: deterministic text (the same request always produces the same words)
 * streamed at a configured speed, with usage reported like a real server. It reports its configured
 * speed in the job metrics (SPEC §5.1: mock backends report their configured speed).
 */
import { keccak256, stringToBytes } from 'viem';
import type { NodeJobRequest, NodeModel } from '@tne/sdk';
import { BackendError, estimatePromptTokens, sleep, type Backend, type ChatResult } from './types.js';

export interface MockBackendOptions {
  /** Model ids to report (default ["mock-1"]). */
  readonly models?: readonly string[];
  /** Output speed, tokens per second (default 120). */
  readonly tokPerSec?: number;
  /** Output length when the request sets no max_tokens (default 48). */
  readonly defaultMaxTokens?: number;
  /** Delay before the first token, ms (default 20). */
  readonly ttftMs?: number;
  /** Fail every n-th job before its first token (0 = never; for exercising failover and shortfall). */
  readonly failEvery?: number;
  /** Injected for tests. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly nowMs?: () => number;
}

const WORDS = [
  'capacity', 'tokens', 'delivery', 'window', 'series', 'provider', 'buyer', 'index', 'collateral', 'probe',
  'gateway', 'grade', 'region', 'latency', 'throughput', 'model', 'node', 'settlement', 'report', 'evidence',
  'availability', 'stream', 'request', 'lot', 'market', 'price', 'print', 'period', 'compute', 'network',
];

/** FNV-1a 32-bit hash. */
function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/** mulberry32 PRNG. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** The deterministic token sequence for a request (each token is a word followed by a space). */
export function mockTokens(request: NodeJobRequest, count: number): string[] {
  const seedText = JSON.stringify([request.model, request.messages.map((m) => [m.role, m.content]), request.seed ?? 0, request.temperature ?? null]);
  const next = prng(fnv1a(seedText));
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const word = WORDS[Math.floor(next() * WORDS.length)]!;
    out.push(i === 0 ? `${word[0]!.toUpperCase()}${word.slice(1)} ` : i === count - 1 ? `${word}.` : `${word} `);
  }
  return out;
}

export class MockBackend implements Backend {
  readonly name = 'mock';
  private readonly models: readonly string[];
  private readonly tokPerSec: number;
  private readonly defaultMaxTokens: number;
  private readonly ttftMs: number;
  private readonly failEvery: number;
  private readonly sleepFn: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly nowMs: () => number;
  private jobs = 0;

  constructor(options: MockBackendOptions = {}) {
    this.models = options.models && options.models.length > 0 ? options.models : ['mock-1'];
    this.tokPerSec = options.tokPerSec ?? 120;
    if (!(this.tokPerSec > 0) || !Number.isFinite(this.tokPerSec)) throw new RangeError('tokPerSec must be a positive number');
    this.defaultMaxTokens = options.defaultMaxTokens ?? 48;
    this.ttftMs = options.ttftMs ?? 20;
    this.failEvery = options.failEvery ?? 0;
    if (!Number.isInteger(this.failEvery) || this.failEvery < 0) throw new RangeError('failEvery must be a non-negative integer');
    this.sleepFn = options.sleep ?? sleep;
    this.nowMs = options.nowMs ?? Date.now;
  }

  async listModels(): Promise<NodeModel[]> {
    return this.models.map((id) => ({ id, digest: keccak256(stringToBytes(`tne.mock-weights:${id}`)) }));
  }

  async chat(request: NodeJobRequest, onDelta: (text: string) => void, signal: AbortSignal): Promise<ChatResult> {
    if (!this.models.includes(request.model)) throw new BackendError(`model ${JSON.stringify(request.model)} is not served by this node`);
    this.jobs++;
    const started = this.nowMs();
    await this.sleepFn(this.ttftMs, signal);
    if (this.failEvery > 0 && this.jobs % this.failEvery === 0) throw new BackendError(`mock failure (every ${this.failEvery} jobs)`);
    const count = Math.max(1, request.max_tokens ?? this.defaultMaxTokens);
    const tokens = mockTokens(request, count);
    const firstAt = this.nowMs();
    // at most ~100 timer ticks per second: emit several tokens per tick at high speeds
    const perTick = Math.max(1, Math.ceil(this.tokPerSec / 100));
    let emitted = 0;
    let output = '';
    let stopped: string | undefined;
    while (emitted < tokens.length) {
      const batch = tokens.slice(emitted, emitted + perTick);
      const sent = output.length;
      const next = output + batch.join('');
      // the earliest stop sequence in the output (it may start in text sent by an earlier batch)
      let cut = -1;
      for (const s of request.stop ?? []) {
        const at = next.indexOf(s, Math.max(0, sent - s.length + 1));
        if (at >= 0 && (cut < 0 || at < cut)) {
          cut = at;
          stopped = s;
        }
      }
      if (cut >= 0) {
        const end = Math.max(cut, sent);
        // count the tokens of this batch that were sent, a cut one included
        let used = 0;
        for (let len = sent; used < batch.length && len < end; used++) len += batch[used]!.length;
        if (end > sent) onDelta(next.slice(sent, end));
        emitted += used;
        output = next.slice(0, end);
        break;
      }
      onDelta(next.slice(sent));
      output = next;
      emitted += batch.length;
      if (emitted < tokens.length) {
        const due = firstAt + (emitted * 1000) / this.tokPerSec;
        const wait = due - this.nowMs();
        await this.sleepFn(Math.max(0, wait), signal);
      }
    }
    const durationMs = this.nowMs() - started;
    return {
      usage: { prompt_tokens: estimatePromptTokens(request.messages), completion_tokens: emitted },
      finishReason: stopped !== undefined ? 'stop' : emitted >= count && request.max_tokens !== undefined ? 'length' : 'stop',
      metrics: { tokPerSec: this.tokPerSec, ttftMs: firstAt - started, durationMs },
    };
  }
}
