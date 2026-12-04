/**
 * The Compute Price Index as a market list (docs/DESIGN.md §4.4), the way a trading app lists its pairs: one
 * row per key with its logo and name in the words of its series ("Nova · US East", §6.10), the index price
 * (the official value) with its change, the last print, the recent periods as a trend line, the volume
 * behind the value, its state, how many of its series trade now, and Trade, which opens Markets filtered to
 * the key (`/markets?key=…`). Every figure is a read of ComputePriceIndex or of the market; the detailed
 * board (n, pairs, flags) follows on the page.
 */
import { Link } from 'react-router-dom';
import type { Hex } from 'viem';
import { keyLabelName } from '@tne/sdk';
import { countText, relativeText, timeText } from '../../lib/format.js';
import { indexHeadline } from '../../lib/headline.js';
import { historySteps, indexValueText, indexVolumeShort, officialChange, valueSuffixOf, type IndexKeyRow, type IndexKeysView } from '../../lib/indexData.js';
import type { IndexPointData } from '../../lib/market.js';
import { keyHref } from '../../lib/routes.js';
import { buttonClass, cx, PANEL } from '../atlas/classes.js';
import { Delta } from '../atlas/Delta.js';
import { SeriesMark } from '../atlas/SeriesMark.js';
import { StatusDot } from '../atlas/StatusDot.js';
import { StepLine } from '../atlas/StepLine.js';
import { DataTable, type Column } from '../DataTable.js';
import { Missing } from '../Value.js';
import { keyStatus, keySub } from './KeysTable.js';

/** Markets filtered to one key. */
export const marketsHref = (label: string): string => `/markets?key=${encodeURIComponent(label)}`;

export interface IndexMarketProps {
  readonly view: IndexKeysView;
  readonly histories?: ReadonlyMap<Hex, readonly IndexPointData[]> | undefined;
  /** Open series per key label (from the market); undefined while it is read. */
  readonly openSeries?: ReadonlyMap<string, number> | undefined;
}

const ACTION = cx(buttonClass('secondary', 'sm'), 'no-underline hover:no-underline max-sm:w-full');

export function IndexMarket({ view, histories, openSeries }: IndexMarketProps) {
  const now = view.head.timestamp;
  const columns: Column<IndexKeyRow>[] = [
    {
      key: 'key',
      header: 'Index',
      primary: true,
      render: (r) => {
        const n = keyLabelName(r.label);
        return (
          <span className="flex min-w-0 items-center gap-3" title={`Index key ${r.label}`}>
            <SeriesMark grade={n ? Number(r.label.slice(5, 6)) : 0} size={34} />
            <span className="flex min-w-0 flex-col gap-0.5">
              <Link to={keyHref(r.label)} className="whitespace-nowrap text-ui font-semibold text-fg underline decoration-rule-2 underline-offset-4 hover:decoration-fg">
                {n ? n.title : 'Commitment slices'}
              </Link>
              <span className="text-caption text-fg-3">{keySub(r.label)}</span>
            </span>
          </span>
        );
      },
    },
    {
      key: 'price',
      header: 'Index price',
      align: 'right',
      render: (r) => {
        const recent = histories?.get(r.key);
        const change = recent ? officialChange(r.official, recent) : null;
        return r.official ? (
          <span className="flex flex-col items-end gap-0.5">
            <span className="whitespace-nowrap">
              <span className="type-figure text-fig-m text-fg">{indexValueText(r.kind, r.official.value)}</span>
              <span className="ml-1 text-caption text-fg-3">{valueSuffixOf(r.kind)}</span>
            </span>
            <Delta value={change} size="sm" missing={recent ? 'no earlier official value' : 'reading the chain'} />
          </span>
        ) : (
          <Missing why="no official value yet" />
        );
      },
    },
    {
      key: 'last',
      header: 'Last print',
      align: 'right',
      render: (r) =>
        r.lastPrint ? (
          <span className="flex flex-col items-end gap-0.5" title={timeText(r.lastPrint.timestamp)}>
            <span className="tabular-nums text-fg">{indexValueText(r.kind, r.lastPrint.price)}</span>
            <span className="whitespace-nowrap text-caption text-fg-3">{relativeText(r.lastPrint.timestamp, now)}</span>
          </span>
        ) : (
          <Missing why="no print yet" />
        ),
    },
    {
      key: 'trend',
      header: 'Trend',
      hidePhone: true,
      render: (r) => {
        const recent = histories?.get(r.key);
        const all = recent ? historySteps(recent, view.periodLength) : [];
        const steps = all.slice(Math.max(0, all.findIndex((x) => x.value !== null)));
        return steps.some((s) => s.value !== null) ? (
          <StepLine
            spark
            sparkWidth={110}
            height={28}
            points={steps}
            unit={valueSuffixOf(r.kind)}
            valueText={(v) => indexValueText(r.kind, BigInt(Math.round(v)))}
            timeText={(t) => timeText(BigInt(t))}
            label={`${keyLabelName(r.label)?.title ?? r.label}, recent official values`}
          />
        ) : (
          <Missing why={recent ? 'no official value in the recent periods' : 'reading the chain'} />
        );
      },
    },
    {
      key: 'volume',
      header: 'Volume',
      align: 'right',
      render: (r) => (r.official ? <span className="whitespace-nowrap">{indexVolumeShort(r.kind, r.official.point.volume)}</span> : <Missing why="no official value yet" />),
    },
    {
      key: 'state',
      header: 'State',
      render: (r) => {
        const h = indexHeadline({ official: r.official, latest: r.latest, publishedCount: r.publishedCount, periodLength: view.periodLength, now });
        const st = keyStatus(h);
        return st === 'sufficient' ? (
          <StatusDot tone="ink" label="Sufficient" />
        ) : st === 'carried' ? (
          <StatusDot tone="ink" hollow label="Carried" />
        ) : (
          <StatusDot tone="muted" hollow label="No value yet" />
        );
      },
    },
    {
      key: 'open',
      header: 'Open series',
      align: 'right',
      render: (r) => {
        if (r.kind !== 'dgt') return <span className="text-caption text-fg-3">desk</span>;
        const n = openSeries?.get(r.label);
        return n === undefined ? <Missing why="reading the market" /> : <span className="tabular-nums">{countText(n)}</span>;
      },
    },
    {
      key: 'action',
      header: <span className="sr-only">Action</span>,
      label: '',
      align: 'right',
      block: true,
      render: (r) =>
        r.kind === 'dgt' ? (
          <Link to={marketsHref(r.label)} className={ACTION} aria-label={`Trade ${keyLabelName(r.label)?.title ?? r.label}`}>
            Trade
          </Link>
        ) : (
          <Link to="/desk" className={ACTION} aria-label="Open the Commitment Desk">
            Desk
          </Link>
        ),
    },
  ];
  return (
    <section aria-label="Index prices" className={cx(PANEL, 'min-w-0 p-5 sm:p-6')}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 className="type-display text-h3 text-fg">Index prices</h2>
        <p className="text-caption text-fg-3">official value of each key · $/M dTok · updated every period</p>
      </div>
      <DataTable label="Index prices" mobile="stack2" columns={columns} rows={view.rows} rowKey={(r) => r.key} />
    </section>
  );
}
