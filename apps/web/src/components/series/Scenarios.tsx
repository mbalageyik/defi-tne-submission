/**
 * What settlement would pay (docs/DESIGN.md §4.3): the series' positions settled at 100%, 80% and 0%
 * delivery by the contract's rule (lib/scenarios.ts), each as a split bar of what was sold, delivered in
 * ink and short hatched in caution, with what the sellers are paid and what goes back to the holders;
 * the formula in the caption. Before anything is sold it works one lot at the best ask, and says so.
 */
import { notional as notionalOf } from '@tne/sdk';
import { countText, lotsText, moneyText, priceText } from '../../lib/format.js';
import type { SeriesDetail } from '../../lib/market.js';
import { adderText, outcomeText, scenarioPositions, settlementScenarios, type Scenario } from '../../lib/scenarios.js';
import { MINUS } from '../atlas/tokens.js';
import { Empty } from '../States.js';

/** The short part of a bar: caution marks hatched over the caution wash (a shortfall is never a plain fill). */
const HATCH = 'bg-[repeating-linear-gradient(135deg,var(--a-caution-mark)_0_1.5px,var(--a-caution-wash)_1.5px_5px)]';

function SplitBar({ deliveredBps }: { readonly deliveredBps: number }) {
  const d = Math.min(100, Math.max(0, deliveredBps / 100));
  return (
    <div aria-hidden="true" className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-xs">
      {d > 0 ? <span className="h-full bg-fg" style={{ width: `${d}%` }} /> : null}
      {d < 100 ? <span className={`h-full outline outline-1 -outline-offset-1 outline-caution-mark ${HATCH}`} style={{ width: `${100 - d}%` }} /> : null}
    </div>
  );
}

export interface ScenariosProps {
  readonly detail: SeriesDetail;
  readonly symbol: string;
}

export function Scenarios({ detail, symbol }: ScenariosProps) {
  const { series, params, orders } = detail;
  const sold = scenarioPositions(detail.sellers).filter((p) => p.lots > 0n);
  const bestAsk = orders.bestAsk;
  const positions = sold.length > 0 ? sold : bestAsk ? [{ notional: notionalOf(bestAsk.price, 1n, series.lotDTok), lots: 1n }] : [];
  if (positions.length === 0) {
    return (
      <Empty label="Nothing sold yet">
        No primary position and no resting ask to work an example from. Once a provider sells a lot, this shows what each delivery outcome pays.
      </Empty>
    );
  }
  const ref = detail.reference;
  const spot = ref && ref.source === 'index' && ref.price > 0n ? ref.price : null;
  const scenarios = settlementScenarios({ positions, lotDTok: series.lotDTok, spot, params });
  const lots = positions.reduce((s, p) => s + p.lots, 0n);
  const held = detail.account?.units ?? 0n;
  const share = (s: Scenario): bigint => (lots > 0n ? (s.toHolders * held) / lots : 0n);

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <p className="text-ui text-fg-2">
        {sold.length > 0
          ? `The ${lotsText(lots)} sold in this series, ${moneyText(positions.reduce((s, p) => s + p.notional, 0n))} in escrow, if the sellers deliver:`
          : `Nothing sold yet: one lot bought at the best ask ${priceText(bestAsk!.price)}, if its seller delivers:`}
      </p>
      <ul className="flex flex-col gap-5">
        {scenarios.map((s) => (
          <li key={s.deliveredBps} className="min-w-0">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <span className="text-ui font-semibold text-fg">{outcomeText(s.deliveredBps)} delivered</span>
              <span className="text-ui text-fg-2">
                to sellers <span className="font-semibold text-fg">{moneyText(s.toSellers)}</span> · back to holders{' '}
                <span className={s.toHolders > 0n ? 'font-semibold text-caution' : 'font-semibold text-fg'}>{moneyText(s.toHolders)}</span>
              </span>
            </div>
            <div className="mt-2">
              <SplitBar deliveredBps={s.deliveredBps} />
            </div>
            <p className="mt-1.5 text-caption text-fg-3">
              {s.toHolders > 0n
                ? `refund ${moneyText(s.refund)} + imbalance ${moneyText(s.imbalance)} · ${moneyText(s.toHolders / lots)} a lot${held > 0n ? ` · your ${lotsText(held)}: ${moneyText(share(s))}` : ''}`
                : `seller fee ${moneyText(s.sellerFee)} · nothing back: the compute was delivered`}
            </p>
          </li>
        ))}
      </ul>
      <p className="max-w-prose text-caption text-fg-2">
        Sellers are paid what they delivered, less the {(params.primarySellerFeeBps / 100).toFixed(2)}% seller fee. Holders get the undelivered part back plus an imbalance of
        (spot {MINUS} trade price, when positive) + {adderText(params)} per million dTok short, from the seller&apos;s collateral first, then the Assurance Fund up to its cap per
        claim. Spot is {spot !== null ? `the key's official index value, ${priceText(spot)} now` : "each seller's own trade price until the key has an index value"}. In amounts of{' '}
        {symbol}; {countText(lots)} {lots === 1n ? 'lot' : 'lots'} counted.
      </p>
    </div>
  );
}
