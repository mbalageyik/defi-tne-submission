/**
 * Gateway ↔ provider node WebSocket protocol (SPEC §5.1), shared by the gateway and the `tne-node`
 * agent. JSON text frames on `GET /v1/nodes/connect`:
 *
 *   gateway → node   challenge{nonce, protocol, chainId}
 *   node → gateway   hello{provider, gateway, signature, models[{id, digest}], backend, version}
 *                    signature = EIP-191 personal_sign by `provider` of nodeLoginMessage({gateway, chainId, nonce}),
 *                    `gateway` = the origin of the URL the node dialed
 *   gateway → node   welcome{provider, connectionId}            (or close 4001 on a bad login)
 *   gateway → node   job{jobId, request}                         · cancel{jobId}
 *   node → gateway   chunk{jobId, delta}* then done{jobId, usage, finish_reason, metrics?} | error{jobId, message, reason?}
 *   either way       ping{t} → pong{t}
 *
 * Availability probes are ordinary jobs: nothing in a job tells a probe from a buyer's request.
 * `usage` follows OpenAI semantics: `completion_tokens` counts every generated token, reasoning
 * included; `reasoning_tokens` (optional) is the reasoning part of it. `metrics.tokPerSec` is the
 * node's own measurement of generation speed (a mock backend reports its configured speed). Both are
 * the node's claims: the gateway bounds them by what it observed (the streamed text, max_tokens).
 * `error.reason` is `rejected` when the backend refused the request itself (HTTP 400, 413 or 422:
 * for example a prompt beyond the model's context) and `failed` (the default) for any other failure.
 * Parsers are strict: unknown message types, missing fields and out-of-range values are rejected
 * with a NodeProtocolError. Browser-safe.
 */
import { getAddress, isAddress, isHex, recoverMessageAddress, size, type Address, type Hex } from 'viem';

/** Path of the node WebSocket endpoint on the gateway. */
export const NODE_CONNECT_PATH = '/v1/nodes/connect';
/** Protocol revision carried in `challenge` and `welcome` (2: the login signs the gateway origin and chain). */
export const NODE_PROTOCOL_VERSION = 2;
/** Largest frame either side accepts. */
export const NODE_MAX_MESSAGE_BYTES = 1_048_576;

/** WebSocket close codes the gateway uses (4000–4999 is the application range). */
export const NodeCloseCode = {
  /** Malformed or unexpected message. */
  ProtocolError: 4000,
  /** The login signature does not recover to the claimed provider. */
  AuthFailed: 4001,
  /** No `hello` within the login timeout. */
  HelloTimeout: 4002,
  /** Missed heartbeats. */
  HeartbeatTimeout: 4003,
  /** The gateway is shutting down. */
  Shutdown: 4004,
} as const;
export type NodeCloseCode = (typeof NodeCloseCode)[keyof typeof NodeCloseCode];

/** What a node login signs. */
export interface NodeLogin {
  /** Origin of the gateway URL the node dialed, as gatewayOrigin() gives it (`wss://gw.example`). */
  readonly gateway: string;
  /** Chain id the gateway named in its challenge. */
  readonly chainId: number;
  readonly nonce: string;
}

/**
 * `ws(s)://host[:port]` of a gateway URL: http(s) become ws(s), the host is lowercased and a default
 * port dropped. Throws a NodeProtocolError for anything else.
 */
export function gatewayOrigin(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new NodeProtocolError(`not a gateway URL: ${JSON.stringify(url)}`);
  }
  const scheme = u.protocol === 'ws:' || u.protocol === 'http:' ? 'ws' : u.protocol === 'wss:' || u.protocol === 'https:' ? 'wss' : undefined;
  if (!scheme || !u.host) throw new NodeProtocolError(`a gateway URL is ws(s):// or http(s)://, got ${JSON.stringify(url)}`);
  // ws/http and wss/https share their default ports (80, 443), which URL leaves out of `host`
  return `${scheme}://${u.host}`;
}

/** True for loopback origins (localhost, 127.0.0.0/8, [::1]): only a node on the same machine dials them. */
export function isLoopbackOrigin(origin: string): boolean {
  let host: string;
  try {
    host = new URL(origin).hostname;
  } catch {
    return false;
  }
  return host === 'localhost' || host === '[::1]' || /^127(\.\d{1,3}){3}$/.test(host);
}

/**
 * The exact text a node signs to log in:
 *
 *   Exchange of AI node login
 *   gateway: <origin>
 *   chain: <chainId>
 *   nonce: <nonce>
 *
 * Naming the gateway and the chain makes the signature useless anywhere else: a server the node was
 * pointed at cannot pass it on to log in as the provider at the real gateway.
 */
export function nodeLoginMessage(login: NodeLogin): string {
  if (!NONCE_RE.test(login.nonce)) throw new NodeProtocolError(`invalid login nonce ${JSON.stringify(login.nonce)}`);
  if (!Number.isSafeInteger(login.chainId) || login.chainId <= 0) throw new NodeProtocolError(`invalid login chain id ${String(login.chainId)}`);
  if (gatewayOrigin(login.gateway) !== login.gateway) throw new NodeProtocolError(`login gateway must be an origin such as wss://gw.example, got ${JSON.stringify(login.gateway)}`);
  return `Exchange of AI node login\ngateway: ${login.gateway}\nchain: ${login.chainId}\nnonce: ${login.nonce}`;
}

/** 128-bit random login nonce, lowercase hex (Web Crypto). */
export function newNodeLoginNonce(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** True iff `signature` is `provider`'s personal_sign of the login message for `login`. Never throws. */
export async function verifyNodeLogin(provider: Address, login: NodeLogin, signature: Hex): Promise<boolean> {
  try {
    const signer = await recoverMessageAddress({ message: nodeLoginMessage(login), signature });
    return signer.toLowerCase() === provider.toLowerCase();
  } catch {
    return false;
  }
}

export type NodeChatRole = 'system' | 'developer' | 'user' | 'assistant' | 'tool';
export const NODE_CHAT_ROLES: readonly NodeChatRole[] = ['system', 'developer', 'user', 'assistant', 'tool'];

/** A chat message as nodes receive it: text only (the gateway flattens OpenAI content parts). */
export interface NodeChatMessage {
  readonly role: NodeChatRole;
  readonly content: string;
  readonly name?: string;
}

/** The generation request inside a job (a subset of the OpenAI chat completion request). */
export interface NodeJobRequest {
  readonly model: string;
  readonly messages: readonly NodeChatMessage[];
  readonly max_tokens?: number;
  readonly temperature?: number;
  readonly top_p?: number;
  readonly stop?: readonly string[];
  readonly seed?: number;
}

/** A model a node serves; `digest` is the weights digest (bytes32 hex) when the backend exposes one. */
export interface NodeModel {
  readonly id: string;
  readonly digest: Hex | null;
}

export interface NodeUsage {
  readonly prompt_tokens: number;
  /** Every generated token, reasoning included. */
  readonly completion_tokens: number;
  /** Reasoning part of completion_tokens. */
  readonly reasoning_tokens?: number;
}

/** The node's own measurement of a job. */
export interface NodeJobMetrics {
  /** Generation speed, tokens per second. */
  readonly tokPerSec?: number;
  /** Time to first token, milliseconds. */
  readonly ttftMs?: number;
  /** Whole job, milliseconds. */
  readonly durationMs?: number;
}

export interface ChallengeMessage {
  readonly type: 'challenge';
  readonly nonce: string;
  readonly protocol: number;
  readonly chainId?: number;
}
export interface WelcomeMessage {
  readonly type: 'welcome';
  readonly provider: Address;
  readonly connectionId: string;
  readonly protocol: number;
}
export interface JobMessage {
  readonly type: 'job';
  readonly jobId: string;
  readonly request: NodeJobRequest;
}
export interface CancelMessage {
  readonly type: 'cancel';
  readonly jobId: string;
}
export interface PingMessage {
  readonly type: 'ping';
  readonly t: number;
}
export interface PongMessage {
  readonly type: 'pong';
  readonly t: number;
}
export interface HelloMessage {
  readonly type: 'hello';
  readonly provider: Address;
  /** Origin of the gateway URL the node dialed (signed in the login message). */
  readonly gateway: string;
  readonly signature: Hex;
  readonly models: readonly NodeModel[];
  readonly backend: string;
  readonly version: string;
}
export interface ChunkMessage {
  readonly type: 'chunk';
  readonly jobId: string;
  readonly delta: string;
}
export interface DoneMessage {
  readonly type: 'done';
  readonly jobId: string;
  readonly usage: NodeUsage;
  readonly finish_reason: string;
  readonly metrics?: NodeJobMetrics;
}
/** Why a job failed: the backend refused the request itself (`rejected`), or anything else (`failed`). */
export type JobErrorReason = 'rejected' | 'failed';
export const JOB_ERROR_REASONS: readonly JobErrorReason[] = ['rejected', 'failed'];

export interface JobErrorMessage {
  readonly type: 'error';
  readonly jobId: string;
  readonly message: string;
  /** Default `failed`. */
  readonly reason?: JobErrorReason;
}

/** Messages the gateway sends. */
export type GatewayToNodeMessage = ChallengeMessage | WelcomeMessage | JobMessage | CancelMessage | PingMessage | PongMessage;
/** Messages a node sends. */
export type NodeToGatewayMessage = HelloMessage | ChunkMessage | DoneMessage | JobErrorMessage | PingMessage | PongMessage;

export class NodeProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NodeProtocolError';
  }
}

const NONCE_RE = /^[0-9a-f]{32,128}$/;
const JOB_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_TEXT = 262_144;
const MAX_MESSAGES = 512;
const MAX_MODELS = 64;
const MAX_STOP = 8;

type Obj = Record<string, unknown>;

const fail = (message: string): never => {
  throw new NodeProtocolError(message);
};

function asObject(value: unknown, what: string): Obj {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(`${what} must be an object`);
  return value as Obj;
}

function only(o: Obj, allowed: readonly string[], what: string): void {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) fail(`${what}: unexpected field ${JSON.stringify(k)}`);
}

function str(value: unknown, what: string, max = 256, min = 1): string {
  if (typeof value !== 'string' || value.length < min || value.length > max) {
    fail(`${what} must be a string of ${min}–${max} characters`);
  }
  return value as string;
}

function uint(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) fail(`${what} must be a non-negative integer`);
  return value as number;
}

function finite(value: unknown, what: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    fail(`${what} must be a number in [${min}, ${max}]`);
  }
  return value as number;
}

function jobId(value: unknown): string {
  if (typeof value !== 'string' || !JOB_ID_RE.test(value)) fail('jobId must be 1–64 characters [A-Za-z0-9_-]');
  return value as string;
}

function address(value: unknown, what: string): Address {
  if (typeof value !== 'string' || !isAddress(value, { strict: false })) fail(`${what} must be an address`);
  return getAddress(value as string);
}

function parseJson(raw: string | Uint8Array): Obj {
  const text = typeof raw === 'string' ? raw : new TextDecoder('utf-8', { fatal: true }).decode(raw);
  if (text.length > NODE_MAX_MESSAGE_BYTES) fail('message too large');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    fail('message is not JSON');
  }
  return asObject(value, 'message');
}

function parseUsage(value: unknown): NodeUsage {
  const o = asObject(value, 'usage');
  only(o, ['prompt_tokens', 'completion_tokens', 'reasoning_tokens', 'total_tokens'], 'usage');
  const prompt = uint(o['prompt_tokens'], 'usage.prompt_tokens');
  const completion = uint(o['completion_tokens'], 'usage.completion_tokens');
  if (o['reasoning_tokens'] === undefined) return { prompt_tokens: prompt, completion_tokens: completion };
  const reasoning = uint(o['reasoning_tokens'], 'usage.reasoning_tokens');
  if (reasoning > completion) fail('usage.reasoning_tokens exceed usage.completion_tokens');
  return { prompt_tokens: prompt, completion_tokens: completion, reasoning_tokens: reasoning };
}

function parseMetrics(value: unknown): NodeJobMetrics {
  const o = asObject(value, 'metrics');
  only(o, ['tokPerSec', 'ttftMs', 'durationMs'], 'metrics');
  const out: { tokPerSec?: number; ttftMs?: number; durationMs?: number } = {};
  if (o['tokPerSec'] !== undefined) out.tokPerSec = finite(o['tokPerSec'], 'metrics.tokPerSec', 0, 1e9);
  if (o['ttftMs'] !== undefined) out.ttftMs = finite(o['ttftMs'], 'metrics.ttftMs', 0, 1e9);
  if (o['durationMs'] !== undefined) out.durationMs = finite(o['durationMs'], 'metrics.durationMs', 0, 1e9);
  return out;
}

function parseModel(value: unknown, i: number): NodeModel {
  const o = asObject(value, `models[${i}]`);
  only(o, ['id', 'digest'], `models[${i}]`);
  const id = str(o['id'], `models[${i}].id`);
  const digest = o['digest'];
  if (digest === null || digest === undefined) return { id, digest: null };
  if (typeof digest !== 'string' || !isHex(digest, { strict: true }) || size(digest) !== 32) {
    fail(`models[${i}].digest must be bytes32 hex or null`);
  }
  return { id, digest: (digest as string).toLowerCase() as Hex };
}

/** Validates a job request (the gateway builds it; nodes re-validate what they receive). */
export function parseNodeJobRequest(value: unknown): NodeJobRequest {
  const o = asObject(value, 'request');
  only(o, ['model', 'messages', 'max_tokens', 'temperature', 'top_p', 'stop', 'seed'], 'request');
  const model = str(o['model'], 'request.model');
  const rawMessages = o['messages'];
  if (!Array.isArray(rawMessages) || rawMessages.length === 0 || rawMessages.length > MAX_MESSAGES) {
    fail(`request.messages must be an array of 1–${MAX_MESSAGES} messages`);
  }
  const messages = (rawMessages as unknown[]).map((m, i): NodeChatMessage => {
    const mo = asObject(m, `request.messages[${i}]`);
    only(mo, ['role', 'content', 'name'], `request.messages[${i}]`);
    const role = mo['role'];
    if (typeof role !== 'string' || !(NODE_CHAT_ROLES as readonly string[]).includes(role)) {
      fail(`request.messages[${i}].role must be one of ${NODE_CHAT_ROLES.join(', ')}`);
    }
    const content = str(mo['content'], `request.messages[${i}].content`, MAX_TEXT, 0);
    return mo['name'] === undefined
      ? { role: role as NodeChatRole, content }
      : { role: role as NodeChatRole, content, name: str(mo['name'], `request.messages[${i}].name`, 64) };
  });
  const out: {
    model: string;
    messages: NodeChatMessage[];
    max_tokens?: number;
    temperature?: number;
    top_p?: number;
    stop?: string[];
    seed?: number;
  } = { model, messages };
  if (o['max_tokens'] !== undefined) {
    const n = uint(o['max_tokens'], 'request.max_tokens');
    if (n < 1) fail('request.max_tokens must be at least 1');
    out.max_tokens = n;
  }
  if (o['temperature'] !== undefined) out.temperature = finite(o['temperature'], 'request.temperature', 0, 2);
  if (o['top_p'] !== undefined) out.top_p = finite(o['top_p'], 'request.top_p', 0, 1);
  if (o['stop'] !== undefined) {
    const stop = o['stop'];
    if (!Array.isArray(stop) || stop.length > MAX_STOP) fail(`request.stop must be an array of at most ${MAX_STOP} strings`);
    out.stop = (stop as unknown[]).map((s, i) => str(s, `request.stop[${i}]`, 256));
  }
  if (o['seed'] !== undefined) {
    const seed = o['seed'];
    if (typeof seed !== 'number' || !Number.isSafeInteger(seed)) fail('request.seed must be an integer');
    out.seed = seed as number;
  }
  return out;
}

/** Parses and validates a frame a node sent. Throws NodeProtocolError. */
export function parseNodeToGatewayMessage(raw: string | Uint8Array): NodeToGatewayMessage {
  const o = parseJson(raw);
  switch (o['type']) {
    case 'hello': {
      only(o, ['type', 'provider', 'gateway', 'signature', 'models', 'backend', 'version', 'protocol'], 'hello');
      const gateway = str(o['gateway'], 'hello.gateway', 256);
      if (gatewayOrigin(gateway) !== gateway) fail('hello.gateway must be an origin such as wss://gw.example');
      const signature = o['signature'];
      if (typeof signature !== 'string' || !isHex(signature, { strict: true }) || size(signature) !== 65) {
        fail('hello.signature must be a 65-byte hex signature');
      }
      const models = o['models'];
      if (!Array.isArray(models) || models.length === 0 || models.length > MAX_MODELS) {
        fail(`hello.models must list 1–${MAX_MODELS} models`);
      }
      const parsed = (models as unknown[]).map(parseModel);
      const ids = new Set(parsed.map((m) => m.id));
      if (ids.size !== parsed.length) fail('hello.models has duplicate ids');
      if (o['protocol'] !== undefined) uint(o['protocol'], 'hello.protocol');
      return {
        type: 'hello',
        provider: address(o['provider'], 'hello.provider'),
        gateway,
        signature: signature as Hex,
        models: parsed,
        backend: str(o['backend'], 'hello.backend', 32),
        version: str(o['version'], 'hello.version', 64),
      };
    }
    case 'chunk':
      only(o, ['type', 'jobId', 'delta'], 'chunk');
      return { type: 'chunk', jobId: jobId(o['jobId']), delta: str(o['delta'], 'chunk.delta', MAX_TEXT, 0) };
    case 'done': {
      only(o, ['type', 'jobId', 'usage', 'finish_reason', 'metrics'], 'done');
      const base = {
        type: 'done' as const,
        jobId: jobId(o['jobId']),
        usage: parseUsage(o['usage']),
        finish_reason: str(o['finish_reason'], 'done.finish_reason', 32),
      };
      return o['metrics'] === undefined ? base : { ...base, metrics: parseMetrics(o['metrics']) };
    }
    case 'error': {
      only(o, ['type', 'jobId', 'message', 'reason'], 'error');
      const base = { type: 'error' as const, jobId: jobId(o['jobId']), message: str(o['message'], 'error.message', 2_000) };
      const reason = o['reason'];
      if (reason === undefined) return base;
      if (typeof reason !== 'string' || !(JOB_ERROR_REASONS as readonly string[]).includes(reason)) fail(`error.reason must be one of ${JOB_ERROR_REASONS.join(', ')}`);
      return { ...base, reason: reason as JobErrorReason };
    }
    case 'ping':
    case 'pong':
      only(o, ['type', 't'], String(o['type']));
      return { type: o['type'], t: uint(o['t'], `${String(o['type'])}.t`) };
    default:
      return fail(`unknown node message type ${JSON.stringify(o['type'])}`);
  }
}

/** Parses and validates a frame the gateway sent. Throws NodeProtocolError. */
export function parseGatewayToNodeMessage(raw: string | Uint8Array): GatewayToNodeMessage {
  const o = parseJson(raw);
  switch (o['type']) {
    case 'challenge': {
      only(o, ['type', 'nonce', 'protocol', 'chainId'], 'challenge');
      const nonce = o['nonce'];
      if (typeof nonce !== 'string' || !NONCE_RE.test(nonce)) fail('challenge.nonce must be 32–128 lowercase hex characters');
      const base = { type: 'challenge' as const, nonce: nonce as string, protocol: uint(o['protocol'], 'challenge.protocol') };
      return o['chainId'] === undefined ? base : { ...base, chainId: uint(o['chainId'], 'challenge.chainId') };
    }
    case 'welcome':
      only(o, ['type', 'provider', 'connectionId', 'protocol'], 'welcome');
      return {
        type: 'welcome',
        provider: address(o['provider'], 'welcome.provider'),
        connectionId: str(o['connectionId'], 'welcome.connectionId', 128),
        protocol: uint(o['protocol'], 'welcome.protocol'),
      };
    case 'job': {
      // `probe` is accepted and dropped: earlier gateways flagged their availability probes
      only(o, ['type', 'jobId', 'request', 'probe'], 'job');
      if (o['probe'] !== undefined && typeof o['probe'] !== 'boolean') fail('job.probe must be a boolean');
      return { type: 'job', jobId: jobId(o['jobId']), request: parseNodeJobRequest(o['request']) };
    }
    case 'cancel':
      only(o, ['type', 'jobId'], 'cancel');
      return { type: 'cancel', jobId: jobId(o['jobId']) };
    case 'ping':
    case 'pong':
      only(o, ['type', 't'], String(o['type']));
      return { type: o['type'], t: uint(o['t'], `${String(o['type'])}.t`) };
    default:
      return fail(`unknown gateway message type ${JSON.stringify(o['type'])}`);
  }
}

/** Serializes a protocol message. */
export function encodeNodeMessage(message: GatewayToNodeMessage | NodeToGatewayMessage): string {
  return JSON.stringify(message);
}
