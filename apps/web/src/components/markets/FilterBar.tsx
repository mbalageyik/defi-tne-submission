/**
 * The Markets filter bar (docs/DESIGN.md §4.2): the index key (a native select labelled "Key"), the
 * window (a segmented toggle group "Window": All H D W M Q) and which series (a toggle group: Open,
 * All). From 1024 px it sticks under the header, a paper band with a hairline under it; it reports its
 * height so the timetable's column heads can stick right under it. On phones the filters fold behind one
 * "Filters" button that says what is chosen, so the first series shows on the first screen.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { DATA_CLASS_WORDS, GRADE_INFO, GRADE_SKY_NAMES, parseKeyLabel, REGION_INFO, WINDOW_INFO, windowCode } from '@tne/sdk';
import { buttonClass, cx, FIELD, FIELD_LABEL, SEGMENT, SEGMENT_ITEM } from '../atlas/classes.js';
import { Chevron } from '../atlas/icons.js';
import { captionText } from '../series/caption.js';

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

/** An index key in words: "DGT.G2.EUW.D2" -> "Pulsar (G2 Workhorse) · EU West · Zero retention" (the code itself when it is not a key). */
export function keyWords(label: string): string {
  try {
    const t = parseKeyLabel(label);
    return `${GRADE_SKY_NAMES[t.grade]} (${GRADE_INFO[t.grade].code} ${GRADE_INFO[t.grade].name}) · ${REGION_INFO[t.region].name} · ${DATA_CLASS_WORDS[t.dataClass]}`;
  } catch {
    return label;
  }
}

/** A control and its label: the label above it on phones and tablets, beside it from 1024 px (one 40 px row). */
const GROUP = 'min-w-0 lg:flex lg:items-center lg:gap-3';
const LABEL = cx(FIELD_LABEL, 'lg:mb-0');

/** Segment items reach 44 px on phones and touch screens (DESIGN §6.9). */
const ITEM = cx(SEGMENT_ITEM, 'max-md:min-h-11 pointer-coarse:min-h-11');

/** What the filters choose, in words: "All keys · all windows · open series". */
export function filterSummary(keyValue: string, window: WindowFilter, openOnly: boolean): string {
  const key = keyValue === 'all' ? 'All keys' : keyWords(keyValue);
  const w = window === 'all' ? 'all windows' : `${(WINDOW_INFO[window as keyof typeof WINDOW_INFO]?.name ?? windowCode(window)).toLowerCase()} windows`;
  return `${key} · ${w} · ${openOnly ? 'open series' : 'all series'}`;
}

export function FilterBar({ keys, keyValue, onKey, window, onWindow, openOnly, onOpenOnly, count, onHeight }: FilterBarProps) {
  const ref = useRef<HTMLDivElement>(null);
  const controlsId = useId();
  // phones only: the controls fold behind the Filters button (from 768 px they always show)
  const [unfolded, setUnfolded] = useState(false);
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
    <div ref={ref} className="flex min-w-0 flex-wrap items-start gap-x-6 gap-y-3 border-b border-rule bg-paper py-3 lg:sticky lg:top-(--a-header) lg:z-10 lg:items-center lg:gap-x-8 lg:py-2.5">
      <div className="flex w-full min-w-0 items-center gap-3 md:hidden">
        <button type="button" aria-expanded={unfolded} aria-controls={controlsId} onClick={() => setUnfolded((u) => !u)} className={cx(buttonClass('secondary', 'sm'), 'min-h-11 shrink-0 gap-1.5')}>
          Filters
          <Chevron className={cx('transition-transform motion-reduce:transition-none', unfolded && 'rotate-180')} />
        </button>
        <p className="min-w-0 text-caption text-fg-2">
          {captionText(filterSummary(keyValue, window, openOnly))}
          {count ? <span className="text-fg-3">{captionText(` · ${count}`)}</span> : null}
        </p>
      </div>
      <div id={controlsId} className={cx('contents', !unfolded && 'max-md:hidden')}>
        <div className={GROUP}>
          <label htmlFor="markets-key" className={LABEL}>
            Key
          </label>
          <select id="markets-key" className={cx(FIELD, 'w-auto min-w-48 pr-8')} value={keyValue} onChange={(e) => onKey(e.target.value)}>
            <option value="all">All grades and hubs</option>
            {keys.map((k) => (
              <option key={k} value={k}>
                {keyWords(k)}
              </option>
            ))}
          </select>
        </div>
        <div className={GROUP}>
          <p className={LABEL} aria-hidden="true">
            Window
          </p>
          <div role="group" aria-label="Window" className={SEGMENT}>
            <button type="button" className={ITEM} aria-pressed={window === 'all'} onClick={() => onWindow('all')}>
              All
            </button>
            {Object.values(WINDOW_INFO).map((w, i) => (
              <button key={w.code} type="button" className={cx(ITEM, 'px-2.5')} aria-pressed={window === i} onClick={() => onWindow(i)} title={`${w.name} windows`}>
                {w.name}
              </button>
            ))}
          </div>
        </div>
        <div className={GROUP}>
          <p className={LABEL} aria-hidden="true">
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
      </div>
      {count ? <p className="min-w-0 self-end pb-2 text-caption text-fg-3 max-md:hidden sm:ml-auto lg:self-center lg:pb-0">{count}</p> : null}
    </div>
  );
}
