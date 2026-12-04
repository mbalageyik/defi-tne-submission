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

/** A phrase that never breaks: "90 d", "6 months", "4 Feb 2027 03:02 UTC". */
export const unbroken = (text: string): string => text.replace(/ /g, NBSP);
