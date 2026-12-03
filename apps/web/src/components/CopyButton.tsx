/**
 * Copy to clipboard (docs/DESIGN.md §3.2): a small secondary button that says "Copied" for two seconds,
 * or, where the browser refuses the clipboard, that the text has to be selected by hand.
 */
import { useEffect, useState } from 'react';
import { buttonClass } from './atlas/classes.js';

export type CopyState = 'idle' | 'copied' | 'failed';

/** The clipboard surface copyText needs (navigator.clipboard in the browser). */
export interface ClipboardLike {
  writeText(text: string): Promise<void>;
}

/** Writes `text` to the clipboard; false when there is no clipboard or the browser refused. */
export async function copyText(text: string, clipboard: ClipboardLike | undefined = globalThis.navigator?.clipboard): Promise<boolean> {
  if (!clipboard || typeof clipboard.writeText !== 'function') return false;
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** The button's label in each state. */
export function copyLabel(state: CopyState, label: string): string {
  if (state === 'copied') return 'Copied';
  if (state === 'failed') return 'Select and copy';
  return label;
}

/**
 * `what` names the copied thing for screen readers ("Copy CapacityExchange address"), so a page with
 * many copy buttons does not offer a row of identical "Copy" buttons.
 */
export function CopyButton({ text, label = 'Copy', title, what }: { readonly text: string; readonly label?: string; readonly title?: string; readonly what?: string }) {
  const [state, setState] = useState<CopyState>('idle');
  useEffect(() => {
    if (state === 'idle') return undefined;
    const timer = setTimeout(() => setState('idle'), 2_000);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <button
      type="button"
      className={buttonClass('secondary', 'sm')}
      title={title ?? 'Copy to the clipboard'}
      aria-label={what && state === 'idle' ? `${label} ${what}` : undefined}
      aria-live="polite"
      onClick={() => void copyText(text).then((ok) => setState(ok ? 'copied' : 'failed'))}
    >
      {copyLabel(state, label)}
    </button>
  );
}
