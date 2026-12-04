/**
 * Ollama backend: `POST /api/chat` with `stream: true` (newline-delimited JSON), models and weights
 * digests from `GET /api/tags`. Usage comes from the final line (`prompt_eval_count`, `eval_count`);
 * speed from `eval_count / eval_duration`.
 */
import { modelDigest, type NodeJobRequest, type NodeModel } from '@tne/sdk';
import { BackendError, httpErrorMessage, normalizeBaseUrl, type Backend, type ChatResult } from './types.js';

export interface OllamaBackendOptions {
  /** Base URL (default http://127.0.0.1:11434). */
  readonly url?: string;
  /** Serve only these models (default: every pulled model). */
  readonly models?: readonly string[];
  readonly fetch?: typeof fetch;
}

interface OllamaTag {
  readonly name?: string;
  readonly model?: string;
  readonly digest?: string;
}

interface OllamaLine {
  readonly message?: { readonly content?: string; readonly thinking?: string };
  readonly done?: boolean;
  readonly done_reason?: string;
  readonly prompt_eval_count?: number;
  readonly eval_count?: number;
  readonly eval_duration?: number;
  readonly total_duration?: number;
  readonly error?: string;
}

const ROLE: Readonly<Record<string, string>> = { system: 'system', developer: 'system', user: 'user', assistant: 'assistant', tool: 'tool' };

export class OllamaBackend implements Backend {
  readonly name = 'ollama';
  private readonly base: string;
  private readonly only: readonly string[] | undefined;
  private readonly fetchFn: typeof fetch;

  constructor(options: OllamaBackendOptions = {}) {
    this.base = normalizeBaseUrl(options.url ?? 'http://127.0.0.1:11434');
    this.only = options.models && options.models.length > 0 ? options.models : undefined;
    this.fetchFn = options.fetch ?? fetch;
  }

  async listModels(): Promise<NodeModel[]> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.base}/api/tags`);
    } catch (error) {
      throw new BackendError(`cannot reach Ollama at ${this.base}: ${(error as Error).message}. Is \`ollama serve\` running?`);
    }
    if (!res.ok) throw new BackendError(`Ollama /api/tags: ${await httpErrorMessage(res)}`);
    const body = (await res.json()) as { models?: OllamaTag[] };
    const models = (body.models ?? [])
      .map((t) => ({ id: t.name ?? t.model ?? '', digest: t.digest ?? null }))
      .filter((m) => m.id !== '')
      .map((m) => ({ id: m.id, digest: modelDigest(m.id, m.digest) }));
    if (!this.only) return models;
    const missing = this.only.filter((id) => !models.some((m) => m.id === id || m.id === `${id}:latest`));
    if (missing.length > 0) throw new BackendError(`Ollama at ${this.base} has not pulled ${missing.join(', ')} (run \`ollama pull ${missing[0]}\`)`);
    return models.filter((m) => this.only!.some((id) => m.id === id || m.id === `${id}:latest`));
  }

  async chat(request: NodeJobRequest, onDelta: (text: string) => void, signal: AbortSignal): Promise<ChatResult> {
    const options: Record<string, unknown> = {};
    if (request.max_tokens !== undefined) options['num_predict'] = request.max_tokens;
    if (request.temperature !== undefined) options['temperature'] = request.temperature;
    if (request.top_p !== undefined) options['top_p'] = request.top_p;
    if (request.stop !== undefined) options['stop'] = request.stop;
    if (request.seed !== undefined) options['seed'] = request.seed;
    const started = Date.now();
    let res: Response;
    try {
      res = await this.fetchFn(`${this.base}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: request.model,
          messages: request.messages.map((m) => ({ role: ROLE[m.role] ?? 'user', content: m.content })),
          stream: true,
          options,
        }),
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw error;
      throw new BackendError(`cannot reach Ollama at ${this.base}: ${(error as Error).message}`);
    }
    if (!res.ok || !res.body) throw new BackendError(`Ollama /api/chat: ${await httpErrorMessage(res)}`, res.ok ? undefined : res.status);
    const decoder = new TextDecoder();
    const reader = res.body.getReader();
    let buffer = '';
    let firstAt: number | undefined;
    let final: OllamaLine | undefined;
    const handle = (line: string): void => {
      if (!line.trim()) return;
      let msg: OllamaLine;
      try {
        msg = JSON.parse(line) as OllamaLine;
      } catch {
        throw new BackendError(`Ollama sent a malformed line: ${line.slice(0, 120)}`);
      }
      if (msg.error) throw new BackendError(`Ollama: ${msg.error}`);
      const text = msg.message?.content ?? '';
      if (text) {
        firstAt ??= Date.now();
        onDelta(text);
      }
      if (msg.done) final = msg;
    };
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl = buffer.indexOf('\n');
        while (nl >= 0) {
          handle(buffer.slice(0, nl));
          buffer = buffer.slice(nl + 1);
          nl = buffer.indexOf('\n');
        }
      }
      buffer += decoder.decode();
      if (buffer) handle(buffer);
    } finally {
      reader.releaseLock();
    }
    if (!final) throw new BackendError('Ollama closed the stream before the final message');
    const completion = final.eval_count ?? 0;
    const evalSeconds = (final.eval_duration ?? 0) / 1e9;
    const durationMs = Date.now() - started;
    return {
      usage: { prompt_tokens: final.prompt_eval_count ?? 0, completion_tokens: completion },
      finishReason: final.done_reason === 'length' ? 'length' : 'stop',
      metrics: {
        ...(evalSeconds > 0 ? { tokPerSec: completion / evalSeconds } : {}),
        ...(firstAt !== undefined ? { ttftMs: firstAt - started } : {}),
        durationMs,
      },
    };
  }
}
