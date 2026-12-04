/**
 * A link to an index key's page (docs/DESIGN.md §4.4, §6.5, §6.9, §6.10): a DGT key by its name ("Nova · US
 * East") with its code in the tooltip, any other key in mono, wrapping only at its dots, underlined like every text link, and 44 px tall on phones and touch screens
 * so a thumb can hit it. `whole` keeps the key on one line from 640 px: in a table a wide neighbour (the
 * flags) can then never split it, the column takes the key's width instead.
 */
import { Link } from 'react-router-dom';
import { keyLabelName } from '@tne/sdk';
import { keyHref } from '../../lib/routes.js';
import { cx } from '../atlas/classes.js';
import { KeyText } from '../atlas/KeyDecoder.js';

export const KEY_LINK =
  'inline-flex items-center text-fg underline decoration-rule-2 underline-offset-4 hover:decoration-fg max-md:min-h-11 pointer-coarse:min-h-11';

export function KeyLink({
  label,
  whole = false,
  code = false,
  className,
}: {
  readonly label: string;
  readonly whole?: boolean | undefined;
  /** The key as its code (developer tables: feeds and contracts), never its name. */
  readonly code?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  // a DGT key by its name, in the words of its series ("Nova · US East"); the code in the tooltip
  const n = code ? undefined : keyLabelName(label);
  return (
    <Link to={keyHref(label)} className={cx(KEY_LINK, whole && 'sm:min-w-max', className)} title={n ? `Index key ${label}` : undefined}>
      {n ? <span className="whitespace-nowrap font-semibold">{n.title}</span> : <KeyText text={label} />}
    </Link>
  );
}
