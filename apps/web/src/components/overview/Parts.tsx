/**
 * A line of parts joined by " · " (a provenance line: "chain 31337 · block 1,112 · 6 Dec 2026 13:04 UTC
 * · n = 51 series") that breaks only between its parts (docs/DESIGN.md §6.5): each short part stays
 * whole, the dot is glued to the part before it, and a last part of one word travels with the part
 * before it, so no line starts with a dot or holds a word alone. The words are unchanged; the space
 * before each dot is a no-break space.
 */
import { Fragment } from 'react';
import { NBSP } from '../atlas/tokens.js';

const SEP = ' · ';

/** A text link at least 44 px tall where it is tapped (docs/DESIGN.md §6.9), unchanged under a mouse. */
export const TAP_LINK = 'max-md:inline-flex max-md:min-h-11 max-md:items-center pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center';

/** Parts at most this long never break inside (a date with its time, "n = 220 trades in 24 h"). */
const WHOLE = 32;

/** The last two words glued by a no-break space: the last line never holds one word alone (docs/DESIGN.md §6.5). */
export const glueLast = (text: string): string => text.replace(/ (?=\S+$)/, NBSP);

/** Every space a no-break space: a figure with its unit ("23 h 43 min"), never split across lines. */
export const glueAll = (text: string): string => text.replace(/ /g, NBSP);

export function partsOf(text: string): string[] {
  return text.split(SEP).filter((p) => p !== '');
}

export function Parts({ text }: { readonly text: string }) {
  const parts = partsOf(text);
  return (
    <>
      {parts.map((part, i) => {
        const last = i === parts.length - 1;
        // the separator after this part: glued to it, and to the next part when that one is a single last word
        const gluedNext = i === parts.length - 2 && !/\s/.test(parts[i + 1]!);
        return (
          <Fragment key={i}>
            {part.length <= WHOLE ? <span className="whitespace-nowrap">{part}</span> : part}
            {last ? null : `${NBSP}·${gluedNext ? NBSP : ' '}`}
          </Fragment>
        );
      })}
    </>
  );
}
