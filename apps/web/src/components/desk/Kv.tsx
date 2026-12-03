/**
 * A ruled key-value list (docs/DESIGN.md §3.4, §4.8, §4.9): the desk rules, a slice's consent record, an
 * account's fund figures. Each row is a hairline-separated pair; from 640 px the label sits in a column
 * of its own, below it the label goes above the value. Long values (hashes, addresses) break anywhere
 * rather than overflow, and nothing is cut.
 */
import type { ReactNode } from 'react';
import { cx } from '../atlas/classes.js';

export interface KvItem {
  readonly label: ReactNode;
  readonly value: ReactNode;
  /** A tooltip for the row's value. */
  readonly title?: string | undefined;
  /** Set the value in the mono face (hashes, codes). */
  readonly mono?: boolean | undefined;
}

export function Kv({ items, label, className, wide = false }: { readonly items: readonly (KvItem | null | false | undefined)[]; readonly label?: string; readonly className?: string; readonly wide?: boolean }) {
  return (
    <dl aria-label={label} className={cx('min-w-0 border-t border-rule', className)}>
      {items.map((item, i) =>
        item ? (
          <div key={i} className={cx('grid min-w-0 grid-cols-1 gap-x-4 gap-y-0.5 border-b border-rule py-2.5', wide ? 'sm:grid-cols-[minmax(9rem,14rem)_minmax(0,1fr)]' : 'sm:grid-cols-[minmax(8rem,11rem)_minmax(0,1fr)]')}>
            <dt className="text-caption text-fg-3">{item.label}</dt>
            <dd title={item.title} className={cx('min-w-0 max-w-none break-code text-ui text-fg', item.mono && 'type-key text-caption')}>
              {item.value}
            </dd>
          </div>
        ) : null,
      )}
    </dl>
  );
}
