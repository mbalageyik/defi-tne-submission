/**
 * Small integer and encoding helpers shared by the SDK modules. Browser-safe (no Node APIs).
 */

/** Integer input accepted by the math helpers: a bigint, or a number that is a safe integer. */
export type IntLike = bigint | number;

/** Converts to bigint and enforces the unsigned-integer domain of the Solidity value it mirrors. */
export function toUint(value: IntLike, name: string): bigint {
  let v: bigint;
  if (typeof value === 'bigint') v = value;
  else if (typeof value === 'number' && Number.isSafeInteger(value)) v = BigInt(value);
  else throw new TypeError(`${name} must be an integer (bigint or safe integer), got ${String(value)}`);
  if (v < 0n) throw new RangeError(`${name} must be non-negative, got ${v}`);
  return v;
}

/** Converts a non-negative integer to a JS number, refusing values that are not exactly representable. */
export function toSafeNumber(value: IntLike, name: string): number {
  const v = toUint(value, name);
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError(`${name} is too large: ${v}`);
  return Number(v);
}

/** Largest unix timestamp (seconds) a JS Date can represent. */
export const MAX_DATE_SECONDS = 8_640_000_000_000;

/** A unix timestamp in seconds as a number, validated to be representable as a Date. */
export function toTimestamp(value: IntLike, name = 'timestamp'): number {
  const ts = toSafeNumber(value, name);
  if (ts > MAX_DATE_SECONDS) throw new RangeError(`${name} is outside the representable date range: ${ts}`);
  return ts;
}

export function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0');
}

const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64URL_INDEX: Record<string, number> = Object.fromEntries([...B64URL].map((c, i) => [c, i]));

/** RFC 4648 §5 base64url without padding. */
export function base64UrlEncode(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += B64URL[(n >> 18) & 63]! + B64URL[(n >> 12) & 63]! + B64URL[(n >> 6) & 63]! + B64URL[n & 63]!;
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i]! << 16;
    out += B64URL[(n >> 18) & 63]! + B64URL[(n >> 12) & 63]!;
  } else if (rest === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out += B64URL[(n >> 18) & 63]! + B64URL[(n >> 12) & 63]! + B64URL[(n >> 6) & 63]!;
  }
  return out;
}

/** Strict base64url decoder (no padding, canonical trailing bits); throws on malformed input. */
export function base64UrlDecode(text: string): Uint8Array {
  if (text.length % 4 === 1) throw new SyntaxError('invalid base64url length');
  const values: number[] = [];
  for (const c of text) {
    const v = B64URL_INDEX[c];
    if (v === undefined) throw new SyntaxError(`invalid base64url character ${JSON.stringify(c)}`);
    values.push(v);
  }
  const out = new Uint8Array(Math.floor((values.length * 3) / 4));
  let o = 0;
  let i = 0;
  for (; i + 3 < values.length; i += 4) {
    const n = (values[i]! << 18) | (values[i + 1]! << 12) | (values[i + 2]! << 6) | values[i + 3]!;
    out[o++] = (n >> 16) & 255;
    out[o++] = (n >> 8) & 255;
    out[o++] = n & 255;
  }
  const rest = values.length - i;
  if (rest === 2) {
    const n = (values[i]! << 18) | (values[i + 1]! << 12);
    if (n & 0xffff) throw new SyntaxError('non-canonical base64url');
    out[o++] = (n >> 16) & 255;
  } else if (rest === 3) {
    const n = (values[i]! << 18) | (values[i + 1]! << 12) | (values[i + 2]! << 6);
    if (n & 0xff) throw new SyntaxError('non-canonical base64url');
    out[o++] = (n >> 16) & 255;
    out[o++] = (n >> 8) & 255;
  }
  return out;
}
