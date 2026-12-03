/**
 * Markets (docs/DESIGN.md §9.2): every listed series with its window, best resting prices, last print,
 * volume and state. Filters by index key, window and open/all; rows sort by state, then time.
 */
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { WINDOW_INFO, windowCode, keyLabel } from '@tne/sdk';
import { ActivityNote } from '../components/ActivityNote.js';
import { DataTable, type Column } from '../components/DataTable.js';
import { Glossary } from '../components/Glossary.js';
import { Empty, ErrorState } from '../components/States.js';
import { StatusChip } from '../components/StatusChip.js';
import { Missing, Price } from '../components/Value.js';
import { ProtocolGate } from '../components/ProtocolGate.js';
import { useDeployed } from '../lib/deployedContext.js';
import { lotsText, moneyText, provenanceText, timeCell, windowLengthText } from '../lib/format.js';
import type { SeriesRow } from '../lib/market.js';
import { useMarket, useTokenSymbol } from '../lib/queries.js';
import { isOpenPhase, PHASE_INFO } from '../lib/seriesState.js';

export function MarketsPage() {
  return (
    <div className="wrap page">
      <div className="page-kicker">Markets</div>
      <h1 className="page-title">Series</h1>
      <p className="lede">
        One series per index key and delivery window. Primary trading closes when delivery starts; holders can resell until it ends.
      </p>
      <Glossary terms={['dgt', 'lot', 'price', 'primary']} />
      <ProtocolGate inline>
        <SeriesTable />
      </ProtocolGate>
    </div>
  );
}

type WindowFilter = 'all' | number;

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

function SeriesTable() {
  const protocol = useDeployed();
  const market = useMarket(protocol);
  const symbol = useTokenSymbol(protocol);
  const [key, setKey] = useState('all');
  const [window, setWindow] = useState<WindowFilter>('all');
  const [openOnly, setOpenOnly] = useState(true);
  const all = market.data?.rows;
  const keys = useMemo(() => [...new Set((all ?? []).map(keyOf))].sort(), [all]);
  const rows = useMemo(() => (all ? filterRows(all, { key, window, openOnly }) : undefined), [all, key, window, openOnly]);

  const columns: Column<SeriesRow>[] = [
    {
      key: 'ticker',
      header: 'Ticker',
      primary: true,
      mono: true,
      nowrap: true,
      render: (r) => <Link to={`/series/${r.id}`}>{r.ticker}</Link>,
    },
    { key: 'window', header: 'Window', mono: true, nowrap: true, render: (r) => windowLengthText(r.series.window) },
    { key: 'start', header: 'Delivery start (UTC)', label: 'Start', align: 'right', render: (r) => timeCell(r.series.start) },
    { key: 'end', header: 'End (UTC)', align: 'right', hidePhone: true, render: (r) => timeCell(r.series.end) },
    {
      key: 'bid',
      header: 'Best bid',
      align: 'right',
      render: (r) => <Price value={r.bestBid} kind="posted" why={isOpenPhase(r.phase) ? 'no resting bid' : 'no longer trading'} />,
    },
    {
      key: 'ask',
      header: 'Best ask',
      align: 'right',
      render: (r) => <Price value={r.bestAsk} kind="posted" why={isOpenPhase(r.phase) ? 'no resting ask' : 'no longer trading'} />,
    },
    { key: 'last', header: 'Last print', align: 'right', render: (r) => <Price value={r.lastPrint?.price} kind="transacted" why="no trade yet" /> },
    {
      key: 'volume',
      header: `Volume · lots, ${symbol}`,
      label: 'Volume',
      align: 'right',
      nowrap: true,
      render: (r) =>
        r.trades === 0 ? (
          <Missing why="no trade yet" />
        ) : (
          <span title={`${moneyText(r.volumeNotional)} ${symbol} in ${r.trades === 1 ? '1 trade' : `${r.trades} trades`}`}>
            {lotsText(r.volumeLots)} <span className="faint">· {moneyText(r.volumeNotional)}</span>
          </span>
        ),
    },
    {
      key: 'state',
      header: 'State',
      render: (r) => <StatusChip chip={{ ...PHASE_INFO[r.phase].chip, label: PHASE_INFO[r.phase].label }} title={PHASE_INFO[r.phase].description} />,
    },
  ];

  const filtered = all !== undefined && rows !== undefined && rows.length === 0 && all.length > 0;
  const m = market.data;
  return (
    <section className="section" aria-label="Series">
      <div className="filters">
        <label className="row">
          <span className="field__label">Key</span>
          <select className="select" value={key} onChange={(e) => setKey(e.target.value)}>
            <option value="all">All keys</option>
            {keys.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        </label>
        <span className="row">
          <span className="field__label">Window</span>
          <span className="seg" role="group" aria-label="Window">
            <button type="button" aria-pressed={window === 'all'} onClick={() => setWindow('all')}>
              All
            </button>
            {Object.values(WINDOW_INFO).map((w, i) => (
              <button key={w.code} type="button" aria-pressed={window === i} onClick={() => setWindow(i)} title={w.name}>
                {windowCode(i)}
              </button>
            ))}
          </span>
        </span>
        <span className="seg" role="group" aria-label="Which series">
          <button type="button" aria-pressed={openOnly} onClick={() => setOpenOnly(true)}>
            Open
          </button>
          <button type="button" aria-pressed={!openOnly} onClick={() => setOpenOnly(false)}>
            All
          </button>
        </span>
      </div>
      <ActivityNote chainId={protocol.chainId} />
      <DataTable
        label="Series"
        mobile="stack2"
        columns={columns}
        rows={rows}
        rowKey={(r) => String(r.id)}
        error={market.isError ? <ErrorState label="Could not read the series" error={market.error} onRetry={() => void market.refetch()} /> : undefined}
        empty={
          filtered ? (
            <Empty label="No series match">
              {openOnly ? 'No open series match these filters; ' : 'No series match these filters; '}
              <button type="button" className="btn btn--quiet" onClick={() => { setKey('all'); setWindow('all'); setOpenOnly(false); }}>
                show all {all!.length}
              </button>
            </Empty>
          ) : (
            <Empty label="No series listed">
              The keeper lists hourly series ahead of time on a running stack; an account with the lister role can list more.
            </Empty>
          )
        }
        caption={
          m
            ? provenanceText({
                chainId: protocol.chainId,
                block: m.head.number,
                at: m.now,
                n: [m.rows.length, 'series'],
                extra: ['prices $/M dTok', 'best bid and ask resting, last print transacted'],
              })
            : undefined
        }
      />
    </section>
  );
}
