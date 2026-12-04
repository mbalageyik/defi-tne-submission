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
import { CaptionLine, glueLast, gluedUtc, Head2, LINK, PhaseDot, TickerLink, useTabletTable, WindowCell } from './parts.js';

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

/**
 * The action note as it reads in its cell: balanced over its lines, the last two words glued so no
 * word sits alone ("drawing: use" / "the API key"). "nothing to redeem" keeps its plain spaces (the buyer
 * journey matches them) and never breaks.
 */
export function ActionNote({ text }: { readonly text: string }) {
  return text === 'nothing to redeem' ? (
    <span className="whitespace-nowrap text-caption text-fg-2">{text}</span>
  ) : (
    <span className="block text-balance text-caption text-fg-2">{glueLast(text)}</span>
  );
}

export type HoldingColumn = 'series' | 'units' | 'window' | 'state' | 'rate' | 'payout' | 'action';

/**
 * The Holdings columns in order. Stacked on phones: units beside the state, then the window and the payout
 * a row each and the action under them (no rate: the strip sums it). A tablet (640–1023 px) also leaves the
 * rate out, so the table fits its column.
 */
export function holdingColumns(stacked: boolean, tablet: boolean): readonly HoldingColumn[] {
  if (stacked) return ['series', 'units', 'state', 'window', 'payout', 'action'];
  return ['series', 'units', 'window', 'state', ...(tablet ? [] : (['rate'] as const)), 'payout', 'action'];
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
        note={s.drawing.series > 0 ? glueLast(`${plural(s.drawing.series, 'series', 'series')} in delivery`) : glueLast('no series held is in delivery')}
      />
      <Stat
        size="m"
        label="Redeemable now"
        value={moneyText(s.redeem.amount)}
        unit={symbol}
        note={s.redeem.series > 0 ? `in${NBSP}${plural(s.redeem.series, 'series', 'series').replace(' ', NBSP)}` : glueLast('nothing finalized to redeem')}
      />
      <Stat size="m" label="Settling" value={countText(s.settling)} unit="series" note={glueLast('redeem once every seller settles')} />
      <Stat
        size="m"
        label="Upcoming"
        value={countText(s.upcoming.series)}
        unit="series"
        note={s.upcoming.nextStart !== null ? `the next starts ${gluedUtc(s.upcoming.nextStart)}` : glueLast('none bought ahead')}
      />
    </StatStrip>
  );
}

export function HoldingsTable({ protocol, view, symbol }: { readonly protocol: DeployedProtocol; readonly view: HoldingsView; readonly symbol: string }) {
  const [open, setOpen] = useState(false);
  const foldId = useId();
  const rowId = useId();
  const recorded = isSnapshotChain(protocol.chainId);
  // Phones stack the rows into blocks of label-value pairs: units beside the state, the window and the
  // payout a row each, then the action (Redeem spans the block). Phones and tablets leave the rate out: the
  // strip above sums it, and the caption says what one unit draws.
  const stacked = !useMinWidth('sm', true);
  const tablet = useTabletTable();
  const groups = groupHoldings(view.holdings);
  const { active, done, totals } = groups;
  const tickerId = (h: Holding): string => `${rowId}-${h.seriesId}`;
  const series: Column<Holding> = {
    key: 'series',
    header: 'Series',
    primary: true,
    render: (h) => <TickerLink seriesId={h.seriesId} ticker={h.ticker} id={tickerId(h)} />,
  };
  const units: Column<Holding> = { key: 'units', header: 'Units', align: 'right', render: (h) => countText(h.units) };
  const when: Column<Holding> = {
    key: 'window',
    header: `Delivery window${NBSP}(UTC)`,
    label: 'Window (UTC)',
    block: true,
    render: (h) => <WindowCell start={h.series.start} end={h.series.end} />,
  };
  const state: Column<Holding> = { key: 'state', header: 'State', render: (h) => <PhaseDot phase={h.phase} recorded={recorded} /> };
  const rate: Column<Holding> = { key: 'rate', header: <Head2 first="Rate" second="dTok/min" />, label: 'Rate dTok/min', align: 'right', render: (h) => countText(h.ratePerMinute) };
  const payout: Column<Holding> = {
    key: 'payout',
    header: <Head2 first={`Redemption${NBSP}·`} second={symbol} />,
    label: `Redemption${NBSP}· ${symbol}`,
    align: 'right',
    // A row of its own on phones, its label over the figure.
    block: stacked,
    render: (h) => (h.payout === null ? <Missing why="known once every seller is settled" /> : moneyText(h.payout)),
  };
  const action: Column<Holding> = {
    key: 'action',
    header: <span className="sr-only">Action</span>,
    // On phones the note or the full-width Redeem speaks for itself: no "Action" label over it.
    label: stacked ? '' : 'Action',
    block: true,
    render: (h) => {
      const a = holdingAction(h);
      // The button's name stays "Redeem"; its description is the row's ticker.
      return a.redeem ? (
        <TxButton protocol={protocol} small variant="secondary" label="Redeem" plan={planRedeem(protocol, h)} block={stacked} describedBy={tickerId(h)} />
      ) : (
        <ActionNote text={a.text} />
      );
    },
  };
  const byKey: Readonly<Record<HoldingColumn, Column<Holding>>> = { series, units, window: when, state, rate, payout, action };
  const columns = holdingColumns(stacked, tablet).map((k) => byKey[k]);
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
          <span className="block text-pretty text-caption text-fg-2">{glueLast('Nothing to draw, redeem or wait for: every series held is finalized with nothing left to redeem.')}</span>
        ) : (
          <Empty label="No units held">
            Buy lots of a series on{' '}
            <Link to="/markets" className={LINK}>
              <LinkArrow>Markets</LinkArrow>
            </Link>
            {`; one unit draws 10,000 dTok per minute during the series' delivery${NBSP}window.`}
          </Empty>
        )
      }
      // What is redeemable and what is folded away are said by the strip and the fold row: the caption
      // keeps where the figures come from and what one unit draws.
      caption={
        <CaptionLine
          text={provenanceText({
            chainId: protocol.chainId,
            block: view.head.number,
            at: view.now,
            n: [totals.series, `of ${countText(view.seriesCount)} series held`],
            extra: ['1 unit = 10,000 dTok per minute'],
          })}
        />
      }
    />
  );
}
