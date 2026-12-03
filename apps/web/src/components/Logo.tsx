/**
 * The lockup (docs/DESIGN.md §3.2): the open mark (bars 9 / 16 / 11) and the wordmark "exchangeof.ai" set
 * live in Funnel Display 600, 19 px (17 px on phones), ".ai" in the label colour. Live text, never outlined
 * SVG, so it follows the fonts and is never clipped: the line box is 1.25 em tall, room for the g's
 * descender. `markOnly` draws the mark alone (below 360 px). One image with the name as its label.
 */
import { cx } from './atlas/classes.js';
import { Mark } from './atlas/icons.js';

export function Logo({ title = 'Exchange of AI', markOnly = false, className }: { readonly title?: string; readonly markOnly?: boolean; readonly className?: string }) {
  return (
    <span role="img" aria-label={title} className={cx('inline-flex items-center gap-2.5 text-fg', className)}>
      <Mark size={16} className="translate-y-px" />
      {markOnly ? null : (
        <span aria-hidden="true" className="whitespace-nowrap font-display text-lede font-semibold leading-tight tracking-tight">
          exchangeof<span className="text-fg-3">.ai</span>
        </span>
      )}
    </span>
  );
}
