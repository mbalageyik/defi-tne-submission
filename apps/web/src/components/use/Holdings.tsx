/**
 * Holdings (docs/DESIGN.md §9.5): units per series with the delivery window, the series state, the
 * throughput the units entitle the holder to draw, and redemption once the series is finalized.
 */
import { Link } from 'react-router-dom';
import { countText, moneyText, provenanceText, windowText } from '../../lib/format.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { PHASE_INFO } from '../../lib/seriesState.js';
import { planRedeem, type Holding, type HoldingsView } from '../../lib/use.js';
import { DataTable, type Column } from '../DataTable.js';
import { Empty } from '../States.js';
import { StatusChip } from '../StatusChip.js';
import { TxButton } from '../TxButton.js';
import { Missing } from '../Value.js';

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

export function HoldingsTable({ protocol, view, symbol }: { readonly protocol: DeployedProtocol; readonly view: HoldingsView; readonly symbol: string }) {
  const columns: Column<Holding>[] = [
    { key: 'series', header: 'Series', mono: true, nowrap: true, primary: true, render: (h) => <Link to={`/series/${h.seriesId}`}>{h.ticker}</Link> },
    { key: 'units', header: 'Units', align: 'right', render: (h) => countText(h.units) },
    { key: 'window', header: 'Delivery window (UTC)', label: 'Window', block: true, render: (h) => windowText(h.series.start, h.series.end) },
    { key: 'state', header: 'State', render: (h) => <StatusChip chip={{ ...PHASE_INFO[h.phase].chip, label: PHASE_INFO[h.phase].label }} title={PHASE_INFO[h.phase].description} /> },
    { key: 'rate', header: 'Rate dTok/min', label: 'Rate', align: 'right', render: (h) => countText(h.ratePerMinute) },
    {
      key: 'payout',
      header: `Redemption · ${symbol}`,
      label: 'Redemption',
      align: 'right',
      render: (h) => (h.payout === null ? <Missing why="known once every seller is settled" /> : moneyText(h.payout)),
    },
    {
      key: 'action',
      header: 'Action',
      block: true,
      render: (h) => {
        const a = holdingAction(h);
        return a.redeem ? <TxButton protocol={protocol} small label="Redeem" plan={planRedeem(protocol, h)} /> : <span className="reason">{a.text}</span>;
      },
    },
  ];
  return (
    <DataTable
      label="Holdings"
      mobile="stack2"
      columns={columns}
      rows={view.holdings}
      rowKey={(h) => String(h.seriesId)}
      empty={
        <Empty label="No units held">
          Buy lots of a series on <Link to="/markets">Markets →</Link>; one unit draws 10,000 dTok per minute during the series'
          delivery window.
        </Empty>
      }
      caption={provenanceText({
        chainId: protocol.chainId,
        block: view.head.number,
        at: view.now,
        n: [view.holdings.length, `of ${countText(view.seriesCount)} series held`],
        extra: ['1 unit = 10,000 dTok per minute'],
      })}
    />
  );
}
