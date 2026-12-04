/**
 * The top bar of the trade screen (docs/DESIGN.md §4.3), one quiet strip like a trading terminal's: the
 * series' name as the h1 ("Nova Flare · US East") with its grade, window and data terms under it and the
 * contract code one click away; the last print large, with its change; then the compact figures (best bid,
 * best ask, spread, volume, open interest) and the phase with its countdown. Everything the old figure strip
 * said, in one line at 1440 px.
 */
import { GRADE_PURPOSE, PRICE_UNIT, seriesName, type Grade } from '@tne/sdk';
import { countText, lotsText, moneyText, priceText } from '../../lib/format.js';
import type { SeriesDetail } from '../../lib/market.js';
import { PHASE_INFO } from '../../lib/seriesState.js';
import { cx } from '../atlas/classes.js';
import { Delta } from '../atlas/Delta.js';
import { Chevron } from '../atlas/icons.js';
import { KeyDecoder } from '../atlas/KeyDecoder.js';
import { SeriesMark } from '../atlas/SeriesMark.js';
import { StatusDot } from '../atlas/StatusDot.js';
import { percentChange } from '../atlas/tokens.js';
import { Missing } from '../Value.js';
import { spreadShare } from './SeriesFigures.js';

/** One compact figure: the label over the value, a note under it. */
function Fig({ label, children, note, className }: { readonly label: string; readonly children: React.ReactNode; readonly note?: React.ReactNode; readonly className?: string }) {
  return (
    <div className={cx('min-w-0', className)}>
      <div className="whitespace-nowrap text-caption text-fg-3">{label}</div>
      <div className="mt-0.5 whitespace-nowrap text-ui font-medium tabular-nums text-fg">{children}</div>
      {note ? <div className="whitespace-nowrap text-caption text-fg-3">{note}</div> : null}
    </div>
  );
}

export function SeriesBar({ detail, countdown, symbol, recorded = false }: { readonly detail: SeriesDetail; readonly countdown: string; readonly symbol: string; readonly recorded?: boolean }) {
  const d = detail;
  const n = seriesName(d.series);
  const info = PHASE_INFO[d.phase];
  const last = d.trades[0];
  const previous = d.trades[1];
  const change = last && previous ? percentChange(Number(previous.price), Number(last.price)) : null;
  const bid = d.orders.bestBid;
  const ask = d.orders.bestAsk;
  const spread = d.orders.spread;
  const outstanding = d.book.primaryLots - d.book.redeemedLots;
  const up = change !== null && change > 0;
  const down = change !== null && change < 0;

  return (
    <div className="flex min-w-0 flex-col gap-x-10 gap-y-5 border-b border-rule pb-5 xl:flex-row xl:items-center">
      <div className="flex min-w-0 shrink-0 items-start gap-4">
        <SeriesMark grade={d.series.grade} window={d.series.window} size={48} className="mt-0.5" />
        <div className="min-w-0">
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <h1 className="type-display text-h3 text-fg" title={`${n.grade}: ${GRADE_PURPOSE[d.series.grade as Grade]}`}>
            {n.title}
            <span className="text-fg-2">{` · ${n.place}`}</span>
          </h1>
          <span className="flex flex-wrap items-baseline gap-x-2 text-caption">
            <StatusDot tone={recorded && info.dot.tone === 'live' ? 'ink' : info.dot.tone} hollow={info.dot.hollow} label={<span className="font-semibold text-fg">{info.label}</span>} title={info.description} />
            <span className="text-fg-3">{countdown}</span>
          </span>
        </div>
        <p className="mt-1 text-caption text-fg-3">
          <span className="font-medium text-fg-2">{n.grade}</span>
          {` · ${n.length}, ${n.when} · ${n.privacy}`}
        </p>
        <details className="group mt-1.5 min-w-0">
          <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 text-caption text-fg-3 hover:text-fg [&::-webkit-details-marker]:hidden">
            <span>Contract code</span>
            <span className="break-code font-mono text-fg-2">{d.ticker}</span>
            <Chevron className="shrink-0 transition-transform duration-200 ease-atlas group-open:rotate-180" />
          </summary>
          <div className="mt-3 min-w-0">
            <KeyDecoder ticker={d.ticker} as="p" size="md" rows={2} />
          </div>
        </details>
        </div>
      </div>

      <div role="group" aria-label="Series figures" className="flex min-w-0 flex-wrap items-end gap-x-7 gap-y-4">
        <div className="min-w-0">
          <div className="text-caption text-fg-3">Last print</div>
          {last ? (
            <div className="mt-0.5 flex items-baseline gap-2">
              <span className={cx('type-figure text-fig-l', up ? 'text-up' : down ? 'text-down' : 'text-fg')}>{priceText(last.price)}</span>
              <span className="whitespace-nowrap text-caption text-fg-3">{PRICE_UNIT}</span>
              {previous ? <Delta value={change} size="sm" /> : null}
            </div>
          ) : (
            <div className="mt-0.5 type-figure text-fig-l text-fg-3">
              <Missing why="no trade yet" />
            </div>
          )}
        </div>
        <Fig label="Best bid" note={bid ? `${lotsText(d.orders.bidLots)} bid` : undefined}>
          {bid ? <span className="text-up">{priceText(bid.price)}</span> : <Missing why="no resting bid" />}
        </Fig>
        <Fig label="Best ask" note={ask ? `${lotsText(d.orders.askLots)} offered` : undefined}>
          {ask ? <span className="text-down">{priceText(ask.price)}</span> : <Missing why="no resting ask" />}
        </Fig>
        <Fig label="Spread" note={bid && ask ? spreadShare(bid.price, ask.price) : undefined}>
          {spread === undefined ? <Missing why="needs a bid and an ask" /> : spread >= 0n ? priceText(spread) : `${priceText(-spread)} crossed`}
        </Fig>
        <Fig label="Volume" note={d.tradeCount > 0 ? `${moneyText(d.volumeNotional)} ${symbol}` : undefined}>
          {d.tradeCount > 0 ? lotsText(d.volumeLots) : <Missing why="no trade yet" />}
        </Fig>
        <Fig label="Open interest" note={`${moneyText(d.book.escrow)} escrowed`}>
          {`${countText(outstanding)} ${outstanding === 1n ? 'lot' : 'lots'}`}
        </Fig>
      </div>
    </div>
  );
}
