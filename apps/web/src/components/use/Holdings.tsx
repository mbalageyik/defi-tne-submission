/**
 * Holdings (docs/DESIGN.md §4.7): units per series with the delivery window, the series state, the
 * throughput the units entitle the holder to draw, and redemption once the series is finalized. Rows
 * come in the order they need the holder: drawing now, redeemable, settling, upcoming. Finalized series
 * with nothing left to redeem fold into one summary row that opens to list them. Above the table, a
 * strip of what the holder has now: the throughput it can draw, what it can redeem, what is settling
 * and what starts next.
 */
import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { countText, moneyText, plural, provenanceText } from '../../lib/format.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { isSnapshotChain } from '../../lib/snapshot.js';
import { groupHoldings, holdingsSummary, planRedeem, type Holding, type HoldingsView } from '../../lib/use.js';
import { buttonClass } from '../atlas/classes.js';
import { LinkArrow } from '../atlas/icons.js';
import { StatStrip } from '../atlas/StatStrip.js';
import { NBSP } from '../atlas/tokens.js';
import { useMinWidth } from '../atlas/useMediaQuery.js';
import { DataTable, TableRow, type Column } from '../DataTable.js';
import { Stat } from '../Stat.js';
import { Empty } from '../States.js';
import { TxButton } from '../TxButton.js';
import { Missing } from '../Value.js';
import { gluedUtc, Head2, LINK, PhaseDot, TickerLink, useTabletTable, WindowCell } from './parts.js';

/** What the holder can do with a holding now, for the action cell. */
export function holdingAction(h: Pick<Holding, 'phase' | 'payout'>): { readonly redeem: boolean; readonly text: string } {
  switch (h.phase) {
    case 'finalized':
      return h.payout !== null && h.payout > 0n ? { redeem: true, text: '' } : { redeem: false, text: 'nothing to redeem' };
    case 'trading':
      return { redeem: false, text: 'draw from delivery start' };
    case 'delivering':
      return { redeem: false, text: 'drawing: use the API key' };
    case 'awaiting-reports':
    case 'settling':
      return { redeem: false, text: 'redeem after every seller settles' };
    case 'closed':
      return { redeem: false, text: 'closed without a primary trade' };
  }
}

/** The summary of the folded rows: "14 finalized series · 56 units · nothing to redeem". */
export function foldText(done: readonly Holding[], units: bigint): string {
  return `${plural(done.length, 'finalized series', 'finalized series')} · ${plural(units, 'unit')} · nothing to redeem`;
}

/** What the holder has now, as a strip: the lead is the throughput it can draw this minute. */
export function HoldingsStrip({ view, symbol }: { readonly view: HoldingsView; readonly symbol: string }) {
  const s = holdingsSummary(view.holdings);
  return (
    <StatStrip lead label="Holdings figures">
      <Stat
        size="xl"
        label="Drawing now"
        value={countText(s.drawing.rate)}
        unit="dTok/min"
        note={s.drawing.series > 0 ? `${plural(s.drawing.series, 'series', 'series')} in delivery` : 'no series held is in delivery'}
      />
      <Stat
        size="m"
        label="Redeemable now"
        value={moneyText(s.redeem.amount)}
        unit={symbol}
        note={s.redeem.series > 0 ? `in ${plural(s.redeem.series, 'series', 'series')}` : 'nothing finalized to redeem'}
      />
      <Stat size="m" label="Settling" value={countText(s.settling)} unit="series" note="redeem once every seller settles" />
      <Stat
        size="m"
        label="Upcoming"
        value={countText(s.upcoming.series)}
        unit="series"
        note={s.upcoming.nextStart !== null ? `the next starts ${gluedUtc(s.upcoming.nextStart)}` : 'none bought ahead'}
      />
    </StatStrip>
  );
}

export function HoldingsTable({ protocol, view, symbol }: { readonly protocol: DeployedProtocol; readonly view: HoldingsView; readonly symbol: string }) {
  const [open, setOpen] = useState(false);
  const foldId = useId();
  const rowId = useId();
  const recorded = isSnapshotChain(protocol.chainId);
  // Phones stack the rows: Redeem spans the block. A tablet leaves the rate out (the strip sums it).
  const stacked = !useMinWidth('sm', true);
  const tablet = useTabletTable();
  const groups = groupHoldings(view.holdings);
  const { active, done, totals } = groups;
  const tickerId = (h: Holding): string => `${rowId}-${h.seriesId}`;
  const columns: Column<Holding>[] = [
    {
      key: 'series',
      header: 'Series',
      primary: true,
      render: (h) => <TickerLink seriesId={h.seriesId} ticker={h.ticker} id={tickerId(h)} />,
    },
    { key: 'units', header: 'Units', align: 'right', render: (h) => countText(h.units) },
    {
      key: 'window',
      header: 'Delivery window (UTC)',
      label: 'Window (UTC)',
      block: true,
      render: (h) => <WindowCell start={h.series.start} end={h.series.end} />,
    },
    { key: 'state', header: 'State', render: (h) => <PhaseDot phase={h.phase} recorded={recorded} /> },
    ...(tablet
      ? []
      : [{ key: 'rate', header: <Head2 first="Rate" second="dTok/min" />, label: 'Rate dTok/min', align: 'right', render: (h) => countText(h.ratePerMinute) } satisfies Column<Holding>]),
    {
      key: 'payout',
      header: <Head2 first={`Redemption${NBSP}·`} second={symbol} />,
      label: `Redemption${NBSP}· ${symbol}`,
      align: 'right',
      render: (h) => (h.payout === null ? <Missing why="known once every seller is settled" /> : moneyText(h.payout)),
    },
    {
      key: 'action',
      header: <span className="sr-only">Action</span>,
      label: 'Action',
      block: true,
      render: (h) => {
        const a = holdingAction(h);
        // The button's name stays "Redeem"; its description is the row's ticker.
        return a.redeem ? (
          <TxButton protocol={protocol} small variant="secondary" label="Redeem" plan={planRedeem(protocol, h)} block={stacked} describedBy={tickerId(h)} />
        ) : (
          <span className="text-caption text-fg-2">{a.text}</span>
        );
      },
    },
  ];
  const fold =
    done.length > 0 ? (
      <>
        <tbody>
          <tr>
            <td colSpan={columns.length} data-primary="">
              <span className="flex flex-wrap items-center gap-x-4 gap-y-2 py-1">
                <span className="text-ui text-fg-2">{foldText(done, totals.doneUnits)}</span>
                <button type="button" className={buttonClass('secondary', 'sm')} aria-expanded={open} aria-controls={foldId} onClick={() => setOpen((o) => !o)}>
                  {open ? 'Hide them' : 'Show them'}
                </button>
              </span>
            </td>
          </tr>
        </tbody>
        <tbody id={foldId} hidden={!open}>
          {open ? done.map((h, i) => <TableRow key={String(h.seriesId)} columns={columns} row={h} index={i} />) : null}
        </tbody>
      </>
    ) : null;
  return (
    <DataTable
      label="Holdings"
      mobile="stack2"
      columns={columns}
      rows={active}
      rowKey={(h) => String(h.seriesId)}
      after={fold}
      empty={
        done.length > 0 ? (
          <span className="text-caption text-fg-2">Nothing to draw, redeem or wait for: every series held is finalized with nothing left to redeem.</span>
        ) : (
          <Empty label="No units held">
            Buy lots of a series on{' '}
            <Link to="/markets" className={LINK}>
              <LinkArrow>Markets</LinkArrow>
            </Link>
            ; one unit draws 10,000 dTok per minute during the series' delivery window.
          </Empty>
        )
      }
      caption={provenanceText({
        chainId: protocol.chainId,
        block: view.head.number,
        at: view.now,
        n: [totals.series, `of ${countText(view.seriesCount)} series held`],
        extra: [
          `${countText(active.length)} active · ${countText(done.length)} finalized with nothing to redeem`,
          `redeemable now ${moneyText(totals.redeemable)} ${symbol}${totals.redeemableSeries > 0 ? ` in ${plural(totals.redeemableSeries, 'series', 'series')}` : ''}`,
          '1 unit = 10,000 dTok per minute',
        ],
      })}
    />
  );
}
