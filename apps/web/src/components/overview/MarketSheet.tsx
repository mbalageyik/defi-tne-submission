/**
 * Sheet 1 · Market (docs/DESIGN.md §4.1): the figures of the whole market as the contracts hold them
 * (a strip with one lead figure), the demo-activity note, then two charts that answer real questions:
 * how much traded in each of the last 24 hours of chain time, and how deep the busiest open book is.
 */
import { SeriesLabel } from '../atlas/SeriesLabel.js';
import { Link } from 'react-router-dom';
import { ProviderKind, ProviderStatus } from '@tne/sdk';
import { countText, lotsText, moneyText, plural, priceText, provenanceText, timeCell } from '../../lib/format.js';
import { depthLevels, priceNumber } from '../../lib/overview.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { isSnapshotChain } from '../../lib/snapshot.js';
import { useFund, useMarket, useProviders, useTokenSymbol } from '../../lib/queries.js';
import { ActivityNote } from '../ActivityNote.js';
import { cx, INSET } from '../atlas/classes.js';
import { DepthChart } from '../atlas/DepthChart.js';
import { Figure } from '../atlas/Figure.js';
import { HourBars } from '../atlas/HourBars.js';
import { LinkArrow } from '../atlas/icons.js';
import { SheetHeader } from '../atlas/SheetHeader.js';
import { StatStrip } from '../atlas/StatStrip.js';
import { Stat } from '../Stat.js';
import { ErrorState } from '../States.js';
import { glueAll, glueLast, Parts, TAP_LINK } from './Parts.js';
import { useBusiestBook, useHourly } from './queries.js';

/** Dollars (a chart value) back to the money format of the page. */
const usd = (v: number): string => moneyText(BigInt(Math.round(v * 1e6)));

/**
 * A note of two phrases that each stay whole (docs/DESIGN.md §6.5): "$27.89 tUSDC" then "in escrow", the
 * second moving to the next line as a whole when the cell is narrow, so no word sits alone. A phrase wider
 * than the cell still wraps inside rather than leave the cell (its last two words kept together).
 */
function Glued({ head, tail }: { readonly head: string; readonly tail: string }) {
  return (
    <>
      <span className="inline-block max-w-full">{glueLast(head)}</span> <span className="inline-block max-w-full">{glueLast(tail)}</span>
    </>
  );
}

/**
 * A compact cell's figure steps down from fig-m to fig-s where the cell is narrower than 8.5 rem (phones
 * under 390 px, laptops just over 1024): a six-figure fund then still fits its cell, never past the rule.
 */
const FIT = '@container [&_.type-figure]:@max-[8.5rem]:text-fig-s';

/** A chart's frame while its data is read: the frame keeps its height, one caption says what is happening. */
function Reading({ chainId, height }: { readonly chainId: number; readonly height: number }) {
  return (
    <div className={cx(INSET, 'grid place-items-center')} style={{ height }}>
      <p className="text-caption text-fg-3">Reading chain {chainId}…</p>
    </div>
  );
}

export function MarketSheet({ protocol }: { readonly protocol: DeployedProtocol }) {
  const chainId = protocol.chainId;
  // the Demo snapshot is a recording: nothing on it is in progress or live
  const recorded = isSnapshotChain(chainId);
  const market = useMarket(protocol);
  const providers = useProviders(protocol);
  const fund = useFund(protocol);
  const symbol = useTokenSymbol(protocol);
  const hourly = useHourly(protocol);
  const busiest = useBusiestBook(protocol, market.data?.rows);
  const m = market.data;
  const list = providers.data;
  const qualified = list?.filter((p) => p.status === ProviderStatus.Qualified || p.status === ProviderStatus.Deranked).length ?? 0;
  const dc = list?.filter((p) => p.kind === ProviderKind.DataCenter).length ?? 0;
  const local = (list?.length ?? 0) - dc;

  return (
    <section aria-labelledby="market-head">
      <SheetHeader
        sheet={1}
        label="Market"
        id="market-head"
        title="The market, read from the chain"
        dek="Money in the market and in the Assurance Fund as the contracts hold them, the last 24 hours of trading by hour, and the deepest open order book."
        aside={m ? <Parts text={provenanceText({ chainId, block: m.head.number, at: m.now, n: [m.totals.series, 'series'] })} /> : `Reading chain ${chainId}…`}
      />
      <div className="mt-8 min-w-0">
        {market.isError ? (
          <ErrorState label="Could not read the market" error={market.error} onRetry={() => void market.refetch()} />
        ) : (
          <StatStrip lead label="Market figures">
            <Stat
              size="xl"
              label="Notional traded"
              value={m ? (m.totals.trades > 0 ? moneyText(m.totals.notionalTraded) : null) : null}
              unit={symbol}
              note={m && m.totals.trades > 0 ? <Parts text={`${plural(m.totals.trades, 'trade')} · ${lotsText(m.totals.volumeLots)}`} /> : undefined}
              missing={m ? 'no trades yet' : 'reading the chain'}
            />
            <Stat
              size="m"
              className={FIT}
              label="Open interest"
              value={m ? countText(m.totals.openInterestLots) : null}
              unit={m ? (m.totals.openInterestLots === 1n ? 'lot' : 'lots') : undefined}
              note={m ? <Glued head={`${moneyText(m.totals.escrow)} ${symbol}`} tail="in escrow" /> : undefined}
              missing="reading the chain"
            />
            <Stat
              size="m"
              className={FIT}
              label="Series listed"
              value={m ? countText(m.totals.series) : null}
              note={m ? glueAll(`${countText(m.totals.open)} open`) : undefined}
              missing="reading the chain"
            />
            <Stat
              size="m"
              className={FIT}
              label="Providers"
              value={list ? countText(qualified) : null}
              unit={list ? `qualified of ${countText(list.length)}` : undefined}
              note={list ? <Parts text={`${plural(dc, 'data center')} · ${countText(local)} at home`} /> : undefined}
              missing={providers.isError ? 'the registry could not be read' : 'reading the registry'}
            />
            <Stat
              size="m"
              className={FIT}
              label="Assurance Fund"
              value={fund.data ? moneyText(fund.data.totalAssets) : null}
              unit={symbol}
              note={fund.data ? <Glued head={`levies ${moneyText(fund.data.totalLevies)} ·`} tail={`cover paid ${moneyText(fund.data.totalCovered)}`} /> : undefined}
              missing={fund.isError ? 'the fund could not be read' : 'reading the vault'}
            />
          </StatStrip>
        )}
        <div className="mt-4">
          <ActivityNote chainId={chainId} />
        </div>
        <div className="mt-12 grid min-w-0 grid-cols-1 gap-x-10 gap-y-14 lg:grid-cols-2">
          <Figure
            label="Trades by hour"
            title="Notional traded per hour"
            caption={`One bar is the notional of every trade, primary and resale, in one hour of chain time, in ${symbol}; the outlined bar is the hour ${recorded ? 'of the recording' : 'in progress'}.`}
            provenance={
              hourly.data ? <Parts text={provenanceText({ chainId, block: hourly.data.head.number, at: hourly.data.now, n: [hourly.data.trades, hourly.data.trades === 1 ? 'trade in 24 h' : 'trades in 24 h'] })} /> : undefined
            }
          >
            {hourly.isError ? (
              <ErrorState label="Could not read the trades" error={hourly.error} onRetry={() => void hourly.refetch()} />
            ) : hourly.data ? (
              // its screen-reader table is laid out at its full width (a table ignores sr-only's 1 px): its paint
              // is contained here, so a 320 px phone never scrolls sideways (reported to the HourBars steward)
              <div className="relative min-w-0 contain-paint">
                <HourBars
                  bars={hourly.data.buckets.map((b) => ({ t: b.t, value: b.value }))}
                  now={Number(hourly.data.now)}
                  valueText={usd}
                  unit={`${symbol} notional`}
                  timeText={(t) => `${timeCell(t)} UTC`}
                  label="Notional traded per hour"
                  height={200}
                  recorded={recorded}
                />
              </div>
            ) : (
              <Reading chainId={chainId} height={200} />
            )}
          </Figure>
          <BusiestBook chainId={chainId} busiest={busiest} marketError={market.isError} />
        </div>
      </div>
    </section>
  );
}

function BusiestBook({ chainId, busiest, marketError }: { readonly chainId: number; readonly busiest: ReturnType<typeof useBusiestBook>; readonly marketError: boolean }) {
  const b = busiest.data;
  const lots = b ? b.book.askLots + b.book.bidLots : 0n;
  const levels = b ? depthLevels(b.book) : null;
  const mid = b && b.book.bestBid && b.book.bestAsk ? (priceNumber(b.book.bestBid.price) + priceNumber(b.book.bestAsk.price)) / 2 : null;
  return (
    <Figure
      label="Busiest book now"
      title={b ? `Series #${b.row.id}: ${lotsText(lots)} resting` : 'The deepest open book'}
      provenance={
        b?.head ? (
          <Parts
            text={provenanceText({
              chainId,
              block: b.head.number,
              at: b.head.timestamp,
              n: [b.book.bids.length + b.book.asks.length, b.book.bids.length + b.book.asks.length === 1 ? 'resting order' : 'resting orders'],
            })}
          />
        ) : undefined
      }
      aside={
        b ? (
          <Link to={`/series/${b.row.id}`} className={cx('text-ui font-medium text-fg underline decoration-rule-2 underline-offset-4 hover:decoration-fg', TAP_LINK)}>
            <LinkArrow>{`Open series #${b.row.id}`}</LinkArrow>
          </Link>
        ) : undefined
      }
      caption={
        b ? (
          <>
            Resting lots of <SeriesLabel ticker={b.row.ticker} inline /> by price in $/M dTok: bids left of the mid, asks right of it, each step one price level; the open series with the most resting lots.
          </>
        ) : (
          'Resting lots by price of the open series with the most resting lots.'
        )
      }
    >
      {marketError ? (
        <ErrorState label="Could not read the market" error={new Error('the series could not be read')} />
      ) : busiest.isError ? (
        <ErrorState label="Could not read the order books" error={busiest.error} onRetry={() => void busiest.refetch()} />
      ) : busiest.isSuccess && !b ? (
        <div className={cx(INSET, 'p-5')} style={{ minHeight: 220 }}>
          <p className="type-label text-fg-3">No resting orders</p>
          <p className="mt-2 max-w-prose text-caption text-fg-2">
            No open series has an ask or a bid resting. Providers place asks and buyers place bids on a series page; the keeper lists new series ahead of their delivery window.
          </p>
        </div>
      ) : b && levels ? (
        <DepthChart bids={levels.bids} asks={levels.asks} unit="$/M dTok" mid={mid} priceText={(v) => priceText(BigInt(Math.round(v * 1e6)))} label={`Depth of series #${b.row.id}`} height={220} />
      ) : (
        <Reading chainId={chainId} height={220} />
      )}
    </Figure>
  );
}
