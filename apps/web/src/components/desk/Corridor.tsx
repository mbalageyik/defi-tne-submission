/**
 * Price corridor (docs/DESIGN.md §9.6): floor, ceiling and the ask on one scale from 0 to the face
 * value, with the stolen-inventory minimum when the slice index has an official value. The corridor
 * is what both sides do at least as well as their alternative: the seller's floor (best alternative
 * grossed up by the seller fee) and the buyer's ceiling (face less what the provider still bills, net
 * of the buyer fee).
 */
import { SALE_MODE_LABELS } from '@tne/sdk';
import type { CorridorView } from '../../lib/desk.js';
import { moneyText } from '../../lib/format.js';

export function CorridorBar({ view, symbol, askKind = 'posted' }: { readonly view: CorridorView; readonly symbol: string; readonly askKind?: 'posted' | 'transacted' }) {
  const mode = SALE_MODE_LABELS[view.mode as keyof typeof SALE_MODE_LABELS] ?? `mode ${view.mode}`;
  const width = Math.max(0, view.ceilingPct - view.floorPct);
  return (
    <figure className="corridor" aria-label={`Price corridor in ${mode} mode`}>
      <div className="corridor__track">
        {view.empty ? null : <span className="corridor__band" style={{ left: `${view.floorPct}%`, width: `${width}%` }} title="the corridor: asks the desk accepts" />}
        <span className="corridor__mark corridor__mark--floor" style={{ left: `${view.floorPct}%` }} title={`floor ${moneyText(view.floor)}`} />
        <span className="corridor__mark corridor__mark--ceiling" style={{ left: `${view.ceilingPct}%` }} title={`ceiling ${moneyText(view.ceiling)}`} />
        {view.minAskPct !== null ? (
          <span className="corridor__mark corridor__mark--min" style={{ left: `${view.minAskPct}%` }} title={`stolen-inventory minimum ${moneyText(view.minAsk ?? 0n)}`} />
        ) : null}
        {view.askPct !== null ? (
          <span className={`corridor__ask corridor__ask--${askKind}${view.askOk === false ? ' is-out' : ''}`} style={{ left: `${view.askPct}%` }} title={`ask ${moneyText(view.ask ?? 0n)}`} />
        ) : null}
      </div>
      <div className="corridor__scale mono faint">
        <span>0</span>
        <span>face {moneyText(view.face)}</span>
      </div>
      <figcaption className="corridor__legend">
        <span>
          <span className="label">Floor</span> <span className="num">{moneyText(view.floor)}</span>
        </span>
        <span>
          <span className="label">Ceiling</span> <span className="num">{moneyText(view.ceiling)}</span>
        </span>
        {view.ask !== null ? (
          <span>
            <span className="label">Ask</span>{' '}
            <span className={`num tone-${askKind}`}>{moneyText(view.ask)}</span>
            {view.askOk === false ? <span className="tone-critical"> · outside</span> : null}
          </span>
        ) : null}
        {view.minAsk !== null ? (
          <span title="40% of the official slice index value, per $1 of face">
            <span className="label">Stolen-inventory min</span> <span className="num">{moneyText(view.minAsk)}</span>
          </span>
        ) : null}
        <span className="faint">
          {mode} mode · {symbol}
          {view.empty ? ' · empty: the floor is above the ceiling' : ''}
        </span>
      </figcaption>
    </figure>
  );
}
