/**
 * Captions that wrap cleanly (docs/DESIGN.md §6.5): a " · " separator stays on the line of the word
 * before it, a short part between separators never breaks inside ("block 1,134", "6 Dec 2026 14:33 UTC",
 * "prices $/M dTok"), a count stays with its noun ("53 prints"), a date and time stay whole, a unit is
 * never split from its label, and the last two words of a longer part stay together, so no line ends
 * with one word alone. Longer parts still break between their words, so a caption never runs past a
 * narrow column.
 */
import { NBSP } from '../atlas/tokens.js';

/** A part between separators this long or shorter never breaks inside. */
const SHORT_PART = 24;

/** Glues the last two words of `text` (no single word alone on the last line). */
export function keepLastWords(text: string): string {
  return text.replace(/ ([^ ]+)$/, `${NBSP}$1`);
}

export function captionText(text: string): string {
  return text
    .split(' · ')
    .map((part) => (part.length <= SHORT_PART ? part.replace(/ /g, NBSP) : keepLastWords(part)))
    .join(`${NBSP}· `)
    .replace(/\$\/M dTok/g, `$/M${NBSP}dTok`)
    .replace(/([A-Za-z]) (?=\$\/M)/g, `$1${NBSP}`)
    .replace(/\bn = /g, `n${NBSP}=${NBSP}`)
    .replace(/(\d) (?=[A-Za-z$\d])/g, `$1${NBSP}`)
    .replace(/([A-Za-z]) (?=\d)/g, `$1${NBSP}`);
}

/**
 * A name for a narrow cell: a parenthetical stays whole ("(RTX 4090)"), and a name of three words or
 * more keeps its last two together ("Meridian Bank AI team" breaks as "Meridian Bank / AI team", never
 * "… / team"). A two-word name may still stack in a narrow cell, one word a line: gluing it would widen
 * a dense table's column past its sheet at 768 and 1024 px.
 */
export function nameText(name: string): string;
export function nameText(name: string | undefined): string | undefined;
export function nameText(name: string | undefined): string | undefined {
  if (name === undefined) return undefined;
  const glued = name.replace(/\([^)]*\)/g, (p) => p.replace(/ /g, NBSP));
  return !name.includes('(') && name.split(' ').length >= 3 ? keepLastWords(glued) : glued;
}
