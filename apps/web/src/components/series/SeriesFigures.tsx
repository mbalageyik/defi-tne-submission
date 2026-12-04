/**
 * The series' figures at the figure size, rules between the cells (docs/DESIGN.md §4.3): the last print
 * first, as the lead (wider, with its change against the print before it beside the value), then best
 * bid, best ask, spread, volume and open interest. All six in one row from 1440 px, three by two from
 * 768 px, two by three on phones, so every figure sits on one baseline with its row and no label wraps.
 * The price unit is said once, on the lead (and in the terms line above): the neighbours stay compact.
 */
import { PRICE_UNIT } from '@tne/sdk';
import { clockText, countText, lotsText, moneyText, priceText } from '../../lib/format.js';
import type { SeriesDetail } from '../../lib/market.js';
import { cx } from '../atlas/classes.js';
import { Delta } from '../atlas/Delta.js';
import { NBSP, percentChange } from '../atlas/tokens.js';
import { Stat } from '../Stat.js';
import { Missing } from '../Value.js';

/** The spread as a share of the mid price: "0.31% of mid". */
export function spreadShare(bid: bigint, ask: bigint): string | undefined {
  const mid = bid + ask;
  if (mid <= 0n || ask < bid) return undefined;
  const bps = Number(((ask - bid) * 20_000n * 100n) / mid) / 100;
  return `${(bps / 100).toFixed(2)}% of mid`;
}

/** Two columns on phones, three from 768 px, one row from 1440 px with the lead a quarter wider; 1 px rules show through the gaps. */
const GRID = 'grid gap-px border-y border-rule bg-rule grid-cols-2 md:grid-cols-3 2xl:grid-cols-[minmax(0,1.25fr)_repeat(5,minmax(0,1fr))]';
/** The first cell of each row sits flush with the column. */
const CELL = 'min-w-0 bg-ground px-4 py-4 max-md:odd:pl-0 md:max-2xl:nth-[3n+1]:pl-0 2xl:first:pl-0';

/** "2 lots" for a count of lots: the figure and its unit, as Stat takes them. */
const lotsUnit = (n: bigint): string => (n === 1n ? 'lot' : 'lots');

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
    <div role="group" aria-label="Series figures" className={cx(GRID, className)}>
      {/* the lead: the last print, its unit and its change on the value's line */}
      <div className={CELL}>
        <div className="type-label text-fg-3">Last print</div>
        <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          {last ? (
            <>
              <span className="type-figure text-fig-m text-fg">{priceText(last.price)}</span>
              <span className="whitespace-nowrap text-ui text-fg-3">{PRICE_UNIT}</span>
              {previous ? <Delta value={change} size="sm" /> : null}
            </>
          ) : (
            <span className="type-figure text-fig-m text-fg-3">
              <Missing why="no trade yet" />
            </span>
          )}
        </div>
        {last && last.timestamp > 0n ? <div className="mt-1 text-caption text-fg-2">{clockText(last.timestamp)}</div> : null}
      </div>
      <Stat size="m" className={CELL} label="Best bid" value={bid ? priceText(bid.price) : null} missing="no resting bid" note={bid ? `${lotsText(d.orders.bidLots)} bid` : undefined} />
      <Stat size="m" className={CELL} label="Best ask" value={ask ? priceText(ask.price) : null} missing="no resting ask" note={ask ? `${lotsText(d.orders.askLots)} offered` : undefined} />
      <Stat
        size="m"
        className={CELL}
        label="Spread"
        value={spread === undefined ? null : spread >= 0n ? priceText(spread) : `${priceText(-spread)} crossed`}
        missing="needs a bid and an ask"
        note={bid && ask ? spreadShare(bid.price, ask.price) : undefined}
      />
      <Stat
        size="m"
        className={CELL}
        label="Volume"
        value={d.tradeCount > 0 ? countText(d.volumeLots) : null}
        unit={lotsUnit(d.volumeLots)}
        missing="no trade yet"
        note={
          d.tradeCount > 0 ? (
            <span title={`${moneyText(d.volumeNotional)} ${symbol} traded`}>
              <span className="whitespace-nowrap">{`${moneyText(d.volumeNotional)}${NBSP}·`}</span>{' '}
              <span className="whitespace-nowrap">{`${countText(d.tradeCount)}${NBSP}${d.tradeCount === 1 ? 'trade' : 'trades'}`}</span>
            </span>
          ) : undefined
        }
      />
      <Stat
        size="m"
        className={CELL}
        label="Open interest"
        value={countText(outstanding)}
        unit={lotsUnit(outstanding)}
        note={<span title={`${moneyText(d.book.escrow)} ${symbol} in escrow`}>{`${moneyText(d.book.escrow)}${NBSP}escrowed`}</span>}
      />
    </div>
  );
}
