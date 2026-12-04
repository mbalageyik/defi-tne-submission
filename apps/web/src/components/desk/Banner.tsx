/**
 * A caution band (docs/DESIGN.md §5 "Paused", §4.8 "authority changed"): the caution wash with an ochre
 * rule on the left, the caution diamond and its word, then what it means and what still works. A status
 * (role="status"), never an alert: nothing failed, something is held.
 */
import type { ReactNode } from 'react';
import { cx } from '../atlas/classes.js';
import { StatusDot } from '../atlas/StatusDot.js';

export function CautionBanner({ label, children, className }: { readonly label: string; readonly children: ReactNode; readonly className?: string }) {
  return (
    <div role="status" className={cx('flex min-w-0 flex-col gap-1.5 rounded-sm border-l-2 border-caution-mark bg-caution-wash px-5 py-4 sm:flex-row sm:items-baseline sm:gap-4', className)}>
      <span className="shrink-0 text-ui font-semibold">
        <StatusDot tone="caution" label={label} size="md" />
      </span>
      <span className="min-w-0 max-w-prose text-pretty text-ui text-fg">{children}</span>
    </div>
  );
}
