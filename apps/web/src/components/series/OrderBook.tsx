/**
 * Order book of one series (docs/DESIGN.md §4.3), a night instrument panel titled "Order book": the
 * individual resting orders, each takeable by id. Asks above the spread line (the best, lowest, nearest
 * it), bids below (best first); prices in their side's colour with the side spelled out for screen
 * readers; a depth bar behind each row, its width the row's share of the deepest order. Lots read "2 of 6"
 * in caution when the maker's collateral covers less, "not fillable" with the reason when it covers
 * none. Own orders carry "you" and a Cancel action. A sparse book stays compact. The asks and bids tables
 * share fixed column widths, so the two halves read as one ladder; a maker's name that does not fit its
 * column ends in an ellipsis, the whole name in its title.
 */
import { useId } from 'react';
import { capacityExchangeAbi, shortAddress, Side, Source } from '@tne/sdk';
import type { Address } from 'viem';
import { asksForDisplay, type Book, type BookOrder } from '../../lib/book.js';
import { countText, lotsText, priceText } from '../../lib/format.js';
import { nameOf } from '../../lib/market.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { DepthBar, SidePrice } from '../atlas/BookParts.js';
import { buttonClass, cx, NIGHT_PANEL } from '../atlas/classes.js';
import { TxButton } from '../TxButton.js';
import { captionText } from './caption.js';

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
  readonly className?: string | undefined;
  /**
   * The narrow trade-screen column: price, lots and the action only, the depth bar behind the price; the
   * order's id, source and maker move into the row's tooltip.
   */
  readonly compact?: boolean;
}

/** Why an order cannot be taken now, or undefined when it can. */
export function takeBlocker(o: Pick<BookOrder, 'side' | 'source'>, takeable: boolean, primaryOpen: boolean): string | undefined {
  if (!takeable) return 'This series no longer trades';
  if (o.side === Side.Ask && o.source === Source.Primary && !primaryOpen) return 'Primary trading closed at delivery start; resale asks stay open';
  return undefined;
}

/** "spread $0.015", "crossed by $0.010" (a crossed book stays visible), or "spread —" with one side empty. */
export function spreadText(book: Pick<Book, 'spread'>): string {
  if (book.spread === undefined) return 'spread —';
  return book.spread >= 0n ? `spread ${priceText(book.spread)}` : `crossed by ${priceText(-book.spread)}`;
}

const HEAD = 'type-label py-1.5 pr-3 text-left font-medium text-fg-3 last:pr-0';
const CELL = 'h-9 py-1 pr-3 align-middle last:pr-0';
/**
 * Column widths shared by the asks and bids tables (fixed layout): id, price, lots, source and the action
 * have their width, the maker takes the rest (hidden with the source on phones).
 */
const COL = {
  id: 'w-14',
  price: 'w-[4.25rem]',
  lots: 'w-14',
  source: 'w-[4.5rem] max-sm:hidden',
  maker: 'max-sm:hidden',
  action: 'w-16',
} as const;

/** The book's caption: what can be done with its orders now. */
export function bookCaption(takeable: boolean, primaryOpen: boolean, orders: number): string {
  if (takeable) return primaryOpen ? 'take any order by id' : 'primary asks closed at delivery start · resale asks and bids can be taken';
  return orders > 0 ? 'resting orders can still be cancelled' : 'no resting orders';
}

export function OrderBook({ protocol, book, names, account, takeable, primaryOpen = true, selectedId, onTake, fillOf, className, compact = false }: OrderBookProps) {
  const wide = (c: string): string => (compact ? 'hidden' : c);
  const titleId = useId();
  const deepest = [...book.asks, ...book.bids].reduce((m, o) => (o.remaining > m ? o.remaining : m), 0n);
  const fill = (o: BookOrder) => (o.side === Side.Ask ? fillOf?.(o) : undefined);
  const blocker = (o: BookOrder): string | undefined => takeBlocker(o, takeable, primaryOpen) ?? fill(o)?.blocker;
  const mine = (o: BookOrder): boolean => account !== undefined && o.maker.toLowerCase() === account.toLowerCase();

  const table = (side: 'ask' | 'bid', rows: readonly BookOrder[]) => (
    <table aria-label={side === 'ask' ? 'Asks' : 'Bids'} className="w-full table-fixed border-collapse text-ui text-fg">
      <thead>
        <tr className="border-b border-rule">
          <th scope="col" className={cx(HEAD, wide(COL.id))}>
            {side === 'ask' ? 'Asks' : 'Bids'}
          </th>
          <th scope="col" className={cx(HEAD, compact ? 'text-left' : cx(COL.price, 'text-right'))}>
            Price
          </th>
          <th scope="col" className={cx(HEAD, COL.lots, 'text-right')}>
            Lots
          </th>
          <th scope="col" className={cx(HEAD, wide(COL.source))}>
            Source
          </th>
          <th scope="col" className={cx(HEAD, wide(COL.maker))}>
            Maker
          </th>
          <th scope="col" className={cx(HEAD, COL.action, 'text-right')}>
            <span className="sr-only">Action</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 ? (
          <tr>
            <td colSpan={6} className="py-2 text-caption text-fg-3">
              {side === 'ask' ? 'No resting asks' : 'No resting bids'}
            </td>
          </tr>
        ) : (
          rows.map((o) => {
            const f = fill(o);
            const why = blocker(o);
            const picked = o.id === selectedId;
            const share = deepest > 0n ? Number(o.remaining) / Number(deepest) : 0;
            return (
              <tr
                key={String(o.id)}
                className={cx('relative border-b border-rule last:border-b-0', picked && 'bg-inset')}
                title={compact ? `#${o.id} · ${side === 'ask' ? (o.source === Source.Resale ? 'resale' : 'primary') : 'bid'} · ${nameOf(names, protocol.chainId, o.maker) ?? shortAddress(o.maker)}${mine(o) ? ' (you)' : ''}` : undefined}
              >
                <td className={cx(CELL, 'relative overflow-hidden border-l-2 pl-2 font-mono text-fg-3 tabular-nums', picked ? 'border-fg text-fg' : 'border-transparent', compact && 'hidden')}>
                  <DepthBar side={side} share={share} />
                  <span className="relative">#{String(o.id)}</span>
                </td>
                <td className={cx(CELL, compact ? cx('relative overflow-hidden border-l-2 pl-2', picked ? 'border-fg' : 'border-transparent') : 'text-right')}>
                  {compact ? <DepthBar side={side} share={share} /> : null}
                  <span className="relative">
                    <SidePrice side={side}>{priceText(o.price)}</SidePrice>
                    {compact && mine(o) ? <span className="type-label ml-1.5 text-fg">you</span> : null}
                  </span>
                </td>
                <td className={cx(CELL, 'relative whitespace-nowrap text-right tabular-nums')}>
                  {f?.blocker ? (
                    <span className="text-fg-3" title={f.blocker}>
                      {countText(o.remaining)}
                      <span className="block text-caption">not fillable</span>
                    </span>
                  ) : f?.fillable !== undefined && f.fillable < o.remaining ? (
                    <span className="text-caution" title={`the seller's collateral covers ${countText(f.fillable)} of these lots now`}>{`${countText(f.fillable)} of ${countText(o.remaining)}`}</span>
                  ) : (
                    countText(o.remaining)
                  )}
                </td>
                <td className={cx(CELL, 'relative text-fg-2 max-sm:hidden', compact && 'hidden')}>
                  {side === 'ask' ? (
                    o.source === Source.Resale ? 'Resale' : 'Primary'
                  ) : (
                    <span className="text-fg-3" title="a bid can be filled by new capacity or by resale">
                      any
                    </span>
                  )}
                </td>
                <td className={cx(CELL, 'relative max-sm:hidden', compact && 'hidden')}>
                  <MakerName address={o.maker} name={nameOf(names, protocol.chainId, o.maker)} mine={mine(o)} />
                </td>
                <td className={cx(CELL, 'relative text-right')}>
                  {mine(o) ? (
                    <TxButton
                      protocol={protocol}
                      small
                      variant="danger"
                      label="Cancel"
                      plan={{
                        steps: [
                          {
                            label: `Cancel ${side} #${o.id}`,
                            request: { address: protocol.addresses.exchange, abi: capacityExchangeAbi, functionName: 'cancel', args: [o.id] },
                          },
                        ],
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      className={cx(buttonClass('secondary', 'sm'), 'h-7 px-2.5')}
                      disabled={why !== undefined}
                      title={why}
                      aria-pressed={picked}
                      aria-label={`${side === 'ask' ? 'Buy' : 'Sell'} into ${side} #${o.id} at ${priceText(o.price)}`}
                      onClick={() => onTake(o)}
                    >
                      {side === 'ask' ? 'Buy' : 'Sell'}
                    </button>
                  )}
                </td>
              </tr>
            );
          })
        )}
      </tbody>
    </table>
  );

  return (
    <section aria-labelledby={titleId} className={cx(NIGHT_PANEL, 'min-w-0', compact ? 'p-4' : 'p-4 sm:p-5', className)}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id={titleId} className={compact ? 'text-ui font-semibold text-fg' : 'type-display text-h3 text-fg'}>
          Order book
        </h2>
        <p className="text-caption text-fg-3">{compact ? '$/M dTok · lots' : captionText(bookCaption(takeable, primaryOpen, book.asks.length + book.bids.length))}</p>
      </div>
      <div className="mt-3 min-w-0">
        {table('ask', asksForDisplay(book))}
        <div aria-label="Spread" role="group" className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-y border-edge py-2 text-caption">
          <span className="font-mono text-fg">{spreadText(book)}</span>
          <span className="text-fg-3">{captionText(compact ? `${lotsText(book.askLots)} · ${lotsText(book.bidLots)}` : `${lotsText(book.askLots)} offered · ${lotsText(book.bidLots)} bid · $/M dTok`)}</span>
        </div>
        {table('bid', book.bids)}
        {compact ? <p className="mt-3 text-caption text-fg-3">{captionText(bookCaption(takeable, primaryOpen, book.asks.length + book.bids.length))}</p> : null}
      </div>
    </section>
  );
}

/** The maker on one line: the name ends in an ellipsis when its column is narrower, the whole of it in the title. */
function MakerName({ address, name, mine }: { readonly address: string; readonly name: string | undefined; readonly mine: boolean }) {
  return (
    <span className="flex min-w-0 items-baseline gap-1.5">
      <span className={cx('min-w-0 truncate', name === undefined && 'font-mono')} title={name !== undefined ? `${name} · ${address}` : address}>
        {name ?? shortAddress(address)}
      </span>
      {mine ? <span className="type-label shrink-0 text-fg">you</span> : null}
    </span>
  );
}
