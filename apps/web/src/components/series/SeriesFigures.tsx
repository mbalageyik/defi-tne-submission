/**
 * The series' figures in one row at the figure size, rules between the cells (docs/DESIGN.md §4.3): the
 * last print (first, with its change against the print before it), best bid, best ask, spread, volume
 * and open interest. Six cells in the eight page columns from 1280 px, three by two below that, two by
 * three on phones.
 */
import { PRICE_UNIT } from '@tne/sdk';
import { clockText, countText, lotsText, moneyText, priceText } from '../../lib/format.js';
import type { SeriesDetail } from '../../lib/market.js';
import { cx } from '../atlas/classes.js';
import { Delta } from '../atlas/Delta.js';
import { NBSP, percentChange } from '../atlas/tokens.js';
import { Stat } from '../Stat.js';
import { FIGURE_CELL, FIGURE_GRID } from './Settlement.js';

/** The spread as a share of the mid price: "0.31% of mid". */
export function spreadShare(bid: bigint, ask: bigint): string | undefined {
  const mid = bid + ask;
  if (mid <= 0n || ask < bid) return undefined;
  const bps = Number(((ask - bid) * 20_000n * 100n) / mid) / 100;
  return `${(bps / 100).toFixed(2)}% of mid`;
}

export function SeriesFigures({ detail, symbol, className }: { readonly detail: SeriesDetail; readonly symbol: string; readonly className?: string | undefined }) {
  const d = detail;
  const last = d.trades[0];
  const previous = d.trades[1];
  const bid = d.orders.bestBid;
  const ask = d.orders.bestAsk;
  const spread = d.orders.spread;
  const outstanding = d.book.primaryLots - d.book.redeemedLots;
  const change = last && previous ? percentChange(Number(previous.price), Number(last.price)) : null;
  return (
    <div role="group" aria-label="Series figures" className={cx(FIGURE_GRID, 'xl:grid-cols-[minmax(0,1.25fr)_repeat(5,minmax(0,1fr))]', className)}>
      <Stat
        size="m"
        className={FIGURE_CELL}
        label="Last print"
        value={last ? priceText(last.price) : null}
        unit={PRICE_UNIT}
        missing="no trade yet"
        note={
          last ? (
            <span className="inline-flex flex-wrap items-baseline gap-x-2">
              {last.timestamp > 0n ? <span>{clockText(last.timestamp)}</span> : null}
              {previous ? <Delta value={change} size="sm" /> : null}
            </span>
          ) : undefined
        }
      />
      <Stat size="m" className={FIGURE_CELL} label="Best bid" value={bid ? priceText(bid.price) : null} unit={PRICE_UNIT} missing="no resting bid" note={bid ? `${lotsText(d.orders.bidLots)} bid` : undefined} />
      <Stat size="m" className={FIGURE_CELL} label="Best ask" value={ask ? priceText(ask.price) : null} unit={PRICE_UNIT} missing="no resting ask" note={ask ? `${lotsText(d.orders.askLots)} offered` : undefined} />
      <Stat
        size="m"
        className={FIGURE_CELL}
        label="Spread"
        value={spread === undefined ? null : spread >= 0n ? priceText(spread) : `${priceText(-spread)} crossed`}
        missing="needs a bid and an ask"
        note={bid && ask ? spreadShare(bid.price, ask.price) : undefined}
      />
      <Stat
        size="m"
        className={FIGURE_CELL}
        label="Volume"
        value={d.tradeCount > 0 ? countText(d.volumeLots) : null}
        unit={d.volumeLots === 1n ? 'lot' : 'lots'}
        missing="no trade yet"
        note={d.tradeCount > 0 ? `${moneyText(d.volumeNotional)} ${symbol} ·${NBSP}${countText(d.tradeCount)}${NBSP}${d.tradeCount === 1 ? 'trade' : 'trades'}` : undefined}
      />
      <Stat size="m" className={FIGURE_CELL} label="Open interest" value={countText(outstanding)} unit={outstanding === 1n ? 'lot' : 'lots'} note={`${moneyText(d.book.escrow)} ${symbol} escrowed`} />
    </div>
  );
}
