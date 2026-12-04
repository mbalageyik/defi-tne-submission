/**
 * The reader's motion preference as React state (docs/DESIGN.md §2.8): SMIL particles and any motion
 * driven from JavaScript render only when this is false. CSS loops use `motion-safe:` instead. Server
 * rendering and the first client render assume reduced motion, so nothing starts moving before the
 * preference is known.
 */
import { useEffect, useState } from 'react';
import { prefersReducedMotion } from './tokens.js';

const QUERY = '(prefers-reduced-motion: reduce)';

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(true);
  useEffect(() => {
    setReduced(prefersReducedMotion());
    if (typeof globalThis.matchMedia !== 'function') return;
    const mq = globalThis.matchMedia(QUERY);
    const on = (): void => setReduced(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reduced;
}
