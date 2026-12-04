/**
 * The head of a sheet (docs/DESIGN.md §3.3, §3.4): a 1 px ink rule, "Sheet 2 · Market" in the label
 * face, the title (an h2 by default, its `id` names the section through aria-labelledby), a dek of at
 * most 60 characters per line and an aside (provenance or a link) right-aligned from 1024 px. On phones
 * the parts stack.
 */
import type { ReactNode } from 'react';
import { cx } from './classes.js';

export interface SheetHeaderProps {
  /** Sheet number on this page (numbering restarts on each page). */
  readonly sheet: number;
  /**
   * The sheet's number on phones, when a page puts its sheets in another order there (CSS `order`): the
   * label then reads in the order the reader meets the sheets at each width. Default: `sheet`.
   */
  readonly phoneSheet?: number | undefined;
  /** The sheet's short name: "Market", "Delivery". */
  readonly label: string;
  readonly title: ReactNode;
  /** The heading's id, for the section's aria-labelledby. */
  readonly id: string;
  readonly dek?: ReactNode | undefined;
  readonly aside?: ReactNode | undefined;
  readonly level?: 2 | 3 | undefined;
  readonly className?: string | undefined;
}

export function SheetHeader({ sheet, phoneSheet, label, title, id, dek, aside, level = 2, className }: SheetHeaderProps) {
  const Heading = level === 3 ? 'h3' : 'h2';
  return (
    <header className={cx('grid grid-cols-1 gap-y-3 border-t border-fg pt-5 lg:grid-cols-12 lg:gap-x-6', className)}>
      <p className="type-label text-fg-3 lg:col-span-3 lg:pt-2">
        Sheet{' '}
        {phoneSheet === undefined || phoneSheet === sheet ? (
          sheet
        ) : (
          <>
            <span className="md:hidden">{phoneSheet}</span>
            <span className="max-md:hidden">{sheet}</span>
          </>
        )}
        {'\u00a0'}· {label}
      </p>
      <div className={cx('min-w-0', aside ? 'lg:col-span-6' : 'lg:col-span-9')}>
        <Heading id={id} className={cx('type-display text-fg', level === 3 ? 'text-h3' : 'text-h2')}>
          {title}
        </Heading>
        {dek ? <div className="mt-3 max-w-[60ch] text-pretty text-lede text-fg-2">{dek}</div> : null}
      </div>
      {aside ? <div className="min-w-0 text-caption text-fg-3 lg:col-span-3 lg:pt-2 lg:text-right">{aside}</div> : null}
    </header>
  );
}
