/**
 * OpenAI-compatible backend for vLLM, llama.cpp `server`, LM Studio and similar: `POST
 * /v1/chat/completions` with `stream: true` and `stream_options.include_usage`, models from
 * `GET /v1/models`. Servers that send no usage get an estimate (4 characters per token), and the
 * agent logs that it estimated. Reasoning text (`reasoning_content`) is not forwarded as content.
 */
import { readSseStream, SSE_DONE, type NodeJobRequest, type NodeModel } from '@tne/sdk';
import {
  BackendError,
  estimatePromptTokens,
  estimateTokens,
  httpErrorMessage,
  normalizeBaseUrl,
  type Backend,
  type ChatResult,
} from './types.js';

export interface OpenAIBackendOptions {
  /** Base URL, with or without /v1 (default http://127.0.0.1:8000, vLLM's default port). */
  readonly url?: string;
  /** Bearer token for servers that require one. */
  readonly apiKey?: string;
  /** Serve only these models (default: every model the server lists). */
  readonly models?: readonly string[];
  readonly fetch?: typeof fetch;
  /** Called when a server sent no usage and the agent estimated it. */
  readonly onEstimatedUsage?: (model: string) => void;
}

interface StreamChunk {
  readonly choices?: readonly {
    readonly delta?: { readonly content?: string | null; readonly reasoning_content?: string | null };
    readonly finish_reason?: string | null;
  }[];
  readonly usage?: {
    readonly prompt_tokens?: number;
    readonly completion_tokens?: number;
    readonly completion_tokens_details?: { readonly reasoning_tokens?: number } | null;
  } | null;
  readonly error?: { readonly message?: string } | string;
}

export class OpenAIBackend implements Backend {
  readonly name = 'openai';
  private readonly base: string;
  private readonly apiKey: string | undefined;
  private readonly only: readonly string[] | undefined;
  private readonly fetchFn: typeof fetch;
  private readonly onEstimatedUsage: ((model: string) => void) | undefined;

  constructor(options: OpenAIBackendOptions = {}) {
    this.base = normalizeBaseUrl(options.url ?? 'http://127.0.0.1:8000');
    this.apiKey = options.apiKey;
    this.only = options.models && options.models.length > 0 ? options.models : undefined;
    this.fetchFn = options.fetch ?? fetch;
    this.onEstimatedUsage = options.onEstimatedUsage;
  }

  private headers(): Record<string, string> {
    return { 'Content-Type': 'application/json', ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}) };
  }

  async listModels(): Promise<NodeModel[]> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.base}/v1/models`, { headers: this.headers() });
    } catch (error) {
      throw new BackendError(`cannot reach the OpenAI-compatible server at ${this.base}: ${(error as Error).message}`);
    }
    if (!res.ok) throw new BackendError(`${this.base}/v1/models: ${await httpErrorMessage(res)}`);
    const body = (await res.json()) as { data?: { id?: unknown }[] };
    const ids = (body.data ?? []).map((m) => m.id).filter((id): id is string => typeof id === 'string' && id !== '');
    if (!this.only) return ids.map((id) => ({ id, digest: null }));
    const missing = this.only.filter((id) => !ids.includes(id));
    if (missing.length > 0) throw new BackendError(`${this.base} does not serve ${missing.join(', ')} (it lists ${ids.join(', ') || 'no models'})`);
    return this.only.map((id) => ({ id, digest: null }));
  }

  async chat(request: NodeJobRequest, onDelta: (text: string) => void, signal: AbortSignal): Promise<ChatResult> {
    const started = Date.now();
    let res: Response;
    try {
      res = await this.fetchFn(`${this.base}/v1/chat/completions`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          model: request.model,
          // `developer` is newer than most OpenAI-compatible servers: send it as `system`
          messages: request.messages.map((m) => ({ role: m.role === 'developer' ? 'system' : m.role, content: m.content, ...(m.name ? { name: m.name } : {}) })),
          stream: true,
          stream_options: { include_usage: true },
          ...(request.max_tokens !== undefined ? { max_tokens: request.max_tokens } : {}),
          ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
          ...(request.top_p !== undefined ? { top_p: request.top_p } : {}),
          ...(request.stop !== undefined ? { stop: request.stop } : {}),
          ...(request.seed !== undefined ? { seed: request.seed } : {}),
        }),
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw error;
      throw new BackendError(`cannot reach ${this.base}: ${(error as Error).message}`);
    }
    if (!res.ok || !res.body) throw new BackendError(`${this.base}/v1/chat/completions: ${await httpErrorMessage(res)}`, res.ok ? undefined : res.status);
    let text = '';
    let firstAt: number | undefined;
    let finishReason: string | undefined;
    let usage: StreamChunk['usage'];
    let sawDone = false;
    for await (const event of readSseStream(res.body)) {
      if (event.data === SSE_DONE) {
        sawDone = true;
        break;
      }
      let chunk: StreamChunk;
      try {
        chunk = JSON.parse(event.data) as StreamChunk;
      } catch {
        throw new BackendError(`malformed stream chunk: ${event.data.slice(0, 120)}`);
      }
      if (chunk.error) throw new BackendError(typeof chunk.error === 'string' ? chunk.error : chunk.error.message ?? 'server error');
      const choice = chunk.choices?.[0];
      const delta = choice?.delta?.content;
      if (delta) {
        firstAt ??= Date.now();
        text += delta;
        onDelta(delta);
      }
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      if (chunk.usage) usage = chunk.usage;
    }
    if (!sawDone && finishReason === undefined) throw new BackendError('the server closed the stream before finishing');
    const durationMs = Date.now() - started;
    let promptTokens = usage?.prompt_tokens;
    let completionTokens = usage?.completion_tokens;
    if (promptTokens === undefined || completionTokens === undefined) {
      this.onEstimatedUsage?.(request.model);
      promptTokens ??= estimatePromptTokens(request.messages);
      completionTokens ??= estimateTokens(text);
    }
    const reasoning = usage?.completion_tokens_details?.reasoning_tokens ?? undefined;
    const genMs = firstAt !== undefined ? Date.now() - firstAt : 0;
    return {
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        ...(reasoning !== undefined && reasoning <= completionTokens ? { reasoning_tokens: reasoning } : {}),
      },
      finishReason: finishReason ?? 'stop',
      metrics: {
        ...(genMs > 0 && completionTokens > 0 ? { tokPerSec: completionTokens / (genMs / 1000) } : {}),
        ...(firstAt !== undefined ? { ttftMs: firstAt - started } : {}),
        durationMs,
      },
    };
  }
}
