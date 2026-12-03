/**
 * Gateway API keys signed by the buyer's wallet (SPEC §5.1).
 *
 *   key = "tne_" + base64url(JSON {v:1,buyer,exp,nonce}) + "." + base64url(signature)
 *
 * The signature is an EIP-191 personal_sign of `apiKeyMessage(payload)`, a canonical, human-readable
 * message derived only from the payload, so any holder of the key can re-derive and check it. No
 * server-side secret is involved: the gateway verifies the signature, the expiry and then the buyer's
 * on-chain holdings. Browser-safe (Web Crypto for nonces, no Node APIs).
 */
import { bytesToHex, getAddress, hexToBytes, isAddress, recoverMessageAddress, type Address, type Hex } from 'viem';
import { formatIsoUtc } from './format.js';
import { MAX_DATE_SECONDS, base64UrlDecode, base64UrlEncode } from './util.js';

export const API_KEY_PREFIX = 'tne_';
export const API_KEY_VERSION = 1;
export const DEFAULT_API_KEY_TTL_SECONDS = 30 * 86_400;
export const MAX_API_KEY_TTL_SECONDS = 365 * 86_400;
/** Upper bound on an encoded key; longer strings are rejected before decoding. */
export const MAX_API_KEY_LENGTH = 1_024;

export interface ApiKeyPayload {
  readonly v: 1;
  /** Buyer wallet (EIP-55 checksummed). */
  readonly buyer: Address;
  /** Expiry, unix seconds. The key is valid while now < exp. */
  readonly exp: number;
  /** 16–64 lowercase hex characters; makes every key unique and revocable by nonce. */
  readonly nonce: string;
}

export type ApiKeyErrorCode =
  | 'malformed'
  | 'unsupported_version'
  | 'invalid_payload'
  | 'invalid_signature'
  | 'expired'
  | 'lifetime_too_long';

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

function assertPayload(payload: ApiKeyPayload): void {
  if (payload.v !== API_KEY_VERSION) throw new ApiKeyError('unsupported_version', `unsupported key version ${String(payload.v)}`);
  if (typeof payload.buyer !== 'string' || !isAddress(payload.buyer, { strict: false })) {
    throw new ApiKeyError('invalid_payload', 'buyer is not an address');
  }
  if (!Number.isSafeInteger(payload.exp) || payload.exp <= 0 || payload.exp > MAX_DATE_SECONDS) {
    throw new ApiKeyError('invalid_payload', 'exp must be a positive unix time in seconds');
  }
  if (typeof payload.nonce !== 'string' || !NONCE_RE.test(payload.nonce)) {
    throw new ApiKeyError('invalid_payload', 'nonce must be 16–64 lowercase hex characters');
  }
}

/** The exact text the buyer signs for `payload`. */
export function apiKeyMessage(payload: ApiKeyPayload): string {
  assertPayload(payload);
  return [
    'Exchange of AI: API key',
    '',
    'Sign to create an API key for the Exchange of AI gateway.',
    'Signing does not send a transaction and does not move funds.',
    '',
    `Buyer: ${getAddress(payload.buyer)}`,
    `Expires: ${formatIsoUtc(payload.exp)} (${payload.exp})`,
    `Nonce: ${payload.nonce}`,
    `Version: ${payload.v}`,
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
  /** Lifetime in seconds (default 30 days, at most 365 days). */
  readonly ttlSeconds?: number;
  /** Current time, unix seconds (default: the system clock). */
  readonly now?: number;
  /** Explicit nonce (default: random). */
  readonly nonce?: string;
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
  const json = JSON.stringify({ v: payload.v, buyer: getAddress(payload.buyer), exp: payload.exp, nonce: payload.nonce });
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
  const payload: ApiKeyPayload = {
    v: API_KEY_VERSION,
    buyer: getAddress(options.signer.address),
    exp: now + ttl,
    nonce: options.nonce ?? newApiKeyNonce(),
  };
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
  const fields = Object.keys(raw).sort().join(',');
  if (fields !== 'buyer,exp,nonce,v') throw new ApiKeyError('invalid_payload', `unexpected payload fields: ${fields}`);
  const p = raw as Record<string, unknown>;
  if (p['v'] !== API_KEY_VERSION) throw new ApiKeyError('unsupported_version', `unsupported key version ${String(p['v'])}`);
  const candidate = { v: API_KEY_VERSION, buyer: p['buyer'], exp: p['exp'], nonce: p['nonce'] } as ApiKeyPayload;
  assertPayload(candidate);
  const payload: ApiKeyPayload = { ...candidate, buyer: getAddress(candidate.buyer) };
  return { payload, signature: bytesToHex(sigBytes), message: apiKeyMessage(payload) };
}

export interface VerifyApiKeyOptions {
  /** Current time, unix seconds (default: the system clock). */
  readonly now?: number;
  /** Refuse keys whose remaining lifetime exceeds this (default MAX_API_KEY_TTL_SECONDS). */
  readonly maxTtlSeconds?: number;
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
  if (payload.exp - now > maxTtl) {
    return { ok: false, code: 'lifetime_too_long', message: `key lifetime exceeds ${maxTtl} s` };
  }
  return { ok: true, buyer: payload.buyer, exp: payload.exp, nonce: payload.nonce, payload };
}

/** Extracts the key from an `Authorization: Bearer <key>` header value; null when absent or not Bearer. */
export function apiKeyFromAuthorization(header: string | null | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header.trim());
  return m ? m[1]! : null;
}
