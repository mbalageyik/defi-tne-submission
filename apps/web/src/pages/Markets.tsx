/**
 * Markets (docs/DESIGN.md §4.2): every listed series as a timetable, grouped by delivery start under
 * group rows, with its window, best resting prices, last print, volume and state. Filters by index key,
 * window and open/all (`filterRows`); the filter bar sticks under the header from 1024 px.
 */
import { useCallback, useMemo, useState, type CSSProperties } from 'react';
import { useSearchParams } from 'react-router-dom';
import { keyLabel } from '@tne/sdk';
import { ActivityNote } from '../components/ActivityNote.js';
import { buttonClass } from '../components/atlas/classes.js';
import { FilterBar, type WindowFilter } from '../components/markets/FilterBar.js';
import { Highlights } from '../components/markets/Highlights.js';
import { Timetable } from '../components/markets/Timetable.js';
import { captionText } from '../components/series/caption.js';
import { timetableGroups, timetableHead } from '../components/markets/timetableModel.js';
import { Glossary } from '../components/Glossary.js';
import { Page, PageHeader } from '../components/Page.js';
import { ProtocolGate } from '../components/ProtocolGate.js';
import { Empty, ErrorState, Loading } from '../components/States.js';
import { useChainNow } from '../lib/clock.js';
import { useDeployed } from '../lib/deployedContext.js';
import { provenanceText } from '../lib/format.js';
import type { SeriesRow } from '../lib/market.js';
import { useProtocol } from '../lib/protocol.js';
import { useMarket, useTokenSymbol } from '../lib/queries.js';
import { useGatewayProviders } from '../lib/gatewayQueries.js';
import { measuredBySeries } from '../lib/performance.js';
import { useGatewayStatus } from '../lib/services.js';
import { isSnapshotChain } from '../lib/snapshot.js';
import { isOpenPhase } from '../lib/seriesState.js';

export function MarketsPage() {
  const protocol = useProtocol();
  return (
    <Page>
      {/* one block: the page head, then the timetable right under it, so its first rows make the first
          screen (a trading screen is as dense as a terminal); the terms follow the table */}
      <div className="min-w-0">
        <PageHeader
          kicker="Markets"
          title="Series"
          lede="Graded AI compute by the hour, day, week or month. Pick a series to trade: primary sales close when its window starts, and holders can resell until it ends."
          aside={
            protocol.status === 'deployed' ? (
              <div className="lg:pt-1 lg:text-left">
                <ActivityNote chainId={protocol.chainId} />
              </div>
            ) : undefined
          }
        />
        <div className="mt-6 min-w-0">
          <ProtocolGate inline>
            <SeriesTimetable />
          </ProtocolGate>
        </div>
        <div className="mt-12 min-w-0">
          <Glossary terms={['dgt', 'lot', 'price', 'primary']} />
        </div>
      </div>
    </Page>
  );
}

const keyOf = (r: SeriesRow): string => keyLabel(r.series.grade, r.series.region, r.series.dataClass);

/** Applies the Markets filters (exported for tests). */
export function filterRows(
  rows: readonly SeriesRow[],
  f: { readonly key: string; readonly window: WindowFilter; readonly openOnly: boolean },
): SeriesRow[] {
  return rows.filter(
    (r) => (f.key === 'all' || keyOf(r) === f.key) && (f.window === 'all' || r.series.window === f.window) && (!f.openOnly || isOpenPhase(r.phase)),
  );
}

function SeriesTimetable() {
  const protocol = useDeployed();
  const market = useMarket(protocol);
  // the gateway's probes of the series in delivery (local stack, or a build with a gateway URL)
  const gateway = useGatewayStatus(protocol.chainId);
  const gatewayView = useGatewayProviders(protocol.chainId, gateway.state === 'up');
  const measured = useMemo(() => (gatewayView.data ? measuredBySeries(gatewayView.data) : undefined), [gatewayView.data]);
  const symbol = useTokenSymbol(protocol);
  const clock = useChainNow(protocol.chainId, 5_000);
  // the Index page's Trade opens Markets on one key: /markets?key=DGT.G1.USE.D2
  const [search] = useSearchParams();
  const [key, setKey] = useState(() => search.get('key') ?? 'all');
  const [window, setWindow] = useState<WindowFilter>('all');
  const [openOnly, setOpenOnly] = useState(true);
  // the filter bar's height: the column heads stick right under it from 1024 px
  const [filterH, setFilterH] = useState(0);
  const onFilterHeight = useCallback((px: number) => setFilterH((h) => (h === px ? h : px)), []);
  const all = market.data?.rows;
  const keys = useMemo(() => [...new Set((all ?? []).map(keyOf))].sort(), [all]);
  const rows = useMemo(() => (all ? filterRows(all, { key, window, openOnly }) : undefined), [all, key, window, openOnly]);
  const m = market.data;
  const now = m && m.now > clock ? m.now : clock;
  const groups = useMemo(() => (rows ? timetableGroups(rows, now) : []), [rows, now]);
  const head = useMemo(() => timetableHead(market.isError ? undefined : all, now), [market.isError, all, now]);
  const filtered = all !== undefined && rows !== undefined && rows.length === 0 && all.length > 0;

  let state;
  if (market.isError) state = <ErrorState label="Could not read the series" error={market.error} onRetry={() => void market.refetch()} />;
  else if (!rows) state = <Loading chainId={protocol.chainId} />;
  else if (filtered) {
    state = (
      <Empty label="No series match">
        {openOnly ? 'No open series match these filters. ' : 'No series match these filters. '}
        <button
          type="button"
          className={buttonClass('secondary', 'sm')}
          onClick={() => {
            setKey('all');
            setWindow('all');
            setOpenOnly(false);
          }}
        >
          Show all {all!.length}
        </button>
      </Empty>
    );
  } else if (rows.length === 0) {
    state = <Empty label="No series listed">The keeper lists hourly series ahead of time on a running stack; an account with the lister role can list more.</Empty>;
  }

  return (
    <section aria-labelledby="timetable-head" className="min-w-0" style={{ '--markets-filter': `${filterH}px` } as CSSProperties}>
      {all && all.length > 0 && !market.isError ? <Highlights rows={all} now={now} /> : null}
      <div className="mb-3 mt-10 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 id="timetable-head" className="type-display text-h3 text-fg">
          {head.title}
        </h2>
        <p className="text-caption text-fg-3">{captionText(head.dek)}</p>
      </div>
      <FilterBar
        keys={keys}
        keyValue={key}
        onKey={setKey}
        window={window}
        onWindow={setWindow}
        openOnly={openOnly}
        onOpenOnly={setOpenOnly}
        count={all && rows ? `${rows.length} of ${all.length} series` : undefined}
        onHeight={onFilterHeight}
      />
      <div className="mt-2 min-w-0">
        <Timetable groups={groups} symbol={symbol} recorded={isSnapshotChain(protocol.chainId)} state={state} measured={measured} />
      </div>
      {/* where the figures come from, under the table they describe (the head stays short on phones) */}
      {m ? (
        <p className="mt-4 max-w-none text-caption text-fg-3">
          {captionText(
            provenanceText({
              chainId: protocol.chainId,
              block: m.head.number,
              at: m.now,
              n: [m.rows.length, 'series'],
              extra: ['prices $/M dTok', 'best bid and ask resting (resale asks only while a series delivers), last print transacted', `volume in lots and ${symbol}`],
            }),
          )}
        </p>
      ) : null}
    </section>
  );
}
