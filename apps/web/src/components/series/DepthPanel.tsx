/**
 * Depth of the book (docs/DESIGN.md §4.3), a night panel beside the order book: cumulative lots from the
 * best price outwards, bids to the left and asks to the right, the mid price in the axis band and the
 * spread as a dimension line (atlas DepthChart). The caption says what one step is.
 */
import { useId } from 'react';
import type { Book } from '../../lib/book.js';
import { priceText } from '../../lib/format.js';
import { cx, NIGHT_PANEL } from '../atlas/classes.js';
import { DepthChart, type DepthLevel } from '../atlas/DepthChart.js';

const levels = (orders: Book['asks']): DepthLevel[] => orders.map((o) => ({ price: Number(o.price) / 1_000_000, lots: Number(o.remaining) }));

const price = (v: number): string => priceText(BigInt(Math.round(v * 1_000_000)));

export function DepthPanel({ book, seriesId, className }: { readonly book: Book; readonly seriesId: bigint; readonly className?: string | undefined }) {
  const titleId = useId();
  const empty = book.asks.length === 0 && book.bids.length === 0;
  return (
    <section aria-labelledby={titleId} className={cx(NIGHT_PANEL, 'flex min-w-0 flex-col p-4 sm:p-5', className)}>
      <h2 id={titleId} className="type-display text-h3 text-fg">
        Depth
      </h2>
      <div className="mt-3 min-w-0">
        <DepthChart bids={levels(book.bids)} asks={levels(book.asks)} unit="$/M dTok" priceText={price} height={empty ? 96 : 220} label={`Depth of series #${seriesId}`} />
      </div>
      <p className="mt-3 text-caption text-fg-2">
        Lots resting at each price and better, from the best price outwards: bids to the left, asks to the right.
        {book.asks.length > 0 && book.bids.length > 0 ? ' The dashed line is the mid price.' : ''}
      </p>
    </section>
  );
}
