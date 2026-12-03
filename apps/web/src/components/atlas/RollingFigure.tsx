/**
 * A figure whose changed characters roll in when the value changes after mount (docs/DESIGN.md §2.8):
 * a new block moved the index, and the digits that differ rise into place in 320 ms. Nothing rolls on
 * the first render, nothing rolls under reduced motion, and nothing is announced (the figure is not a
 * live region). No clipping box, so no descender is ever cut.
 */
import { useEffect, useRef, useState } from 'react';
import { cx } from './classes.js';
import { useReducedMotion } from './useReducedMotion.js';

/** Which characters of `next` differ from `prev`, comparing from the right (digits keep their place). */
export function changedFromRight(prev: string, next: string): boolean[] {
  const out = new Array<boolean>(next.length).fill(false);
  for (let i = 0; i < next.length; i++) {
    const a = prev[prev.length - 1 - i];
    const b = next[next.length - 1 - i];
    if (a !== b) out[next.length - 1 - i] = true;
  }
  return out;
}

export function RollingFigure({ value, className }: { readonly value: string; readonly className?: string }) {
  const reduced = useReducedMotion();
  const prev = useRef<string | null>(null);
  const [roll, setRoll] = useState<{ readonly version: number; readonly changed: readonly boolean[] }>({ version: 0, changed: [] });
  useEffect(() => {
    const before = prev.current;
    prev.current = value;
    if (before === null || before === value || reduced) return;
    setRoll((r) => ({ version: r.version + 1, changed: changedFromRight(before, value) }));
  }, [value, reduced]);
  const animate = roll.version > 0 && !reduced && roll.changed.length === value.length;
  return (
    <span className={cx('type-figure', className)}>
      {animate
        ? [...value].map((ch, i) =>
            roll.changed[i] ? (
              <span key={`${roll.version}-${i}`} className="inline-block motion-safe:animate-tick">
                {ch}
              </span>
            ) : (
              <span key={`s-${i}`}>{ch}</span>
            ),
          )
        : value}
    </span>
  );
}
