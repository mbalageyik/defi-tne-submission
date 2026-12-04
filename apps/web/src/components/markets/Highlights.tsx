/**
 * The Markets highlights (docs/DESIGN.md §4.2), one panel in three parts split by hairlines, the way a
 * trading app opens its market list: the open series with the most traded notional, the biggest moves of
 * the last print against the one before it, and the series that start next. Each entry: the series' logo
 * and name (a link), its last price and its change. Every figure is a read of the chain (lib/market.ts);
 * a part with nothing to show says so.
 */
import { Link } from 'react-router-dom';
import { moneyText, priceText } from '../../lib/format.js';
import type { SeriesRow } from '../../lib/market.js';
import { isOpenPhase } from '../../lib/seriesState.js';
import { cx, PANEL } from '../atlas/classes.js';
import { Delta } from '../atlas/Delta.js';
import { nameOf } from '../atlas/SeriesLabel.js';
import { SeriesMark } from '../atlas/SeriesMark.js';
import { percentChange } from '../atlas/tokens.js';

const change = (r: SeriesRow): number | null =>
  r.lastPrint && r.previousPrint ? percentChange(Number(r.previousPrint.price), Number(r.lastPrint.price)) : null;

export interface HighlightLists {
  readonly traded: readonly SeriesRow[];
  readonly moves: readonly SeriesRow[];
  readonly next: readonly SeriesRow[];
}

/** The three lists, three entries each, from the Markets rows. */
export function highlightLists(rows: readonly SeriesRow[], now: bigint, n = 3): HighlightLists {
  const open = rows.filter((r) => isOpenPhase(r.phase));
  const traded = [...open].filter((r) => r.trades > 0).sort((a, b) => (b.volumeNotional > a.volumeNotional ? 1 : b.volumeNotional < a.volumeNotional ? -1 : 0)).slice(0, n);
  const moves = [...open]
    .filter((r) => (change(r) ?? 0) !== 0)
    .sort((a, b) => Math.abs(change(b) ?? 0) - Math.abs(change(a) ?? 0))
    .slice(0, n);
  const next = [...open].filter((r) => r.series.start > now).sort((a, b) => (a.series.start < b.series.start ? -1 : a.series.start > b.series.start ? 1 : Number(a.id - b.id))).slice(0, n);
  return { traded, moves, next };
}

function Entry({ r, aside }: { readonly r: SeriesRow; readonly aside: 'volume' | 'change' }) {
  const n = nameOf(r.ticker);
  const c = change(r);
  return (
    <li className="min-w-0">
      <Link
        to={`/series/${r.id}`}
        aria-label={n?.full ?? r.ticker}
        className="-mx-2 flex min-h-12 items-center gap-3 rounded-sm px-2 py-1.5 no-underline transition-colors duration-150 ease-atlas hover:bg-inset hover:no-underline"
      >
        <SeriesMark grade={r.series.grade} window={r.series.window} size={30} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-ui font-semibold text-fg">{n?.title ?? r.ticker}</span>
          <span className="truncate text-caption text-fg-3">{n ? `${n.place} · ${n.when}` : ''}</span>
        </span>
        <span className="flex shrink-0 flex-col items-end">
          <span className="text-ui tabular-nums text-fg">{r.lastPrint ? priceText(r.lastPrint.price) : r.bestAsk !== null ? priceText(r.bestAsk) : '—'}</span>
          {aside === 'volume' ? (
            <span className="text-caption tabular-nums text-fg-3">{moneyText(r.volumeNotional)}</span>
          ) : c !== null ? (
            <Delta value={c} size="sm" />
          ) : (
            <span className="text-caption text-fg-3">{r.lastPrint ? 'last print' : r.bestAsk !== null ? 'best ask' : 'no price yet'}</span>
          )}
        </span>
      </Link>
    </li>
  );
}

function Part({ title, rows, aside, empty, className }: { readonly title: string; readonly rows: readonly SeriesRow[]; readonly aside: 'volume' | 'change'; readonly empty: string; readonly className?: string }) {
  return (
    <div className={cx('min-w-0 p-5', className)}>
      <h3 className="text-ui font-semibold text-fg">{title}</h3>
      {rows.length === 0 ? (
        <p className="mt-3 text-caption text-fg-3">{empty}</p>
      ) : (
        <ul className="mt-2 flex flex-col">
          {rows.map((r) => (
            <Entry key={String(r.id)} r={r} aside={aside} />
          ))}
        </ul>
      )}
    </div>
  );
}

export function Highlights({ rows, now }: { readonly rows: readonly SeriesRow[]; readonly now: bigint }) {
  const l = highlightLists(rows, now);
  return (
    <section aria-label="Highlights" className={cx(PANEL, 'grid min-w-0 md:grid-cols-3')}>
      <Part title="Most traded" rows={l.traded} aside="volume" empty="No trades in the open series yet." />
      <Part title="Biggest moves" rows={l.moves} aside="change" empty="No price has moved between prints yet." className="border-rule max-md:border-t md:border-l" />
      <Part title="Starting next" rows={l.next} aside="change" empty="No series waits for its window." className="border-rule max-md:border-t md:border-l" />
    </section>
  );
}
