/**
 * The states of docs/DESIGN.md §5: Empty (an inset well: what fills it and who does it), ErrorState
 * (an alert with a 2 px down rule, the first line of the explained error, Retry), Notice (a ruled block
 * with the network's kicker, the title, what to run and actions) and Loading ("Reading chain {id}…": the
 * layout renders at once, no spinner).
 */
import { Fragment, type ReactNode } from 'react';
import { explainError } from '../lib/errors.js';
import { buttonClass, cx, INSET } from './atlas/classes.js';

/**
 * A shell command in running text (`pnpm --filter @tne/contracts run deploy`): one `<code>` whose words
 * never break inside, so a line ends between words and never at the hyphens of a flag ("pnpm -" over
 * "-filter"); a short command stays whole. Copying it gives the command as written.
 */
export function Command({ children }: { readonly children: string }) {
  // a short command ("pnpm dev") stays on one line; a long one breaks between its words
  if (children.length <= 24) return <code className="whitespace-nowrap">{children}</code>;
  return (
    <code>
      {children.split(' ').map((word, i) => (
        <Fragment key={i}>
          {i > 0 ? ' ' : null}
          <span className="whitespace-nowrap">{word}</span>
        </Fragment>
      ))}
    </code>
  );
}

/** Inline code and links inside the running text of a state. */
const RICH = '[&_a]:text-fg [&_a]:underline [&_a]:decoration-rule-2 [&_a]:underline-offset-4 hover:[&_a]:decoration-fg [&_code]:break-code [&_code]:rounded-xs [&_code]:bg-inset [&_code]:px-1 [&_code]:font-mono [&_code]:text-caption [&_code]:text-fg';

export function Empty({ label, children }: { readonly label: string; readonly children?: ReactNode }) {
  return (
    <div className={cx(INSET, 'p-5')}>
      <div className="type-label text-fg-3">{label}</div>
      {children ? <div className={cx('mt-2 max-w-prose text-ui text-fg-2', RICH)}>{children}</div> : null}
    </div>
  );
}

export function ErrorState({ label, error, onRetry }: { readonly label: string; readonly error: unknown; readonly onRetry?: () => void }) {
  const why = explainError(error);
  return (
    <div className="border-l-2 border-down py-1 pl-4" role="alert">
      <div className="type-label text-down">{label}</div>
      <div className="mt-1 max-w-prose text-ui text-fg">{why.title}</div>
      {onRetry ? (
        <div className="mt-3">
          <button type="button" className={buttonClass('secondary', 'sm')} onClick={onRetry}>
            Retry
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function Loading({ chainId }: { readonly chainId: number }) {
  return <span className="text-caption text-fg-3">Reading chain {chainId}…</span>;
}

export interface NoticeProps {
  readonly kicker: string;
  readonly title: string;
  readonly children?: ReactNode;
  readonly actions?: ReactNode;
  /** 1 when the notice is the whole page (its title is the page's h1), 2 inside a page that has its own. */
  readonly level?: 1 | 2;
}

export function Notice({ kicker, title, children, actions, level = 1 }: NoticeProps) {
  const Heading = level === 1 ? 'h1' : 'h2';
  return (
    <section className="border-t border-fg pt-5">
      <div className="type-label text-fg-3">{kicker}</div>
      <Heading className={cx('mt-3 type-display text-fg', level === 1 ? 'text-h1' : 'text-h3')}>{title}</Heading>
      {children ? <div className={cx('mt-4 flex max-w-prose flex-col gap-3 text-ui text-fg-2', RICH)}>{children}</div> : null}
      {actions ? <div className="mt-5 flex flex-wrap items-center gap-2">{actions}</div> : null}
    </section>
  );
}
