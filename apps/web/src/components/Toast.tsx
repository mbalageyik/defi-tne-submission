/**
 * Toasts (docs/DESIGN.md §3.2, §7): a polite live region at the bottom right (full width on phones); a
 * failed transaction is an alert, announced at once. Pending and failed toasts stay until replaced or
 * closed; confirmed and info toasts leave after 8 s.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { buttonClass, cx, PANEL } from './atlas/classes.js';
import { Chevron, ExternalMark } from './atlas/icons.js';
import { StatusDot, type StatusTone } from './atlas/StatusDot.js';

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

/** The dot of each kind: pending live (pulsing), confirmed up, failed down, a note muted. */
const KIND_DOT: Readonly<Record<ToastKind, StatusTone>> = { pending: 'live', ok: 'up', error: 'down', info: 'muted' };

export function ToastRegion({ toasts, onDismiss }: { readonly toasts: readonly ToastData[]; readonly onDismiss: (id: number) => void }) {
  return (
    <div className="pointer-events-none fixed inset-x-3 bottom-3 z-50 flex flex-col gap-2 md:inset-x-auto md:bottom-6 md:right-6 md:w-90" role="status" aria-live="polite">
      {toasts.map((t) => (
        // A failure interrupts (role alert); pending, confirmed and notes wait for a pause (the polite region).
        <div key={t.id} className={cx(PANEL, 'pointer-events-auto p-4 shadow-pop')} role={t.kind === 'error' ? 'alert' : undefined}>
          <div className="flex items-center justify-between gap-3">
            <StatusDot tone={KIND_DOT[t.kind]} pulse={t.kind === 'pending'} label={<span className="type-label">{KIND_LABEL[t.kind]}</span>} />
            <button type="button" className={cx(buttonClass('ghost', 'sm'), '-my-1 -mr-2 px-2 text-fg-2')} onClick={() => onDismiss(t.id)} aria-label="Close notification">
              Close
            </button>
          </div>
          <div className="mt-2 break-words text-ui text-fg">{t.title}</div>
          {t.body ? <div className="mt-1 text-caption text-fg-2">{t.body}</div> : null}
          {t.hash ? (
            <div className="mt-1 text-caption text-fg-2">
              {t.href ? (
                <a
                  href={t.href}
                  target="_blank"
                  rel="noreferrer"
                  title={t.hash}
                  className="inline-flex items-center gap-1 text-fg underline decoration-rule-2 underline-offset-4 hover:decoration-fg max-md:min-h-11 pointer-coarse:min-h-11"
                >
                  <span className="font-mono">{shortHash(t.hash)}</span>
                  <ExternalMark />
                </a>
              ) : (
                <span title={t.hash}>
                  tx <span className="font-mono">{shortHash(t.hash)}</span>
                </span>
              )}
            </div>
          ) : null}
          {t.detail && t.detail !== t.title ? (
            <details className="group mt-2 text-caption text-fg-2">
              <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-fg max-md:min-h-11 pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
                Details
                <Chevron className="text-fg-3 transition-transform duration-200 ease-atlas group-open:rotate-180" />
              </summary>
              <div className="mt-1 max-h-40 overflow-y-auto break-code font-mono">{t.detail}</div>
            </details>
          ) : null}
        </div>
      ))}
    </div>
  );
}

const shortHash = (hash: string): string => (hash.length > 14 ? `${hash.slice(0, 6)}…${hash.slice(-4)}` : hash);
