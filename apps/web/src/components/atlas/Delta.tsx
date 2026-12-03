/**
 * A change in percent (docs/DESIGN.md §2.2.3, §3.3): an SVG triangle, the signed figure (U+2212 for a
 * fall) and, for screen readers, the words ("up 0.31%"). The tone follows the figure as shown, so a
 * change that rounds to zero is flat and grey, never a green triangle over 0.00%. No earlier value: the
 * em dash with its reason.
 */
import { deltaParts } from './tokens.js';
import { cx } from './classes.js';
import { Tri } from './icons.js';
import { Missing } from '../Value.js';

export interface DeltaProps {
  /** Percent change (0.31 means +0.31 %), or null when there is nothing to compare with. */
  readonly value: number | null;
  readonly digits?: number | undefined;
  /** sm: caption size; md: UI size; omitted: inherits the surrounding size. */
  readonly size?: 'sm' | 'md' | undefined;
  /** Why the change is missing (the em dash's title and spoken text). */
  readonly missing?: string | undefined;
  readonly className?: string | undefined;
}

const TONE = { up: 'text-up', down: 'text-down', flat: 'text-fg-3' } as const;

export function Delta({ value, digits = 2, size, missing = 'no earlier value', className }: DeltaProps) {
  const sizeClass = size === 'sm' ? 'text-caption' : size === 'md' ? 'text-ui' : undefined;
  if (value === null || !Number.isFinite(value)) {
    return (
      <span className={cx('text-fg-3', sizeClass, className)}>
        <Missing why={missing} />
      </span>
    );
  }
  const p = deltaParts(value, digits);
  return (
    <span className={cx('inline-flex items-baseline gap-1 whitespace-nowrap tabular-nums', TONE[p.tone], sizeClass, className)}>
      <Tri dir={p.tone} className="self-center" />
      <span aria-hidden="true">{p.text}</span>
      <span className="sr-only">{p.words}</span>
    </span>
  );
}
