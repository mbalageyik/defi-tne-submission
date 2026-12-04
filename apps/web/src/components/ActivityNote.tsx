/** The "Demo activity" line shown wherever trades and makers appear (lib/disclosure.ts): a hollow dot, the label, the sentence. */
import { activityDisclosure } from '../lib/disclosure.js';
import { StatusDot } from './atlas/StatusDot.js';

export function ActivityNote({ chainId }: { readonly chainId: number }) {
  const text = activityDisclosure(chainId);
  if (!text) return null;
  return (
    <p className="max-w-none text-caption text-fg-2">
      <StatusDot tone="muted" hollow label={<span className="type-label text-fg-3">Demo activity</span>} className="mr-2 align-baseline" /> {text}
    </p>
  );
}
