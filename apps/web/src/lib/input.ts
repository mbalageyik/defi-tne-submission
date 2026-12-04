/**
 * Exact parsing of what people type into amount fields: decimals with @tne/sdk's parseDecimal (no
 * floating point, no rounding), whole numbers for lots. Errors say what to change.
 */
import { parseDecimal } from '@tne/sdk';

export interface ParsedInput {
  /** The parsed integer (base units for decimals), undefined when empty or invalid. */
  readonly value: bigint | undefined;
  /** What to change, when the text is not valid; undefined for valid or empty text. */
  readonly error: string | undefined;
}

/** A decimal amount with at most `decimals` places, >= 0: "2.455" with 6 decimals -> 2_455_000n. */
export function parseDecimalInput(text: string, decimals: number): ParsedInput {
  const t = text.trim();
  if (t === '') return { value: undefined, error: undefined };
  try {
    const value = parseDecimal(t.replace(/^\$/, ''), decimals);
    if (value < 0n) return { value: undefined, error: 'Enter an amount of zero or more' };
    return { value, error: undefined };
  } catch (error) {
    if (error instanceof RangeError) return { value: undefined, error: `Use at most ${decimals} decimal places` };
    return { value: undefined, error: 'Enter a number like 2.455' };
  }
}

/** A whole number >= 1 (lots): "12" -> 12n. */
export function parseIntegerInput(text: string): ParsedInput {
  const t = text.trim().replace(/,/g, '');
  if (t === '') return { value: undefined, error: undefined };
  if (!/^\d+$/.test(t)) return { value: undefined, error: 'Enter a whole number' };
  const value = BigInt(t);
  if (value === 0n) return { value: undefined, error: 'Enter at least 1' };
  if (value > 18_446_744_073_709_551_615n) return { value: undefined, error: 'That number is too large' };
  return { value, error: undefined };
}
