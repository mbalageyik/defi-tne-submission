/**
 * Small text parts for the desk and fund tables (docs/DESIGN.md §6.5, §6.8): a column head that names
 * its token in the token's own casing ("FACE · tUSDC": the label face sets caps, the token stays
 * tUSDC), and a name that breaks only between its words, never at the hyphen inside one ("Co-op").
 */
import { Fragment } from 'react';
import { NBSP } from '../atlas/tokens.js';

/** A column head with its unit: the label, a separator glued to it, and the token in its own casing. */
export function TokenHead({ label, symbol }: { readonly label: string; readonly symbol: string }) {
  return (
    <>
      {label}
      {NBSP}· <span className="normal-case">{symbol}</span>
    </>
  );
}

/**
 * A name whose lines end only between words: each word is kept whole, its hyphens included, and a
 * trailing parenthetical stays with the word before it ("desk (simulated)" never leaves "(simulated)"
 * alone on a line). With `keepLast`, a name of three words or more also keeps its last two together
 * ("Quarry / Lane Logistics"), for a place with room for them.
 */
export function Words({ text, keepLast = false }: { readonly text: string; readonly keepLast?: boolean }) {
  const parts = text.replace(/ \(/g, `${NBSP}(`).split(' ');
  const words = keepLast && parts.length >= 3 ? [...parts.slice(0, -2), `${parts[parts.length - 2]}${NBSP}${parts[parts.length - 1]}`] : parts;
  if (words.length === 1) return <span className="whitespace-nowrap">{text}</span>;
  return (
    <>
      {words.map((word, i) => (
        <Fragment key={i}>
          {i > 0 ? ' ' : null}
          <span className="whitespace-nowrap">{word}</span>
        </Fragment>
      ))}
    </>
  );
}
