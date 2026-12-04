/**
 * Layout hooks for the SVG primitives: the rendered width of an element (charts and maps compute their
 * geometry for it instead of scaling a fixed viewBox, so 11 px text stays 11 px) and a signal that the
 * web fonts have loaded (text widths measured before that are re-measured).
 */
import { useEffect, useLayoutEffect, useState } from 'react';
import { clearTextWidths } from './text.js';

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/**
 * The content width of an element, measured on mount and on every resize (`initial` until then). Pass
 * the returned callback as the element's `ref`.
 */
export function useElementWidth<T extends HTMLElement>(initial = 0): readonly [(el: T | null) => void, number] {
  const [el, setEl] = useState<T | null>(null);
  const [width, setWidth] = useState(initial);
  useIsoLayoutEffect(() => {
    if (!el) return;
    const read = (): void => {
      const w = Math.floor(el.getBoundingClientRect().width);
      setWidth((prev) => (prev === w ? prev : w));
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, width] as const;
}

let fontsVersion = 0;
let watching = false;
const fontListeners = new Set<(version: number) => void>();

/**
 * Watches the document's fonts once: when they are ready, and again each time a face finishes loading
 * (a latin-ext cut can arrive late), measured widths are forgotten and every text layout runs again.
 */
function watchFonts(): void {
  if (watching || typeof document === 'undefined') return;
  const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
  if (!fonts) return;
  watching = true;
  const bump = (): void => {
    fontsVersion += 1;
    clearTextWidths();
    for (const l of fontListeners) l(fontsVersion);
  };
  if (fonts.ready) void fonts.ready.then(bump);
  if (typeof fonts.addEventListener === 'function') fonts.addEventListener('loadingdone', bump);
}

/**
 * A counter that changes when the document's fonts are ready and whenever another face finishes
 * loading: use it as a dependency of text layout (docs/DESIGN.md §6.3).
 */
export function useFontsReady(): number {
  const [n, setN] = useState(fontsVersion);
  useEffect(() => {
    fontListeners.add(setN);
    watchFonts();
    setN(fontsVersion);
    return () => {
      fontListeners.delete(setN);
    };
  }, []);
  return n;
}

export { useIsoLayoutEffect };
