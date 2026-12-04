/**
 * Order book of one series (docs/DESIGN.md §4.3), a night instrument panel titled "Order book": the
 * individual resting orders, each takeable by id. Asks above the spread line (the best, lowest, nearest
 * it), bids below (best first); prices in their side's colour with the side spelled out for screen
 * readers; a depth bar behind each row, its width the row's share of the deepest order. Lots read "2 of 6"
 * in caution when the maker's collateral covers less, "not fillable" with the reason when it covers
 * none. Own orders carry "you" and a Cancel action. A sparse book stays compact.
 */
import { useId } from 'react';
import { capacityExchangeAbi, Side, Source } from '@tne/sdk';
import type { Address } from 'viem';
import { asksForDisplay, type Book, type BookOrder } from '../../lib/book.js';
import { countText, lotsText, priceText } from '../../lib/format.js';
import { nameOf } from '../../lib/market.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { DepthBar, SidePrice } from '../atlas/BookParts.js';
import { buttonClass, cx, NIGHT_PANEL } from '../atlas/classes.js';
import { TxButton } from '../TxButton.js';
import { captionText } from './caption.js';
import { Account } from '../Value.js';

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

export function OrderBook({ protocol, book, names, account, takeable, primaryOpen = true, selectedId, onTake, fillOf, className }: OrderBookProps) {
  const titleId = useId();
  const deepest = [...book.asks, ...book.bids].reduce((m, o) => (o.remaining > m ? o.remaining : m), 0n);
  const fill = (o: BookOrder) => (o.side === Side.Ask ? fillOf?.(o) : undefined);
  const blocker = (o: BookOrder): string | undefined => takeBlocker(o, takeable, primaryOpen) ?? fill(o)?.blocker;
  const mine = (o: BookOrder): boolean => account !== undefined && o.maker.toLowerCase() === account.toLowerCase();

  const table = (side: 'ask' | 'bid', rows: readonly BookOrder[]) => (
    <table aria-label={side === 'ask' ? 'Asks' : 'Bids'} className="w-full border-collapse text-ui text-fg">
      <thead>
        <tr className="border-b border-rule">
          <th scope="col" className={cx(HEAD, 'w-[14%]')}>
            {side === 'ask' ? 'Asks' : 'Bids'}
          </th>
          <th scope="col" className={cx(HEAD, 'text-right')}>
            Price
          </th>
          <th scope="col" className={cx(HEAD, 'text-right')}>
            Lots
          </th>
          <th scope="col" className={cx(HEAD, 'max-sm:hidden')}>
            Source
          </th>
          <th scope="col" className={cx(HEAD, 'max-sm:hidden')}>
            Maker
          </th>
          <th scope="col" className={cx(HEAD, 'text-right')}>
            <span className="sr-only">Action</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 ? (
          <tr>
            <td colSpan={6} className="py-2 text-caption text-fg-3">
              {side === 'ask' ? 'No resting asks.' : 'No resting bids.'}
            </td>
          </tr>
        ) : (
          rows.map((o) => {
            const f = fill(o);
            const why = blocker(o);
            const picked = o.id === selectedId;
            const share = deepest > 0n ? Number(o.remaining) / Number(deepest) : 0;
            return (
              <tr key={String(o.id)} className={cx('relative border-b border-rule last:border-b-0', picked && 'bg-inset')}>
                <td className={cx(CELL, 'border-l-2 pl-2 font-mono text-fg-3 tabular-nums', picked ? 'border-fg text-fg' : 'border-transparent')}>
                  <DepthBar side={side} share={share} />
                  <span className="relative">#{String(o.id)}</span>
                </td>
                <td className={cx(CELL, 'text-right')}>
                  <SidePrice side={side}>{priceText(o.price)}</SidePrice>
                </td>
                <td className={cx(CELL, 'relative whitespace-nowrap text-right tabular-nums')}>
                  {f?.blocker ? (
                    <span className="text-fg-3" title={f.blocker}>
                      {countText(o.remaining)} · not fillable
                    </span>
                  ) : f?.fillable !== undefined && f.fillable < o.remaining ? (
                    <span className="text-caution" title={`the seller's collateral covers ${countText(f.fillable)} of these lots now`}>{`${countText(f.fillable)} of ${countText(o.remaining)}`}</span>
                  ) : (
                    countText(o.remaining)
                  )}
                </td>
                <td className={cx(CELL, 'relative text-fg-2 max-sm:hidden')}>
                  {side === 'ask' ? (
                    o.source === Source.Resale ? 'Resale' : 'Primary'
                  ) : (
                    <span className="text-fg-3" title="a bid can be filled by new capacity or by resale">
                      any
                    </span>
                  )}
                </td>
                <td className={cx(CELL, 'relative min-w-0 max-sm:hidden')}>
                  <span className="inline-flex max-w-full items-baseline gap-1.5">
                    <span className="min-w-0 break-words">
                      <Account address={o.maker} name={nameOf(names, protocol.chainId, o.maker)} />
                    </span>
                    {mine(o) ? <span className="type-label text-fg">you</span> : null}
                  </span>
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
    <section aria-labelledby={titleId} className={cx(NIGHT_PANEL, 'min-w-0 p-4 sm:p-5', className)}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id={titleId} className="type-display text-h3 text-fg">
          Order book
        </h2>
        <p className="text-caption text-fg-3">{takeable ? 'take any order by id' : 'resting orders can still be cancelled'}</p>
      </div>
      <div className="mt-3 min-w-0">
        {table('ask', asksForDisplay(book))}
        <div aria-label="Spread" role="group" className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-y border-edge py-2 text-caption">
          <span className="font-mono text-fg">{spreadText(book)}</span>
          <span className="text-fg-3">{captionText(`${lotsText(book.askLots)} offered · ${lotsText(book.bidLots)} bid · $/M dTok`)}</span>
        </div>
        {table('bid', book.bids)}
      </div>
    </section>
  );
}
