/** Open/close state for a menu: closes on Escape, on a click outside `ref`, and on route changes by the caller. */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

export function useDisclosure<E extends HTMLElement>(): {
  readonly open: boolean;
  readonly ref: RefObject<E | null>;
  toggle(): void;
  /** Opens it (a hover menu opens on pointer enter). */
  show(): void;
  close(): void;
} {
  const [open, setOpen] = useState(false);
  const ref = useRef<E | null>(null);
  const close = useCallback(() => setOpen(false), []);
  const toggle = useCallback(() => setOpen((o) => !o), []);
  const show = useCallback(() => setOpen(true), []);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onPointer = (e: PointerEvent): void => {
      if (ref.current && e.target instanceof Node && !ref.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);
  return { open, ref, toggle, show, close };
}
