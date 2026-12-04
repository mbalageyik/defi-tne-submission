/**
 * A link to an index key's page, named by the key (docs/DESIGN.md §4.4, §6.5, §6.9): the key in mono,
 * wrapping only at its dots, underlined like every text link, and 44 px tall on phones and touch screens
 * so a thumb can hit it. `whole` keeps the key on one line from 640 px: in a table a wide neighbour (the
 * flags) can then never split it, the column takes the key's width instead.
 */
import { Link } from 'react-router-dom';
import { keyHref } from '../../lib/routes.js';
import { cx } from '../atlas/classes.js';
import { KeyText } from '../atlas/KeyDecoder.js';

export const KEY_LINK =
  'inline-flex items-center text-fg underline decoration-rule-2 underline-offset-4 hover:decoration-fg max-md:min-h-11 pointer-coarse:min-h-11';

export function KeyLink({ label, whole = false, className }: { readonly label: string; readonly whole?: boolean | undefined; readonly className?: string | undefined }) {
  return (
    <Link to={keyHref(label)} className={cx(KEY_LINK, whole && 'sm:min-w-max', className)}>
      <KeyText text={label} />
    </Link>
  );
}
