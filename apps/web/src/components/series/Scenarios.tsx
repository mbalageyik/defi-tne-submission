/**
 * The outcomes sheet of a series page (docs/DESIGN.md §4.3). Until a seller is settled it shows what
 * settlement would pay: the series' positions settled at 100%, 80% and 0% delivery by the contract's rule
 * (lib/scenarios.ts), each as a split bar of what was sold, delivered in ink and short hatched in caution,
 * with what the sellers are paid and what goes back to the holders; before anything is sold it works one
 * lot at the best ask, and says so. Once a seller is settled it shows what settlement paid instead: one
 * split bar per seller at its metered delivery, its payout and what went back to the holders, from the
 * settled positions on chain. Never a projection next to the real outcome. The rule is in the caption.
 */
import { notional as notionalOf, type ExchangeParams } from '@tne/sdk';
import { bpsText, countText, lotsText, moneyText, priceText } from '../../lib/format.js';
import { nameOf, type SeriesDetail } from '../../lib/market.js';
import { adderText, outcomeMode, outcomeText, scenarioPositions, settledOutcome, settlementScenarios, type Scenario, type SettledOutcome } from '../../lib/scenarios.js';
import { MINUS, NBSP } from '../atlas/tokens.js';
import { Empty } from '../States.js';
import { shortText } from './Settlement.js';
import { captionText, nameText } from './caption.js';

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

/** The settlement rule in one caption (DESIGN §6.8: prices in $/M dTok, one form). */
export function ruleText(params: Pick<ExchangeParams, 'primarySellerFeeBps' | 'adderAlphaBps' | 'adderFloor'>): string {
  return (
    `Sellers are paid what they delivered, less the ${bpsText(params.primarySellerFeeBps)} seller fee. Holders get the undelivered part back, plus an imbalance on each ` +
    `M${NBSP}dTok short of (spot ${MINUS} trade price, when positive) + ${adderText(params)} in $/M${NBSP}dTok, from the seller's collateral first, then the ` +
    'Assurance Fund up to its cap per claim.'
  );
}

export interface ScenariosProps {
  readonly detail: SeriesDetail;
  readonly symbol: string;
  /** Seller names (useNames), for the settled sellers. */
  readonly names?: ReadonlyMap<string, string> | undefined;
  readonly chainId?: number | undefined;
  /** Chain time now; default the time of the read. */
  readonly now?: bigint | undefined;
}

export function Scenarios({ detail, symbol, names, chainId, now = detail.now }: ScenariosProps) {
  const mode = outcomeMode(detail.sellers);
  if (mode !== 'would-pay') return <Paid detail={detail} symbol={symbol} names={names} chainId={chainId} />;
  return <WouldPay detail={detail} symbol={symbol} now={now} />;
}

function WouldPay({ detail, symbol, now }: { readonly detail: SeriesDetail; readonly symbol: string; readonly now: bigint }) {
  const { series, params, orders } = detail;
  const sold = scenarioPositions(detail.sellers).filter((p) => p.lots > 0n);
  // before anything is sold, one lot at the best ask; once delivery has started nothing more can be sold
  const bestAsk = now < series.start ? orders.bestAsk : undefined;
  const positions = sold.length > 0 ? sold : bestAsk ? [{ notional: notionalOf(bestAsk.price, 1n, series.lotDTok), lots: 1n }] : [];
  if (positions.length === 0) {
    return now < series.start ? (
      <Empty label="Nothing sold yet">
        No primary position and no resting ask to work an example from. Once a provider sells a lot, this shows what each delivery outcome pays.
      </Empty>
    ) : (
      <Empty label="Nothing sold">No primary lot was sold in this series, so its settlement pays nothing to anyone.</Empty>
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
          ? `The ${lotsText(lots)} sold in this series (${moneyText(positions.reduce((s, p) => s + p.notional, 0n))} paid into escrow), settled at three delivery outcomes:`
          : `Nothing sold yet: one lot bought at the best ask ${priceText(bestAsk!.price)}, settled at three delivery outcomes:`}
      </p>
      <ul className="flex flex-col gap-5">
        {scenarios.map((s) => (
          <li key={s.deliveredBps} className="min-w-0">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <span className="text-ui font-semibold text-fg">{outcomeText(s.deliveredBps)} delivered</span>
              <span className="text-ui text-fg-2">
                <span className="whitespace-nowrap">
                  to sellers <span className="font-semibold text-fg">{moneyText(s.toSellers)}</span>
                  {`${NBSP}·`}
                </span>{' '}
                <span className="whitespace-nowrap">
                  back to holders <span className={s.toHolders > 0n ? 'font-semibold text-caution' : 'font-semibold text-fg'}>{moneyText(s.toHolders)}</span>
                </span>
              </span>
            </div>
            <div className="mt-2">
              <SplitBar deliveredBps={s.deliveredBps} />
            </div>
            <p className="mt-1.5 text-caption text-fg-3">
              {captionText(
                s.toHolders > 0n
                  ? `refund ${moneyText(s.refund)} + imbalance ${moneyText(s.imbalance)} · ${moneyText(s.toHolders / lots)} a lot${held > 0n ? ` · your ${lotsText(held)}: ${moneyText(share(s))}` : ''}`
                  : `seller fee ${moneyText(s.sellerFee)} · nothing back: the compute was delivered`,
              )}
            </p>
          </li>
        ))}
      </ul>
      <p className="max-w-prose text-caption text-fg-2">
        {ruleText(params)} Spot is{' '}
        {spot !== null ? `the key's official index value, ${priceText(spot)} now` : "each seller's own trade price until the key has an index value"}. Amounts in {symbol};{' '}
        {countText(lots)}
        {NBSP}
        {lots === 1n ? 'lot' : 'lots'} counted.
      </p>
    </div>
  );
}

/** A settled seller's caption: where the money went, in words. */
export function paidCaption(o: SettledOutcome): string {
  const fee = `seller fee ${moneyText(o.sellerFee)}`;
  if (o.defaulted) return `no delivery report: settled as full delivery · ${fee}`;
  if (o.deliveredBps >= 10_000) return `${fee} · nothing back: the compute was delivered`;
  const sources = [`collateral ${moneyText(o.slashed)}`, ...(o.covered > 0n ? [`Assurance Fund ${moneyText(o.covered)}`] : [])].join(', ');
  return `refund ${moneyText(o.refund)} + imbalance ${moneyText(o.imbalance)} (paid by ${sources})${o.uncovered > 0n ? ` · ${moneyText(o.uncovered)} of it not covered` : ''} · ${fee}`;
}

function Paid({ detail, symbol, names, chainId }: { readonly detail: SeriesDetail; readonly symbol: string; readonly names: ReadonlyMap<string, string> | undefined; readonly chainId: number | undefined }) {
  const positions = detail.sellers.filter((s) => s.lots > 0n);
  const settled = positions.filter((s) => s.settled).map(settledOutcome);
  const waiting = positions.filter((s) => !s.settled);
  const name = (a: string): string => nameText((names && chainId !== undefined ? nameOf(names, chainId, a) : undefined) ?? `${a.slice(0, 6)}…${a.slice(-4)}`);
  const sum = (f: (o: SettledOutcome) => bigint): bigint => settled.reduce((s, o) => s + f(o), 0n);
  const lots = sum((o) => o.lots);
  const short = settled.some((o) => o.deliveredBps < 10_000 && !o.defaulted);

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <p className="text-ui text-fg-2">
        {waiting.length > 0
          ? `${settled.length} of ${positions.length} sellers settled so far: ${settled.length === 1 ? 'its' : 'their'} ${lotsText(lots)} sold for ${moneyText(sum((o) => o.notional))}, paid into escrow. Settlement paid ${settled.length === 1 ? 'it' : 'them'} `
          : `${lotsText(lots)} sold for ${moneyText(sum((o) => o.notional))}, paid into escrow. Settlement paid the ${settled.length === 1 ? 'seller' : 'sellers'} `}
        <span className="font-semibold text-fg">{moneyText(sum((o) => o.payout))}</span>
        {` after the ${bpsText(detail.params.primarySellerFeeBps)} seller fee and put `}
        <span className={sum((o) => o.toHolders) > 0n ? 'font-semibold text-caution' : 'font-semibold text-fg'}>{moneyText(sum((o) => o.toHolders))}</span>
        {` back for the holders, who redeem it pro rata. Amounts in ${symbol}.`}
      </p>
      <ul className="flex flex-col gap-5">
        {settled.map((o) => {
          const shortWords = o.defaulted ? undefined : shortText(o.deliveredBps);
          return (
            <li key={o.seller} className="min-w-0">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <span className="min-w-0 text-ui">
                  <span className="font-semibold text-fg">{name(o.seller)}</span>{' '}
                  <span className={shortWords ? 'whitespace-nowrap text-caution' : 'whitespace-nowrap text-fg-2'}>
                    {bpsText(o.deliveredBps)} delivered{shortWords ? `${NBSP}· ${shortWords}` : ''}
                  </span>
                </span>
                <span className="text-ui text-fg-2">
                  <span className="whitespace-nowrap">
                    paid <span className="font-semibold text-fg">{moneyText(o.payout)}</span>
                    {`${NBSP}·`}
                  </span>{' '}
                  <span className="whitespace-nowrap">
                    back to holders <span className={o.toHolders > 0n ? 'font-semibold text-caution' : 'font-semibold text-fg'}>{moneyText(o.toHolders)}</span>
                  </span>
                </span>
              </div>
              <div className="mt-2">
                <SplitBar deliveredBps={o.deliveredBps} />
              </div>
              <p className="mt-1.5 text-caption text-fg-3">{captionText(`${lotsText(o.lots)} · ${moneyText(o.notional)} sold · ${paidCaption(o)}`)}</p>
            </li>
          );
        })}
        {waiting.map((s) => (
          <li key={s.seller} className="min-w-0 border-t border-rule pt-3 text-ui text-fg-2">
            <span className="font-semibold text-fg">{name(s.seller)}</span> {captionText(`${lotsText(s.lots)} · not settled yet: its outcome follows its delivery report`)}
          </li>
        ))}
      </ul>
      {short ? <p className="max-w-prose text-caption text-fg-2">{ruleText(detail.params)} Delivery as each seller&apos;s signed delivery report states it.</p> : null}
    </div>
  );
}
