/**
 * The series page's sticky ticket column (docs/DESIGN.md §4.3) without a scroller of its own: the wheel
 * and the trackpad always scroll the page, wherever the pointer is. A column that fits under the header
 * holds there; a taller one moves with the page until its far edge is in view and holds there, and moves
 * back with the page until its top is in view again (the sidebar pattern), so every part of it is
 * reachable by scrolling the page alone.
 */
import { useEffect, type RefObject } from 'react';

/** Room kept between the column and the header above it. */
export const STICKY_GAP = 16;
/** Room kept under a column taller than the window, once its far edge is in view. */
export const STICKY_FOOT = 8;

/**
 * The column's sticky `top` after the page scrolled by `dy` px (down is positive): `maxTop` (under the
 * header) when it fits, else moved with the page within [minTop, maxTop], where `minTop` (above the
 * header's edge, or negative, for a column taller than the window) puts its bottom edge `STICKY_FOOT`
 * above the window's.
 */
export function nextStickyTop(current: number, dy: number, maxTop: number, minTop: number): number {
  const lo = Math.min(minTop, maxTop);
  return Math.min(maxTop, Math.max(lo, current - dy));
}

/** Bounds of the sticky top of a column `height` px tall in a window `viewport` px tall under a `header`. */
export function stickyBounds(height: number, viewport: number, header: number): { readonly maxTop: number; readonly minTop: number } {
  const maxTop = header + STICKY_GAP;
  return { maxTop, minTop: Math.min(maxTop, viewport - height - STICKY_FOOT) };
}

/**
 * Drives the sticky `top` of `ref` (an element made `position: sticky` by its classes at some widths);
 * `mounted` turns true when the element is rendered, so the hook attaches to it then.
 */
export function useStickyColumn(ref: RefObject<HTMLElement | null>, mounted = true): void {
  useEffect(() => {
    const el = ref.current;
    if (!mounted || !el || typeof window === 'undefined') return;
    let top: number | null = null;
    let lastY = window.scrollY;
    let frame = 0;
    const update = (): void => {
      frame = 0;
      const y = window.scrollY;
      const dy = y - lastY;
      lastY = y;
      const style = getComputedStyle(el);
      if (style.position !== 'sticky') {
        if (top !== null) {
          el.style.top = '';
          top = null;
        }
        return;
      }
      const header = parseFloat(style.getPropertyValue('--a-header')) || 64;
      const { maxTop, minTop } = stickyBounds(el.offsetHeight, window.innerHeight, header);
      const next = Math.round(nextStickyTop(top ?? maxTop, dy, maxTop, minTop));
      if (next !== top) {
        top = next;
        el.style.top = `${next}px`;
      }
    };
    const schedule = (): void => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    ro?.observe(el);
    update();
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      ro?.disconnect();
      if (frame) cancelAnimationFrame(frame);
      el.style.top = '';
    };
  }, [ref, mounted]);
}
