/**
 * Series detail (docs/DESIGN.md §9.3): the series' terms and state, its order book next to the trade
 * ticket, recent trades, and settlement with redemption for holders.
 */
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { PRICE_UNIT, Side } from '@tne/sdk';
import { ActivityNote } from '../components/ActivityNote.js';
import { OrderBook } from '../components/series/OrderBook.js';
import { Settlement } from '../components/series/Settlement.js';
import { Ticket, type TicketMode } from '../components/series/Ticket.js';
import { Trades } from '../components/series/Trades.js';
import { ProtocolGate } from '../components/ProtocolGate.js';
import { Stat } from '../components/Stat.js';
import { Empty, ErrorState } from '../components/States.js';
import { StatusChip } from '../components/StatusChip.js';
import type { BookOrder } from '../lib/book.js';
import { useChainNow } from '../lib/clock.js';
import { useDeployed } from '../lib/deployedContext.js';
import {
  countText,
  dataClassText,
  gradeText,
  lotsText,
  moneyText,
  priceText,
  regionText,
  relativeText,
  windowLengthText,
  windowText,
} from '../lib/format.js';
import { SeriesNotFoundError, type SeriesDetail } from '../lib/market.js';
import { useNames, useSeriesDetail, useTokenSymbol } from '../lib/queries.js';
import { PHASE_INFO } from '../lib/seriesState.js';
import { askFill } from '../lib/ticket.js';

/** Parses the `:id` route parameter: a positive decimal integer, else undefined. */
export function parseSeriesId(raw: string | undefined): bigint | undefined {
  if (raw === undefined || !/^\d{1,30}$/.test(raw)) return undefined;
  const id = BigInt(raw);
  return id > 0n ? id : undefined;
}

export function SeriesPage() {
  const { id } = useParams();
  const seriesId = parseSeriesId(id);
  return (
    <div className="wrap page">
      <nav className="back-link" aria-label="Breadcrumb">
        <Link to="/markets">Markets</Link> <span className="faint">/</span> <span className="mut">Series {seriesId !== undefined ? `#${seriesId}` : ''}</span>
      </nav>
      <ProtocolGate inline>
        {seriesId === undefined ? (
          <Empty label="No such series">
            {`"${id ?? ''}" is not a series id. `}
            <Link to="/markets">All series →</Link>
          </Empty>
        ) : (
          <SeriesView seriesId={seriesId} />
        )}
      </ProtocolGate>
    </div>
  );
}

/** One line on what the clock means for this series right now. */
export function countdownText(detail: Pick<SeriesDetail, 'series' | 'book' | 'phase'>, now: bigint): string {
  const { series } = detail;
  if (detail.phase === 'finalized') return 'finalized: holders redeem';
  if (now < series.start) return `primary closes ${relativeText(series.start, now)}`;
  if (now < series.end) return `delivery ends ${relativeText(series.end, now)}`;
  return `delivery ended ${relativeText(series.end, now)}`;
}

function SeriesView({ seriesId }: { readonly seriesId: bigint }) {
  const protocol = useDeployed();
  const { address } = useAccount();
  const query = useSeriesDetail(protocol, seriesId, address);
  const names = useNames(protocol);
  const symbol = useTokenSymbol(protocol);
  const clock = useChainNow(protocol.chainId, 5_000);
  const [mode, setMode] = useState<TicketMode>('buy');
  const [selectedId, setSelectedId] = useState<bigint | undefined>(undefined);

  if (query.isError) {
    if (query.error instanceof SeriesNotFoundError) {
      return (
        <Empty label="No such series">
          Series #{String(seriesId)} is not listed on chain {protocol.chainId}. <Link to="/markets">All series →</Link>
        </Empty>
      );
    }
    return <ErrorState label="Could not read the series" error={query.error} onRetry={() => void query.refetch()} />;
  }
  const d = query.data;
  if (!d) {
    return (
      <>
        <h1 className="page-title page-title--s">Series #{String(seriesId)}</h1>
        <p className="caption">Reading chain {protocol.chainId}…</p>
      </>
    );
  }

  const now = clock > d.now ? clock : d.now;
  const info = PHASE_INFO[d.phase];
  const trading = d.phase === 'trading' || d.phase === 'delivering';
  const last = d.trades[0];
  const outstanding = d.book.primaryLots - d.book.redeemedLots;
  const take = (o: BookOrder) => {
    setMode(o.side === Side.Ask ? 'buy' : 'sell');
    setSelectedId(o.id);
  };

  return (
    <>
      <div className="title-row">
        <h1 className="page-title page-title--s mono-title">{d.ticker}</h1>
        <StatusChip chip={{ ...info.chip, label: info.label }} title={info.description} />
      </div>
      <p className="terms">
        <span>{gradeText(d.series.grade)}</span>
        <span>{regionText(d.series.region)}</span>
        <span>{dataClassText(d.series.dataClass)}</span>
        <span>{windowLengthText(d.series.window)}</span>
        <span>{windowText(d.series.start, d.series.end)}</span>
        <span>
          lot {countText(d.series.lotDTPM)} dTPM = {countText(d.series.lotDTok)} dTok
        </span>
        <span>tick {priceText(d.series.tick)}</span>
        <span>min order {lotsText(d.series.minLots)}</span>
        <span className="tone-posted">{countdownText(d, now)}</span>
      </p>

      <div className="stats section">
        <Stat
          label="Last print"
          value={last ? priceText(last.price) : null}
          unit={PRICE_UNIT}
          tone="transacted"
          at={last?.timestamp}
          missing="no trade yet"
        />
        <Stat
          label="Best bid"
          value={d.orders.bestBid ? priceText(d.orders.bestBid.price) : null}
          unit={PRICE_UNIT}
          tone="posted"
          missing="no resting bid"
          note={d.orders.bestBid ? `${lotsText(d.orders.bidLots)} bid` : undefined}
        />
        <Stat
          label="Best ask"
          value={d.orders.bestAsk ? priceText(d.orders.bestAsk.price) : null}
          unit={PRICE_UNIT}
          tone="posted"
          missing="no resting ask"
          note={d.orders.bestAsk ? `${lotsText(d.orders.askLots)} offered` : undefined}
        />
        <Stat
          label="Volume"
          value={d.tradeCount > 0 ? countText(d.volumeLots) : null}
          unit={d.volumeLots === 1n ? 'lot' : 'lots'}
          note={d.tradeCount > 0 ? `${moneyText(d.volumeNotional)} ${symbol}` : undefined}
          n={[d.tradeCount, d.tradeCount === 1 ? 'trade' : 'trades']}
          missing="no trade yet"
        />
        <Stat
          label="Open interest"
          value={countText(outstanding)}
          unit={outstanding === 1n ? 'lot' : 'lots'}
          note={`${moneyText(d.book.escrow)} ${symbol} escrowed`}
        />
      </div>

      <ActivityNote chainId={protocol.chainId} />

      {d.paused ? (
        <div className="banner banner--critical section" role="status">
          <div className="banner__inner">
            <span className="label">Paused</span>
            <span>Trading is paused by governance: no new orders or fills. Cancels, settlement and redemption still work.</span>
          </div>
        </div>
      ) : null}

      <div className="split section">
        <section aria-labelledby="book-head">
          <div className="section__head">
            <h2 className="label" id="book-head">
              Order book
            </h2>
            <span className="section__note">{trading ? 'take any order by id' : 'resting orders can still be cancelled'}</span>
          </div>
          <OrderBook
            protocol={protocol}
            book={d.orders}
            names={names}
            account={address}
            takeable={trading && !d.paused}
            primaryOpen={d.phase === 'trading'}
            selectedId={selectedId}
            onTake={take}
            fillOf={(o) => askFill(d, o)}
          />
        </section>
        <section aria-labelledby="ticket-head">
          <div className="section__head">
            <h2 className="label" id="ticket-head">
              Ticket
            </h2>
          </div>
          <Ticket
            protocol={protocol}
            detail={d}
            names={names}
            symbol={symbol}
            mode={mode}
            onMode={setMode}
            selectedId={selectedId}
            onSelect={setSelectedId}
          />
        </section>
      </div>

      <section className="section" aria-labelledby="trades-head">
        <div className="section__head">
          <h2 className="label" id="trades-head">
            Recent trades
          </h2>
        </div>
        <Trades protocol={protocol} detail={d} names={names} account={address} />
      </section>

      <section className="section" aria-labelledby="settlement-head">
        <div className="section__head">
          <h2 className="label" id="settlement-head">
            Settlement
          </h2>
          <span className="section__note">permissionless: anyone may settle a seller once the window has ended</span>
        </div>
        <Settlement protocol={protocol} detail={d} names={names} account={address} />
      </section>
    </>
  );
}
