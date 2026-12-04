/**
 * Order book of one series from its resting orders (CapacityExchange.activeOrderIds + getOrder). The
 * book lists individual orders, each takeable by id: asks by price ascending, bids by price
 * descending, earlier orders first at equal prices (docs/DESIGN.md §5).
 */
import type { Address } from 'viem';
import { Side } from '@tne/sdk';

/** ICapacityExchange Order with its id (viem decodes uint64 as bigint, enums as numbers). */
export interface BookOrder {
  readonly id: bigint;
  readonly seriesId: bigint;
  readonly maker: Address;
  readonly side: number;
  readonly source: number;
  readonly price: bigint;
  readonly lots: bigint;
  readonly remaining: bigint;
  readonly createdAt: bigint;
  readonly active: boolean;
}

export interface Book {
  /** Ascending by price: the best (lowest) ask first. */
  readonly asks: readonly BookOrder[];
  /** Descending by price: the best (highest) bid first. */
  readonly bids: readonly BookOrder[];
  readonly bestAsk: BookOrder | undefined;
  readonly bestBid: BookOrder | undefined;
  /** bestAsk - bestBid when both exist (may be <= 0: a crossed book stays visible, never hidden). */
  readonly spread: bigint | undefined;
  readonly askLots: bigint;
  readonly bidLots: bigint;
}

const byTime = (a: BookOrder, b: BookOrder): number =>
  a.createdAt === b.createdAt ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.createdAt < b.createdAt ? -1 : 1;

/** Builds the book from orders; inactive and empty orders are left out. */
export function buildBook(orders: readonly BookOrder[]): Book {
  const live = orders.filter((o) => o.active && o.remaining > 0n);
  const asks = live
    .filter((o) => o.side === Side.Ask)
    .sort((a, b) => (a.price === b.price ? byTime(a, b) : a.price < b.price ? -1 : 1));
  const bids = live
    .filter((o) => o.side === Side.Bid)
    .sort((a, b) => (a.price === b.price ? byTime(a, b) : a.price > b.price ? -1 : 1));
  const bestAsk = asks[0];
  const bestBid = bids[0];
  return {
    asks,
    bids,
    bestAsk,
    bestBid,
    spread: bestAsk && bestBid ? bestAsk.price - bestBid.price : undefined,
    askLots: asks.reduce((s, o) => s + o.remaining, 0n),
    bidLots: bids.reduce((s, o) => s + o.remaining, 0n),
  };
}

/** Asks as the book displays them: best price nearest the spread line, i.e. descending. */
export const asksForDisplay = (book: Book): readonly BookOrder[] => [...book.asks].reverse();

/** Normalizes a getOrder result (named struct fields) plus its id into a BookOrder. */
export function toBookOrder(id: bigint, o: {
  readonly seriesId: bigint;
  readonly maker: Address;
  readonly side: number;
  readonly source: number;
  readonly price: bigint;
  readonly lots: bigint;
  readonly remaining: bigint;
  readonly createdAt: bigint;
  readonly active: boolean;
}): BookOrder {
  return {
    id,
    seriesId: o.seriesId,
    maker: o.maker,
    side: Number(o.side),
    source: Number(o.source),
    price: BigInt(o.price),
    lots: BigInt(o.lots),
    remaining: BigInt(o.remaining),
    createdAt: BigInt(o.createdAt),
    active: o.active,
  };
}
