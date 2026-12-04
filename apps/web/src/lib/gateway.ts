/**
 * The gateway's HTTP API as the Provide and Use pages read it (services/gateway): connected nodes and
 * their measurements (GET /v1/providers), a buyer's entitlements and metered usage (GET /v1/usage, with
 * an API key), the models served (GET /v1/models) and a streamed chat completion (POST
 * /v1/chat/completions). Every body is validated before the UI sees it; amounts the gateway sends as
 * decimal strings stay strings (they are exact to 1/100,000 dTok).
 */
import { getAddress, isAddress, type Address, type Hex } from 'viem';
import { readSseStream, SSE_DONE } from '@tne/sdk';
import { getJson, type Fetch } from './devtools.js';

// ── Validation helpers ────────────────────────────────────────────────────────────────────

const obj = (v: unknown, path: string): Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new TypeError(`gateway: ${path} is not an object`);
  return v as Record<string, unknown>;
};
const arr = (v: unknown, path: string): unknown[] => {
  if (!Array.isArray(v)) throw new TypeError(`gateway: ${path} is not an array`);
  return v;
};
const str = (v: unknown, path: string): string => {
  if (typeof v !== 'string') throw new TypeError(`gateway: ${path} is not a string`);
  return v;
};
const optStr = (v: unknown, path: string): string | null => (v === undefined || v === null ? null : str(v, path));
/** An integer sent as a JSON number or a decimal string (the gateway writes bigints as strings). */
const big = (v: unknown, path: string): bigint => {
  if (typeof v === 'number' && Number.isSafeInteger(v)) return BigInt(v);
  if (typeof v === 'string' && /^-?\d+$/.test(v)) return BigInt(v);
  throw new TypeError(`gateway: ${path} is not an integer`);
};
const optBig = (v: unknown, path: string): bigint | null => (v === undefined || v === null ? null : big(v, path));
const int = (v: unknown, path: string): number => {
  const n = big(v, path);
  if (n > BigInt(Number.MAX_SAFE_INTEGER) || n < -BigInt(Number.MAX_SAFE_INTEGER)) throw new TypeError(`gateway: ${path} is out of range`);
  return Number(n);
};
const num = (v: unknown, path: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new TypeError(`gateway: ${path} is not a number`);
  return v;
};
const optNum = (v: unknown, path: string): number | null => (v === undefined || v === null ? null : num(v, path));
const addr = (v: unknown, path: string): Address => {
  if (typeof v !== 'string' || !isAddress(v, { strict: false })) throw new TypeError(`gateway: ${path} is not an address`);
  return getAddress(v);
};
/** A decimal amount string such as "12.5" or "600000". */
const decimal = (v: unknown, path: string): string => {
  const s = str(v, path);
  if (!/^\d+(\.\d+)?$/.test(s)) throw new TypeError(`gateway: ${path} is not a decimal amount`);
  return s;
};

// ── GET /v1/providers ─────────────────────────────────────────────────────────────────────

export interface GatewayNode {
  readonly connectionId: string;
  readonly provider: Address;
  readonly backend: string;
  readonly version: string;
  readonly models: readonly { readonly id: string; readonly digest: Hex | null }[];
  /**
   * ISO-8601 wall time the node connected, on the gateway's own clock. Not chain time: never shown as a
   * time on the pages, whose clock is the chain's (docs/DESIGN.md §6.2).
   */
  readonly connectedAt: string;
  readonly inflight: number;
  readonly jobsCompleted: number;
  readonly jobsFailed: number;
  /** Last measured output speed, tokens per second; null before the first job or probe. */
  readonly tokPerSec: number | null;
}

export interface GatewayProbe {
  /** ISO-8601 wall time on the gateway's clock: not for display (pages show `chainTime`). */
  readonly at: string;
  /**
   * Chain time of the probe as the gateway estimated it (unix seconds), the time its evidence records;
   * null from a gateway that does not send it.
   */
  readonly chainTime: bigint | null;
  readonly passed: boolean;
  readonly tokPerSec: number | null;
  readonly floorTokPerSec: number;
  readonly error: string | null;
}

export interface GatewaySeller {
  readonly seller: Address;
  readonly lots: bigint;
  readonly connected: boolean;
  readonly probes: number;
  readonly probesPassed: number;
  readonly availabilityBps: number;
  readonly lastProbe: GatewayProbe | null;
}

export interface GatewaySeries {
  readonly seriesId: bigint;
  readonly ticker: string;
  readonly start: bigint;
  readonly end: bigint;
  readonly sellers: readonly GatewaySeller[];
}

export interface GatewayProviders {
  readonly chainTime: bigint;
  readonly probeIntervalSeconds: number;
  readonly nodes: readonly GatewayNode[];
  /** Series in delivery the gateway routes for, with each seller's measurements. */
  readonly series: readonly GatewaySeries[];
}

/** Validates GET /v1/providers. */
export function parseProviders(body: unknown): GatewayProviders {
  const b = obj(body, 'providers');
  return {
    chainTime: big(b['chainTime'], 'chainTime'),
    probeIntervalSeconds: int(b['probeIntervalSeconds'], 'probeIntervalSeconds'),
    nodes: arr(b['nodes'], 'nodes').map((raw, i) => {
      const n = obj(raw, `nodes[${i}]`);
      return {
        connectionId: str(n['connectionId'], `nodes[${i}].connectionId`),
        provider: addr(n['provider'], `nodes[${i}].provider`),
        backend: str(n['backend'], `nodes[${i}].backend`),
        version: str(n['version'], `nodes[${i}].version`),
        models: arr(n['models'], `nodes[${i}].models`).map((m, j) => {
          const mo = obj(m, `nodes[${i}].models[${j}]`);
          const digest = optStr(mo['digest'], `nodes[${i}].models[${j}].digest`);
          return { id: str(mo['id'], `nodes[${i}].models[${j}].id`), digest: digest as Hex | null };
        }),
        connectedAt: str(n['connectedAt'], `nodes[${i}].connectedAt`),
        inflight: int(n['inflight'], `nodes[${i}].inflight`),
        jobsCompleted: int(n['jobsCompleted'], `nodes[${i}].jobsCompleted`),
        jobsFailed: int(n['jobsFailed'], `nodes[${i}].jobsFailed`),
        tokPerSec: optNum(n['tokPerSec'], `nodes[${i}].tokPerSec`),
      };
    }),
    series: arr(b['series'], 'series').map((raw, i) => {
      const s = obj(raw, `series[${i}]`);
      return {
        seriesId: big(s['seriesId'], `series[${i}].seriesId`),
        ticker: str(s['ticker'], `series[${i}].ticker`),
        start: big(s['start'], `series[${i}].start`),
        end: big(s['end'], `series[${i}].end`),
        sellers: arr(s['sellers'], `series[${i}].sellers`).map((r, j) => {
          const p = obj(r, `series[${i}].sellers[${j}]`);
          const at = `series[${i}].sellers[${j}]`;
          const probe = p['lastProbe'];
          let lastProbe: GatewayProbe | null = null;
          if (probe !== undefined && probe !== null) {
            const q = obj(probe, `${at}.lastProbe`);
            lastProbe = {
              at: str(q['at'], `${at}.lastProbe.at`),
              chainTime: optBig(q['chainTime'], `${at}.lastProbe.chainTime`),
              passed: q['passed'] === true,
              tokPerSec: optNum(q['tokPerSec'], `${at}.lastProbe.tokPerSec`),
              floorTokPerSec: num(q['floorTokPerSec'], `${at}.lastProbe.floorTokPerSec`),
              error: optStr(q['error'], `${at}.lastProbe.error`),
            };
          }
          const availabilityBps = int(p['availabilityBps'], `${at}.availabilityBps`);
          if (availabilityBps < 0 || availabilityBps > 10_000) throw new TypeError(`gateway: ${at}.availabilityBps is outside 0–10,000`);
          return {
            seller: addr(p['seller'], `${at}.seller`),
            lots: big(p['lots'], `${at}.lots`),
            connected: p['connected'] === true,
            probes: int(p['probes'], `${at}.probes`),
            probesPassed: int(p['probesPassed'], `${at}.probesPassed`),
            availabilityBps,
            lastProbe,
          };
        }),
      };
    }),
  };
}

export async function fetchProviders(base: string, fetchImpl: Fetch = fetch, timeoutMs = 4_000): Promise<GatewayProviders> {
  return parseProviders(await getJson(`${base}/v1/providers`, { method: 'GET' }, fetchImpl, timeoutMs));
}

/** What the gateway sees of one provider: its connected nodes and its seats in series in delivery. */
export interface ProviderMeasurement {
  readonly nodes: readonly GatewayNode[];
  readonly seats: readonly { readonly series: GatewaySeries; readonly seller: GatewaySeller }[];
}

export function measurementOf(view: GatewayProviders, provider: string): ProviderMeasurement {
  const p = provider.toLowerCase();
  return {
    nodes: view.nodes.filter((n) => n.provider.toLowerCase() === p),
    seats: view.series.flatMap((series) => series.sellers.filter((s) => s.seller.toLowerCase() === p).map((seller) => ({ series, seller }))),
  };
}

// ── GET /v1/usage ─────────────────────────────────────────────────────────────────────────

export interface GatewayReceipt {
  readonly id: string;
  /** ISO-8601 wall time on the gateway's clock: not for display (pages show `chainTime`). */
  readonly at: string;
  /** Chain time when the gateway routed the request (unix seconds); null from a gateway that does not send it. */
  readonly chainTime: bigint | null;
  readonly seriesId: bigint;
  readonly seller: Address;
  readonly model: string;
  readonly status: 'ok' | 'failed' | 'cancelled';
  /** Normalized tokens served (decimal string). */
  readonly dTok: string;
  readonly durationMs: number;
  readonly tokPerSec: number | null;
  readonly error: string | null;
}

export interface GatewayUsage {
  readonly buyer: Address;
  /** ISO-8601 expiry of the key that read this. */
  readonly keyExpiresAt: string;
  readonly chainTime: bigint;
  /** Series in delivery the buyer holds units of: what the key can draw right now. */
  readonly entitlements: readonly {
    readonly seriesId: bigint;
    readonly ticker: string;
    readonly lots: bigint;
    readonly ratePerMinuteDTok: string;
    readonly start: bigint;
    readonly end: bigint;
  }[];
  /** Token buckets: the rate and what is left to draw now. */
  readonly buckets: readonly { readonly seriesId: bigint; readonly lots: bigint; readonly ratePerMinuteDTok: string; readonly levelDTok: string }[];
  /** Metered usage per series since the gateway started. */
  readonly series: readonly { readonly seriesId: bigint; readonly requests: number; readonly failed: number; readonly dTok: string }[];
  /** The latest receipts, newest last. */
  readonly recent: readonly GatewayReceipt[];
}

const STATUSES = ['ok', 'failed', 'cancelled'] as const;

/** Validates GET /v1/usage. */
export function parseUsage(body: unknown): GatewayUsage {
  const b = obj(body, 'usage');
  return {
    buyer: addr(b['buyer'], 'buyer'),
    keyExpiresAt: str(b['keyExpiresAt'], 'keyExpiresAt'),
    chainTime: big(b['chainTime'], 'chainTime'),
    entitlements: arr(b['entitlements'], 'entitlements').map((raw, i) => {
      const e = obj(raw, `entitlements[${i}]`);
      return {
        seriesId: big(e['seriesId'], `entitlements[${i}].seriesId`),
        ticker: str(e['ticker'], `entitlements[${i}].ticker`),
        lots: big(e['lots'], `entitlements[${i}].lots`),
        ratePerMinuteDTok: decimal(e['ratePerMinuteDTok'], `entitlements[${i}].ratePerMinuteDTok`),
        start: big(e['start'], `entitlements[${i}].start`),
        end: big(e['end'], `entitlements[${i}].end`),
      };
    }),
    buckets: arr(b['buckets'], 'buckets').map((raw, i) => {
      const k = obj(raw, `buckets[${i}]`);
      return {
        seriesId: big(k['seriesId'], `buckets[${i}].seriesId`),
        lots: big(k['lots'], `buckets[${i}].lots`),
        ratePerMinuteDTok: decimal(k['ratePerMinuteDTok'], `buckets[${i}].ratePerMinuteDTok`),
        levelDTok: decimal(k['levelDTok'], `buckets[${i}].levelDTok`),
      };
    }),
    series: arr(b['series'], 'series').map((raw, i) => {
      const u = obj(raw, `series[${i}]`);
      return {
        seriesId: big(u['seriesId'], `series[${i}].seriesId`),
        requests: int(u['requests'], `series[${i}].requests`),
        failed: int(u['failed'], `series[${i}].failed`),
        dTok: decimal(u['dTok'], `series[${i}].dTok`),
      };
    }),
    recent: arr(b['recent'], 'recent').map((raw, i) => {
      const r = obj(raw, `recent[${i}]`);
      const status = str(r['status'], `recent[${i}].status`);
      if (!(STATUSES as readonly string[]).includes(status)) throw new TypeError(`gateway: recent[${i}].status is ${status}`);
      return {
        id: str(r['id'], `recent[${i}].id`),
        at: str(r['at'], `recent[${i}].at`),
        chainTime: optBig(r['chainTime'], `recent[${i}].chainTime`),
        seriesId: big(r['seriesId'], `recent[${i}].seriesId`),
        seller: addr(r['seller'], `recent[${i}].seller`),
        model: str(r['model'], `recent[${i}].model`),
        status: status as GatewayReceipt['status'],
        dTok: decimal(r['dTok'], `recent[${i}].dTok`),
        durationMs: int(r['durationMs'], `recent[${i}].durationMs`),
        tokPerSec: optNum(r['tokPerSec'], `recent[${i}].tokPerSec`),
        error: optStr(r['error'], `recent[${i}].error`),
      };
    }),
  };
}

const bearer = (key: string): Record<string, string> => ({ authorization: `Bearer ${key}` });

export async function fetchUsage(base: string, key: string, fetchImpl: Fetch = fetch, timeoutMs = 4_000): Promise<GatewayUsage> {
  return parseUsage(await getJson(`${base}/v1/usage`, { method: 'GET', headers: bearer(key) }, fetchImpl, timeoutMs));
}

// ── GET /v1/models ────────────────────────────────────────────────────────────────────────

export interface GatewayModel {
  readonly id: string;
  readonly providers: readonly Address[];
  readonly backends: readonly string[];
  /** Series in delivery whose sellers serve this model. */
  readonly series: readonly bigint[];
}

/** Validates GET /v1/models (an OpenAI model list with a `tne` block per model). */
export function parseModels(body: unknown): GatewayModel[] {
  const b = obj(body, 'models');
  return arr(b['data'], 'data').map((raw, i) => {
    const m = obj(raw, `data[${i}]`);
    const t = obj(m['tne'], `data[${i}].tne`);
    return {
      id: str(m['id'], `data[${i}].id`),
      providers: arr(t['providers'], `data[${i}].tne.providers`).map((a, j) => addr(a, `data[${i}].tne.providers[${j}]`)),
      backends: arr(t['backends'], `data[${i}].tne.backends`).map((x, j) => str(x, `data[${i}].tne.backends[${j}]`)),
      series: arr(t['series'], `data[${i}].tne.series`).map((x, j) => big(x, `data[${i}].tne.series[${j}]`)),
    };
  });
}

export async function fetchModels(base: string, fetchImpl: Fetch = fetch, timeoutMs = 4_000): Promise<GatewayModel[]> {
  return parseModels(await getJson(`${base}/v1/models`, { method: 'GET' }, fetchImpl, timeoutMs));
}

// ── POST /v1/chat/completions (streamed) ──────────────────────────────────────────────────

/** An OpenAI-style error the gateway answered with ({"error": {"message", "code"}}). */
export class GatewayError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(message);
    this.name = 'GatewayError';
  }
}

export interface ChatMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

export interface ChatRequest {
  /** A model id, or "auto" for any model the held series' sellers serve. */
  readonly model: string;
  readonly messages: readonly ChatMessage[];
  /** Draw on this series (X-TNE-Series); the gateway picks one the key's wallet holds otherwise. */
  readonly seriesId?: bigint | undefined;
  readonly maxTokens?: number | undefined;
}

/** The `tne` block of the final chunk: what was metered and who served it. */
export interface TneInfo {
  readonly seriesId: bigint;
  readonly provider: Address;
  readonly dTok: string;
  readonly receiptId: string;
}

export interface ChatResult {
  readonly content: string;
  readonly model: string | null;
  readonly finishReason: string | null;
  readonly tne: TneInfo | null;
  /** The series the gateway drew on (response header). */
  readonly seriesId: bigint | null;
}

export interface StreamOptions {
  readonly onDelta?: (text: string) => void;
  readonly signal?: AbortSignal | undefined;
  readonly fetchImpl?: Fetch;
}

const errorOf = (body: unknown): { message: string; code: string | null } | null => {
  const e = (body as { error?: unknown } | null)?.error;
  if (typeof e !== 'object' || e === null) return null;
  const message = (e as { message?: unknown }).message;
  const code = (e as { code?: unknown }).code;
  return { message: typeof message === 'string' ? message : 'the gateway reported an error', code: typeof code === 'string' ? code : null };
};

function parseTne(v: unknown): TneInfo {
  const t = obj(v, 'tne');
  return { seriesId: big(t['seriesId'], 'tne.seriesId'), provider: addr(t['provider'], 'tne.provider'), dTok: decimal(t['dTok'], 'tne.dTok'), receiptId: str(t['receiptId'], 'tne.receiptId') };
}

/**
 * Streams a chat completion: `onDelta` receives each piece of text as it arrives. Resolves with the
 * whole text and the metering block once the stream ends with [DONE]; rejects with a GatewayError when
 * the gateway refuses the request or reports a failure mid-stream.
 */
export async function streamChat(base: string, key: string, request: ChatRequest, options: StreamOptions = {}): Promise<ChatResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const headers: Record<string, string> = { ...bearer(key), 'content-type': 'application/json', accept: 'text/event-stream' };
  if (request.seriesId !== undefined) headers['x-tne-series'] = String(request.seriesId);
  const body: Record<string, unknown> = { model: request.model, messages: request.messages, stream: true };
  if (request.maxTokens !== undefined) body['max_tokens'] = request.maxTokens;
  const response = await fetchImpl(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (!response.ok) {
    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    const e = errorOf(parsed);
    throw new GatewayError(e?.message ?? `the gateway answered HTTP ${response.status}`, response.status, e?.code ?? null);
  }
  if (!response.body) throw new GatewayError('the gateway sent no stream', response.status, null);
  const header = response.headers.get('x-tne-series');
  let content = '';
  let model: string | null = null;
  let finishReason: string | null = null;
  let tne: TneInfo | null = null;
  let done = false;
  for await (const event of readSseStream(response.body)) {
    if (event.data === SSE_DONE) {
      done = true;
      break;
    }
    let chunk: unknown;
    try {
      chunk = JSON.parse(event.data);
    } catch {
      throw new GatewayError('the gateway sent a chunk that is not JSON', response.status, null);
    }
    const e = errorOf(chunk);
    if (e) throw new GatewayError(e.message, 502, e.code);
    const c = obj(chunk, 'chunk');
    if (typeof c['model'] === 'string') model = c['model'];
    const choice = Array.isArray(c['choices']) ? (c['choices'][0] as Record<string, unknown> | undefined) : undefined;
    const delta = choice?.['delta'] as { content?: unknown } | undefined;
    if (typeof delta?.content === 'string' && delta.content !== '') {
      content += delta.content;
      options.onDelta?.(delta.content);
    }
    if (typeof choice?.['finish_reason'] === 'string') finishReason = choice['finish_reason'];
    if (c['tne'] !== undefined) tne = parseTne(c['tne']);
  }
  if (!done) throw new GatewayError('the stream ended before the gateway finished', 502, null);
  return { content, model, finishReason, tne, seriesId: header !== null && /^\d+$/.test(header) ? BigInt(header) : tne?.seriesId ?? null };
}

// ── POST /v1/keys/revoke ──────────────────────────────────────────────────────────────────

/** What the buyer signs to revoke its keys (@tne/sdk createKeyRevocation), as the gateway takes it. */
export interface SignedKeyRevocation {
  readonly buyer: Address;
  readonly chainId: number;
  readonly gateway: string;
  readonly before: number;
  readonly signature: Hex;
}

export interface RevocationResult {
  readonly buyer: Address;
  /** Unix seconds: the gateway refuses every key of the buyer issued at or before it. */
  readonly revokedBefore: number;
}

/**
 * Sends a buyer's signed revocation to the gateway at `base` (no API key needed). Rejects with a
 * GatewayError carrying the gateway's code when it refuses (invalid_revocation, invalid_signature).
 */
export async function revokeKeys(base: string, revocation: SignedKeyRevocation, fetchImpl: Fetch = fetch, timeoutMs = 8_000): Promise<RevocationResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const { buyer, chainId, gateway, before, signature } = revocation;
    const response = await fetchImpl(`${base}/v1/keys/revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ buyer, chainId, gateway, before, signature }),
      signal: controller.signal,
    });
    const text = await response.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (!response.ok) {
      const e = errorOf(body);
      throw new GatewayError(e?.message ?? `the gateway answered HTTP ${response.status}`, response.status, e?.code ?? null);
    }
    const b = obj(body, 'revocation');
    return { buyer: addr(b['buyer'], 'buyer'), revokedBefore: int(b['revokedBefore'], 'revokedBefore') };
  } finally {
    clearTimeout(timer);
  }
}

/** The node WebSocket address for a gateway base URL: http -> ws, https -> wss, path /v1/nodes/connect. */
export function nodeSocketUrl(base: string): string {
  return `${base.replace(/^http(s?):\/\//, (_m, s: string) => `ws${s}://`).replace(/\/+$/, '')}/v1/nodes/connect`;
}
