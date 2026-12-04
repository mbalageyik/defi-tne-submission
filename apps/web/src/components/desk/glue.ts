/**
 * No-break glue for the team's own strings (docs/DESIGN.md §6.5): a sentence whose last word never sits
 * alone on a line, and short phrases that never break inside (a number and its unit, a date). Uses
 * U+00A0 from the tokens, so the source stays ASCII and the text reads and copies the same.
 */
import { NBSP } from '../atlas/tokens.js';

/** The last two words glued: "its history stays on{NBSP}chain." A line can only end before them. */
export function keepLast(text: string): string {
  const trimmed = text.trimEnd();
  const i = trimmed.lastIndexOf(' ');
  return i < 0 ? text : `${trimmed.slice(0, i)}${NBSP}${trimmed.slice(i + 1)}`;
}

/** A phrase that never breaks: "90 days", "6 months", "4 Feb 2027 03:02 UTC". */
export const unbroken = (text: string): string => text.replace(/ /g, NBSP);

/**
 * A span of chain time in words, the one form the desk's and the fund's pages use (DESIGN §6.8): "1 day",
 * "90 days", "6 hours"; the number and its unit never apart.
 */
export function spanText(seconds: bigint): string {
  const [n, unit] =
    seconds > 0n && seconds % 86_400n === 0n
      ? [seconds / 86_400n, 'day']
      : seconds > 0n && seconds % 3_600n === 0n
        ? [seconds / 3_600n, 'hour']
        : seconds > 0n && seconds % 60n === 0n
          ? [seconds / 60n, 'minute']
          : [seconds, 'second'];
  return unbroken(`${n} ${unit}${n === 1n ? '' : 's'}`);
}
