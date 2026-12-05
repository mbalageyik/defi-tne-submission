/**
 * The series as a timetable (docs/DESIGN.md §4.2): one table, its rows grouped under group rows by
 * delivery start ("Delivering now", "Starts 14:00 UTC · in 55 min", "Settling", "Finalized"), 40 px rows.
 * Columns: the series (its logo and name, the window under it), the last price with its change, best bid
 * and best ask in their side colours, volume (lots and the token amount), state, and Trade. Below 768 px
 * each row is a block of three lines: the series, then last, bid and ask side by side, then volume,
 * state and Trade, each cell labelled from its column (one DOM, restyled by CSS).
 */
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { buttonClass, cx } from '../atlas/classes.js';
import { Delta } from '../atlas/Delta.js';
import { fullNameOf, SeriesLabel } from '../atlas/SeriesLabel.js';
import { SidePrice } from '../atlas/BookParts.js';
import { StatusDot } from '../atlas/StatusDot.js';
import { percentChange } from '../atlas/tokens.js';
import { Missing } from '../Value.js';
import { lotsText, moneyText, priceText } from '../../lib/format.js';
import type { SeriesRow } from '../../lib/market.js';
import { isOpenPhase, PHASE_INFO } from '../../lib/seriesState.js';
import type { TimetableGroup } from './timetableModel.js';
import type { Measured } from '../../lib/performance.js';
import { PerfCell } from './Performance.js';

interface Col {
  readonly key: string;
  readonly header: string;
  /** The cell's label in the stacked phone layout. */
  readonly label: string;
  readonly align?: 'right';
  /** Classes of the header and the cells (visibility by width): a column shown here is left out on phones. */
  readonly show?: string;
  /** Classes of the cell on phones instead of the labelled block (the state, beside the ticker). */
  readonly phone?: string;
  readonly render: (r: SeriesRow) => ReactNode;
}

const num = (v: bigint | null | undefined): number | null => (v === null || v === undefined ? null : Number(v));

function columns(symbol: string, recorded: boolean, measured: ReadonlyMap<string, Measured> | undefined): Col[] {
  return [
    {
      key: 'ticker',
      header: 'Series',
      label: 'Series',
      // the plain name with its window under it; the contract code is in the tooltip (SeriesLabel)
      render: (r) => <SeriesLabel ticker={r.ticker} seriesId={r.id} mark />,
    },
    // what the series delivers: the grade's guaranteed speed (or the gateway's measured one) and quality, from 1024 px
    {
      key: 'perf',
      header: 'Performance',
      label: 'Performance',
      show: 'hidden lg:table-cell',
      render: (r) => <PerfCell grade={r.series.grade} measured={measured?.get(String(r.id))} />,
    },
    {
      key: 'last',
      header: 'Last price',
      label: 'Last price',
      align: 'right',
      render: (r) =>
        r.lastPrint ? (
          <span className="inline-flex items-baseline justify-end gap-2 whitespace-nowrap max-md:flex-wrap max-md:justify-start max-md:gap-x-1.5 max-md:gap-y-0">
            <span className="font-semibold text-fg">{priceText(r.lastPrint.price)}</span>
            {r.previousPrint ? <Delta value={percentChange(num(r.previousPrint.price), num(r.lastPrint.price))} size="sm" /> : null}
          </span>
        ) : (
          <Missing why="no trade yet" />
        ),
    },
    {
      key: 'bid',
      header: 'Best bid',
      label: 'Best bid',
      align: 'right',
      render: (r) => (r.bestBid !== null ? <SidePrice side="bid">{priceText(r.bestBid)}</SidePrice> : <Missing why={isOpenPhase(r.phase) ? 'no resting bid' : 'no longer trading'} />),
    },
    {
      key: 'ask',
      header: 'Best ask',
      label: 'Best ask',
      align: 'right',
      // while a series delivers only resale asks can be bought (lib/market.ts): say so when there is none
      render: (r) =>
        r.bestAsk !== null ? (
          <SidePrice side="ask">{priceText(r.bestAsk)}</SidePrice>
        ) : (
          <Missing why={r.phase === 'delivering' ? 'no resale ask: primary asks closed at delivery start' : isOpenPhase(r.phase) ? 'no resting ask' : 'no longer trading'} />
        ),
    },
    {
      key: 'volume',
      header: 'Volume',
      label: 'Volume',
      align: 'right',
      render: (r) =>
        r.trades === 0 ? (
          <Missing why="no trade yet" />
        ) : (
          <span className="whitespace-nowrap max-md:whitespace-normal" title={`${moneyText(r.volumeNotional)} ${symbol} in ${r.trades === 1 ? '1 trade' : `${r.trades} trades`}`}>
            {lotsText(r.volumeLots)} <span className="text-fg-3">· {moneyText(r.volumeNotional)}</span>
          </span>
        ),
    },
    {
      key: 'state',
      header: 'State',
      label: 'State',
      render: (r) => <PhaseDot row={r} recorded={recorded} />,
    },
    {
      key: 'trade',
      header: '',
      label: '',
      align: 'right',
      // phones: the last cell of the volume and state line, at its end
      phone: 'max-md:block max-md:self-end max-md:justify-self-end',
      render: (r) => {
        const open = r.phase === 'trading' || r.phase === 'delivering';
        return (
          <Link
            to={`/series/${r.id}`}
            aria-label={`${open ? 'Trade' : 'View'} ${fullNameOf(r.ticker)}`}
            className={cx(buttonClass(open ? 'secondary' : 'ghost', 'sm'), 'no-underline hover:no-underline')}
          >
            {open ? 'Trade' : 'View'}
          </Link>
        );
      },
    },
  ];
}

function PhaseDot({ row, recorded }: { readonly row: SeriesRow; readonly recorded: boolean }) {
  const info = PHASE_INFO[row.phase];
  // on the Demo snapshot nothing is live (DESIGN §2.2.1): the recording's "now" is ink
  return <StatusDot tone={recorded && info.dot.tone === 'live' ? 'ink' : info.dot.tone} hollow={info.dot.hollow} label={info.label} title={info.description} />;
}

/**
 * Column heads: from 1024 px they stick under the sticky filter bar (whose height the page passes in
 * --markets-filter), on the ground, their hairline drawn on the cell so it travels with it.
 */
const HEAD =
  'type-label py-1.5 pr-4 text-left font-medium text-fg-3 last:pr-0 bg-ground shadow-[inset_0_-1px_0_var(--a-rule)] lg:sticky lg:top-[calc(var(--a-header)+var(--markets-filter,0px))] lg:z-[5]';
const CELL = 'py-3 pr-4 align-middle last:pr-0 max-md:min-w-0 max-md:py-1 max-md:pr-0';
/** A cell on phones: a block, its column's label above its value. */
const PHONE_CELL =
  'max-md:block max-md:text-left max-md:before:mb-0.5 max-md:before:block max-md:before:type-label max-md:before:text-fg-3 max-md:before:content-[attr(data-label)]';

export interface TimetableProps {
  readonly groups: readonly TimetableGroup[];
  readonly symbol: string;
  /** The Demo snapshot or a stale head: nothing is drawn as live. */
  readonly recorded?: boolean | undefined;
  /** Rendered in the body instead of the groups: the loading line, an error, an empty state. */
  readonly state?: ReactNode | undefined;
  /** The gateway's measurements per series id (series in delivery), when the gateway answers. */
  readonly measured?: ReadonlyMap<string, Measured> | undefined;
}

export function Timetable({ groups, symbol, recorded = false, state, measured }: TimetableProps) {
  const cols = columns(symbol, recorded, measured);
  return (
    <table aria-label="Series" className="w-full min-w-0 border-collapse text-ui text-fg">
      <thead className="max-md:hidden">
        <tr>
          {cols.map((c) => (
            <th key={c.key} scope="col" className={cx(HEAD, c.align === 'right' && 'text-right', c.show)}>
              {c.header || <span className="sr-only">Action</span>}
            </th>
          ))}
        </tr>
      </thead>
      {state !== undefined ? (
        <tbody>
          <tr>
            <td colSpan={cols.length} className="py-6">
              {state}
            </td>
          </tr>
        </tbody>
      ) : (
        groups.map((g, gi) => (
          <tbody key={g.key}>
            <tr>
              <th colSpan={cols.length} scope="rowgroup" className={cx('pb-2 text-left font-normal', gi === 0 ? 'pt-2' : 'pt-6')}>
                <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-fg pb-2">
                  {g.kind === 'delivering' ? <StatusDot tone={recorded ? 'ink' : 'live'} label={<span className="text-ui font-semibold text-fg">{g.label}</span>} /> : <span className="text-ui font-semibold text-fg">{g.label}</span>}
                  {g.note ? <span className="text-caption text-fg-3">{g.note}</span> : null}
                  <span className="ml-auto text-caption text-fg-3">{g.rows.length === 1 ? '1 series' : `${g.rows.length} series`}</span>
                </span>
              </th>
            </tr>
            {g.rows.map((r) => (
              <tr key={String(r.id)} className="border-b border-rule hover:bg-inset max-md:grid max-md:grid-cols-3 max-md:gap-x-3 max-md:gap-y-2 max-md:py-3 max-md:hover:bg-transparent">
                {cols.map((c) =>
                  c.key === 'ticker' ? (
                    <td key={c.key} data-label={c.label} className="min-w-0 py-3 pr-4 align-middle max-md:col-span-3 max-md:block max-md:py-0 max-md:pr-0">
                      {c.render(r)}
                    </td>
                  ) : (
                    <td key={c.key} data-label={c.label} className={cx(CELL, c.align === 'right' && 'text-right tabular-nums', c.show ? cx(c.show, 'max-md:hidden') : (c.phone ?? PHONE_CELL))}>
                      {c.render(r)}
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        ))
      )}
    </table>
  );
}
