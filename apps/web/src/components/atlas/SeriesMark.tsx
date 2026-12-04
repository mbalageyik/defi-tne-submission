/**
 * The logo of a series, like a pair's coin mark on a trading screen: a disc in its grade's ink (the grade
 * ramp, darkest for G1) with the grade's sky glyph in the ground colour (white on the day page, ink on a night panel, where the grade ramp turns light) (docs/DESIGN.md §6.10): Nova a four-point
 * star, Pulsar a core with its rings, Comet a head with its tail, Spark a small burst; grade 0 is a desk
 * slice key (a title deed). The window's letter
 * sits in a small tab at the lower right (H, D, W, M, Q), so two series of one grade still read apart at a
 * glance. Decorative: the name beside it says the same in words (aria-hidden).
 */
import { WINDOW_INFO, type DeliveryWindow } from '@tne/sdk';
import { cx } from './classes.js';

const DISC: Readonly<Record<number, string>> = {
  0: 'fill-grade-2',
  1: 'fill-grade-1',
  2: 'fill-grade-2',
  3: 'fill-grade-3',
  4: 'fill-grade-4',
};

/** The glyph of each grade, drawn in a 24 × 24 box centred on (12, 12). */
function Glyph({ grade }: { readonly grade: number }) {
  switch (grade) {
    case 1: // Nova: a four-point star with a small cross of light
      return (
        <>
          <path d="M12 4.2 13.7 10.3 19.8 12 13.7 13.7 12 19.8 10.3 13.7 4.2 12 10.3 10.3Z" />
          <circle cx="17.6" cy="6.4" r="1" />
        </>
      );
    case 2: // Pulsar: a bright core and two rings
      return (
        <>
          <circle cx="12" cy="12" r="2.4" />
          <circle cx="12" cy="12" r="5" fill="none" stroke="currentColor" strokeWidth="1.3" />
          <path d="M5.2 8.6a7.6 7.6 0 0 1 3.4-3.4M18.8 15.4a7.6 7.6 0 0 1-3.4 3.4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        </>
      );
    case 3: // Comet: a head and its tail
      return (
        <>
          <circle cx="15" cy="9" r="3" />
          <path d="M12.6 11.4 5.5 18.5M14 13.2 9 18.2M10.8 10 6 14.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </>
      );
    case 0: // a desk slice: a title deed, a sheet with its seal
      return (
        <>
          <path d="M7 5.5h7.5L17 8v10.5H7Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
          <path d="M9.5 10h5M9.5 12.5h5" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          <circle cx="12.5" cy="15.6" r="1.4" />
        </>
      );
    default: // Spark: a small burst
      return (
        <path
          d="M12 6v3.2M12 14.8V18M6 12h3.2M14.8 12H18M7.8 7.8l2 2M14.2 14.2l2 2M16.2 7.8l-2 2M9.8 14.2l-2 2"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      );
  }
}

export interface SeriesMarkProps {
  readonly grade: number;
  /** The delivery window (0 H … 4 Q): its letter in the tab. Leave out for a key (no window). */
  readonly window?: number | undefined;
  /** Size in px (default 32). */
  readonly size?: number;
  readonly className?: string | undefined;
}

export function SeriesMark({ grade, window, size = 32, className }: SeriesMarkProps) {
  const letter = window !== undefined ? WINDOW_INFO[window as DeliveryWindow]?.code : undefined;
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden="true" focusable="false" className={cx('shrink-0', className)}>
      <circle cx="16" cy="16" r="15" className={DISC[grade] ?? DISC[4]} />
      <g transform="translate(4 4)" className="fill-ground text-ground">
        <Glyph grade={grade} />
      </g>
      {letter ? (
        <g>
          <rect x="20" y="21" width="12" height="11" rx="3" className="fill-surface stroke-edge" strokeWidth="1" />
          <text x="26" y="29.2" textAnchor="middle" className="fill-fg font-mono" fontSize="8" fontWeight="600">
            {letter}
          </text>
        </g>
      ) : null}
    </svg>
  );
}
