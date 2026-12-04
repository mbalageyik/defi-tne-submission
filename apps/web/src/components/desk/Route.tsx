/**
 * Where the slices on the desk stand (docs/DESIGN.md §4.8), drawn as the route every slice travels:
 * the stations of the lifecycle in order (the four review states before listing make one station), each
 * with how many slices stand there now, and the exits taken off the route at the end. A station with a
 * slice is a filled ink ring, an empty one a hollow ring on the control edge (3:1), like the stations of
 * a slice's own lifecycle on its page. Nothing here is live: no magenta. From 1024 px; on narrower screens the
 * sheet's dek says the same in words.
 */
import { deskRoute, type SliceRecord } from '../../lib/desk.js';
import { cx } from '../atlas/classes.js';
import { StatusDot } from '../atlas/StatusDot.js';
import { keepLast } from './glue.js';
import { sliceStatus } from './status.js';

function Ring({ filled }: { readonly filled: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cx('absolute left-0 top-0 size-[13px] rounded-full border-2', filled ? 'border-fg bg-fg' : 'border-edge bg-ground')}
    />
  );
}

export function DeskRoute({
  slices,
  unlisted = 0,
  className,
}: {
  readonly slices: readonly Pick<SliceRecord, 'state'>[];
  /** Intake slices of other sellers the list leaves out until review: they stand In review all the same. */
  readonly unlisted?: number | undefined;
  readonly className?: string | undefined;
}) {
  const { stations, exits } = deskRoute(slices, unlisted);
  const closed = exits.reduce((n, e) => n + e.count, 0);
  return (
    <figure className={cx('m-0 min-w-0 max-lg:hidden', className)}>
      <ol aria-label="Where the slices stand" className="grid min-w-0 grid-cols-[repeat(8,minmax(0,1fr))_minmax(0,1.35fr)]">
        {stations.map((s, i) => (
          <li key={s.key} className="min-w-0 pr-5">
            <p className={cx('type-figure text-fig-m', s.count > 0 ? 'text-fg' : 'text-fg-3')}>{s.count}</p>
            <div className="relative mt-2 h-[13px]">
              {i < stations.length - 1 ? <span aria-hidden="true" className="absolute left-[6px] -right-5 top-[5.5px] h-0.5 bg-edge" /> : null}
              <Ring filled={s.count > 0} />
            </div>
            <p className={cx('mt-2.5 type-label text-balance', s.count > 0 ? 'text-fg' : 'text-fg-3')}>{s.label}</p>
            {s.unlisted > 0 ? <p className="mt-1 text-caption text-fg-3">{keepLast(`${s.unlisted} of them not listed`)}</p> : null}
          </li>
        ))}
        <li className="min-w-0 border-l border-rule pl-5">
          <p className={cx('type-figure text-fig-m', closed > 0 ? 'text-fg' : 'text-fg-3')}>{closed}</p>
          <div className="relative mt-2 h-[13px]">
            <Ring filled={closed > 0} />
          </div>
          <p className={cx('mt-2.5 type-label', closed > 0 ? 'text-fg' : 'text-fg-3')}>Closed without a sale</p>
          {exits.length > 0 ? (
            <ul className="mt-1.5 flex flex-col gap-1 text-caption">
              {exits.map((e) => {
                const v = sliceStatus(e.state);
                return (
                  <li key={e.state}>
                    <StatusDot tone={v.tone} hollow={v.hollow} label={`${e.count} ${e.label.toLowerCase()}`} title={v.title} />
                  </li>
                );
              })}
            </ul>
          ) : null}
        </li>
      </ol>
      <figcaption className="mt-4 max-w-prose text-pretty text-caption text-fg-3">
        Slices by where they stand on the route every slice travels; a filled ring holds at least one. Each slice's own route, with its times, is on its page.
      </figcaption>
    </figure>
  );
}
