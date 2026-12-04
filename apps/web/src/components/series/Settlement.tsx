/**
 * Settlement of one series (docs/DESIGN.md §4.3): the book's settlement figures, every seller's position
 * with its delivery report and outcome (delivered below 100% in caution, with how much short), a Settle
 * action once CapacityExchange allows it (permissionless: the report is in, or end + reportGrace has
 * passed), the gateway's provisional measurement where one runs, and redemption for the connected holder
 * once the series is finalized. The page puts it in the sheet named "Settlement".
 */
import { capacityExchangeAbi, redeemPayout } from '@tne/sdk';
import { useChainNow } from '../../lib/clock.js';
import { bpsText, clockText, countText, lotsText, moneyText, timeCell } from '../../lib/format.js';
import { nameOf, type SellerRecord, type SeriesDetail } from '../../lib/market.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { isDemoChain, isSnapshotChain } from '../../lib/snapshot.js';
import { useGatewayDelivery, useTokenSymbol } from '../../lib/queries.js';
import { useGatewayStatus } from '../../lib/services.js';
import { graceEndsAt, settleAvailability } from '../../lib/seriesState.js';
import { provenanceText } from '../../lib/format.js';
import { cx } from '../atlas/classes.js';
import { StatusDot } from '../atlas/StatusDot.js';
import { DataTable, type Column } from '../DataTable.js';
import { Stat } from '../Stat.js';
import { TxButton } from '../TxButton.js';
import { Account, Missing } from '../Value.js';
import { captionText, keepLastWords, nameText } from './caption.js';

export interface SettlementProps {
  readonly protocol: DeployedProtocol;
  readonly detail: SeriesDetail;
  readonly names: ReadonlyMap<string, string>;
  readonly account: string | undefined;
}

/**
 * The settlement figures in the strip style (docs/DESIGN.md §3.3), laid out for five cells: the lead the
 * full width on phones and tablets with the four others two by two on phones and in one row from 768 px;
 * from 1024 px the lead spans two of six columns beside the four. Every row is full, every rule ends at
 * the strip's edge.
 */
const FIGURES = 'grid grid-cols-2 border-y border-rule md:grid-cols-4 lg:grid-cols-6';
const LEAD_CELL = 'col-span-2 min-w-0 py-5 pr-4 md:col-span-4 lg:col-span-2';
const FIGURE_CELL =
  'min-w-0 border-t border-l border-rule py-5 pr-4 pl-5 max-md:even:border-l-0 max-md:even:pl-0 md:max-lg:nth-2:border-l-0 md:max-lg:nth-2:pl-0 lg:border-t-0';

/** "13:00 UTC" on the day of `ref`, else "5 Dec 13:00 UTC". */
export function shortTime(ts: bigint, ref: bigint): string {
  const day = (t: bigint): bigint => t / 86_400n;
  return day(ts) === day(ref) ? clockText(ts) : `${timeCell(ts)} UTC`;
}

/** "18% short" for 8,200 bps delivered (whole percents in prose, DESIGN §6.8); undefined in full. */
export function shortText(deliveredBps: number): string | undefined {
  if (deliveredBps >= 10_000) return undefined;
  const short = (10_000 - deliveredBps) / 100;
  return `${Number.isInteger(short) ? short : short.toFixed(2)}% short`;
}

/**
 * The settlement strip's lead figure: the escrow the buyers paid in, until a seller is settled; from then
 * on, what the settled sellers were paid (after the seller fee), with what is left in escrow.
 */
export function settlementLead(d: Pick<SeriesDetail, 'book' | 'sellers' | 'params'>, symbol: string): { label: string; value: string; unit: string; note: string } {
  const settled = d.sellers.filter((s) => s.settled);
  if (settled.length === 0) return { label: 'Escrow', value: moneyText(d.book.escrow), unit: symbol, note: 'held until each seller is settled' };
  const paid = settled.reduce((sum, s) => sum + s.sellerPayout, 0n);
  return {
    label: 'Paid to sellers',
    value: moneyText(paid),
    unit: symbol,
    note: `after the ${bpsText(d.params.primarySellerFeeBps)} seller fee · ${d.book.escrow > 0n ? `${moneyText(d.book.escrow)} still in escrow` : 'escrow paid out'}`,
  };
}

export function Settlement({ protocol, detail, names, account }: SettlementProps) {
  const clock = useChainNow(protocol.chainId, 5_000);
  const now = clock > detail.now ? clock : detail.now;
  const { series, book, params } = detail;
  const graceEnd = graceEndsAt(series.end, params.reportGrace);
  const measuring = isDemoChain(protocol.chainId) && now >= series.start && !book.finalized && book.sellerCount > 0;
  const gatewayStatus = useGatewayStatus(protocol.chainId);
  const symbol = useTokenSymbol(protocol);
  const gateway = useGatewayDelivery(protocol, detail.id, measuring && gatewayStatus.state === 'up');
  const isYou = (a: string): boolean => account !== undefined && a.toLowerCase() === account.toLowerCase();
  const name = (a: string): string => nameOf(names, protocol.chainId, a) ?? `${a.slice(0, 6)}…${a.slice(-4)}`;
  const after = (v: bigint, s: SellerRecord) => (s.settled ? moneyText(v) : <Missing why="known after settlement" />);

  const columns: Column<SellerRecord>[] = [
    {
      key: 'seller',
      header: 'Seller',
      primary: true,
      render: (s) => <Account address={s.seller} name={nameText(nameOf(names, protocol.chainId, s.seller))} you={isYou(s.seller)} />,
    },
    { key: 'lots', header: 'Lots', align: 'right', render: (s) => countText(s.lots) },
    { key: 'notional', header: 'Notional', align: 'right', render: (s) => moneyText(s.notional) },
    {
      key: 'report',
      header: 'Report',
      nowrap: true,
      render: (s) => {
        if (s.report) {
          const at = detail.reportTimes.get(s.seller.toLowerCase());
          return <span title={`evidence ${s.report.evidenceHash}`}>signed{at ? ` ${shortTime(at, series.end)}` : ''}</span>;
        }
        if (s.settled) return <span className="text-fg-2">none · settled as full delivery</span>;
        if (now < series.end) return <span className="text-fg-3">after <span className="whitespace-nowrap">{shortTime(series.end, series.end)}</span></span>;
        if (now < graceEnd) return <span className="text-caution">grace to <span className="whitespace-nowrap">{shortTime(graceEnd, series.end)}</span></span>;
        return <span className="text-fg-2">none · grace over</span>;
      },
    },
    {
      key: 'delivered',
      header: 'Delivered',
      align: 'right',
      render: (s) => {
        const bps = s.settled ? s.deliveredBps : s.report?.deliveredBps;
        if (bps === undefined) return <Missing why={now < series.end ? 'the window has not ended' : 'no report yet'} />;
        const short = shortText(bps);
        return (
          <span className={cx('whitespace-nowrap', short ? 'text-caution' : 'text-fg')} title={s.settled ? 'settled' : 'reported, not settled yet'}>
            {bpsText(bps)}
            {short ? <span className="block text-caption">{short}</span> : null}
          </span>
        );
      },
    },
    { key: 'payout', header: 'Payout', align: 'right', render: (s) => after(s.sellerPayout, s) },
    { key: 'refund', header: 'Refund', align: 'right', render: (s) => after(s.refund, s) },
    { key: 'imbalance', header: 'Imbalance', align: 'right', render: (s) => after(s.imbalance, s) },
    { key: 'slashed', header: 'Slashed', align: 'right', render: (s) => after(s.collateralSlashed, s) },
    { key: 'cover', header: 'Cover', align: 'right', render: (s) => after(s.vaultCovered, s) },
    {
      key: 'action',
      header: 'Action',
      nowrap: true,
      render: (s) => {
        if (s.settled) {
          return (
            <span className="inline-flex flex-wrap gap-x-3 gap-y-1">
              <StatusDot tone="ink" label="Settled" />
              {s.defaulted ? <StatusDot tone="muted" hollow label="No report" title="settled after the grace period without a delivery report: counted as delivered in full" /> : null}
            </span>
          );
        }
        const a = settleAvailability({
          now,
          end: series.end,
          reportGrace: params.reportGrace,
          lots: s.lots,
          settled: s.settled,
          hasReport: s.report !== undefined,
        });
        if (!a.can) {
          // waiting for the window to end is ordinary (fg-3); a running report grace is caution (DESIGN §2.2.2)
          return (
            <span className={now < series.end ? 'text-fg-3' : 'text-caution'} title={a.reason}>
              {a.until !== undefined ? (
                <>
                  waiting · <span className="whitespace-nowrap">{shortTime(a.until, series.end)}</span>
                </>
              ) : (
                a.reason
              )}
            </span>
          );
        }
        return (
          <TxButton
            protocol={protocol}
            small
            variant="secondary"
            label="Settle"
            note={a.basis === 'grace' ? 'no report: full delivery' : undefined}
            plan={{
              steps: [
                {
                  label: `Settle ${name(s.seller)}`,
                  request: { address: protocol.addresses.exchange, abi: capacityExchangeAbi, functionName: 'settleSeller', args: [detail.id, s.seller] },
                },
              ],
            }}
          />
        );
      },
    },
  ];

  const provisional = gateway.data?.observed ? gateway.data.sellers.filter((s) => s.provisional) : [];
  const lead = settlementLead(detail, symbol);
  return (
    <div className="flex min-w-0 flex-col gap-6">
      {/* the lead: the escrow until a seller is settled, then what the sellers were paid */}
      <div role="group" aria-label="Settlement figures" className={FIGURES}>
        <Stat size="l" className={LEAD_CELL} label={lead.label} value={lead.value} unit={lead.unit} note={lead.note} />
        <Stat size="m" className={FIGURE_CELL} label="Primary lots" value={countText(book.primaryLots)} />
        <Stat size="m" className={FIGURE_CELL} label="Sellers settled" value={`${book.settledSellers} of ${book.sellerCount}`} />
        <Stat size="m" className={FIGURE_CELL} label="Buyer pool" value={moneyText(book.buyerPool)} unit={symbol} note={keepLastWords('refunds, slashed collateral and cover for holders')} />
        <Stat size="m" className={FIGURE_CELL} label="Redeemed" value={lotsText(book.redeemedLots)} note={book.redeemedLots > 0n ? moneyText(book.redeemedAmount) : undefined} />
      </div>
      <DataTable
        label="Sellers"
        mobile="stack2"
        columns={columns}
        rows={detail.sellers}
        rowKey={(s) => s.seller}
        empty={
          <span className="text-caption text-fg-3">
            {now >= series.end
              ? 'Nothing to settle: no primary fills in this series.'
              : 'No primary fills yet. Each seller appears here once one of its asks, or a bid it sold into, is filled.'}
          </span>
        }
        caption={captionText(
          provenanceText({
            chainId: protocol.chainId,
            block: detail.head.number,
            at: detail.now,
            n: [detail.sellers.length, detail.sellers.length === 1 ? 'seller' : 'sellers'],
            extra: [`amounts ${symbol}`, `report grace ${countText(params.reportGrace / 60n)} min after the window ends`],
          }),
        )}
      />
      {provisional.length > 0 ? (
        <p className="text-caption text-fg-2">
          Gateway measurement on the local devnet, provisional until a report is signed:{' '}
          {provisional.map((p) => `${name(p.seller)} ${bpsText(p.deliveredBps)} · availability ${bpsText(p.availabilityBps)}`).join('; ')}
        </p>
      ) : null}
      <Holder protocol={protocol} detail={detail} />
    </div>
  );
}

function Holder({ protocol, detail }: { readonly protocol: DeployedProtocol; readonly detail: SeriesDetail }) {
  const a = detail.account;
  const { book } = detail;
  if (!a) {
    return (
      <p className="text-caption text-fg-3">
        {isSnapshotChain(protocol.chainId)
          ? 'Pick a seed account with View as in the header to see the units it holds and what they redeem for.'
          : book.finalized
            ? 'Connect a wallet to see the units you hold and redeem them.'
            : 'Connect a wallet to see the units you hold and redeem them after settlement.'}
      </p>
    );
  }
  if (a.units === 0n) {
    return (
      <p className="text-caption text-fg-3">
        You hold no units of this series.{book.finalized ? ' Holders redeem pro rata: buyer pool × lots / primary lots.' : ''}
      </p>
    );
  }
  const payout = book.primaryLots > 0n ? redeemPayout(book.buyerPool, a.units, book.primaryLots) : 0n;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-y border-rule py-4">
      <p className="min-w-0 text-ui text-fg-2">
        <span className="font-semibold text-fg">You hold {lotsText(a.units)}</span>{' '}
        {book.finalized
          ? `payout ${moneyText(payout)} = buyer pool ${moneyText(book.buyerPool)} × ${countText(a.units)} / ${countText(book.primaryLots)}`
          : `payout at finalization = buyer pool × ${countText(a.units)} / ${countText(book.primaryLots)}; ${moneyText(payout)} with the pool so far`}
      </p>
      <TxButton
        protocol={protocol}
        variant={book.finalized ? 'primary' : 'secondary'}
        label={`Redeem ${lotsText(a.units)}`}
        reason={book.finalized ? undefined : 'Redeemable once every seller is settled'}
        plan={
          book.finalized
            ? {
                steps: [
                  {
                    label: `Redeem ${lotsText(a.units)} for ${moneyText(payout)}`,
                    request: { address: protocol.addresses.exchange, abi: capacityExchangeAbi, functionName: 'redeem', args: [detail.id, a.units] },
                  },
                ],
              }
            : null
        }
      />
    </div>
  );
}
