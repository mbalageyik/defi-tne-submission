/**
 * The provider's resting asks (cancel frees their collateral reserve) and primary positions per series
 * with the settlement outcome: open, settleable (anyone may settle), delivered, short (imbalance paid
 * from collateral, then the fund), or settled without a report (counted as delivered in full). A
 * shortfall reads in caution, with its numbers in words (docs/DESIGN.md §2.2).
 */
import { fullNameOf } from '../atlas/SeriesLabel.js';
import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Source } from '@tne/sdk';
import { sourceChip } from '../../lib/chips.js';
import { bpsText, countText, lotsText, moneyText, plural, provenanceText, timeCell, timeText } from '../../lib/format.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import {
  askFillOf,
  foldPositions,
  planCancel,
  planSettle,
  positionOutcome,
  type OutcomeKind,
  type ProviderAsk,
  type ProviderConsole,
  type ProviderPosition,
} from '../../lib/provide.js';
import { isSnapshotChain } from '../../lib/snapshot.js';
import type { SettleAvailability } from '../../lib/seriesState.js';
import { buttonClass } from '../atlas/classes.js';
import { useMinWidth } from '../atlas/useMediaQuery.js';
import { LinkArrow } from '../atlas/icons.js';
import { StatusDot, type StatusTone } from '../atlas/StatusDot.js';
import { NBSP } from '../atlas/tokens.js';
import { DataTable, TableRow, type Column } from '../DataTable.js';
import { Empty } from '../States.js';
import { StatusChip } from '../StatusChip.js';
import { TxButton } from '../TxButton.js';
import { Missing, Price } from '../Value.js';
import { CaptionLine, CautionText, glueLast, gluedUtc, Head2, LINK, PhaseDot, TickerLink, useTabletTable } from '../use/parts.js';

/** A series ticker as a link to its page: mono, wrapping only at its dots, two lines at most. */
export function SeriesLink({ seriesId, ticker }: { readonly seriesId: bigint; readonly ticker: string }) {
  return <TickerLink seriesId={seriesId} ticker={ticker} />;
}

/**
 * What the action cell of an open position says (docs/DESIGN.md §8): when it settles, in a few words, the
 * time glued so it never breaks inside; the full reason is the title. Before the window ends: "Settles
 * from 6 Dec 15:00 UTC". After it, without a report yet: "Settles once reported, or from …" (the end of
 * the grace period, when it settles as delivered in full).
 */
export function settleNote(p: { readonly settle: SettleAvailability; readonly series: { readonly end: bigint } }): { readonly text: string; readonly title: string } {
  const s = p.settle;
  if (s.can) return { text: '', title: '' };
  if (s.until === undefined) return { text: s.reason, title: s.reason };
  if (s.until === p.series.end) {
    return { text: `Settles from ${gluedUtc(s.until)}`, title: `The delivery window ends ${timeText(s.until)}; the position settles from then, from the attested delivery report.` };
  }
  return {
    text: `Settles once reported, or from${NBSP}${gluedUtc(s.until)}`,
    title: `Waiting for the delivery report; without one it settles as delivered in full from ${timeText(s.until)}, when the grace period ends.`,
  };
}

export function AsksTable({ protocol, data }: { readonly protocol: DeployedProtocol; readonly data: ProviderConsole }) {
  // Phones stack the rows: the button names its action, so no "Action" label sits over it.
  const stacked = !useMinWidth('sm', true);
  const columns: Column<ProviderAsk>[] = [
    { key: 'series', header: 'Series', primary: true, render: (a) => <SeriesLink seriesId={a.seriesId} ticker={a.ticker} /> },
    { key: 'id', header: 'Order', mono: true, nowrap: true, render: (a) => `#${a.id}` },
    { key: 'source', header: 'Source', render: (a) => <StatusChip chip={sourceChip(a.source)} /> },
    { key: 'price', header: <Head2 first={`Price${NBSP}·`} second="$/M dTok" />, label: 'Price', align: 'right', render: (a) => <Price value={a.price} kind="posted" /> },
    { key: 'left', header: <Head2 first="Lots" second="left" />, label: 'Lots left', align: 'right', render: (a) => `${countText(a.remaining)} of ${countText(a.lots)}` },
    {
      key: 'fills',
      header: <Head2 first="Fills" second="now" />,
      label: 'Fills now',
      align: 'right',
      hidePhone: true,
      render: (a) => {
        if (a.source !== Source.Primary) return <Missing why="resale asks need no collateral" />;
        if (data.now >= a.start) return <Missing why="delivery started: no longer fillable" />;
        const f = askFillOf(a, data.collateral, data.params);
        if (!f) return <Missing why="this deployment has no default-exposure rule" />;
        if (f.blocker) return <CautionText title={f.blocker}>none: {f.blocker}</CautionText>;
        return f.fillable === a.remaining ? (
          <span title={`filling it in full adds ${moneyText(f.exposure)} of default exposure`}>all</span>
        ) : (
          <CautionText title={`your collateral covers the default exposure of ${lotsText(f.fillable)}`}>
            {countText(f.fillable)} of {countText(a.remaining)}
          </CautionText>
        );
      },
    },
    { key: 'placed', header: <Head2 first="Placed" second="(UTC)" />, label: 'Placed', align: 'right', nowrap: true, hidePhone: true, render: (a) => timeCell(a.createdAt) },
    {
      key: 'action',
      header: <span className="sr-only">Action</span>,
      label: stacked ? '' : 'Action',
      block: true,
      render: (a) => (
        <TxButton
          protocol={protocol}
          small
          variant="danger"
          label="Cancel"
          ariaLabel={`Cancel ask #${a.id} on ${fullNameOf(a.ticker)}`}
          plan={planCancel(protocol, a)}
          note={a.source === Source.Primary && data.now >= a.start ? glueLast('delivery started: no longer fillable, cancel to free its reserve') : undefined}
        />
      ),
    },
  ];
  return (
    <DataTable
      label="Your asks"
      mobile="stack2"
      columns={columns}
      rows={data.asks}
      rowKey={(a) => String(a.id)}
      empty={
        <Empty label="No resting asks">
          {`Place primary asks on a series in trading from its page on${NBSP}`}
          <Link to="/markets" className={LINK}>
            <LinkArrow>Markets</LinkArrow>
          </Link>
        </Empty>
      }
      caption={
        <CaptionLine
          text={provenanceText({ chainId: protocol.chainId, block: data.head.number, at: data.now, n: [data.asks.length, data.asks.length === 1 ? 'ask' : 'asks'], extra: ['prices $/M dTok'] })}
        />
      }
    />
  );
}

/**
 * How each settlement outcome reads: open is hollow and muted, settleable hollow ink (anyone may
 * settle), delivered filled ink, short in caution (its diamond), settled without a report muted.
 */
export const OUTCOME_TONES: Readonly<Record<OutcomeKind, { readonly tone: StatusTone; readonly hollow: boolean }>> = {
  pending: { tone: 'muted', hollow: true },
  settleable: { tone: 'ink', hollow: true },
  delivered: { tone: 'ink', hollow: false },
  short: { tone: 'caution', hollow: false },
  unreported: { tone: 'muted', hollow: false },
};

/** Delivered against what was sold: in full reads in ink, anything short in caution with how much. */
export function DeliveredCell({ bps, title }: { readonly bps: number; readonly title: string }) {
  if (bps >= 10_000) return <span title={title}>{bpsText(bps)}</span>;
  return (
    <CautionText title={title}>{`${bpsText(bps)}${NBSP}· ${bpsText(10_000 - bps).replace(/\.00%$/, '%')}${NBSP}short`}</CautionText>
  );
}

/** The summary of the folded positions: "16 series settled, delivered in full · 64 lots · $87.43 paid". */
export function positionsFoldText(n: number, lots: bigint, paid: bigint): string {
  return `${plural(n, 'series', 'series')} settled, delivered in full · ${lotsText(lots)} · ${moneyText(paid)} paid`;
}

export function PositionsTable({ protocol, data }: { readonly protocol: DeployedProtocol; readonly data: ProviderConsole }) {
  const recorded = isSnapshotChain(protocol.chainId);
  const [open, setOpen] = useState(false);
  const foldId = useId();
  // A tablet leaves out what is known only after settlement (payout, from collateral): the outcome says it.
  const tablet = useTabletTable();
  // Phones stack the rows: the action cell (Settle, or when it settles) needs no "Action" label over it.
  const stacked = !useMinWidth('sm', true);
  const { active, done, doneLots, donePaid } = foldPositions(data.positions);
  const settledColumns: Column<ProviderPosition>[] = tablet
    ? []
    : [
        { key: 'payout', header: 'Payout', align: 'right', render: (p) => (p.settled ? moneyText(p.sellerPayout) : <Missing why="known after settlement" />) },
        {
          key: 'collateral',
          header: <Head2 first="From" second="collateral" />,
          label: 'From collateral',
          align: 'right',
          hidePhone: true,
          render: (p) => (p.settled ? moneyText(p.collateralSlashed) : <Missing why="known after settlement" />),
        },
      ];
  const columns: Column<ProviderPosition>[] = [
    {
      // The series' state reads under its ticker: one column fewer, so the table fits a tablet's column.
      key: 'series',
      header: <Head2 first={`Series${NBSP}·`} second="state" />,
      primary: true,
      render: (p) => (
        <span className="flex flex-col items-start gap-1 py-1">
          <SeriesLink seriesId={p.seriesId} ticker={p.ticker} />
          <PhaseDot phase={p.phase} recorded={recorded} />
        </span>
      ),
    },
    { key: 'lots', header: 'Lots', align: 'right', render: (p) => countText(p.lots) },
    { key: 'notional', header: 'Notional', align: 'right', render: (p) => moneyText(p.notional) },
    {
      key: 'delivered',
      header: 'Delivered',
      align: 'right',
      render: (p) => {
        const bps = p.settled ? p.deliveredBps : p.report?.deliveredBps;
        if (bps === undefined) return <Missing why={data.now < p.series.end ? 'the window has not ended' : 'no report yet'} />;
        return <DeliveredCell bps={bps} title={p.settled ? 'settled' : 'reported, not settled yet'} />;
      },
    },
    {
      key: 'outcome',
      header: 'Outcome',
      render: (p) => {
        const o = positionOutcome(p);
        const { tone, hollow } = OUTCOME_TONES[o.kind];
        return <StatusDot tone={tone} hollow={hollow} label={o.label} title={o.detail} />;
      },
    },
    ...settledColumns,
    {
      key: 'action',
      header: <span className="sr-only">Action</span>,
      label: stacked ? '' : 'Action',
      block: true,
      render: (p) => {
        const o = positionOutcome(p);
        if (o.kind === 'settleable') {
          return (
            <TxButton
              protocol={protocol}
              small
              variant="secondary"
              label="Settle"
              ariaLabel={`Settle ${fullNameOf(p.ticker)}`}
              plan={planSettle(protocol, p.seriesId, data.account)}
              note={p.settle.can && p.settle.basis === 'grace' ? 'no report: full delivery' : undefined}
            />
          );
        }
        if (!p.settle.can && o.kind === 'pending') {
          const note = settleNote(p);
          return (
            <span className="block text-balance text-caption text-fg-2" title={note.title}>
              {note.text}
            </span>
          );
        }
        return <span className="text-caption text-fg-3">settled</span>;
      },
    },
  ];
  // The folded rows stay in the DOM (hidden until opened), so the table holds every position.
  const fold =
    done.length > 0 ? (
      <>
        <tbody>
          <tr>
            <td colSpan={columns.length} data-primary="">
              <span className="flex flex-wrap items-center gap-x-4 gap-y-2 py-1">
                <span className="text-ui text-fg-2">{positionsFoldText(done.length, doneLots, donePaid)}</span>
                <button type="button" className={buttonClass('secondary', 'sm')} aria-expanded={open} aria-controls={foldId} onClick={() => setOpen((o) => !o)}>
                  {open ? 'Hide them' : 'Show them'}
                </button>
              </span>
            </td>
          </tr>
        </tbody>
        <tbody id={foldId} hidden={!open}>
          {done.map((p, i) => (
            <TableRow key={String(p.seriesId)} columns={columns} row={p} index={i} />
          ))}
        </tbody>
      </>
    ) : null;
  return (
    <DataTable
      label="Your positions"
      mobile="stack2"
      columns={columns}
      rows={active}
      rowKey={(p) => String(p.seriesId)}
      after={fold}
      empty={
        done.length > 0 ? (
          <span className="block text-pretty text-caption text-fg-2">{glueLast('Nothing open: every position is settled and delivered in full.')}</span>
        ) : (
          <Empty label="No positions yet">
            {glueLast('A position opens when a buyer fills one of your primary asks; it settles after the delivery window from the attested delivery report.')}
          </Empty>
        )
      }
      caption={
        <CaptionLine
          text={provenanceText({
            chainId: protocol.chainId,
            block: data.head.number,
            at: data.now,
            n: [data.positions.length, 'series'],
            extra: [lotsText(data.positions.reduce((t, p) => t + p.lots, 0n)) + ' sold'],
          })}
        />
      }
    />
  );
}
