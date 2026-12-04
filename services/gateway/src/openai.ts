/**
 * OpenAI-compatible wire shapes of the gateway (chat completions, streaming chunks, model list,
 * errors), and the validation that turns a buyer's request into a node job. Every response carries
 * the OpenAI fields clients expect plus `tne: {seriesId, provider, dTok, receiptId}`.
 */
import { randomBytes } from 'node:crypto';
import type { Address } from 'viem';
import type { NodeChatMessage, NodeChatRole, NodeJobRequest, NodeUsage } from '@tne/sdk';

/** HTTP error in the OpenAI error envelope `{error: {message, type, param, code}}`. */
export class OpenAIError extends Error {
  readonly status: number;
  readonly type: string;
  readonly code: string | null;
  readonly param: string | null;
  /** Extra response headers (e.g. Retry-After). */
  readonly headers: Readonly<Record<string, string>>;

  constructor(
    status: number,
    message: string,
    options: { type?: string; code?: string | null; param?: string | null; headers?: Record<string, string> } = {},
  ) {
    super(message);
    this.name = 'OpenAIError';
    this.status = status;
    this.type = options.type ?? defaultType(status);
    this.code = options.code ?? null;
    this.param = options.param ?? null;
    this.headers = options.headers ?? {};
  }

  toJSON(): { error: { message: string; type: string; param: string | null; code: string | null } } {
    return { error: { message: this.message, type: this.type, param: this.param, code: this.code } };
  }
}

function defaultType(status: number): string {
  if (status === 401) return 'authentication_error';
  if (status === 403) return 'permission_error';
  if (status === 404) return 'not_found_error';
  if (status === 429) return 'rate_limit_error';
  if (status >= 500) return 'api_error';
  return 'invalid_request_error';
}

/** A validated chat completion request. */
export interface ChatRequest {
  /** Requested model id, or "auto" for any model the series' sellers serve. */
  readonly model: string;
  readonly messages: readonly NodeChatMessage[];
  readonly stream: boolean;
  /** stream_options.include_usage: send a final usage chunk (OpenAI semantics). */
  readonly includeUsage: boolean;
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly topP?: number;
  readonly stop?: readonly string[];
  readonly seed?: number;
}

export const AUTO_MODEL = 'auto';
const ROLES: readonly NodeChatRole[] = ['system', 'developer', 'user', 'assistant', 'tool'];
const MAX_MESSAGES = 512;
const MAX_MESSAGE_CHARS = 262_144;
/** Largest max_tokens accepted. */
export const MAX_OUTPUT_TOKENS = 32_768;

const bad = (message: string, param: string | null = null, code: string | null = 'invalid_value'): OpenAIError =>
  new OpenAIError(400, message, { param, code });

function flattenContent(content: unknown, i: number): string {
  if (content === null || content === undefined) return '';
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) throw bad(`messages[${i}].content must be a string or an array of text parts`, `messages[${i}].content`);
  return content
    .map((part: unknown, j) => {
      if (typeof part !== 'object' || part === null) throw bad(`messages[${i}].content[${j}] must be an object`, `messages[${i}].content`);
      const p = part as Record<string, unknown>;
      if (p['type'] === 'text' && typeof p['text'] === 'string') return p['text'];
      throw bad(
        `messages[${i}].content[${j}]: only text parts are supported (got ${JSON.stringify(p['type'])})`,
        `messages[${i}].content`,
        'unsupported_content',
      );
    })
    .join('');
}

const optionalNumber = (body: Record<string, unknown>, name: string, min: number, max: number): number | undefined => {
  const v = body[name];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw bad(`${name} must be a number in [${min}, ${max}]`, name);
  return v;
};

/** Validates a POST /v1/chat/completions body. Unknown optional OpenAI parameters are ignored. */
export function parseChatRequest(body: unknown): ChatRequest {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw bad('request body must be a JSON object');
  const b = body as Record<string, unknown>;
  const model = b['model'] === undefined || b['model'] === null || b['model'] === '' ? AUTO_MODEL : b['model'];
  if (typeof model !== 'string' || model.length > 256) throw bad('model must be a string', 'model');
  const rawMessages = b['messages'];
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) throw bad('messages must be a non-empty array', 'messages');
  if (rawMessages.length > MAX_MESSAGES) throw bad(`at most ${MAX_MESSAGES} messages are accepted`, 'messages');
  const messages = rawMessages.map((m: unknown, i): NodeChatMessage => {
    if (typeof m !== 'object' || m === null) throw bad(`messages[${i}] must be an object`, `messages[${i}]`);
    const mo = m as Record<string, unknown>;
    const role = mo['role'];
    if (typeof role !== 'string' || !(ROLES as readonly string[]).includes(role)) {
      throw bad(`messages[${i}].role must be one of ${ROLES.join(', ')}`, `messages[${i}].role`);
    }
    const content = flattenContent(mo['content'], i);
    if (content.length > MAX_MESSAGE_CHARS) throw bad(`messages[${i}].content is too long`, `messages[${i}].content`);
    const name = mo['name'];
    if (name !== undefined && (typeof name !== 'string' || name.length === 0 || name.length > 64)) {
      throw bad(`messages[${i}].name must be a string of 1–64 characters`, `messages[${i}].name`);
    }
    return typeof name === 'string' ? { role: role as NodeChatRole, content, name } : { role: role as NodeChatRole, content };
  });

  const stream = b['stream'] === undefined || b['stream'] === null ? false : b['stream'];
  if (typeof stream !== 'boolean') throw bad('stream must be a boolean', 'stream');
  const so = b['stream_options'];
  let includeUsage = false;
  if (so !== undefined && so !== null) {
    if (typeof so !== 'object' || Array.isArray(so)) throw bad('stream_options must be an object', 'stream_options');
    const iu = (so as Record<string, unknown>)['include_usage'];
    if (iu !== undefined && typeof iu !== 'boolean') throw bad('stream_options.include_usage must be a boolean', 'stream_options');
    includeUsage = iu === true;
  }

  const n = b['n'];
  if (n !== undefined && n !== null && n !== 1) throw bad('only n = 1 is supported', 'n', 'unsupported_value');
  const tools = b['tools'];
  if (Array.isArray(tools) && tools.length > 0) throw bad('tools are not supported by this gateway', 'tools', 'unsupported_parameter');

  const rawMax = b['max_completion_tokens'] ?? b['max_tokens'];
  let maxTokens: number | undefined;
  if (rawMax !== undefined && rawMax !== null) {
    if (typeof rawMax !== 'number' || !Number.isSafeInteger(rawMax) || rawMax < 1 || rawMax > MAX_OUTPUT_TOKENS) {
      throw bad(`max_tokens must be an integer in [1, ${MAX_OUTPUT_TOKENS}]`, 'max_tokens');
    }
    maxTokens = rawMax;
  }
  const temperature = optionalNumber(b, 'temperature', 0, 2);
  const topP = optionalNumber(b, 'top_p', 0, 1);
  let stop: string[] | undefined;
  const rawStop = b['stop'];
  if (rawStop !== undefined && rawStop !== null) {
    const list = typeof rawStop === 'string' ? [rawStop] : rawStop;
    if (!Array.isArray(list) || list.length > 4 || list.some((s) => typeof s !== 'string' || s.length === 0 || s.length > 256)) {
      throw bad('stop must be a string or an array of up to 4 strings', 'stop');
    }
    stop = list as string[];
  }
  const rawSeed = b['seed'];
  let seed: number | undefined;
  if (rawSeed !== undefined && rawSeed !== null) {
    if (typeof rawSeed !== 'number' || !Number.isSafeInteger(rawSeed)) throw bad('seed must be an integer', 'seed');
    seed = rawSeed;
  }

  return {
    model,
    messages,
    stream,
    includeUsage,
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(temperature !== undefined ? { temperature } : {}),
    ...(topP !== undefined ? { topP } : {}),
    ...(stop !== undefined ? { stop } : {}),
    ...(seed !== undefined ? { seed } : {}),
  };
}

/** The job sent to a node for `request`, running `model` (the node's id of the routed model). */
export function toNodeJob(request: ChatRequest, model: string): NodeJobRequest {
  return {
    model,
    messages: request.messages,
    ...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
    ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    ...(request.topP !== undefined ? { top_p: request.topP } : {}),
    ...(request.stop !== undefined ? { stop: request.stop } : {}),
    ...(request.seed !== undefined ? { seed: request.seed } : {}),
  };
}

/** `chatcmpl-` + 24 random hex characters. */
export const newCompletionId = (): string => `chatcmpl-${randomBytes(12).toString('hex')}`;

/** The `tne` extension object on responses. */
export interface TneInfo {
  readonly seriesId: string;
  readonly provider: Address;
  /** Normalized tokens of this request (decimal string, exact to 1/100,000 dTok). */
  readonly dTok: string;
  readonly receiptId: string;
}

export interface OpenAIUsageBody {
  readonly prompt_tokens: number;
  readonly completion_tokens: number;
  readonly total_tokens: number;
  readonly completion_tokens_details?: { readonly reasoning_tokens: number };
}

export function usageBody(usage: NodeUsage): OpenAIUsageBody {
  const body: OpenAIUsageBody = {
    prompt_tokens: usage.prompt_tokens,
    completion_tokens: usage.completion_tokens,
    total_tokens: usage.prompt_tokens + usage.completion_tokens,
  };
  return usage.reasoning_tokens !== undefined
    ? { ...body, completion_tokens_details: { reasoning_tokens: usage.reasoning_tokens } }
    : body;
}

export interface CompletionArgs {
  readonly id: string;
  readonly created: number;
  readonly model: string;
  readonly content: string;
  readonly finishReason: string;
  readonly usage: NodeUsage;
  readonly tne: TneInfo;
}

/** Non-streaming response body. */
export function completionBody(a: CompletionArgs) {
  return {
    id: a.id,
    object: 'chat.completion' as const,
    created: a.created,
    model: a.model,
    choices: [{ index: 0, message: { role: 'assistant' as const, content: a.content }, logprobs: null, finish_reason: a.finishReason }],
    usage: usageBody(a.usage),
    system_fingerprint: null,
    tne: a.tne,
  };
}

export interface ChunkArgs {
  readonly id: string;
  readonly created: number;
  readonly model: string;
}

/** A streaming chunk with one choice. */
export function chunkBody(
  a: ChunkArgs,
  delta: { readonly role?: 'assistant'; readonly content?: string },
  finishReason: string | null = null,
  tne?: TneInfo,
) {
  return {
    id: a.id,
    object: 'chat.completion.chunk' as const,
    created: a.created,
    model: a.model,
    choices: [{ index: 0, delta, logprobs: null, finish_reason: finishReason }],
    ...(tne ? { tne } : {}),
  };
}

/** The final usage chunk (stream_options.include_usage): no choices, usage and the tne block. */
export function usageChunkBody(a: ChunkArgs, usage: NodeUsage, tne: TneInfo) {
  return {
    id: a.id,
    object: 'chat.completion.chunk' as const,
    created: a.created,
    model: a.model,
    choices: [],
    usage: usageBody(usage),
    tne,
  };
}

/** OpenAI model list entry with the gateway's extension. */
export interface ModelEntry {
  readonly id: string;
  readonly object: 'model';
  readonly created: number;
  readonly owned_by: string;
  readonly tne: {
    readonly providers: readonly Address[];
    readonly digests: readonly string[];
    readonly backends: readonly string[];
    readonly series: readonly string[];
  };
}

/**
 * Rough token count of text for admission and failure accounting (about 4 characters per token,
 * rounded up). Billing uses the usage the node reports, never this estimate.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Estimated prompt tokens of a request: content plus a small per-message overhead. */
export function estimatePromptTokens(messages: readonly NodeChatMessage[]): number {
  return messages.reduce((sum, m) => sum + estimateTokens(m.content) + 4, 3);
}
