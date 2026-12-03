/**
 * Small value renderers shared by tables and stats (docs/DESIGN.md §3.2, §6.8): the honest em dash for a
 * missing value (its reason as the title, and read out instead of "dash"), prices in ink (a price says
 * what it is in its label, never by colour), account names with their address as title.
 */
import { shortAddress } from '@tne/sdk';
import { priceText } from '../lib/format.js';

/** The em dash in the label colour, titled with why the value is missing; screen readers hear the reason. */
export function Missing({ why }: { readonly why: string }) {
  return (
    <span className="text-fg-3" title={why}>
      <span aria-hidden="true">—</span>
      <span className="sr-only">{why}</span>
    </span>
  );
}

/**
 * A DGT price ($/M dTok, 3 dp) in ink, in the size of its context. `kind` stays for the callers: a
 * resting order (posted) and a print (transacted) say what they are in their labels.
 */
export function Price({ value, kind, why = 'no price' }: { readonly value: bigint | null | undefined; readonly kind: 'transacted' | 'posted'; readonly why?: string }) {
  if (value === null || value === undefined) return <Missing why={why} />;
  return (
    <span className="whitespace-nowrap tabular-nums text-fg" data-kind={kind}>
      {priceText(value)}
    </span>
  );
}

/** An account: its display name when known, else the short address; the full address is the title. */
export function Account({ address, name, you }: { readonly address: string; readonly name?: string | undefined; readonly you?: boolean }) {
  return (
    <span title={address}>
      {name ?? <span className="font-mono">{shortAddress(address)}</span>}
      {you ? <span className="text-fg-3"> · you</span> : null}
    </span>
  );
}
