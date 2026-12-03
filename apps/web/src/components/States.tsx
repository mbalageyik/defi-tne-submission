/**
 * The states of docs/DESIGN.md §7: Empty (dashed box: what fills it and who does it), ErrorState
 * (critical rule, first line of the error, Retry), Notice (full-width explanation with actions) and
 * Loading (a caption; layout renders at once, no spinner).
 */
import type { ReactNode } from 'react';
import { explainError } from '../lib/errors.js';

export function Empty({ label, children }: { readonly label: string; readonly children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="label">{label}</div>
      {children ? <div className="empty__text">{children}</div> : null}
    </div>
  );
}

export function ErrorState({ label, error, onRetry }: { readonly label: string; readonly error: unknown; readonly onRetry?: () => void }) {
  const why = explainError(error);
  return (
    <div className="error-state" role="alert">
      <div className="label">{label}</div>
      <div className="error-state__text">{why.title}</div>
      {onRetry ? (
        <div className="notice__actions">
          <button type="button" className="btn btn--small" onClick={onRetry}>
            Retry
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function Loading({ chainId }: { readonly chainId: number }) {
  return <span className="caption">Reading chain {chainId}…</span>;
}

export function Notice({ kicker, title, children, actions }: { readonly kicker: string; readonly title: string; readonly children?: ReactNode; readonly actions?: ReactNode }) {
  return (
    <section className="notice">
      <div className="label">{kicker}</div>
      <h1 className="notice__title">{title}</h1>
      {children ? <div className="notice__body">{children}</div> : null}
      {actions ? <div className="notice__actions row">{actions}</div> : null}
    </section>
  );
}
