/**
 * The demo snapshot's replay engine (pure: no DOM, no app state). A snapshot is a recording of the
 * JSON-RPC calls and service GETs the app made while it browsed a seeded local run of the contracts
 * (apps/web/scripts/record-snapshot.ts); replaying it answers the same requests with the same answers,
 * so every page renders from the recording with no chain, gateway or keeper behind it.
 *
 * Requests match on a canonical key: the method and its parameters as JSON with object keys sorted and
 * 0x-hex strings lowercased, so `{to, data}` in any key order or address case is the same call. Request
 * ids and batching are not part of the key (a batch is answered element by element). A request the
 * recording does not hold fails with SnapshotMissError, which the page shows as its normal error state;
 * anything that would sign or send fails with SnapshotReadOnlyError. Both carry an error code viem does
 * not remap, so their message reaches the page as written.
 */
import { BaseError, numberToHex, RpcRequestError } from 'viem';

/** Chain id of the Demo snapshot inside the app: its own, so it never collides with the local devnet (31337). */
export const SNAPSHOT_CHAIN_ID = 313_370;

/** The chain the snapshot was recorded from (a local Hardhat node). */
export const SNAPSHOT_SOURCE_CHAIN_ID = 31_337;

export const isSnapshotChain = (chainId: number): boolean => chainId === SNAPSHOT_CHAIN_ID;

/** What every write on the snapshot says instead of running. */
export const SNAPSHOT_READ_ONLY = 'This is a read-only recording. Connect to Fuji or run the stack locally to trade.';

/** The short form, next to small buttons in tables (the full sentence is their tooltip). */
export const SNAPSHOT_READ_ONLY_SHORT = 'Read-only recording';

const READ_ONLY_CODE = -32098;
const MISS_CODE = -32099;

export class SnapshotReadOnlyError extends BaseError {
  readonly code = READ_ONLY_CODE;
  constructor(method?: string) {
    super(SNAPSHOT_READ_ONLY, { name: 'SnapshotReadOnlyError', ...(method ? { details: `${method} is not available on the demo snapshot` } : {}) });
  }
}

export class SnapshotMissError extends BaseError {
  readonly code = MISS_CODE;
  constructor(method: string) {
    super(`Not in the demo snapshot: this read (${method}) was not recorded`, { name: 'SnapshotMissError' });
  }
}

/**
 * Keys of the requests the recording did not hold, in this page (the first 200): the static-site check
 * reads them through `globalThis.__tneSnapshotMisses` to prove every route was recorded.
 */
export const snapshotMisses: string[] = [];
(globalThis as { __tneSnapshotMisses?: string[] }).__tneSnapshotMisses = snapshotMisses;

const missed = (key: string): void => {
  if (snapshotMisses.length < 200) snapshotMisses.push(key);
};

// ── Recordings ───────────────────────────────────────────────────────────────────────────

export interface RecordedRpcError {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

/** The node's answer to one call: its result, or its JSON-RPC error (a revert, for example). */
export type RecordedRpc = { readonly result: unknown } | { readonly error: RecordedRpcError };

/** rpc.json.gz: every distinct call the app made, as [method, params, answer], sorted by key (gzip-compressed JSON). */
export interface RpcRecording {
  readonly version: 1;
  readonly chainId: number;
  readonly entries: readonly (readonly [method: string, params: unknown, answer: RecordedRpc])[];
}

/** One recorded HTTP answer of a local service (gateway or keeper). */
export interface RecordedHttp {
  readonly status: number;
  readonly body: unknown;
}

/** http.json: every distinct service GET the app made, as [service, method, path, status, body]. */
export interface HttpRecording {
  readonly version: 1;
  readonly entries: readonly (readonly [service: string, method: string, path: string, status: number, body: unknown])[];
}

/** manifest.json: what was recorded, when and from where. */
export interface SnapshotManifest {
  readonly version: 1;
  /** The snapshot's chain id in the app (SNAPSHOT_CHAIN_ID). */
  readonly chainId: number;
  /** The chain it was recorded from. */
  readonly sourceChainId: number;
  /** Head block of the recorded chain (frozen while recording). */
  readonly block: number;
  readonly blockHash: string;
  /** Timestamp of that block, unix seconds: the app's "now" on the snapshot. */
  readonly chainTime: number;
  /** ISO-8601 wall time of the recording. */
  readonly recordedAt: string;
  /** Commit of the repository the app and contracts were recorded from ("unknown" outside git). */
  readonly gitCommit: string;
  readonly [extra: string]: unknown;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Validates manifest.json. */
export function parseManifest(input: unknown): SnapshotManifest {
  if (!isRecord(input)) throw new TypeError('snapshot manifest: not a JSON object');
  const int = (k: string): number => {
    const v = input[k];
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new TypeError(`snapshot manifest: ${k} is not a whole number`);
    return v;
  };
  const text = (k: string): string => {
    const v = input[k];
    if (typeof v !== 'string' || v === '') throw new TypeError(`snapshot manifest: ${k} is not a string`);
    return v;
  };
  if (input['version'] !== 1) throw new TypeError('snapshot manifest: unsupported version');
  const recordedAt = text('recordedAt');
  if (Number.isNaN(Date.parse(recordedAt))) throw new TypeError('snapshot manifest: recordedAt is not an ISO-8601 time');
  return { ...input, version: 1, chainId: int('chainId'), sourceChainId: int('sourceChainId'), block: int('block'), blockHash: text('blockHash'), chainTime: int('chainTime'), recordedAt, gitCommit: text('gitCommit') };
}

// ── Keys ─────────────────────────────────────────────────────────────────────────────────

const HEX = /^0x[0-9a-fA-F]*$/;

function canonical(value: unknown): unknown {
  if (typeof value === 'string') return HEX.test(value) ? value.toLowerCase() : value;
  if (typeof value === 'bigint') return numberToHex(value);
  if (Array.isArray(value)) return value.map(canonical);
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value).sort()) if (value[k] !== undefined) out[k] = canonical(value[k]);
    return out;
  }
  return value;
}

/** JSON with sorted object keys, lowercased hex strings and no undefined members. */
export const canonicalJson = (value: unknown): string => JSON.stringify(canonical(value)) ?? 'null';

/** The key a call is recorded and looked up under: `method params-json`. */
export const requestKey = (method: string, params: unknown): string => `${method} ${canonicalJson(params ?? [])}`;

/** The key of a service request: `service METHOD /path?query`. */
export const httpKey = (service: string, method: string, path: string): string => `${service} ${method.toUpperCase()} ${path}`;

// ── JSON-RPC ─────────────────────────────────────────────────────────────────────────────

/** Methods that sign, send or move the chain: refused on the snapshot. */
const WRITE_METHOD = /^(eth_send|eth_sign|personal_sign|eth_signTypedData|eth_signTransaction|eth_requestAccounts|eth_estimateGas|wallet_|evm_|hardhat_|anvil_)/;

export const isWriteMethod = (method: string): boolean => WRITE_METHOD.test(method);

/** An index of a recording, built once per load. */
export interface RpcIndex {
  readonly chainId: number;
  readonly calls: ReadonlyMap<string, RecordedRpc>;
}

export function indexRpc(recording: RpcRecording): RpcIndex {
  if (recording.version !== 1 || !Array.isArray(recording.entries)) throw new TypeError('snapshot rpc.json.gz: unsupported format');
  const calls = new Map<string, RecordedRpc>();
  for (const [method, params, answer] of recording.entries) calls.set(requestKey(method, params), answer);
  return { chainId: recording.chainId, calls };
}

/**
 * The answer to one request: the snapshot's chain id for eth_chainId and net_version, no accounts,
 * a refusal for writes, else the recorded result (or the recorded error, as the HTTP transport would
 * raise it). Throws SnapshotMissError for a request the recording does not hold.
 */
export function replayCall(index: RpcIndex, method: string, params: unknown): unknown {
  if (method === 'eth_chainId') return numberToHex(index.chainId);
  if (method === 'net_version') return String(index.chainId);
  if (method === 'eth_accounts') return [];
  if (isWriteMethod(method)) throw new SnapshotReadOnlyError(method);
  const key = requestKey(method, params);
  const answer = index.calls.get(key);
  if (!answer) {
    missed(key);
    throw new SnapshotMissError(method);
  }
  if ('error' in answer) throw new RpcRequestError({ body: { method, params }, error: answer.error, url: 'snapshot' });
  return answer.result;
}

export interface JsonRpcRequest {
  readonly jsonrpc?: '2.0';
  readonly id?: number | string | null;
  readonly method: string;
  readonly params?: unknown;
}

export interface JsonRpcResponse {
  readonly jsonrpc: '2.0';
  readonly id: number | string | null;
  readonly result?: unknown;
  readonly error?: RecordedRpcError;
}

const toResponse = (index: RpcIndex, request: JsonRpcRequest): JsonRpcResponse => {
  const id = request.id ?? null;
  try {
    return { jsonrpc: '2.0', id, result: replayCall(index, request.method, request.params) };
  } catch (error) {
    if (error instanceof RpcRequestError) return { jsonrpc: '2.0', id, error: { code: error.code, message: error.details, ...(error.data !== undefined ? { data: error.data } : {}) } };
    const e = error as { code?: number; shortMessage?: string; message?: string };
    return { jsonrpc: '2.0', id, error: { code: e.code ?? -32603, message: e.shortMessage ?? e.message ?? 'error' } };
  }
};

/** Answers a JSON-RPC body, single or batch, element by element (ids kept, order kept). */
export function answerJsonRpc(index: RpcIndex, body: JsonRpcRequest | readonly JsonRpcRequest[]): JsonRpcResponse | JsonRpcResponse[] {
  return Array.isArray(body) ? body.map((r: JsonRpcRequest) => toResponse(index, r)) : toResponse(index, body as JsonRpcRequest);
}

/** An EIP-1193 provider over a recording, loaded on the first request (viem's `custom` transport takes it). */
export interface ReplayProvider {
  request(args: { readonly method: string; readonly params?: unknown }): Promise<unknown>;
}

export function createReplayProvider(options: { readonly chainId: number; readonly load: () => Promise<RpcRecording> }): ReplayProvider {
  let index: Promise<RpcIndex> | undefined;
  const ready = (): Promise<RpcIndex> => {
    index ??= options.load().then((recording) => ({ ...indexRpc(recording), chainId: options.chainId }));
    // a failed load is retried on the next request (the page's Retry)
    index.catch(() => {
      index = undefined;
    });
    return index;
  };
  return {
    async request({ method, params }) {
      if (method === 'eth_chainId') return numberToHex(options.chainId);
      if (method === 'net_version') return String(options.chainId);
      if (isWriteMethod(method)) throw new SnapshotReadOnlyError(method);
      return replayCall(await ready(), method, params);
    },
  };
}

// ── Services (gateway, keeper) ───────────────────────────────────────────────────────────

/** Scheme of the snapshot's service URLs: `snapshot://gateway/v1/providers`. */
export const SNAPSHOT_SCHEME = 'snapshot://';

export interface HttpIndex {
  readonly responses: ReadonlyMap<string, RecordedHttp>;
}

export function indexHttp(recording: HttpRecording): HttpIndex {
  if (recording.version !== 1 || !Array.isArray(recording.entries)) throw new TypeError('snapshot http.json: unsupported format');
  return { responses: new Map(recording.entries.map(([service, method, path, status, body]) => [httpKey(service, method, path), { status, body }] as const)) };
}

/** `snapshot://gateway/v1/providers?x=1` → service "gateway", path "/v1/providers?x=1"; undefined for other URLs. */
export function parseSnapshotUrl(url: string): { readonly service: string; readonly path: string } | undefined {
  if (!url.startsWith(SNAPSHOT_SCHEME)) return undefined;
  const rest = url.slice(SNAPSHOT_SCHEME.length);
  const slash = rest.indexOf('/');
  const service = slash === -1 ? rest : rest.slice(0, slash);
  if (!/^[a-z][a-z0-9-]*$/.test(service)) return undefined;
  return { service, path: slash === -1 ? '/' : rest.slice(slash) };
}

/**
 * The recorded answer to a service request, as status and JSON body: the recorded one for a GET the
 * recording holds, 404 for one it does not, 405 for anything that would change state. Bodies of
 * failures follow the services' own shape ({"error": {"message"}}), which the app's client reads.
 */
export function replayHttp(index: HttpIndex, url: string, method = 'GET'): RecordedHttp {
  const target = parseSnapshotUrl(url);
  if (!target) return { status: 400, body: { error: { message: `Not a demo snapshot URL: ${url}` } } };
  const verb = method.toUpperCase();
  if (verb !== 'GET' && verb !== 'HEAD') return { status: 405, body: { error: { message: SNAPSHOT_READ_ONLY } } };
  const hit = index.responses.get(httpKey(target.service, 'GET', target.path));
  if (!hit) missed(httpKey(target.service, 'GET', target.path));
  return hit ?? { status: 404, body: { error: { message: `Not in the demo snapshot: GET ${target.path} on the ${target.service} was not recorded` } } };
}
