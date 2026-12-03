/**
 * The provider's resting asks (cancel frees their collateral reserve) and primary positions per series
 * with the settlement outcome: open, settleable (anyone may settle), delivered, short (imbalance paid
 * from collateral, then the fund), or settled without a report (counted as delivered in full). A
 * shortfall reads in caution, with its numbers in words (docs/DESIGN.md §2.2).
 */
import { Link } from 'react-router-dom';
import { Source } from '@tne/sdk';
import { sourceChip } from '../../lib/chips.js';
import { bpsText, countText, lotsText, moneyText, provenanceText, timeCell } from '../../lib/format.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { askFillOf, planCancel, planSettle, positionOutcome, type OutcomeKind, type ProviderAsk, type ProviderConsole, type ProviderPosition } from '../../lib/provide.js';
import { isSnapshotChain } from '../../lib/snapshot.js';
import { KeyText } from '../atlas/KeyDecoder.js';
import { LinkArrow } from '../atlas/icons.js';
import { StatusDot, type StatusTone } from '../atlas/StatusDot.js';
import { DataTable, type Column } from '../DataTable.js';
import { Empty } from '../States.js';
import { StatusChip } from '../StatusChip.js';
import { TxButton } from '../TxButton.js';
import { Missing, Price } from '../Value.js';
import { CautionText, LINK, PhaseDot } from '../use/parts.js';

/** A series ticker as a link to its page: mono, wrapping only at its dots. */
export function SeriesLink({ seriesId, ticker }: { readonly seriesId: bigint; readonly ticker: string }) {
  return (
    <Link to={`/series/${seriesId}`} className={LINK}>
      <KeyText text={ticker} />
    </Link>
  );
}

export function AsksTable({ protocol, data }: { readonly protocol: DeployedProtocol; readonly data: ProviderConsole }) {
  const columns: Column<ProviderAsk>[] = [
    { key: 'series', header: 'Series', primary: true, render: (a) => <SeriesLink seriesId={a.seriesId} ticker={a.ticker} /> },
    { key: 'id', header: 'Order', mono: true, nowrap: true, render: (a) => `#${a.id}` },
    { key: 'source', header: 'Source', render: (a) => <StatusChip chip={sourceChip(a.source)} /> },
    { key: 'price', header: 'Price · $/M dTok', label: 'Price', align: 'right', render: (a) => <Price value={a.price} kind="posted" /> },
    { key: 'left', header: 'Lots left', align: 'right', render: (a) => `${countText(a.remaining)} of ${countText(a.lots)}` },
    {
      key: 'fills',
      header: 'Fills now',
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
    { key: 'placed', header: 'Placed (UTC)', label: 'Placed', align: 'right', nowrap: true, hidePhone: true, render: (a) => timeCell(a.createdAt) },
    {
      key: 'action',
      header: <span className="sr-only">Action</span>,
      label: 'Action',
      block: true,
      render: (a) => (
        <TxButton
          protocol={protocol}
          small
          variant="danger"
          label="Cancel"
          plan={planCancel(protocol, a)}
          note={a.source === Source.Primary && data.now >= a.start ? 'delivery started: no longer fillable, cancel to free its reserve' : undefined}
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
          Place primary asks on a series in trading from its page on{' '}
          <Link to="/markets" className={LINK}>
            <LinkArrow>Markets</LinkArrow>
          </Link>
        </Empty>
      }
      caption={provenanceText({ chainId: protocol.chainId, block: data.head.number, at: data.now, n: [data.asks.length, data.asks.length === 1 ? 'ask' : 'asks'], extra: ['prices $/M dTok'] })}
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
    <CautionText title={title}>
      {bpsText(bps)} · {bpsText(10_000 - bps).replace(/\.00%$/, '%')} short
    </CautionText>
  );
}

export function PositionsTable({ protocol, data }: { readonly protocol: DeployedProtocol; readonly data: ProviderConsole }) {
  const recorded = isSnapshotChain(protocol.chainId);
  const columns: Column<ProviderPosition>[] = [
    { key: 'series', header: 'Series', primary: true, render: (p) => <SeriesLink seriesId={p.seriesId} ticker={p.ticker} /> },
    { key: 'lots', header: 'Lots', align: 'right', render: (p) => countText(p.lots) },
    { key: 'notional', header: 'Notional', align: 'right', render: (p) => moneyText(p.notional) },
    { key: 'phase', header: 'Series state', label: 'State', render: (p) => <PhaseDot phase={p.phase} recorded={recorded} /> },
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
    { key: 'payout', header: 'Payout', align: 'right', render: (p) => (p.settled ? moneyText(p.sellerPayout) : <Missing why="known after settlement" />) },
    {
      key: 'collateral',
      header: 'From collateral',
      align: 'right',
      hidePhone: true,
      render: (p) => (p.settled ? moneyText(p.collateralSlashed) : <Missing why="known after settlement" />),
    },
    {
      key: 'action',
      header: <span className="sr-only">Action</span>,
      label: 'Action',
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
              plan={planSettle(protocol, p.seriesId, data.account)}
              note={p.settle.can && p.settle.basis === 'grace' ? 'no report: full delivery' : undefined}
            />
          );
        }
        if (!p.settle.can && o.kind === 'pending') {
          return (
            <span className="text-caption text-fg-2" title={o.detail}>
              {p.settle.until !== undefined ? `${o.detail} · from ${timeCell(p.settle.until)} UTC` : o.detail}
            </span>
          );
        }
        return <span className="text-caption text-fg-3">settled</span>;
      },
    },
  ];
  return (
    <DataTable
      label="Your positions"
      mobile="stack2"
      columns={columns}
      rows={data.positions}
      rowKey={(p) => String(p.seriesId)}
      empty={
        <Empty label="No positions yet">
          A position opens when a buyer fills one of your primary asks; it settles after the delivery window from the attested
          delivery report.
        </Empty>
      }
      caption={provenanceText({
        chainId: protocol.chainId,
        block: data.head.number,
        at: data.now,
        n: [data.positions.length, 'series'],
        extra: [lotsText(data.positions.reduce((t, p) => t + p.lots, 0n)) + ' sold'],
      })}
    />
  );
}
