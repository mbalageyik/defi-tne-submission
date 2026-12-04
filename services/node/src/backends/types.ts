/**
 * A backend runs chat completions for the node agent: Ollama, any OpenAI-compatible server (vLLM,
 * llama.cpp `server`, LM Studio) or the deterministic mock. Every backend streams text deltas and
 * reports token usage when the job ends.
 */
import type { NodeChatMessage, NodeJobMetrics, NodeJobRequest, NodeModel, NodeUsage } from '@tne/sdk';

export interface ChatResult {
  readonly usage: NodeUsage;
  readonly finishReason: string;
  readonly metrics?: NodeJobMetrics;
}

export interface Backend {
  /** Reported to the gateway in `hello.backend`: "ollama", "openai" or "mock". */
  readonly name: string;
  /** Models served, with the weights digest when the backend exposes one. */
  listModels(): Promise<NodeModel[]>;
  /** Streams one completion; `onDelta` gets each piece of text. Rejects when `signal` aborts. */
  chat(request: NodeJobRequest, onDelta: (text: string) => void, signal: AbortSignal): Promise<ChatResult>;
}

/** HTTP statuses by which a backend refuses the request itself (malformed, too large, beyond its context). */
const REJECTING_STATUSES: ReadonlySet<number> = new Set([400, 413, 422]);

/** A backend could not serve the request (unreachable, HTTP error, model missing, …). */
export class BackendError extends Error {
  /** HTTP status of the backend's answer, when it answered with an error. */
  readonly status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.name = 'BackendError';
    this.status = status;
  }

  /**
   * True when the backend refused the request itself (HTTP 400, 413 or 422). The gateway does not
   * count such a refusal against the seller unless another seller served the same request.
   */
  get rejected(): boolean {
    return this.status !== undefined && REJECTING_STATUSES.has(this.status);
  }
}

/** Rough token count (4 characters per token, rounded up) for servers that report no usage. */
export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);

/** Estimated prompt tokens: content plus a small per-message overhead. */
export const estimatePromptTokens = (messages: readonly NodeChatMessage[]): number =>
  messages.reduce((sum, m) => sum + estimateTokens(m.content) + 4, 3);

/** `http://host:port` from a base URL that may end in `/` or `/v1`. */
export function normalizeBaseUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new BackendError(`not a URL: ${url}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new BackendError(`backend URL must be http(s): ${url}`);
  return url.replace(/\/+$/, '').replace(/\/v1$/, '');
}

/** An AbortError-like rejection for a cancelled job. */
export function abortError(): Error {
  const e = new Error('job cancelled');
  e.name = 'AbortError';
  return e;
}

/** Resolves after `ms`, or rejects with an AbortError when `signal` aborts first. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Reads an error body (JSON `{error}` or text) for a message. */
export async function httpErrorMessage(res: Response): Promise<string> {
  const text = await res.text().catch(() => '');
  try {
    const body = JSON.parse(text) as { error?: unknown };
    const e = body.error;
    if (typeof e === 'string') return `HTTP ${res.status}: ${e}`;
    if (e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string') return `HTTP ${res.status}: ${(e as { message: string }).message}`;
  } catch {
    // not JSON
  }
  return `HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`;
}
