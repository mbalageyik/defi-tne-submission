/**
 * A media query as React state, for the few layouts CSS alone cannot switch (a disclosure that is
 * closed on phones and always open from 1024 px). Server rendering and environments without
 * matchMedia read false, the phone layout.
 */
import { useCallback, useSyncExternalStore } from 'react';
import { minWidth, type Breakpoint } from './tokens.js';

const matches = (query: string): boolean => typeof globalThis.matchMedia === 'function' && globalThis.matchMedia(query).matches;

/** Whether `query` matches now; re-renders when it starts or stops matching. */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (typeof globalThis.matchMedia !== 'function') return () => undefined;
      const mq = globalThis.matchMedia(query);
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => matches(query),
    () => false,
  );
}

/** True from the breakpoint `bp` up (Tailwind's min-width breakpoints, `BREAKPOINTS` in tokens.ts). */
export const useMinWidth = (bp: Breakpoint): boolean => useMediaQuery(minWidth(bp));
