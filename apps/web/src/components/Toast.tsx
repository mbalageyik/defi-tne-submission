/**
 * Toasts (docs/DESIGN.md §5, §7): a polite live region at the bottom right (full width on phones); a
 * failed transaction is an alert, announced at once. Pending and failed toasts stay until replaced or
 * closed; confirmed and info toasts leave after 8 s.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

export type ToastKind = 'pending' | 'ok' | 'error' | 'info';

export interface ToastInput {
  readonly kind: ToastKind;
  readonly title: string;
  readonly body?: string | undefined;
  /** Raw detail under a "Details" disclosure (failed transactions). */
  readonly detail?: string | undefined;
  /** Transaction hash, shown short with an explorer link when `href` is set. */
  readonly hash?: string | undefined;
  readonly href?: string | null | undefined;
}

export interface ToastData extends ToastInput {
  readonly id: number;
}

export interface ToastApi {
  push(toast: ToastInput): number;
  update(id: number, toast: ToastInput): void;
  dismiss(id: number): void;
}

const ToastContext = createContext<ToastApi | null>(null);

const KIND_LABEL: Readonly<Record<ToastKind, string>> = {
  pending: 'Pending',
  ok: 'Confirmed',
  error: 'Failed',
  info: 'Note',
};

const AUTO_DISMISS_MS = 8_000;
/** Toasts kept on screen at once; the oldest leave first. */
const MAX_TOASTS = 5;

/** Confirmed and info toasts leave on their own; pending and failed ones stay until replaced or closed. */
export const autoDismisses = (kind: ToastKind): boolean => kind === 'ok' || kind === 'info';

/** The list after showing `toast` as `id`: replaced in place when `id` is on screen, else added last. */
export function placeToast(list: readonly ToastData[], id: number, toast: ToastInput): readonly ToastData[] {
  return list.some((t) => t.id === id)
    ? list.map((t) => (t.id === id ? { ...toast, id } : t))
    : [...list.slice(-(MAX_TOASTS - 1)), { ...toast, id }];
}

export function ToastProvider({ children }: { readonly children: ReactNode }) {
  const [toasts, setToasts] = useState<readonly ToastData[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer) clearTimeout(timer);
    timers.current.delete(id);
    setToasts((list) => list.filter((t) => t.id !== id));
  }, []);

  const schedule = useCallback(
    (id: number, kind: ToastKind) => {
      const old = timers.current.get(id);
      if (old) clearTimeout(old);
      timers.current.delete(id);
      if (autoDismisses(kind)) timers.current.set(id, setTimeout(() => dismiss(id), AUTO_DISMISS_MS));
    },
    [dismiss],
  );

  const push = useCallback(
    (toast: ToastInput) => {
      const id = nextId.current++;
      setToasts((list) => placeToast(list, id, toast));
      schedule(id, toast.kind);
      return id;
    },
    [schedule],
  );

  const update = useCallback(
    (id: number, toast: ToastInput) => {
      setToasts((list) => placeToast(list, id, toast));
      schedule(id, toast.kind);
    },
    [schedule],
  );

  useEffect(() => {
    const all = timers.current;
    return () => {
      for (const timer of all.values()) clearTimeout(timer);
      all.clear();
    };
  }, []);

  const api = useMemo<ToastApi>(() => ({ push, update, dismiss }), [push, update, dismiss]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <ToastRegion toasts={toasts} onDismiss={dismiss} />
    </ToastContext.Provider>
  );
}

export function useToasts(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error('useToasts must be used inside <ToastProvider>');
  return api;
}

export function ToastRegion({ toasts, onDismiss }: { readonly toasts: readonly ToastData[]; readonly onDismiss: (id: number) => void }) {
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        // A failure interrupts (role alert); pending, confirmed and notes wait for a pause (the polite region).
        <div key={t.id} className={`toast toast--${t.kind}`} role={t.kind === 'error' ? 'alert' : undefined}>
          <div className="toast__head">
            <span className="toast__title">{KIND_LABEL[t.kind]}</span>
            <button type="button" className="toast__close" onClick={() => onDismiss(t.id)} aria-label="Close notification">
              Close
            </button>
          </div>
          <div className="toast__body">{t.title}</div>
          {t.body ? <div className="toast__meta caption">{t.body}</div> : null}
          {t.hash ? (
            <div className="toast__meta caption">
              {t.href ? (
                <a href={t.href} target="_blank" rel="noreferrer">
                  {shortHash(t.hash)} ↗
                </a>
              ) : (
                <span title={t.hash}>tx {shortHash(t.hash)}</span>
              )}
            </div>
          ) : null}
          {t.detail && t.detail !== t.title ? (
            <details>
              <summary>Details</summary>
              {t.detail}
            </details>
          ) : null}
        </div>
      ))}
    </div>
  );
}

const shortHash = (hash: string): string => (hash.length > 14 ? `${hash.slice(0, 6)}…${hash.slice(-4)}` : hash);
