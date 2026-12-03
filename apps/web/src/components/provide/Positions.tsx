/**
 * The provider's resting asks (cancel frees their collateral reserve) and primary positions per series
 * with the settlement outcome: open, settleable (anyone may settle), delivered, short (imbalance paid
 * from collateral, then the fund), or settled without a report (counted as delivered in full).
 */
import { Link } from 'react-router-dom';
import { Source } from '@tne/sdk';
import { sourceChip, type Chip } from '../../lib/chips.js';
import { bpsText, countText, lotsText, moneyText, provenanceText, timeCell } from '../../lib/format.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { askFillOf, planCancel, planSettle, positionOutcome, type OutcomeKind, type ProviderAsk, type ProviderConsole, type ProviderPosition } from '../../lib/provide.js';
import { PHASE_INFO } from '../../lib/seriesState.js';
import { DataTable, type Column } from '../DataTable.js';
import { Empty } from '../States.js';
import { StatusChip } from '../StatusChip.js';
import { TxButton } from '../TxButton.js';
import { Missing, Price } from '../Value.js';

export function AsksTable({ protocol, data }: { readonly protocol: DeployedProtocol; readonly data: ProviderConsole }) {
  const columns: Column<ProviderAsk>[] = [
    { key: 'id', header: 'Order', mono: true, nowrap: true, primary: true, render: (a) => `#${a.id}` },
    { key: 'series', header: 'Series', mono: true, nowrap: true, render: (a) => <Link to={`/series/${a.seriesId}`}>{a.ticker}</Link> },
    { key: 'source', header: 'Source', render: (a) => <StatusChip chip={sourceChip(a.source)} /> },
    { key: 'price', header: 'Price', align: 'right', render: (a) => <Price value={a.price} kind="posted" /> },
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
        if (f.blocker) return <span className="tone-critical" title={f.blocker}>none: {f.blocker}</span>;
        return f.fillable === a.remaining ? (
          <span title={`filling it in full adds ${moneyText(f.exposure)} of default exposure`}>all</span>
        ) : (
          <span className="tone-critical" title={`your collateral covers the default exposure of ${countText(f.fillable)} lots`}>
            {countText(f.fillable)} of {countText(a.remaining)}
          </span>
        );
      },
    },
    { key: 'placed', header: 'Placed (UTC)', label: 'Placed', align: 'right', hidePhone: true, render: (a) => timeCell(a.createdAt) },
    {
      key: 'action',
      header: 'Action',
      nowrap: true,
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
      columns={columns}
      rows={data.asks}
      rowKey={(a) => String(a.id)}
      empty={
        <Empty label="No resting asks">
          Place primary asks on a series in trading from its page on <Link to="/markets">Markets →</Link>
        </Empty>
      }
      caption={provenanceText({ chainId: protocol.chainId, block: data.head.number, at: data.now, n: [data.asks.length, data.asks.length === 1 ? 'ask' : 'asks'], extra: ['prices $/M dTok'] })}
    />
  );
}

const OUTCOME_CHIPS: Readonly<Record<OutcomeKind, Omit<Chip, 'label'>>> = {
  pending: { tone: 'neutral', variant: 'dashed' },
  settleable: { tone: 'accent', variant: 'dashed' },
  delivered: { tone: 'ok', variant: 'solid' },
  short: { tone: 'critical', variant: 'outline' },
  unreported: { tone: 'neutral', variant: 'outline' },
};

export function PositionsTable({ protocol, data }: { readonly protocol: DeployedProtocol; readonly data: ProviderConsole }) {
  const columns: Column<ProviderPosition>[] = [
    { key: 'series', header: 'Series', mono: true, nowrap: true, primary: true, render: (p) => <Link to={`/series/${p.seriesId}`}>{p.ticker}</Link> },
    { key: 'lots', header: 'Lots', align: 'right', render: (p) => countText(p.lots) },
    { key: 'notional', header: 'Notional', align: 'right', render: (p) => moneyText(p.notional) },
    {
      key: 'phase',
      header: 'Series state',
      render: (p) => <StatusChip chip={{ ...PHASE_INFO[p.phase].chip, label: PHASE_INFO[p.phase].label }} title={PHASE_INFO[p.phase].description} />,
    },
    {
      key: 'delivered',
      header: 'Delivered',
      align: 'right',
      render: (p) => {
        const bps = p.settled ? p.deliveredBps : p.report?.deliveredBps;
        if (bps === undefined) return <Missing why={data.now < p.series.end ? 'the window has not ended' : 'no report yet'} />;
        return (
          <span className={bps === 10_000 ? 'tone-ok' : 'tone-critical'} title={p.settled ? 'settled' : 'reported, not settled yet'}>
            {bpsText(bps)}
          </span>
        );
      },
    },
    {
      key: 'outcome',
      header: 'Outcome',
      render: (p) => {
        const o = positionOutcome(p);
        return <StatusChip chip={{ ...OUTCOME_CHIPS[o.kind], label: o.label }} title={o.detail} />;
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
      header: 'Action',
      nowrap: true,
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
            <span className="reason" title={o.detail}>
              {p.settle.until !== undefined ? `${o.detail} · from ${timeCell(p.settle.until)} UTC` : o.detail}
            </span>
          );
        }
        return <span className="faint">settled</span>;
      },
    },
  ];
  return (
    <DataTable
      label="Your positions"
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
