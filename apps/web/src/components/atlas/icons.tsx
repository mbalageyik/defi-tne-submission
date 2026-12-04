/**
 * Inline SVG marks (docs/DESIGN.md §3.3): the fonts carry no arrows or triangles, so links, deltas and
 * the map legend draw them here. Every mark is `currentColor`, 1 em by default and aria-hidden: the text
 * next to it says what it means.
 */
import { Fragment, isValidElement, type ReactNode } from 'react';
import { cx } from './classes.js';

interface MarkProps {
  readonly className?: string | undefined;
  /** Width and height (any CSS length); 1 em by default. */
  readonly size?: number | string | undefined;
}

/** A right arrow for links and calls to action. Inside a link, wrap it with LinkArrow. */
export function Arrow({ className, size = '1em' }: MarkProps) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" className={cx('inline-block shrink-0', className)} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 8h10M9 4l4 4-4 4" />
    </svg>
  );
}

/** The mark of a link that leaves the app (an explorer, a document elsewhere). */
export function ExternalMark({ className, size = '1em' }: MarkProps) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" className={cx('inline-block shrink-0', className)} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 4.5h5.5V10M11.5 4.5 4.5 11.5" />
    </svg>
  );
}

/** A chevron for disclosures and selects: down when closed; rotate it (`rotate-180`) when open. */
export function Chevron({ className, size = '1em' }: MarkProps) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" className={cx('inline-block shrink-0', className)} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 6l4 4 4-4" />
    </svg>
  );
}

/** The three-bar mark of a menu button (icon-only below 768 px; the button carries the name "Menu"). */
export function MenuBars({ className, size = '1em', open = false }: MarkProps & { readonly open?: boolean }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" className={cx('inline-block shrink-0', className)} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round">
      {open ? <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" /> : <path d="M2.5 4h11M2.5 8h11M2.5 12h11" />}
    </svg>
  );
}

export type TriDirection = 'up' | 'down' | 'flat';

/** The triangle of a change: up, down, or a short bar when the change rounds to zero. */
export function Tri({ dir, className, size = '0.7em' }: MarkProps & { readonly dir: TriDirection }) {
  return (
    <svg viewBox="0 0 10 10" width={size} height={size} aria-hidden="true" focusable="false" className={cx('inline-block shrink-0', className)} fill="currentColor">
      {dir === 'up' ? <path d="M5 1.2 9.3 8.6H.7Z" /> : dir === 'down' ? <path d="M5 8.8.7 1.4h8.6Z" /> : <rect x="1" y="4.1" width="8" height="1.8" rx="0.4" />}
    </svg>
  );
}

/** The open mark of Exchange of AI: three bars of 9, 16 and 11 units. */
export function Mark({ className, size = '1em' }: MarkProps) {
  return (
    <svg viewBox="0 0 16 14" width={size} height={typeof size === 'number' ? (size * 14) / 16 : size} aria-hidden="true" focusable="false" className={cx('inline-block shrink-0', className)} fill="currentColor">
      <rect x="0" y="0" width="9" height="3.4" />
      <rect x="0" y="5.3" width="16" height="3.4" />
      <rect x="0" y="10.6" width="11" height="3.4" />
    </svg>
  );
}

/** The map and role symbols: data center, GPU or Mac at home, buyer, consent desk, Assurance Fund depositor, index feed. */
export type SymbolKind = 'dc' | 'local' | 'buyer' | 'desk' | 'lp' | 'feed';

export function Symbol({
  kind,
  className,
  size = 14,
  live = false,
}: {
  readonly kind: SymbolKind;
  readonly className?: string | undefined;
  /** Box size in px. */
  readonly size?: number | undefined;
  /** A magenta ring around the symbol: delivering now. */
  readonly live?: boolean | undefined;
}) {
  const c = size / 2;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true" focusable="false" className={cx('inline-block shrink-0 overflow-visible', className)}>
      {kind === 'dc' ? <rect x={c - 4} y={c - 4} width={8} height={8} fill="currentColor" /> : null}
      {kind === 'local' ? <circle cx={c} cy={c} r={4} fill="var(--a-surface)" stroke="currentColor" strokeWidth={1.75} /> : null}
      {kind === 'buyer' ? <path d={`M${c} ${c - 5}L${c + 5} ${c + 4}L${c - 5} ${c + 4}Z`} fill="currentColor" /> : null}
      {kind === 'desk' ? <path d={`M${c} ${c - 5}L${c + 5} ${c}L${c} ${c + 5}L${c - 5} ${c}Z`} fill="none" stroke="currentColor" strokeWidth={1.6} /> : null}
      {kind === 'lp' ? (
        <g fill="none" stroke="currentColor" strokeWidth={1.5}>
          <rect x={c - 4.5} y={c - 5} width={9} height={10} rx={1.5} />
          <path d={`M${c - 4.5} ${c + 1}H${c + 4.5}`} />
        </g>
      ) : null}
      {kind === 'feed' ? (
        <path d={`M${c - 5} ${c + 3}L${c - 2} ${c - 1}L${c + 1} ${c + 1}L${c + 5} ${c - 4}`} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
      ) : null}
      {live ? <circle cx={c} cy={c} r={7} fill="none" stroke="var(--a-live-mark)" strokeWidth={1.25} /> : null}
    </svg>
  );
}

/**
 * The text of a link that ends with an arrow: the last word and the arrow sit in one no-wrap span, so the
 * arrow never ends up alone on a line (docs/DESIGN.md §6.5). `external` draws the leave-the-app mark.
 */
export function LinkArrow({ children, external = false, className }: { readonly children: ReactNode; readonly external?: boolean; readonly className?: string }) {
  const mark = external ? <ExternalMark className="ml-1 align-[-0.125em]" /> : <Arrow className="ml-1 align-[-0.125em]" />;
  if (typeof children === 'string' || typeof children === 'number') {
    const text = String(children).trimEnd();
    const cut = text.lastIndexOf(' ');
    const head = cut >= 0 ? text.slice(0, cut + 1) : '';
    const last = cut >= 0 ? text.slice(cut + 1) : text;
    return (
      <span className={className}>
        {head}
        <span className="whitespace-nowrap">
          {last}
          {mark}
        </span>
      </span>
    );
  }
  // Rich children: keep the last child and the mark together when it is a plain string.
  const parts = Array.isArray(children) ? (children as readonly ReactNode[]) : [children];
  const tail = parts[parts.length - 1];
  if (parts.length > 1 && (typeof tail === 'string' || isValidElement(tail))) {
    return (
      <span className={className}>
        {parts.slice(0, -1).map((part, i) => (
          <Fragment key={i}>{part}</Fragment>
        ))}
        <span className="whitespace-nowrap">
          {tail}
          {mark}
        </span>
      </span>
    );
  }
  return (
    <span className={cx('whitespace-nowrap', className)}>
      {children}
      {mark}
    </span>
  );
}
