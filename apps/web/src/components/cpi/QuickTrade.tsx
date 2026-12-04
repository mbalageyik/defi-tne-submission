/**
 * Quick trade on an index key's page (docs/DESIGN.md §4.4): buy or sell lots of one of the key's open series
 * in two clicks, against the best resting order, with the same rules as the series' ticket (lib/ticket.ts
 * planBuy / planSell: the fee, the balance, the seller's collateral, the primary price floor, the delivery
 * window). The series defaults to the soonest one with an order to take; Advanced opens that series' full
 * trade screen on the same side (`/series/:id?side=buy|sell`) for limit orders, the book and the chart.
 */
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { capacityExchangeAbi, capacityTokenAbi, keyLabel, mockUsdcAbi, seriesNameOfTicker, Source } from '@tne/sdk';
import type { BookOrder } from '../../lib/book.js';
import { useChainNow } from '../../lib/clock.js';
import { useDeployed } from '../../lib/deployedContext.js';
import { countText, lotsText, moneyText, priceText } from '../../lib/format.js';
import { parseIntegerInput } from '../../lib/input.js';
import type { SeriesRow } from '../../lib/market.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { useMarket, useSeriesDetail, useTokenSymbol } from '../../lib/queries.js';
import { planBuy, planSell, type TicketDecision, type TicketEnv } from '../../lib/ticket.js';
import type { TxPlan, TxStep } from '../../lib/tx.js';
import { buttonClass, cx, FIELD, FIELD_LABEL, PANEL, SEGMENT, SEGMENT_ITEM } from '../atlas/classes.js';
import { LinkArrow } from '../atlas/icons.js';
import { SeriesMark } from '../atlas/SeriesMark.js';
import { AmountInput } from '../AmountInput.js';
import { TxButton } from '../TxButton.js';
import { Missing } from '../Value.js';

export type QuickSide = 'buy' | 'sell';

/** Series of the key that still trade, soonest start first. */
export function tradableSeriesOf(rows: readonly SeriesRow[], label: string): SeriesRow[] {
  return rows
    .filter((r) => (r.phase === 'trading' || r.phase === 'delivering') && keyLabel(r.series.grade, r.series.region, r.series.dataClass) === label)
    .sort((a, b) => (a.series.start < b.series.start ? -1 : a.series.start > b.series.start ? 1 : Number(a.id - b.id)));
}

/** The series a quick trade starts on: the soonest one with an order on the side to take, else the soonest. */
export function defaultSeries(rows: readonly SeriesRow[], side: QuickSide): SeriesRow | undefined {
  return rows.find((r) => (side === 'buy' ? r.bestAsk !== null : r.bestBid !== null)) ?? rows[0];
}

/** The steps a taker order needs: approvals first, then the buy or the sell itself. */
export function takeTxPlan(
  protocol: DeployedProtocol,
  decision: TicketDecision,
  order: { readonly side: QuickSide; readonly ask?: BookOrder | undefined; readonly bid?: BookOrder | undefined; readonly lots: bigint; readonly source: number; readonly symbol: string },
): TxPlan | null {
  if (!decision.ok) return null;
  const { exchange, usdc, token } = protocol.addresses;
  const steps: TxStep[] = [];
  for (const step of decision.steps) {
    if (step === 'approve-token') {
      steps.push({
        label: `Approve ${moneyText(decision.approveAmount!)} ${order.symbol}`,
        request: { address: usdc, abi: mockUsdcAbi, functionName: 'approve', args: [exchange, decision.approveAmount!] },
      });
    } else if (step === 'approve-units') {
      steps.push({
        label: 'Approve the market contract to move your units',
        request: { address: token, abi: capacityTokenAbi, functionName: 'setApprovalForAll', args: [exchange, true] },
      });
    } else if (order.side === 'buy' && order.ask) {
      steps.push({
        label: `Buy ${lotsText(order.lots)} from ask #${order.ask.id}`,
        request: { address: exchange, abi: capacityExchangeAbi, functionName: 'buy', args: [order.ask.id, order.lots, decision.figures.total!] },
      });
    } else if (order.side === 'sell' && order.bid) {
      steps.push({
        label: `Sell ${lotsText(order.lots)} into bid #${order.bid.id}`,
        request: { address: exchange, abi: capacityExchangeAbi, functionName: 'sell', args: [order.bid.id, order.lots, order.source] },
      });
    }
  }
  return steps.length > 0 ? { steps } : null;
}

export function QuickTrade({ label }: { readonly label: string }) {
  const protocol = useDeployed();
  const { address } = useAccount();
  const symbol = useTokenSymbol(protocol);
  const clock = useChainNow(protocol.chainId, 5_000);
  const market = useMarket(protocol);
  const [side, setSide] = useState<QuickSide>('buy');
  const [picked, setPicked] = useState<bigint | undefined>(undefined);
  const [lotsInput, setLotsInput] = useState('1');

  const rows = useMemo(() => tradableSeriesOf(market.data?.rows ?? [], label), [market.data, label]);
  const target = rows.find((r) => r.id === picked) ?? defaultSeries(rows, side);
  const detailQuery = useSeriesDetail(protocol, target?.id, address);
  const d = detailQuery.data && target && detailQuery.data.id === target.id ? detailQuery.data : undefined;

  const now = d && d.now > clock ? d.now : clock;
  const mine = (o: BookOrder): boolean => address !== undefined && o.maker.toLowerCase() === address.toLowerCase();
  const primaryClosed = d ? now >= d.series.start : false;
  const ask = d ? (d.orders.asks.find((o) => !mine(o) && (!primaryClosed || o.source === Source.Resale)) ?? undefined) : undefined;
  const bid = d ? (d.orders.bids.find((o) => !mine(o)) ?? undefined) : undefined;
  // a holder sells what it holds (resale); a provider that may sell the series sells new capacity (primary)
  const source = d?.account && d.account.units > 0n ? Source.Resale : d?.account?.eligible && !primaryClosed ? Source.Primary : Source.Resale;
  const lots = parseIntegerInput(lotsInput);

  const decision: TicketDecision | undefined = useMemo(() => {
    if (!d) return undefined;
    const env: TicketEnv = { now, series: d.series, params: d.params, paused: d.paused, account: d.account, tokenSymbol: symbol, reference: d.reference, makers: d.makers };
    return side === 'buy' ? planBuy(env, ask, lots.value) : planSell(env, bid, lots.value, source);
    // the inputs that change the decision
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d, side, ask, bid, lots.value, source, symbol, now]);
  const plan = d && decision && lots.value !== undefined ? takeTxPlan(protocol, decision, { side, ask, bid, lots: lots.value, source, symbol }) : null;
  const order = side === 'buy' ? ask : bid;
  const approve = (decision?.steps.length ?? 0) > 1;
  const actLabel = side === 'buy' ? (approve ? 'Approve and buy now' : 'Buy now') : approve ? 'Approve and sell now' : 'Sell now';
  const f = decision?.figures;
  const advanced = target ? `/series/${target.id}?side=${side}` : '/markets';

  let reason: string | undefined;
  if (market.isError) reason = 'Could not read the market';
  else if (!market.data) reason = `Reading chain ${protocol.chainId}…`;
  else if (rows.length === 0) reason = 'No series of this key trades now: the keeper lists the next ones ahead of time';
  else if (!d) reason = detailQuery.isError ? 'Could not read the series' : `Reading chain ${protocol.chainId}…`;
  else if (!order) reason = side === 'buy' ? 'No ask to buy from in this series: place a bid in Advanced' : 'No bid to sell into in this series: place an ask in Advanced';
  else reason = decision && !decision.ok ? decision.reason : undefined;

  return (
    <section aria-label="Quick trade" className={cx(PANEL, 'min-w-0 p-5')}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-ui font-semibold text-fg">Quick trade</h2>
        <Link to={advanced} className={cx(buttonClass('ghost', 'sm'), 'no-underline hover:no-underline')} aria-label={`Advanced: open the full trade screen${target ? ` of ${seriesNameOfTicker(target.ticker)?.full ?? target.ticker}` : ''}`}>
          <LinkArrow>Advanced</LinkArrow>
        </Link>
      </div>

      <div role="group" aria-label="Side" className={cx(SEGMENT, 'mt-3 flex w-full')}>
        {(['buy', 'sell'] as const).map((s) => (
          <button key={s} type="button" aria-pressed={side === s} className={cx(SEGMENT_ITEM, 'flex-1')} onClick={() => setSide(s)}>
            {s === 'buy' ? 'Buy' : 'Sell'}
          </button>
        ))}
      </div>

      <div className="mt-4 min-w-0">
        <label htmlFor="quick-series" className={FIELD_LABEL}>
          Series to trade
        </label>
        <select
          id="quick-series"
          className={cx(FIELD, 'w-full pr-8')}
          value={target ? String(target.id) : ''}
          disabled={rows.length === 0}
          onChange={(e) => setPicked(BigInt(e.target.value))}
        >
          {rows.length === 0 ? <option value="">No open series</option> : null}
          {rows.map((r) => {
            const n = seriesNameOfTicker(r.ticker);
            return (
              <option key={String(r.id)} value={String(r.id)}>
                {n ? `${n.title} · ${n.when}` : r.ticker}
              </option>
            );
          })}
        </select>
      </div>

      <div className="mt-3 flex items-center gap-3">
        {target ? <SeriesMark grade={target.series.grade} window={target.series.window} size={28} /> : null}
        <div className="min-w-0 text-caption">
          <div className="text-fg-3">{side === 'buy' ? 'Best ask' : 'Best bid'}</div>
          <div className="text-ui">
            {order ? (
              <>
                <span className={side === 'buy' ? 'text-down' : 'text-up'}>{priceText(order.price)}</span>
                <span className="text-fg-3">{` /M dTok · ${lotsText(order.remaining)} available`}</span>
              </>
            ) : (
              <Missing why={side === 'buy' ? 'no ask to take' : 'no bid to take'} />
            )}
          </div>
        </div>
      </div>

      <div className="mt-4">
        <AmountInput label="Lots to trade" mode="integer" value={lotsInput} onChange={setLotsInput} unit={lots.value === 1n ? 'lot' : 'lots'} onMax={order ? () => setLotsInput(String(order.remaining)) : undefined} />
      </div>

      <dl className="mt-4 flex flex-col gap-1.5 text-caption">
        <div className="flex justify-between gap-3">
          <dt className="text-fg-3">{side === 'buy' ? 'You pay (max)' : 'You receive'}</dt>
          <dd className="text-ui font-semibold tabular-nums text-fg">
            {f?.total !== undefined ? `${moneyText(f.total)} ${symbol}` : f?.proceeds !== undefined ? `${moneyText(f.proceeds)} ${symbol}` : '—'}
          </dd>
        </div>
        {f?.fee !== undefined ? (
          <div className="flex justify-between gap-3">
            <dt className="text-fg-3">{`Fee ${((f.feeBps ?? 0) / 100).toFixed(2)}%`}</dt>
            <dd className="tabular-nums text-fg-2">{moneyText(f.fee)}</dd>
          </div>
        ) : null}
        {d?.account ? (
          <div className="flex justify-between gap-3">
            <dt className="text-fg-3">{side === 'buy' ? 'Balance' : 'You hold'}</dt>
            <dd className="tabular-nums text-fg-2">{side === 'buy' ? `${moneyText(d.account.balance)} ${symbol}` : `${countText(d.account.units)} ${d.account.units === 1n ? 'lot' : 'lots'}`}</dd>
          </div>
        ) : null}
      </dl>

      <div className="mt-4 flex flex-col gap-2">
        <TxButton protocol={protocol} plan={plan} label={actLabel} reason={reason} variant={side === 'buy' ? 'primary' : 'ink'} block onDone={(ok) => (ok ? setLotsInput('1') : undefined)} />
        <Link to={advanced} className="text-center text-caption text-fg-3 underline decoration-rule-2 underline-offset-4 hover:text-fg hover:decoration-fg">
          Limit orders, the book and the chart: Advanced
        </Link>
      </div>
    </section>
  );
}
