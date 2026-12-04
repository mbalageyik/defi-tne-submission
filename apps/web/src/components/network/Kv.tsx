/**
 * Key-value lists of the Index and Network pages (docs/DESIGN.md §4.4, §4.5): a definition list with a
 * hairline between rows, the term in sentence case on the left and the value beside it; on phones the
 * term sits over its value. Values that are codes (addresses, hashes, URLs) use `Code`, which wraps
 * anywhere instead of overflowing; an address keeps its copy button and its explorer link beside it.
 */
import { Fragment, type ReactNode } from 'react';
import { countText, timeText, type ProvenanceInput } from '../../lib/format.js';
import { cx } from '../atlas/classes.js';
import { ExternalMark } from '../atlas/icons.js';
import { NBSP } from '../atlas/tokens.js';
import { CopyButton } from '../CopyButton.js';

/**
 * A text link's tap height: 44 px on phones and touch screens (docs/DESIGN.md §6.9, the rule buttonClass
 * and FIELD follow), its usual line elsewhere. For links that are not already flex containers.
 */
export const TAP_LINK = 'max-md:inline-flex max-md:min-h-11 max-md:items-center pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center';

export interface KvRow {
  readonly term: ReactNode;
  readonly value: ReactNode;
  /** A stable key when the term is not a string. */
  readonly id?: string | undefined;
}

export function Kv({ rows, label, className }: { readonly rows: readonly (KvRow | null | false)[]; readonly label?: string | undefined; readonly className?: string | undefined }) {
  return (
    <dl aria-label={label} className={cx('min-w-0 border-t border-rule', className)}>
      {rows
        .filter((r): r is KvRow => Boolean(r))
        .map((r, i) => (
          <div key={r.id ?? (typeof r.term === 'string' ? r.term : i)} className="grid min-w-0 grid-cols-1 gap-x-6 gap-y-0.5 border-b border-rule py-2.5 sm:grid-cols-[minmax(7.5rem,11rem)_minmax(0,1fr)]">
            <dt className="text-ui text-fg-2">{r.term}</dt>
            <dd className="m-0 min-w-0 max-w-none text-ui text-fg">{r.value}</dd>
          </div>
        ))}
    </dl>
  );
}

/**
 * The words of an edition line ("chain 31337 · block 1,002 · chain time 5 Dec 2026 13:04 UTC"): each part
 * kept whole, the line breaking only between parts, never leaving a separator at the start of a line.
 */
export function EditionText({ parts }: { readonly parts: readonly (string | null | undefined | false)[] }) {
  const kept = parts.filter((p): p is string => typeof p === 'string' && p !== '');
  return (
    <>
      {kept.map((p, i) => (
        <Fragment key={i}>
          <span className="whitespace-nowrap">
            {p}
            {i < kept.length - 1 ? ' ·' : ''}
          </span>
          {i < kept.length - 1 ? ' ' : ''}
        </Fragment>
      ))}
    </>
  );
}

/**
 * The parts of a provenance line, as lib/format.ts provenanceText joins them ("chain 31337", "block 1,002",
 * "5 Dec 2026 13:04 UTC", "n = 5 keys", extras), for EditionText: each part stays whole, so a narrow column
 * breaks the line between parts and never inside a time or a unit.
 */
export function provenanceParts(p: ProvenanceInput): string[] {
  const parts = [`chain ${p.chainId}`];
  if (p.block !== undefined) parts.push(`block ${countText(p.block)}`);
  if (p.at !== undefined) parts.push(timeText(p.at));
  if (p.n) parts.push(`n = ${countText(p.n[0])}${p.n[1] ? ` ${p.n[1]}` : ''}`);
  if (p.extra) parts.push(...p.extra);
  return parts;
}

/**
 * A short phrase of prose in a narrow cell (what a contract does, a caption sentence): its last line never
 * holds a single word (text-wrap: pretty), and identifiers such as ERC-4626 or EIP-712 never break at their
 * hyphen.
 */
export function Prose({ children, className }: { readonly children: string; readonly className?: string | undefined }) {
  const parts = children.split(/((?:ERC|EIP)-\d+)/);
  return (
    <span className={cx('block text-pretty', className)}>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <span key={i} className="whitespace-nowrap">
            {p}
          </span>
        ) : (
          p
        ),
      )}
    </span>
  );
}

/** Glue a number to the unit after it ("24 periods", "1 h") and "x = y" together, so no line ends between them. */
export const glued = (text: string): string =>
  text.replace(/(\d) (?=(?:periods?|h|min|s|d|keys?|prints?|feeds?|decimals|dTok|UTC)\b)/g, `$1${NBSP}`).replace(/ = /g, `${NBSP}=${NBSP}`);

/** A code value (address, hash, URL, chain id in hex): mono, breaks anywhere rather than overflow. */
export function Code({ children, title, className }: { readonly children: ReactNode; readonly title?: string | undefined; readonly className?: string | undefined }) {
  return (
    <span className={cx('type-key break-code text-fg', className)} title={title}>
      {children}
    </span>
  );
}

/**
 * An address (or any long code) with its copy button and, where the network has an explorer, a link to it:
 * the full value is always on the page, wrapped where it must be.
 */
export function AddressValue({
  value,
  what,
  href,
  hrefLabel = 'explorer',
  noExplorer = 'no block explorer on this network',
  className,
  wholeFromLg = false,
}: {
  readonly value: string;
  /** What is copied, for the button's name ("CapacityExchange address"). */
  readonly what: string;
  readonly href?: string | null | undefined;
  /** The link's words after the value ("explorer", "P-Chain"). */
  readonly hrefLabel?: string | undefined;
  /** The title when there is no link. */
  readonly noExplorer?: string | undefined;
  /** For the code (a smaller size where a column is narrow). */
  readonly className?: string | undefined;
  /** From 1024 px the address stays on one line with its buttons beside it (a table column takes its width). */
  readonly wholeFromLg?: boolean | undefined;
}) {
  return (
    <span className={cx('flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5', wholeFromLg && 'lg:flex-nowrap')}>
      <Code title={href ? value : `${value} (${noExplorer})`} className={cx('min-w-0', wholeFromLg && 'lg:shrink-0 lg:whitespace-nowrap', className)}>
        {value}
      </Code>
      <span className="inline-flex shrink-0 items-center gap-3">
        <CopyButton text={value} what={what} />
        {href ? (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 whitespace-nowrap text-caption text-fg-2 underline decoration-rule-2 underline-offset-4 hover:text-fg hover:decoration-fg max-md:min-h-11 pointer-coarse:min-h-11"
          >
            {hrefLabel}
            <ExternalMark />
            <span className="sr-only">: {what}, opens a new tab</span>
          </a>
        ) : null}
      </span>
    </span>
  );
}

/**
 * A long code that is not an address (a key id, a blockchain ID, a hash): the whole value, wrapped where it
 * must be, with its copy button. Never cut short (docs/DESIGN.md §6.6).
 */
export function CopyValue({ value, what, className }: { readonly value: string; readonly what: string; readonly className?: string | undefined }) {
  return (
    <span className={cx('flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5', className)}>
      <Code className="min-w-0">{value}</Code>
      <CopyButton text={value} what={what} />
    </span>
  );
}
