/**
 * A provenance line (docs/DESIGN.md §3.4, §6.5): the words of `provenanceText` ("chain 31337 · block
 * 1,002 · 5 Dec 2026 13:04 UTC · n = 7 transitions"), with each part kept whole and each " · " glued to
 * the part before it by a no-break space, so a narrow column breaks the line only between parts: never
 * inside "n = 7", never with a separator alone at the start of a line.
 */
import { countText, timeText, type ProvenanceInput } from '../../lib/format.js';
import { NBSP } from '../atlas/tokens.js';

/** The parts of a provenance line, in the order provenanceText writes them. */
export function provenanceParts(p: ProvenanceInput): string[] {
  const parts = [`chain ${p.chainId}`];
  if (p.block !== undefined) parts.push(`block ${countText(p.block)}`);
  if (p.at !== undefined) parts.push(timeText(p.at));
  if (p.n) parts.push(`n = ${countText(p.n[0])}${p.n[1] ? ` ${p.n[1]}` : ''}`);
  if (p.extra) parts.push(...p.extra);
  return parts;
}

export function ProvenanceLine({ className, ...p }: ProvenanceInput & { readonly className?: string | undefined }) {
  const parts = provenanceParts(p);
  return (
    <span className={className}>
      {parts.map((part, i) => (
        <span key={i}>
          <span className="whitespace-nowrap">
            {part}
            {i < parts.length - 1 ? `${NBSP}·` : ''}
          </span>
          {i < parts.length - 1 ? ' ' : ''}
        </span>
      ))}
    </span>
  );
}
