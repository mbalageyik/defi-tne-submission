/**
 * Captions that wrap cleanly (docs/DESIGN.md §6.5): a " · " separator stays on the line of the word
 * before it, a count stays with its noun ("53 prints", "block 997"), a date and time stay whole ("5 Dec
 * 2026 13:04 UTC") and a unit is never split ("$/M dTok"). Plain words still break, so a caption never
 * runs past a narrow column.
 */
import { NBSP } from '../atlas/tokens.js';

export function captionText(text: string): string {
  return text
    .replace(/ · /g, `${NBSP}· `)
    .replace(/\$\/M dTok/g, `$/M${NBSP}dTok`)
    .replace(/\bn = /g, `n${NBSP}=${NBSP}`)
    .replace(/(\d) (?=[A-Za-z$\d])/g, `$1${NBSP}`)
    .replace(/([A-Za-z]) (?=\d)/g, `$1${NBSP}`);
}
