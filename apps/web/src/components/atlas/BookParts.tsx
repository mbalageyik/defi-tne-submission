/**
 * Order book parts (docs/DESIGN.md §3.3): `DepthBar` is the wash behind a row, sized by the row's share
 * of the deepest level and drawn from the price side; `SidePrice` is a price in its side's colour with
 * the side as words for screen readers ("bid", "ask"), so colour never carries it alone. The trading
 * team builds the rows with them.
 */
import type { ReactNode } from 'react';
import { cx } from './classes.js';
import { sideTone, type BookSide } from './tokens.js';

export interface DepthBarProps {
  readonly side: BookSide;
  /** This row's lots over the deepest row's lots (0 to 1). */
  readonly share: number;
  /** The edge the bar grows from: the side of the price column (default left). */
  readonly align?: 'left' | 'right' | undefined;
  readonly className?: string | undefined;
}

/** A bar behind a row (place it inside a `relative` cell or row). */
export function DepthBar({ side, share, align = 'left', className }: DepthBarProps) {
  const s = Number.isFinite(share) ? Math.min(1, Math.max(0, share)) : 0;
  return (
    <span
      aria-hidden="true"
      className={cx('pointer-events-none absolute inset-y-px', align === 'left' ? 'left-0' : 'right-0', sideTone(side) === 'up' ? 'bg-up-wash' : 'bg-down-wash', className)}
      style={{ width: `${(s * 100).toFixed(2)}%` }}
    />
  );
}

export interface SidePriceProps {
  readonly side: BookSide;
  readonly children: ReactNode;
  readonly className?: string | undefined;
}

/** A book price in its side's colour, with the side spelled out for screen readers. */
export function SidePrice({ side, children, className }: SidePriceProps) {
  return (
    <span className={cx('relative tabular-nums', sideTone(side) === 'up' ? 'text-up' : 'text-down', className)}>
      {children}
      <span className="sr-only"> {side}</span>
    </span>
  );
}
