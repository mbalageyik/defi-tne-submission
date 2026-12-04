/**
 * Gateway API keys signed by the buyer's wallet (SPEC §5.1).
 *
 *   key = "tne_" + base64url(JSON payload) + "." + base64url(signature)
 *   v2: {v:2, buyer, chainId, gateway, iat, exp, nonce}: the key names the gateway (the origin buyers
 *       call) and the chain it is for, and when it was made, so it is worthless at any other gateway or
 *       deployment and its buyer can revoke every key made until a time (`createKeyRevocation`);
 *   v1: {v:1, buyer, exp, nonce}: names no gateway; gateways accept it only on local devnets.
 *
 * The signature is an EIP-191 personal_sign of `apiKeyMessage(payload)`, a canonical, human-readable
 * message derived only from the payload, so any holder of the key can re-derive and check it. No
 * server-side secret is involved: the gateway verifies the signature, the expiry, the gateway and
 * chain the key names, and then the buyer's on-chain holdings. Keys live at most 90 days.
 * Browser-safe (Web Crypto for nonces, no Node APIs).
 */
import { bytesToHex, getAddress, hexToBytes, isAddress, recoverMessageAddress, type Address, type Hex } from 'viem';
import { formatIsoUtc } from './format.js';
import { MAX_DATE_SECONDS, base64UrlDecode, base64UrlEncode } from './util.js';

export const API_KEY_PREFIX = 'tne_';
/** Version of the keys `createApiKey` makes when given the gateway and chain (v1 otherwise). */
export const API_KEY_VERSION = 2;
export const DEFAULT_API_KEY_TTL_SECONDS = 30 * 86_400;
/** The longest a key may live: 90 days (the longest lifetime the web app offers). */
export const MAX_API_KEY_TTL_SECONDS = 90 * 86_400;
/** Clock difference tolerated for a key's issue time and a revocation's time, seconds. */
export const API_KEY_CLOCK_SKEW_SECONDS = 300;
/** Upper bound on an encoded key; longer strings are rejected before decoding. */
export const MAX_API_KEY_LENGTH = 1_024;

/** A key that names no gateway (accepted only by gateways on local devnets). */
export interface ApiKeyPayloadV1 {
  readonly v: 1;
  /** Buyer wallet (EIP-55 checksummed). */
  readonly buyer: Address;
  /** Expiry, unix seconds. The key is valid while now < exp. */
  readonly exp: number;
  /** 16–64 lowercase hex characters; makes every key unique and revocable by nonce. */
  readonly nonce: string;
}

/** A key bound to one gateway and chain. */
export interface ApiKeyPayloadV2 {
  readonly v: 2;
  /** Buyer wallet (EIP-55 checksummed). */
  readonly buyer: Address;
  /** Chain the gateway serves. */
  readonly chainId: number;
  /** Origin of the gateway URL buyers call, `http(s)://host[:port]` (gatewayHttpOrigin). */
  readonly gateway: string;
  /** Issue time, unix seconds (a revocation refuses keys issued until its time). */
  readonly iat: number;
  /** Expiry, unix seconds. The key is valid while now < exp. */
  readonly exp: number;
  /** 16–64 lowercase hex characters. */
  readonly nonce: string;
}

export type ApiKeyPayload = ApiKeyPayloadV1 | ApiKeyPayloadV2;

export type ApiKeyErrorCode =
  | 'malformed'
  | 'unsupported_version'
  | 'invalid_payload'
  | 'invalid_signature'
  | 'expired'
  | 'lifetime_too_long'
  /** The key names another gateway or chain than the verifier's. */
  | 'wrong_gateway'
  /** A v1 key (no gateway named) where the verifier requires bound keys. */
  | 'unbound';

export class ApiKeyError extends Error {
  readonly code: ApiKeyErrorCode;

  constructor(code: ApiKeyErrorCode, message: string) {
    super(message);
    this.name = 'ApiKeyError';
    this.code = code;
  }
}

const NONCE_RE = /^[0-9a-f]{16,64}$/;
const nowSeconds = (): number => Math.floor(Date.now() / 1000);

/**
 * `http(s)://host[:port]` of a gateway URL, the form API keys name: ws(s) become http(s), the host is
 * lowercased and a default port dropped. Throws an ApiKeyError (invalid_payload) for anything else.
 */
export function gatewayHttpOrigin(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new ApiKeyError('invalid_payload', `not a gateway URL: ${JSON.stringify(url)}`);
  }
  const scheme = u.protocol === 'http:' || u.protocol === 'ws:' ? 'http' : u.protocol === 'https:' || u.protocol === 'wss:' ? 'https' : undefined;
  if (!scheme || !u.host) throw new ApiKeyError('invalid_payload', `a gateway URL is http(s):// or ws(s)://, got ${JSON.stringify(url)}`);
  return `${scheme}://${u.host}`;
}

const isUnixSeconds = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_DATE_SECONDS;

function assertBinding(chainId: unknown, gateway: unknown): void {
  if (typeof chainId !== 'number' || !Number.isSafeInteger(chainId) || chainId <= 0) throw new ApiKeyError('invalid_payload', 'chainId must be a positive integer');
  if (typeof gateway !== 'string' || gatewayHttpOrigin(gateway) !== gateway) {
    throw new ApiKeyError('invalid_payload', 'gateway must be an origin such as https://gw.example');
  }
}

function assertPayload(payload: ApiKeyPayload): void {
  if (payload.v !== 1 && payload.v !== 2) throw new ApiKeyError('unsupported_version', `unsupported key version ${String((payload as { v: unknown }).v)}`);
  if (typeof payload.buyer !== 'string' || !isAddress(payload.buyer, { strict: false })) {
    throw new ApiKeyError('invalid_payload', 'buyer is not an address');
  }
  if (!isUnixSeconds(payload.exp)) throw new ApiKeyError('invalid_payload', 'exp must be a positive unix time in seconds');
  if (typeof payload.nonce !== 'string' || !NONCE_RE.test(payload.nonce)) {
    throw new ApiKeyError('invalid_payload', 'nonce must be 16–64 lowercase hex characters');
  }
  if (payload.v === 2) {
    assertBinding(payload.chainId, payload.gateway);
    if (!isUnixSeconds(payload.iat) || payload.iat > payload.exp) throw new ApiKeyError('invalid_payload', 'iat must be a unix time in seconds, at most exp');
  }
}

/** The exact text the buyer signs for `payload`. */
export function apiKeyMessage(payload: ApiKeyPayload): string {
  assertPayload(payload);
  if (payload.v === 1) {
    return [
      'Exchange of AI: API key',
      '',
      'Sign to create an API key for the Exchange of AI gateway.',
      'Signing does not send a transaction and does not move funds.',
      '',
      `Buyer: ${getAddress(payload.buyer)}`,
      `Expires: ${formatIsoUtc(payload.exp)} (${payload.exp})`,
      `Nonce: ${payload.nonce}`,
      'Version: 1',
    ].join('\n');
  }
  return [
    'Exchange of AI: API key',
    '',
    'Sign to create an API key for the Exchange of AI gateway named below. The key works only there.',
    'Signing does not send a transaction and does not move funds.',
    '',
    `Gateway: ${payload.gateway}`,
    `Chain ID: ${payload.chainId}`,
    `Buyer: ${getAddress(payload.buyer)}`,
    `Issued: ${formatIsoUtc(payload.iat)} (${payload.iat})`,
    `Expires: ${formatIsoUtc(payload.exp)} (${payload.exp})`,
    `Nonce: ${payload.nonce}`,
    'Version: 2',
  ].join('\n');
}

/** 128-bit random nonce, lowercase hex (Web Crypto). */
export function newApiKeyNonce(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToHex(bytes).slice(2);
}

/** Anything that can personal_sign for an address: a viem account, or a wrapper around a wallet. */
export interface ApiKeySigner {
  readonly address: Address;
  signMessage(args: { message: string }): Promise<Hex>;
}

export interface CreateApiKeyOptions {
  readonly signer: ApiKeySigner;
  /** Lifetime in seconds (default 30 days, at most 90 days). */
  readonly ttlSeconds?: number;
  /** Current time, unix seconds (default: the system clock). */
  readonly now?: number;
  /** Explicit nonce (default: random). */
  readonly nonce?: string;
  /** Chain the gateway serves; with `gateway`, makes a key bound to them (v2). */
  readonly chainId?: number;
  /** URL of the gateway the key is for (any form: its origin is kept); with `chainId`, makes a v2 key. */
  readonly gateway?: string;
}

export interface ApiKey {
  readonly key: string;
  readonly payload: ApiKeyPayload;
  readonly message: string;
  readonly signature: Hex;
}

/** Serializes a payload and its signature into the key string. */
export function encodeApiKey(payload: ApiKeyPayload, signature: Hex): string {
  assertPayload(payload);
  const json = JSON.stringify(
    payload.v === 1
      ? { v: 1, buyer: getAddress(payload.buyer), exp: payload.exp, nonce: payload.nonce }
      : { v: 2, buyer: getAddress(payload.buyer), chainId: payload.chainId, gateway: payload.gateway, iat: payload.iat, exp: payload.exp, nonce: payload.nonce },
  );
  const sig = hexToBytes(signature);
  if (sig.length !== 65) throw new ApiKeyError('invalid_signature', 'signature must be 65 bytes');
  return `${API_KEY_PREFIX}${base64UrlEncode(new TextEncoder().encode(json))}.${base64UrlEncode(sig)}`;
}

/** Builds the payload, asks the signer to sign the canonical message and encodes the key. */
export async function createApiKey(options: CreateApiKeyOptions): Promise<ApiKey> {
  const ttl = options.ttlSeconds ?? DEFAULT_API_KEY_TTL_SECONDS;
  if (!Number.isSafeInteger(ttl) || ttl <= 0) throw new ApiKeyError('invalid_payload', 'ttlSeconds must be a positive integer');
  if (ttl > MAX_API_KEY_TTL_SECONDS) {
    throw new ApiKeyError('lifetime_too_long', `ttlSeconds must be at most ${MAX_API_KEY_TTL_SECONDS}`);
  }
  const now = options.now ?? nowSeconds();
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError(`now must be a unix time in whole seconds, got ${String(now)}`);
  if ((options.chainId === undefined) !== (options.gateway === undefined)) {
    throw new ApiKeyError('invalid_payload', 'a bound key names both the gateway and the chain');
  }
  const base = { buyer: getAddress(options.signer.address), exp: now + ttl, nonce: options.nonce ?? newApiKeyNonce() };
  const payload: ApiKeyPayload =
    options.chainId !== undefined && options.gateway !== undefined
      ? { v: 2, ...base, chainId: options.chainId, gateway: gatewayHttpOrigin(options.gateway), iat: now }
      : { v: 1, ...base };
  const message = apiKeyMessage(payload);
  const signature = await options.signer.signMessage({ message });
  return { key: encodeApiKey(payload, signature), payload, message, signature };
}

export interface ParsedApiKey {
  readonly payload: ApiKeyPayload;
  readonly signature: Hex;
  readonly message: string;
}

/** Decodes and validates the structure of a key (not its signature or expiry). Throws ApiKeyError. */
export function parseApiKey(key: string): ParsedApiKey {
  if (typeof key !== 'string' || key.length > MAX_API_KEY_LENGTH || !key.startsWith(API_KEY_PREFIX)) {
    throw new ApiKeyError('malformed', 'not an Exchange of AI API key');
  }
  const parts = key.slice(API_KEY_PREFIX.length).split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw new ApiKeyError('malformed', 'expected <payload>.<signature>');
  let raw: unknown;
  let sigBytes: Uint8Array;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(base64UrlDecode(parts[0])));
    sigBytes = base64UrlDecode(parts[1]);
  } catch {
    throw new ApiKeyError('malformed', 'key is not valid base64url JSON');
  }
  if (sigBytes.length !== 65) throw new ApiKeyError('malformed', 'signature must be 65 bytes');
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new ApiKeyError('invalid_payload', 'payload must be an object');
  const p = raw as Record<string, unknown>;
  if (p['v'] !== 1 && p['v'] !== 2) throw new ApiKeyError('unsupported_version', `unsupported key version ${String(p['v'])}`);
  const fields = Object.keys(raw).sort().join(',');
  const expected = p['v'] === 1 ? 'buyer,exp,nonce,v' : 'buyer,chainId,exp,gateway,iat,nonce,v';
  if (fields !== expected) throw new ApiKeyError('invalid_payload', `unexpected payload fields: ${fields}`);
  const candidate = (
    p['v'] === 1
      ? { v: 1, buyer: p['buyer'], exp: p['exp'], nonce: p['nonce'] }
      : { v: 2, buyer: p['buyer'], chainId: p['chainId'], gateway: p['gateway'], iat: p['iat'], exp: p['exp'], nonce: p['nonce'] }
  ) as ApiKeyPayload;
  assertPayload(candidate);
  const payload: ApiKeyPayload = { ...candidate, buyer: getAddress(candidate.buyer) };
  return { payload, signature: bytesToHex(sigBytes), message: apiKeyMessage(payload) };
}

/** What a gateway checks a key's binding against. */
export interface ApiKeyExpectation {
  /** The chain the gateway serves. */
  readonly chainId: number;
  /** Whether the gateway answers at this origin (`http(s)://host[:port]`). */
  readonly acceptsGateway: (origin: string) => boolean;
  /** Accept v1 keys, which name no gateway (local devnets only). */
  readonly allowUnbound: boolean;
}

export interface VerifyApiKeyOptions {
  /** Current time, unix seconds (default: the system clock). */
  readonly now?: number;
  /** Refuse keys whose remaining lifetime exceeds this (default MAX_API_KEY_TTL_SECONDS). */
  readonly maxTtlSeconds?: number;
  /** The verifier's gateway and chain: a key must name them (or be v1 where that is allowed). */
  readonly expect?: ApiKeyExpectation;
}

export type ApiKeyVerification =
  | { readonly ok: true; readonly buyer: Address; readonly exp: number; readonly nonce: string; readonly payload: ApiKeyPayload }
  | { readonly ok: false; readonly code: ApiKeyErrorCode; readonly message: string };

/**
 * Full check: structure, signature (the recovered signer must be the payload buyer), then expiry and
 * lifetime bound. A bad key never throws: the failed check carries a reason code the gateway can map
 * to 401. Invalid options (a `now` or `maxTtlSeconds` that is not a non-negative integer) reject with
 * a TypeError instead of accepting keys against a broken clock.
 */
export async function verifyApiKey(key: string, options: VerifyApiKeyOptions = {}): Promise<ApiKeyVerification> {
  const now = options.now ?? nowSeconds();
  const maxTtl = options.maxTtlSeconds ?? MAX_API_KEY_TTL_SECONDS;
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError(`now must be a unix time in whole seconds, got ${String(now)}`);
  if (!Number.isSafeInteger(maxTtl) || maxTtl < 0) {
    throw new TypeError(`maxTtlSeconds must be a non-negative integer, got ${String(maxTtl)}`);
  }
  let parsed: ParsedApiKey;
  try {
    parsed = parseApiKey(key);
  } catch (error) {
    if (error instanceof ApiKeyError) return { ok: false, code: error.code, message: error.message };
    return { ok: false, code: 'malformed', message: 'malformed key' };
  }
  const { payload, signature, message } = parsed;
  let signer: Address;
  try {
    signer = await recoverMessageAddress({ message, signature });
  } catch {
    return { ok: false, code: 'invalid_signature', message: 'signature does not recover' };
  }
  if (signer.toLowerCase() !== payload.buyer.toLowerCase()) {
    return { ok: false, code: 'invalid_signature', message: 'signature is not from the buyer' };
  }
  if (now >= payload.exp) return { ok: false, code: 'expired', message: `key expired at ${formatIsoUtc(payload.exp)}` };
  if (payload.exp - now > maxTtl || (payload.v === 2 && payload.exp - payload.iat > maxTtl)) {
    return { ok: false, code: 'lifetime_too_long', message: `key lifetime exceeds ${maxTtl} s` };
  }
  if (payload.v === 2 && payload.iat > now + API_KEY_CLOCK_SKEW_SECONDS) {
    return { ok: false, code: 'invalid_payload', message: `key issued in the future (${formatIsoUtc(payload.iat)})` };
  }
  const expect = options.expect;
  if (expect) {
    if (payload.v === 1) {
      if (!expect.allowUnbound) return { ok: false, code: 'unbound', message: 'this key names no gateway: sign a new key for this gateway' };
    } else if (payload.chainId !== expect.chainId || !expect.acceptsGateway(payload.gateway)) {
      return { ok: false, code: 'wrong_gateway', message: `this key is for ${payload.gateway} on chain ${payload.chainId}, not this gateway` };
    }
  }
  return { ok: true, buyer: payload.buyer, exp: payload.exp, nonce: payload.nonce, payload };
}

// ── self-service revocation ─────────────────────────────────────────────────────────────────

/** A buyer's instruction to a gateway: refuse every key of `buyer` issued at or before `before`. */
export interface KeyRevocation {
  readonly buyer: Address;
  readonly chainId: number;
  /** Origin of the gateway (`http(s)://host[:port]`). */
  readonly gateway: string;
  /** Unix seconds: keys issued at or before it are refused (v1 keys, which carry no issue time, always). */
  readonly before: number;
}

/** The exact text a buyer signs to revoke its keys. */
export function keyRevocationMessage(r: KeyRevocation): string {
  if (typeof r.buyer !== 'string' || !isAddress(r.buyer, { strict: false })) throw new ApiKeyError('invalid_payload', 'buyer is not an address');
  assertBinding(r.chainId, r.gateway);
  if (!isUnixSeconds(r.before)) throw new ApiKeyError('invalid_payload', 'before must be a unix time in seconds');
  return [
    'Exchange of AI: revoke API keys',
    '',
    'Sign to revoke every API key this wallet made for the gateway named below until the time shown.',
    'Signing does not send a transaction and does not move funds.',
    '',
    `Gateway: ${r.gateway}`,
    `Chain ID: ${r.chainId}`,
    `Buyer: ${getAddress(r.buyer)}`,
    `Revoke keys issued at or before: ${formatIsoUtc(r.before)} (${r.before})`,
  ].join('\n');
}

/** Signs a revocation of the signer's keys at a gateway (default: every key issued until now). */
export async function createKeyRevocation(options: {
  readonly signer: ApiKeySigner;
  readonly chainId: number;
  /** URL of the gateway (any form: its origin is kept). */
  readonly gateway: string;
  /** Unix seconds (default: now). */
  readonly before?: number;
  readonly now?: number;
}): Promise<KeyRevocation & { readonly signature: Hex; readonly message: string }> {
  const revocation: KeyRevocation = {
    buyer: getAddress(options.signer.address),
    chainId: options.chainId,
    gateway: gatewayHttpOrigin(options.gateway),
    before: options.before ?? options.now ?? nowSeconds(),
  };
  const message = keyRevocationMessage(revocation);
  return { ...revocation, signature: await options.signer.signMessage({ message }), message };
}

/** Parses a revocation as a gateway receives it (`{buyer, chainId, gateway, before, signature}`). Throws ApiKeyError. */
export function parseKeyRevocation(body: unknown): { readonly revocation: KeyRevocation; readonly signature: Hex } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new ApiKeyError('invalid_payload', 'a revocation is a JSON object');
  const b = body as Record<string, unknown>;
  const signature = b['signature'];
  if (typeof signature !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(signature)) throw new ApiKeyError('invalid_signature', 'signature must be 65 bytes of hex');
  const buyer = b['buyer'];
  if (typeof buyer !== 'string' || !isAddress(buyer, { strict: false })) throw new ApiKeyError('invalid_payload', 'buyer is not an address');
  const revocation = { buyer: getAddress(buyer), chainId: b['chainId'], gateway: b['gateway'], before: b['before'] } as KeyRevocation;
  keyRevocationMessage(revocation); // validates the fields
  return { revocation, signature: signature as Hex };
}

/** True iff `signature` is the revocation's buyer's personal_sign of its message. Never throws. */
export async function verifyKeyRevocation(revocation: KeyRevocation, signature: Hex): Promise<boolean> {
  try {
    const signer = await recoverMessageAddress({ message: keyRevocationMessage(revocation), signature });
    return signer.toLowerCase() === revocation.buyer.toLowerCase();
  } catch {
    return false;
  }
}

/** Extracts the key from an `Authorization: Bearer <key>` header value; null when absent or not Bearer. */
export function apiKeyFromAuthorization(header: string | null | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header.trim());
  return m ? m[1]! : null;
}
