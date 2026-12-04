/**
 * The trades tape under the order book (docs/DESIGN.md §4.3): the last prints of this series, newest
 * first, as a trading terminal shows them: the price in the colour of its move against the print before
 * it, the lots, the time (UTC, chain time). The full table with buyers, sellers and transactions stays in
 * "Recent trades" further down.
 */
import { useId } from 'react';
import { clockText, countText, priceText } from '../../lib/format.js';
import type { SeriesDetail } from '../../lib/market.js';
import { cx, NIGHT_PANEL } from '../atlas/classes.js';

export function TradesTape({ detail, limit = 10, className }: { readonly detail: SeriesDetail; readonly limit?: number; readonly className?: string | undefined }) {
  const titleId = useId();
  const trades = detail.trades.slice(0, limit);
  return (
    <section aria-labelledby={titleId} className={cx(NIGHT_PANEL, 'min-w-0 p-4', className)}>
      <div className="flex items-baseline justify-between gap-4">
        <h2 id={titleId} className="text-ui font-semibold text-fg">
          Trades
        </h2>
        <p className="text-caption text-fg-3">{detail.tradeCount > limit ? `last ${limit} of ${countText(detail.tradeCount)}` : 'newest first'}</p>
      </div>
      {trades.length === 0 ? (
        <p className="mt-3 text-caption text-fg-3">No trade in this series yet.</p>
      ) : (
        <table aria-label="Trades tape" className="mt-2 w-full table-fixed border-collapse text-ui">
          <thead>
            <tr className="border-b border-rule">
              <th scope="col" className="type-label py-1.5 text-left font-medium text-fg-3">
                Price
              </th>
              <th scope="col" className="type-label w-14 py-1.5 text-right font-medium text-fg-3">
                Lots
              </th>
              <th scope="col" className="type-label w-20 py-1.5 text-right font-medium text-fg-3">
                Time
              </th>
            </tr>
          </thead>
          <tbody>
            {trades.map((t, i) => {
              const before = trades[i + 1] ?? detail.trades[i + 1];
              const tone = before === undefined || before.price === t.price ? 'text-fg' : t.price > before.price ? 'text-up' : 'text-down';
              return (
                <tr key={`${t.transactionHash}-${t.logIndex}`}>
                  <td className={cx('h-7 tabular-nums', tone)}>{priceText(t.price)}</td>
                  <td className="h-7 text-right tabular-nums text-fg">{countText(t.lots)}</td>
                  <td className="h-7 text-right font-mono text-caption text-fg-3">{t.timestamp > 0n ? clockText(t.timestamp).replace(/ UTC$/, '') : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
