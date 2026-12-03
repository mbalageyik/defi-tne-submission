/**
 * Small value renderers shared by tables and stats: the honest em dash for a missing value, prices in
 * the transacted (signal) or posted (accent) tone, account names with their address as title.
 */
import { shortAddress } from '@tne/sdk';
import { priceText } from '../lib/format.js';

/**
 * The em dash in --ghost, with a title saying why the value is missing; screen readers hear the
 * reason instead of "dash".
 */
export function Missing({ why }: { readonly why: string }) {
  return (
    <span className="ghost" title={why}>
      <span aria-hidden="true">—</span>
      <span className="visually-hidden">{why}</span>
    </span>
  );
}

/** A DGT price ($/M dTok, 3 dp): `transacted` for prints, `posted` for resting orders. */
export function Price({ value, kind, why = 'no price' }: { readonly value: bigint | null | undefined; readonly kind: 'transacted' | 'posted'; readonly why?: string }) {
  if (value === null || value === undefined) return <Missing why={why} />;
  return <span className={`num ${kind === 'transacted' ? 'tone-transacted' : 'tone-posted'}`}>{priceText(value)}</span>;
}

/** An account: its display name when known, else the short address; the full address is the title. */
export function Account({ address, name, you }: { readonly address: string; readonly name?: string | undefined; readonly you?: boolean }) {
  return (
    <span title={address}>
      {name ?? <span className="addr">{shortAddress(address)}</span>}
      {you ? <span className="faint"> · you</span> : null}
    </span>
  );
}
