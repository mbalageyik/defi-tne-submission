/**
 * Provider metadata (IProviderRegistry `metadataURI`: "JSON: display name, models, hardware, node
 * endpoint, contact"). Written as a `data:application/json,` URI so it needs no hosting; readers also
 * accept base64 data URIs and bare JSON. Fields are optional except `name`. Browser-safe.
 */
import { keccak256, stringToBytes, type Address, type Hex } from 'viem';

export interface ProviderMetadata {
  /** Display name, e.g. "Lisbon Homelab (RTX 4090)". */
  readonly name: string;
  /** Model ids the provider serves. */
  readonly models?: readonly string[];
  readonly hardware?: string;
  /** Public node endpoint, if any (most nodes connect out to the gateway and have none). */
  readonly endpoint?: string;
  readonly contact?: string;
  /** Serving software, e.g. "ollama", "vllm", "llama.cpp", "mock". */
  readonly backend?: string;
}

const MAX_URI_LENGTH = 8_192;
const DATA_PREFIX = 'data:application/json,';
const DATA_BASE64_PREFIX = 'data:application/json;base64,';

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

function validate(raw: unknown): ProviderMetadata | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o['name'] !== 'string' || o['name'].trim() === '') return null;
  const out: { -readonly [K in keyof ProviderMetadata]: ProviderMetadata[K] } = { name: o['name'].trim() };
  if (isStringArray(o['models'])) out.models = o['models'];
  for (const k of ['hardware', 'endpoint', 'contact', 'backend'] as const) {
    const v = o[k];
    if (typeof v === 'string' && v !== '') out[k] = v;
  }
  return out;
}

/** `data:application/json,<percent-encoded JSON>`; throws RangeError when longer than 8,192 characters. */
export function encodeProviderMetadata(metadata: ProviderMetadata): string {
  const clean = validate(metadata);
  if (!clean) throw new TypeError('provider metadata needs a non-empty name');
  const uri = DATA_PREFIX + encodeURIComponent(JSON.stringify(clean));
  if (uri.length > MAX_URI_LENGTH) throw new RangeError(`provider metadata URI is ${uri.length} characters (max ${MAX_URI_LENGTH})`);
  return uri;
}

/** The metadata in a registry `metadataURI`, or null when it is not one of the accepted JSON forms. */
export function decodeProviderMetadata(uri: string): ProviderMetadata | null {
  if (typeof uri !== 'string' || uri.length === 0 || uri.length > MAX_URI_LENGTH * 2) return null;
  let json: string;
  try {
    if (uri.startsWith(DATA_PREFIX)) json = decodeURIComponent(uri.slice(DATA_PREFIX.length));
    else if (uri.startsWith(DATA_BASE64_PREFIX)) {
      const bin = atob(uri.slice(DATA_BASE64_PREFIX.length));
      json = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    } else if (uri.trimStart().startsWith('{')) json = uri;
    else return null;
    return validate(JSON.parse(json));
  } catch {
    return null;
  }
}

/**
 * Entity id for ProviderRegistry.register: wallets that pass the same `label` share an entity (the
 * index treats their trades with each other as related); without a label each wallet is its own entity.
 */
export function providerEntityId(account: Address, label?: string): Hex {
  const l = label?.trim().toLowerCase();
  return keccak256(stringToBytes(l ? `tne.entity:${l}` : `tne.entity:${account.toLowerCase()}`));
}

/** bytes32 model digest: a sha256 hex digest (Ollama, optionally "sha256:"-prefixed) as is, else keccak256 of the model id. */
export function modelDigest(modelId: string, sha256Hex?: string | null): Hex {
  const d = sha256Hex?.trim().toLowerCase().replace(/^sha256:/, '');
  if (d && /^[0-9a-f]{64}$/.test(d)) return `0x${d}`;
  if (d && /^0x[0-9a-f]{64}$/.test(d)) return d as Hex;
  return keccak256(stringToBytes(`tne.model:${modelId}`));
}
