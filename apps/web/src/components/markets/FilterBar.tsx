/**
 * The Markets filter bar (docs/DESIGN.md §4.2): the index key (a native select labelled "Key"), the
 * window (a segmented toggle group "Window": All H D W M Q) and which series (a toggle group: Open,
 * All). From 1024 px it sticks under the header, a paper band with a hairline under it; it reports its
 * height so the timetable's column heads can stick right under it.
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import { WINDOW_INFO, windowCode } from '@tne/sdk';
import { cx, FIELD, FIELD_LABEL, SEGMENT, SEGMENT_ITEM } from '../atlas/classes.js';

export type WindowFilter = 'all' | number;

export interface FilterBarProps {
  readonly keys: readonly string[];
  readonly keyValue: string;
  readonly onKey: (key: string) => void;
  readonly window: WindowFilter;
  readonly onWindow: (w: WindowFilter) => void;
  readonly openOnly: boolean;
  readonly onOpenOnly: (open: boolean) => void;
  /** "16 of 51 series" on the right, once the series are read. */
  readonly count?: string | undefined;
  /** The bar's height in px whenever it changes (the sticky column heads sit under it). */
  readonly onHeight?: ((px: number) => void) | undefined;
}

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** Segment items reach 44 px on phones and touch screens (DESIGN §6.9). */
const ITEM = cx(SEGMENT_ITEM, 'max-md:min-h-11 pointer-coarse:min-h-11');

export function FilterBar({ keys, keyValue, onKey, window, onWindow, openOnly, onOpenOnly, count, onHeight }: FilterBarProps) {
  const ref = useRef<HTMLDivElement>(null);
  useIsoLayoutEffect(() => {
    const el = ref.current;
    if (!el || !onHeight) return;
    onHeight(el.offsetHeight);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => onHeight(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [onHeight]);
  return (
    <div ref={ref} className="flex min-w-0 flex-wrap items-start gap-x-6 gap-y-3 border-b border-rule bg-paper py-3 lg:sticky lg:top-(--a-header) lg:z-10">
      <div className="min-w-0">
        <label htmlFor="markets-key" className={FIELD_LABEL}>
          Key
        </label>
        <select id="markets-key" className={cx(FIELD, 'w-auto min-w-48 pr-8 font-mono')} value={keyValue} onChange={(e) => onKey(e.target.value)}>
          <option value="all">All keys</option>
          {keys.map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>
      </div>
      <div className="min-w-0">
        <p className={FIELD_LABEL} aria-hidden="true">
          Window
        </p>
        <div role="group" aria-label="Window" className={SEGMENT}>
          <button type="button" className={ITEM} aria-pressed={window === 'all'} onClick={() => onWindow('all')}>
            All
          </button>
          {Object.values(WINDOW_INFO).map((w, i) => (
            <button key={w.code} type="button" className={cx(ITEM, 'px-2.5 font-mono')} aria-pressed={window === i} onClick={() => onWindow(i)} title={w.name}>
              {windowCode(i)}
            </button>
          ))}
        </div>
      </div>
      <div className="min-w-0">
        <p className={FIELD_LABEL} aria-hidden="true">
          Series
        </p>
        <div role="group" aria-label="Which series" className={SEGMENT}>
          <button type="button" className={ITEM} aria-pressed={openOnly} onClick={() => onOpenOnly(true)}>
            Open
          </button>
          <button type="button" className={ITEM} aria-pressed={!openOnly} onClick={() => onOpenOnly(false)}>
            All
          </button>
        </div>
      </div>
      {count ? <p className="min-w-0 self-end pb-2 text-caption text-fg-3 sm:ml-auto">{count}</p> : null}
    </div>
  );
}
