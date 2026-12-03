/** The "Demo activity" line shown wherever trades and makers appear (lib/disclosure.ts). */
import { activityDisclosure } from '../lib/disclosure.js';

export function ActivityNote({ chainId }: { readonly chainId: number }) {
  const text = activityDisclosure(chainId);
  if (!text) return null;
  return (
    <p className="activity-note">
      <span className="activity-note__label">Demo activity</span> {text}
    </p>
  );
}
