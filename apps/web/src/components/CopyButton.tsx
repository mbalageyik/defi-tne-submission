/**
 * Copy to clipboard (docs/DESIGN.md §5): a small secondary button that says "Copied" for two seconds,
 * or, where the browser refuses the clipboard, that the text has to be selected by hand.
 */
import { useEffect, useState } from 'react';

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

export function CopyButton({ text, label = 'Copy', title }: { readonly text: string; readonly label?: string; readonly title?: string }) {
  const [state, setState] = useState<CopyState>('idle');
  useEffect(() => {
    if (state === 'idle') return undefined;
    const timer = setTimeout(() => setState('idle'), 2_000);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <button
      type="button"
      className="btn btn--small"
      title={title ?? 'Copy to the clipboard'}
      aria-live="polite"
      onClick={() => void copyText(text).then((ok) => setState(ok ? 'copied' : 'failed'))}
    >
      {copyLabel(state, label)}
    </button>
  );
}
