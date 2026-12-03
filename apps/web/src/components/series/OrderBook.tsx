/**
 * Order book of one series (docs/DESIGN.md §5, §9.3): individual resting orders, each takeable by id.
 * Asks above the spread line (best, i.e. lowest, nearest it), bids below (best first). Posted prices in
 * the accent colour. Own orders carry YOURS and a Cancel action.
 */
import { capacityExchangeAbi, Side, Source } from '@tne/sdk';
import type { Address } from 'viem';
import { asksForDisplay, type Book, type BookOrder } from '../../lib/book.js';
import { sourceChip, YOURS_CHIP } from '../../lib/chips.js';
import { countText, priceText } from '../../lib/format.js';
import { nameOf } from '../../lib/market.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { DataTable, type Column } from '../DataTable.js';
import { StatusChip } from '../StatusChip.js';
import { TxButton } from '../TxButton.js';
import { Account, Price } from '../Value.js';

export interface OrderBookProps {
  readonly protocol: DeployedProtocol;
  readonly book: Book;
  readonly names: ReadonlyMap<string, string>;
  readonly account: Address | undefined;
  /** Orders can still be taken (the series trades). */
  readonly takeable: boolean;
  /** Primary asks can still be bought (before delivery starts); resale asks trade until the window ends. Default true. */
  readonly primaryOpen?: boolean;
  readonly selectedId: bigint | undefined;
  readonly onTake: (order: BookOrder) => void;
  /**
   * Whether a resting primary ask can be filled now (lib/ticket.ts askFill): why not, and how many lots
   * its maker's collateral covers. Undefined: no such rules (resale asks, older deployments).
   */
  readonly fillOf?: (order: BookOrder) => { readonly blocker: string | undefined; readonly fillable: bigint | undefined } | undefined;
}

/** Why an order cannot be taken now, or undefined when it can. */
export function takeBlocker(o: Pick<BookOrder, 'side' | 'source'>, takeable: boolean, primaryOpen: boolean): string | undefined {
  if (!takeable) return 'This series no longer trades';
  if (o.side === Side.Ask && o.source === Source.Primary && !primaryOpen) return 'Primary trading closed at delivery start; resale asks stay open';
  return undefined;
}

export function OrderBook({ protocol, book, names, account, takeable, primaryOpen = true, selectedId, onTake, fillOf }: OrderBookProps) {
  const fill = (o: BookOrder) => (o.side === Side.Ask ? fillOf?.(o) : undefined);
  const blocker = (o: BookOrder): string | undefined => takeBlocker(o, takeable, primaryOpen) ?? fill(o)?.blocker;
  const mine = (o: BookOrder): boolean => account !== undefined && o.maker.toLowerCase() === account.toLowerCase();
  const columns = (side: number): Column<BookOrder>[] => [
    {
      key: 'id',
      header: side === Side.Ask ? 'Asks' : 'Bids',
      label: side === Side.Ask ? 'Ask' : 'Bid',
      width: '11%',
      mono: true,
      nowrap: true,
      render: (o) => <span className="faint">#{String(o.id)}</span>,
    },
    { key: 'price', header: 'Price', align: 'right', width: '15%', render: (o) => <Price value={o.price} kind="posted" /> },
    {
      key: 'lots',
      header: 'Lots',
      align: 'right',
      width: '10%',
      render: (o) => {
        const f = fill(o);
        if (f?.blocker) {
          return (
            <span className="faint" title={f.blocker}>
              {countText(o.remaining)} · not fillable
            </span>
          );
        }
        if (f?.fillable !== undefined && f.fillable < o.remaining) {
          return <span title={`the seller's collateral covers ${countText(f.fillable)} of these lots now`}>{`${countText(f.fillable)} of ${countText(o.remaining)}`}</span>;
        }
        return countText(o.remaining);
      },
    },
    {
      key: 'source',
      header: 'Source',
      width: '16%',
      hidePhone: true,
      render: (o) => (side === Side.Ask ? <StatusChip chip={sourceChip(o.source)} /> : <span className="faint" title="a bid can be filled by new capacity or by resale">any</span>),
    },
    {
      key: 'maker',
      header: 'Maker',
      hidePhone: true,
      render: (o) => (
        <span className="row">
          <Account address={o.maker} name={nameOf(names, protocol.chainId, o.maker)} />
          {mine(o) ? <StatusChip chip={YOURS_CHIP} /> : null}
        </span>
      ),
    },
    {
      key: 'action',
      header: <span className="visually-hidden">Action</span>,
      label: 'Action',
      align: 'right',
      width: '13%',
      render: (o) =>
        mine(o) ? (
          <TxButton
            protocol={protocol}
            small
            variant="danger"
            label="Cancel"
            plan={{
              steps: [
                {
                  label: `Cancel ${side === Side.Ask ? 'ask' : 'bid'} #${o.id}`,
                  request: { address: protocol.addresses.exchange, abi: capacityExchangeAbi, functionName: 'cancel', args: [o.id] },
                },
              ],
            }}
          />
        ) : (
          <button
            type="button"
            className="btn btn--small"
            disabled={blocker(o) !== undefined}
            title={blocker(o)}
            aria-pressed={selectedId === o.id}
            aria-label={`${side === Side.Ask ? 'Buy' : 'Sell'} into ${side === Side.Ask ? 'ask' : 'bid'} #${o.id} at ${priceText(o.price)}`}
            onClick={() => onTake(o)}
          >
            {side === Side.Ask ? 'Buy' : 'Sell'}
          </button>
        ),
    },
  ];

  const spread =
    book.spread !== undefined ? `spread ${book.spread >= 0n ? priceText(book.spread) : `crossed by ${priceText(-book.spread)}`}` : 'spread —';
  return (
    <div className="book">
      <DataTable
        label="Asks"
        dense
        mobile="scroll"
        columns={columns(Side.Ask)}
        rows={asksForDisplay(book)}
        rowKey={(o) => String(o.id)}
        rowClass={(o) => (o.id === selectedId ? 'is-selected' : undefined)}
        empty={<span className="caption">No resting asks.</span>}
      />
      <div className="book-spread" aria-label="Spread">
        <span>{spread}</span>
        <span>
          {countText(book.askLots)} lots offered · {countText(book.bidLots)} lots bid · $/M dTok
        </span>
      </div>
      <DataTable
        label="Bids"
        dense
        mobile="scroll"
        columns={columns(Side.Bid)}
        rows={book.bids}
        rowKey={(o) => String(o.id)}
        rowClass={(o) => (o.id === selectedId ? 'is-selected' : undefined)}
        empty={<span className="caption">No resting bids.</span>}
      />
    </div>
  );
}
