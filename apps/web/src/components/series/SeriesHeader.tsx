/**
 * The head of a series page (docs/DESIGN.md §4.3), at most two lines plus one annotation row: the
 * breadcrumb "Markets / Series #34"; the ticker as the h1, decoded like a route code with one row of
 * meanings (KeyDecoder `rows={1}`), the phase as a StatusDot and the countdown in chain time beside it;
 * then, after the ticket in the page's order, the phases on a compact time rail (vertical on phones,
 * where the decoded key follows as a list) and the terms in one caption line.
 */
import { Link } from 'react-router-dom';
import { clockText, countText, lotsText, priceText, timeCell } from '../../lib/format.js';
import type { SeriesDetail } from '../../lib/market.js';
import { PHASE_INFO } from '../../lib/seriesState.js';
import { cx } from '../atlas/classes.js';
import { KeyDecoder, KeyMeanings } from '../atlas/KeyDecoder.js';
import { StatusDot } from '../atlas/StatusDot.js';
import { TimeRail, type RailStation } from '../atlas/TimeRail.js';
import { useMediaQuery, useMinWidth } from '../atlas/useMediaQuery.js';

/** "Markets / Series #34" (nav "Breadcrumb"). */
export function SeriesCrumbs({ seriesId }: { readonly seriesId: bigint | undefined }) {
  return (
    <nav aria-label="Breadcrumb">
      <ol className="flex flex-wrap items-center gap-x-2 gap-y-1 type-label text-fg-3">
        <li className="flex items-center gap-x-2">
          {/* 44 px tall to the touch on phones and touch screens (DESIGN §6.9), without moving the line */}
          <Link
            to="/markets"
            className="text-fg-2 underline decoration-rule-2 underline-offset-4 hover:text-fg hover:decoration-fg max-md:-my-3.5 max-md:py-3.5 pointer-coarse:-my-3.5 pointer-coarse:py-3.5"
          >
            Markets
          </Link>
          <span aria-hidden="true">/</span>
        </li>
        <li aria-current="page">Series{seriesId !== undefined ? ` #${seriesId}` : ''}</li>
      </ol>
    </nav>
  );
}

/** The h1 while the series is read, missing or failed: "Series #34". */
export function SeriesTitle({ seriesId }: { readonly seriesId: bigint | undefined }) {
  return <h1 className="mt-3 type-display text-h1 text-fg">Series{seriesId !== undefined ? ` #${seriesId}` : ''}</h1>;
}

/** The ticker as the h1 with its phase and countdown on the same line where they fit. */
export function SeriesHeading({ detail, countdown, recorded = false }: { readonly detail: SeriesDetail; readonly countdown: string; readonly recorded?: boolean | undefined }) {
  // 1024 to 1279 px the ticker sits in seven columns: the medium size keeps it on one line there
  const narrowColumn = useMediaQuery('(min-width: 1024px) and (max-width: 1279.98px)');
  const info = PHASE_INFO[detail.phase];
  return (
    <KeyDecoder
      ticker={detail.ticker}
      as="h1"
      size={narrowColumn ? 'md' : 'xl'}
      rows={1}
      list={false}
      className="mt-3"
      aside={
        <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-ui">
          <StatusDot tone={recorded && info.dot.tone === 'live' ? 'ink' : info.dot.tone} hollow={info.dot.hollow} label={<span className="font-semibold text-fg">{info.label}</span>} title={info.description} />
          <span className="text-fg-2">{countdown}</span>
        </span>
      }
    />
  );
}

const DAY = 86_400;

/** A station's time: "14:00" on the day the window starts, else "6 Dec 14:00". */
function railTime(t: number, ref: number): string {
  return Math.floor(t / DAY) === Math.floor(ref / DAY) ? clockText(BigInt(t)).replace(/ UTC$/, '') : timeCell(BigInt(t));
}

/**
 * The phases of a series as rail stations, at their chain times. A time on the day of `now` reads
 * "14:00", any other "6 Dec 00:00", so a series that delivers tomorrow never reads as today; the end of
 * the window is dated against its start ("6 Dec 00:00–7 Dec 00:00").
 */
export function seriesStations(detail: Pick<SeriesDetail, 'series' | 'params' | 'book'>, now: number): RailStation[] {
  const start = Number(detail.series.start);
  const end = Number(detail.series.end);
  const grace = end + Number(detail.params.reportGrace);
  const finalized = detail.book.finalized;
  return [
    // listing time is not on chain in the series' terms: the station sits an hour before now or the start, and says until when it runs
    { key: 'trading', label: 'Trading', at: Math.min(now, start) - 3_600, when: `until ${railTime(start, now)}` },
    { key: 'delivery', label: 'Delivery', at: start, until: end, when: `${railTime(start, now)}–${railTime(end, start)}` },
    { key: 'reports', label: 'Reports', at: end, until: grace, when: `by ${railTime(grace, now)}` },
    finalized
      ? { key: 'settled', label: 'Settled', at: Math.min(grace, now), when: 'finalized' }
      : { key: 'settlement', label: 'Settlement', at: grace, when: `from ${railTime(grace, now)}` },
  ];
}

/** The rail, the terms line and (phones) the decoded key as a list. */
export function SeriesRail({
  detail,
  now,
  recorded = false,
  className,
}: {
  readonly detail: SeriesDetail;
  readonly now: bigint;
  /** The Demo snapshot: "now" is the recorded time, drawn in ink. */
  readonly recorded?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  const wide = useMinWidth('sm');
  const { series } = detail;
  const nowN = Number(now);
  return (
    <div className={cx('min-w-0', className)}>
      <KeyMeanings ticker={detail.ticker} className="mb-5 sm:hidden" />
      <TimeRail
        stations={seriesStations(detail, nowN)}
        now={nowN}
        timeText={(t) => railTime(t, nowN)}
        nowText={`Now · ${clockText(now)}`}
        nowShort={clockText(now)}
        variant={wide ? 'compact' : 'vertical'}
        recorded={recorded}
        label={`Phases of series #${detail.id}`}
      />
      <p className="mt-2 text-caption text-fg-3">
        <span className="whitespace-nowrap">
          lot {countText(series.lotDTPM)} dTPM = {countText(series.lotDTok)} dTok ·
        </span>{' '}
        <span className="whitespace-nowrap">tick {priceText(series.tick)} ·</span> <span className="whitespace-nowrap">min order {lotsText(series.minLots)} ·</span>{' '}
        <span className="whitespace-nowrap">prices in $/M dTok</span>
      </p>
    </div>
  );
}
