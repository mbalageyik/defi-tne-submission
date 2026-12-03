/**
 * A strip of figures between two hairlines (docs/DESIGN.md §3.3), with 1 px rules between cells. With
 * `lead`, the first cell spans two columns (give its Stat `size="xl"`) and the others share the rest:
 * lead plus up to five per row at 1440 px, lead plus four at 1024 px, then they wrap; on phones the lead
 * takes the full width and the rest go two per row. Never five equal cells: without a lead a row holds
 * at most four. The first cell of each row sits flush with the column, so the strip lines up with the
 * sheet above it.
 */
import { Children, type ReactNode } from 'react';
import { cx } from './classes.js';

/** Width ranges the strip lays out for: below 768, 768 to 1023, 1024 to 1439, from 1440. */
export const STRIP_RANGES = ['phone', 'tablet', 'laptop', 'desktop'] as const;
export type StripRange = (typeof STRIP_RANGES)[number];

export interface StripCell {
  /** Columns the cell spans. */
  readonly span: number;
  /** The first cell of a row (no rule on its left, flush with the column). */
  readonly rowStart: boolean;
  /** A cell in the first row (no rule above it). */
  readonly firstRow: boolean;
}

export interface StripLayout {
  readonly columns: number;
  readonly cells: readonly StripCell[];
}

/** Columns of a strip of `count` cells in each width range. */
export function stripColumns(count: number, lead: boolean, range: StripRange): number {
  const n = Math.max(1, count);
  const rest = Math.max(0, n - 1);
  if (lead && n > 1) {
    switch (range) {
      case 'phone':
        return 2;
      case 'tablet':
        return 2 + Math.min(rest, 2);
      case 'laptop':
        return 2 + Math.min(rest, 4);
      case 'desktop':
        return 2 + Math.min(rest, 5);
    }
  }
  switch (range) {
    case 'phone':
      return Math.min(n, 2);
    case 'tablet':
      return Math.min(n, 3);
    case 'laptop':
    case 'desktop':
      return Math.min(n, 4);
  }
}

/** Where each cell of the strip lands in one width range (for the rules between cells). */
export function stripLayout(count: number, lead: boolean, range: StripRange): StripLayout {
  const columns = stripColumns(count, lead, range);
  const cells: StripCell[] = [];
  let col = 0;
  let row = 0;
  for (let i = 0; i < count; i++) {
    const span = lead && i === 0 && count > 1 ? Math.min(2, columns) : 1;
    if (col + span > columns) {
      col = 0;
      row += 1;
    }
    cells.push({ span, rowStart: col === 0, firstRow: row === 0 });
    col += span;
    if (col >= columns) {
      col = 0;
      row += 1;
    }
  }
  return { columns, cells };
}

// Literal class names (Tailwind generates only what it can read in the source).
const COLS: Readonly<Record<StripRange, Readonly<Record<number, string>>>> = {
  phone: { 1: 'max-md:grid-cols-1', 2: 'max-md:grid-cols-2' },
  tablet: { 1: 'md:max-lg:grid-cols-1', 2: 'md:max-lg:grid-cols-2', 3: 'md:max-lg:grid-cols-3', 4: 'md:max-lg:grid-cols-4' },
  laptop: { 1: 'lg:max-2xl:grid-cols-1', 2: 'lg:max-2xl:grid-cols-2', 3: 'lg:max-2xl:grid-cols-3', 4: 'lg:max-2xl:grid-cols-4', 5: 'lg:max-2xl:grid-cols-5', 6: 'lg:max-2xl:grid-cols-6' },
  desktop: { 1: '2xl:grid-cols-1', 2: '2xl:grid-cols-2', 3: '2xl:grid-cols-3', 4: '2xl:grid-cols-4', 5: '2xl:grid-cols-5', 6: '2xl:grid-cols-6', 7: '2xl:grid-cols-7' },
};
const SPAN2: Readonly<Record<StripRange, string>> = {
  phone: 'max-md:col-span-2',
  tablet: 'md:max-lg:col-span-2',
  laptop: 'lg:max-2xl:col-span-2',
  desktop: '2xl:col-span-2',
};
const ROW_START: Readonly<Record<StripRange, string>> = {
  phone: 'max-md:border-l-0 max-md:pl-0',
  tablet: 'md:max-lg:border-l-0 md:max-lg:pl-0',
  laptop: 'lg:max-2xl:border-l-0 lg:max-2xl:pl-0',
  desktop: '2xl:border-l-0 2xl:pl-0',
};
const FIRST_ROW: Readonly<Record<StripRange, string>> = {
  phone: 'max-md:border-t-0',
  tablet: 'md:max-lg:border-t-0',
  laptop: 'lg:max-2xl:border-t-0',
  desktop: '2xl:border-t-0',
};

export interface StatStripProps {
  /** Stat elements, the lead first. */
  readonly children: ReactNode;
  /** The first cell is the lead figure: it spans two columns. */
  readonly lead?: boolean | undefined;
  /** Accessible name of the group ("Market figures"). */
  readonly label?: string | undefined;
  readonly className?: string | undefined;
}

export function StatStrip({ children, lead = false, label, className }: StatStripProps) {
  const items = Children.toArray(children);
  const layouts = STRIP_RANGES.map((range) => [range, stripLayout(items.length, lead, range)] as const);
  return (
    <div role={label ? 'group' : undefined} aria-label={label} className={cx('grid border-y border-rule', ...layouts.map(([range, l]) => COLS[range][l.columns]), className)}>
      {items.map((item, i) => (
        <div
          key={i}
          className={cx(
            'min-w-0 border-l border-t border-rule py-5 pr-4 pl-5',
            ...layouts.map(([range, l]) => {
              const cell = l.cells[i];
              if (!cell) return undefined;
              return cx(cell.span === 2 && SPAN2[range], cell.rowStart && ROW_START[range], cell.firstRow && FIRST_ROW[range]);
            }),
          )}
        >
          {item}
        </div>
      ))}
    </div>
  );
}
