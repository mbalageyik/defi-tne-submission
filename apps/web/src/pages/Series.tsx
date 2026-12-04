/**
 * Series detail (docs/DESIGN.md §4.3), as dense as a terminal: the ticker decoded like a route code with
 * its phase and countdown, the trade ticket beside the page from the top (sticky, so Buy stays above the
 * fold at 1440 × 900), the phases on a time rail, the figures, the key's hourly prints, the order book
 * beside its depth, the recent trades; then the settlement sheet and what settlement would pay.
 *
 * One DOM for every width (§4.11): the order is breadcrumb and h1 line, ticket, rail, figures, activity
 * note, chart, book, depth, trades, settlement, outcomes. From 1024 px CSS grid puts the ticket in the
 * right columns (5 of 12, 4 from 1280), beside everything down to the book (and the trades from 1280,
 * so the ticket stays in view while they are read); on phones CSS order puts the figures before the
 * rail and the chart after the depth. The ticket column has no scroller of its own (the wheel always
 * scrolls the page): a ticket taller than the window moves with the page until its far edge shows.
 */
import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { Side } from '@tne/sdk';
import { ActivityNote } from '../components/ActivityNote.js';
import { LinkArrow } from '../components/atlas/icons.js';
import { SheetHeader } from '../components/atlas/SheetHeader.js';
import { StatusDot } from '../components/atlas/StatusDot.js';
import { Page } from '../components/Page.js';
import { ProtocolGate } from '../components/ProtocolGate.js';
import { DepthPanel } from '../components/series/DepthPanel.js';
import { OrderBook } from '../components/series/OrderBook.js';
import { PriceChart } from '../components/series/PriceChart.js';
import { Scenarios } from '../components/series/Scenarios.js';
import { SeriesCrumbs, SeriesHeading, SeriesRail, SeriesTitle } from '../components/series/SeriesHeader.js';
import { SeriesFigures } from '../components/series/SeriesFigures.js';
import { Settlement } from '../components/series/Settlement.js';
import { Ticket, type TicketMode } from '../components/series/Ticket.js';
import { Trades } from '../components/series/Trades.js';
import { captionText } from '../components/series/caption.js';
import { useStickyColumn } from '../components/series/stickyColumn.js';
import { Empty, ErrorState, Loading } from '../components/States.js';
import type { BookOrder } from '../lib/book.js';
import { useLiveness } from '../lib/chainQueries.js';
import { useChainNow } from '../lib/clock.js';
import { useDeployed } from '../lib/deployedContext.js';
import { provenanceText, relativeText } from '../lib/format.js';
import { SeriesNotFoundError, type SeriesDetail } from '../lib/market.js';
import { useProtocol, type DeployedProtocol } from '../lib/protocol.js';
import { useNames, useSeriesDetail, useTokenSymbol } from '../lib/queries.js';
import { OUTCOME_HEAD, outcomeMode } from '../lib/scenarios.js';
import { isSnapshotChain } from '../lib/snapshot.js';
import { askFill } from '../lib/ticket.js';

/** Parses the `:id` route parameter: a positive decimal integer, else undefined. */
export function parseSeriesId(raw: string | undefined): bigint | undefined {
  if (raw === undefined || !/^\d{1,30}$/.test(raw)) return undefined;
  const id = BigInt(raw);
  return id > 0n ? id : undefined;
}

/**
 * The page's breadcrumb and h1 while ProtocolGate shows its notice instead of the page (not deployed on
 * this network, the RPC down, stale contracts): the gate's own conditions, read from the same queries,
 * so the page keeps its level-1 heading (DESIGN §4.11, §7) and the gate replaces only the body.
 */
function GatedHead({ seriesId }: { readonly seriesId: bigint | undefined }) {
  const protocol = useProtocol();
  if (protocol.status !== 'deployed') return <BlockedHead seriesId={seriesId} />;
  return <LiveGatedHead protocol={protocol} seriesId={seriesId} />;
}

function LiveGatedHead({ protocol, seriesId }: { readonly protocol: DeployedProtocol; readonly seriesId: bigint | undefined }) {
  const live = useLiveness(protocol);
  return live.data && live.data.state !== 'ok' ? <BlockedHead seriesId={seriesId} /> : null;
}

const BlockedHead = ({ seriesId }: { readonly seriesId: bigint | undefined }) => (
  <div className="min-w-0">
    <SeriesCrumbs seriesId={seriesId} />
    <SeriesTitle seriesId={seriesId} />
  </div>
);

export function SeriesPage() {
  const { id } = useParams();
  const seriesId = parseSeriesId(id);
  return (
    <Page>
      <GatedHead seriesId={seriesId} />
      <ProtocolGate inline>
        {seriesId === undefined ? (
          <div className="min-w-0">
            <SeriesCrumbs seriesId={undefined} />
            <SeriesTitle seriesId={undefined} />
            <div className="mt-6">
              <Empty label="No such series">
                {`"${id ?? ''}" is not a series id. `}
                <Link to="/markets">
                  <LinkArrow>All series</LinkArrow>
                </Link>
              </Empty>
            </div>
          </div>
        ) : (
          <SeriesView seriesId={seriesId} />
        )}
      </ProtocolGate>
    </Page>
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

/** Left columns of the page grid from 1024 px (7 of 12, 8 from 1280). */
const LEFT = 'min-w-0 lg:col-span-7 lg:col-start-1 xl:col-span-8';

function SeriesView({ seriesId }: { readonly seriesId: bigint }) {
  const protocol = useDeployed();
  const { address } = useAccount();
  const query = useSeriesDetail(protocol, seriesId, address);
  const names = useNames(protocol);
  const symbol = useTokenSymbol(protocol);
  const clock = useChainNow(protocol.chainId, 5_000);
  const [mode, setMode] = useState<TicketMode>('buy');
  const [selectedId, setSelectedId] = useState<bigint | undefined>(undefined);
  const settlementRef = useRef<HTMLElement>(null);
  const ticketRef = useRef<HTMLDivElement>(null);
  // the ticket exists once the series is read (the hook re-attaches when it mounts)
  useStickyColumn(ticketRef, !query.isError && query.data !== undefined);
  // the closed ticket's link: to the Settlement sheet, with the focus (never through the hash: HashRouter)
  const toSettlement = (): void => {
    const el = settlementRef.current;
    if (!el) return;
    el.scrollIntoView({ block: 'start' });
    el.focus({ preventScroll: true });
  };

  if (query.isError || !query.data) {
    let body;
    if (query.isError && query.error instanceof SeriesNotFoundError) {
      body = (
        <Empty label="No such series">
          Series #{String(seriesId)} is not listed on chain {protocol.chainId}.{' '}
          <Link to="/markets">
            <LinkArrow>All series</LinkArrow>
          </Link>
        </Empty>
      );
    } else if (query.isError) {
      body = <ErrorState label="Could not read the series" error={query.error} onRetry={() => void query.refetch()} />;
    } else {
      body = <Loading chainId={protocol.chainId} />;
    }
    return (
      <div className="min-w-0">
        <SeriesCrumbs seriesId={seriesId} />
        <SeriesTitle seriesId={seriesId} />
        <div className="mt-6">{body}</div>
      </div>
    );
  }

  const d = query.data;
  const now = clock > d.now ? clock : d.now;
  // the Demo snapshot is a recording: nothing on it is live (DESIGN §2.2.1)
  const recorded = isSnapshotChain(protocol.chainId);
  const trading = d.phase === 'trading' || d.phase === 'delivering';
  const take = (o: BookOrder) => {
    setMode(o.side === Side.Ask ? 'buy' : 'sell');
    setSelectedId(o.id);
  };

  return (
    <div className="flex min-w-0 flex-col gap-14 md:gap-18 lg:gap-24">
      <div className="min-w-0">
        <div className="grid min-w-0 grid-cols-1 lg:grid-cols-12 lg:gap-x-6">
          <header className={`${LEFT} lg:row-start-1`}>
            <SeriesCrumbs seriesId={seriesId} />
            <SeriesHeading detail={d} countdown={countdownText(d, now)} recorded={recorded} />
            {d.paused ? (
              <div role="status" className="mt-4 flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-sm bg-caution-wash px-4 py-3 text-ui text-fg">
                <StatusDot tone="caution" label={<span className="font-semibold">Paused</span>} />
                <span>Trading is paused by governance: no new orders or fills. Cancels, settlement and redemption still work.</span>
              </div>
            ) : null}
          </header>

          <div className="mt-6 min-w-0 max-md:order-1 lg:col-span-5 lg:col-start-8 lg:row-span-12 lg:row-start-1 lg:mt-0 lg:self-stretch xl:col-span-4 xl:col-start-9">
            {/* sticky under the header; taller than the window, it moves with the page until its far edge shows (useStickyColumn) */}
            <div ref={ticketRef} className="lg:sticky lg:top-[calc(var(--a-header)+16px)]">
              <Ticket
                protocol={protocol}
                detail={d}
                names={names}
                symbol={symbol}
                mode={mode}
                onMode={setMode}
                selectedId={selectedId}
                onSelect={setSelectedId}
                onSettlement={toSettlement}
              />
            </div>
          </div>

          <SeriesRail detail={d} now={now} recorded={recorded} className={`${LEFT} mt-5 max-md:order-4`} />

          <div className={`${LEFT} mt-6 max-md:order-2`}>
            <SeriesFigures detail={d} symbol={symbol} />
            <div className="mt-3">
              <ActivityNote chainId={protocol.chainId} />
            </div>
          </div>

          <PriceChart protocol={protocol} detail={d} now={now} className={`${LEFT} mt-8 max-md:order-6`} />

          {/* the book beside its depth from 1440 px (the book's six columns need the room); stacked below that */}
          <div className={`${LEFT} mt-6 grid items-start gap-6 max-md:order-5 2xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]`}>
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
            <DepthPanel book={d.orders} seriesId={d.id} />
          </div>

          {/* the trades, after the book they came from: beside the ticket from 1280 px, the full width from 1024 to 1279 (below the ticket's rows) */}
          <section aria-labelledby="trades-head" className="mt-10 min-w-0 max-md:order-7 lg:col-span-12 lg:col-start-1 xl:col-span-8">
            <h2 id="trades-head" className="type-display text-h3 text-fg">
              Recent trades
            </h2>
            <div className="mt-3 min-w-0">
              <Trades protocol={protocol} detail={d} names={names} account={address} />
            </div>
          </section>
        </div>
      </div>

      <section ref={settlementRef} tabIndex={-1} aria-labelledby="settlement-head" className="min-w-0">
        <SheetHeader
          sheet={1}
          label="Settlement"
          id="settlement-head"
          title="Settlement"
          dek="Permissionless: anyone may settle a seller once the window has ended and its delivery report is in, or the report grace is over."
          aside={captionText(provenanceText({ chainId: protocol.chainId, block: d.head.number, at: d.now }))}
        />
        <div className="mt-8">
          <Settlement protocol={protocol} detail={d} names={names} account={address} />
        </div>
      </section>

      <section aria-labelledby="outcomes-head" className="min-w-0">
        {/* before settlement what it would pay; once a seller is settled, what it paid (never both) */}
        <SheetHeader sheet={2} label="Outcomes" id="outcomes-head" title={OUTCOME_HEAD[outcomeMode(d.sellers)].title} dek={OUTCOME_HEAD[outcomeMode(d.sellers)].dek} />
        <div className="mt-8 max-w-4xl">
          <Scenarios detail={d} symbol={symbol} names={names} chainId={protocol.chainId} now={now} />
        </div>
      </section>
    </div>
  );
}
