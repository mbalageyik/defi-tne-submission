/** Small helpers for bytes32 values the contracts use as short codes (reason codes, levy source tags). */
import { hexToBytes, type Hex } from 'viem';

/**
 * The text of a bytes32 that holds a short left-aligned ASCII code ("DOCS_INCOMPLETE",
 * "PRIMARY_BUYER_FEE"), or null when it is zero or a hash (any byte outside printable ASCII before the
 * zero padding).
 */
export function bytes32Text(value: Hex): string | null {
  let bytes: Uint8Array;
  try {
    bytes = hexToBytes(value);
  } catch {
    return null;
  }
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0) end--;
  if (end === 0) return null;
  for (let i = 0; i < end; i++) {
    const b = bytes[i]!;
    if (b < 0x20 || b > 0x7e) return null;
  }
  return String.fromCharCode(...bytes.slice(0, end));
}
