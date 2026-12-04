/**
 * The Compute Price Index as a night instrument (docs/DESIGN.md §3.3): a head with the live dot and the
 * chain time, one row per key (a link to the key's page whose name reads the whole row), and a footer
 * with the dot legend and the methodology link. A filled dot is an official value from a sufficient
 * period, a hollow dot a carried value; a key without one shows the em dash with its reason, never
 * $0.000. `hero` has fixed row heights so the map's flows can end at the rows' ports; `compact` is the
 * phone board; `wide` adds period, n, pairs and volume. A value that changes after mount rolls in.
 */
import type { CSSProperties, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { cx, NIGHT_PANEL } from './classes.js';
import { Delta } from './Delta.js';
import { keyLabelName } from '@tne/sdk';
import { SeriesMark } from './SeriesMark.js';
import { deltaParts, NBSP } from './tokens.js';
import { Arrow } from './icons.js';
import { RollingFigure } from './RollingFigure.js';
import { StatusDot } from './StatusDot.js';
import { StepLine } from './StepLine.js';
import { Missing } from '../Value.js';

export interface BoardRow {
  /** Key label ("DGT.G1.USE.D2"). */
  readonly label: string;
  /** The key in words ("G1 Frontier · US East · D2 ZDR"). */
  readonly name: string;
  readonly href: string;
  /** The official value as shown ("$4.805"), or null when the key has none yet. */
  readonly value: string | null;
  /** "/M dTok", "per $1 face". */
  readonly unit: string;
  /** Percent change against the previous official value, or null. */
  readonly delta: number | null;
  readonly status: 'sufficient' | 'carried' | 'none';
  /** A short note under the name ("since 22:00 · n 2"), and the reason a value is missing. */
  readonly note?: string | undefined;
  /** Recent official values, oldest first; null where a period had none. */
  readonly spark?: readonly (number | null)[] | undefined;
  /** The row's prints are flowing in now (its spark ends in the live colour). */
  readonly live?: boolean | undefined;
  /** Wide variant: the period and its age ("4 Dec 23:00 UTC · 1 h ago"), n, pairs, volume, flags. */
  readonly period?: string | undefined;
  readonly n?: number | undefined;
  readonly pairs?: number | undefined;
  readonly volume?: string | undefined;
  readonly flags?: ReactNode | undefined;
}

export interface BoardPort {
  readonly row: number;
  readonly side: 'l' | 'r';
  /** A live flow ends here (docs/DESIGN.md §2.2.1): the port is magenta; every other port is a grey ring. */
  readonly live?: boolean | undefined;
}

export interface IndexBoardProps {
  readonly rows: readonly BoardRow[];
  readonly title?: string | undefined;
  /** Under the title: "Official values · hourly". */
  readonly caption: ReactNode;
  /** Chain time of the read ("10:04 UTC"), next to the live dot. */
  readonly now?: string | undefined;
  /** Replaces the default footer (legend and methodology link). */
  readonly footer?: ReactNode | undefined;
  /** Rows whose edge carries a port for a flow (hero). */
  readonly ports?: readonly BoardPort[] | undefined;
  readonly variant?: 'hero' | 'compact' | 'wide' | undefined;
  /** Values are still being read: rows show em dashes. */
  readonly loading?: boolean | undefined;
  /** Where the methodology lives. */
  readonly methodologyHref?: string | undefined;
  /** A recording (the Demo snapshot) or a stale head: an ink dot and "recorded" next to the time, nothing pulses. */
  readonly recorded?: boolean | undefined;
  /** The region's accessible name, when it differs from the title (the Overview's "Index · official values"). */
  readonly regionLabel?: string | undefined;
  readonly className?: string | undefined;
  readonly style?: CSSProperties | undefined;
}

/** Fixed geometry of the hero board (px), so flows can end at row ports. */
export const BOARD_HERO = { header: 58, row: 66, footer: 44, width: 384 } as const;

/** The vertical centre of row `i` of a hero board, from the board's top (px). */
export const boardRowCentre = (i: number): number => BOARD_HERO.header + BOARD_HERO.row * i + BOARD_HERO.row / 2;

/** The full height of a hero board with `rows` rows (px). */
export const boardHeight = (rows: number): number => BOARD_HERO.header + BOARD_HERO.row * rows + BOARD_HERO.footer;

/**
 * What a row's link says: "Nova · US East, $4.805 /M dTok, up 0.31%, sufficient" (the key by its name, the
 * code is in the row's tooltip), then the row's note when it has a value (the period and sample behind it).
 */
export function boardRowName(r: BoardRow, loading = false): string {
  const value = loading ? 'reading the chain' : r.value === null ? (r.note ?? 'no official value yet') : `${r.value} ${r.unit}`;
  const delta = loading || r.value === null || r.delta === null || !Number.isFinite(r.delta) ? null : deltaParts(r.delta).words;
  const status = r.status === 'sufficient' ? 'sufficient' : r.status === 'carried' ? 'carried forward' : 'no official value';
  const note = loading || r.value === null ? null : (r.note ?? null);
  return [r.name, value, delta, loading ? null : status, note].filter(Boolean).join(', ');
}

const ROW_H: Readonly<Record<NonNullable<IndexBoardProps['variant']>, string>> = {
  hero: 'h-[66px]',
  compact: 'min-h-[60px] py-2.5',
  wide: 'min-h-[60px] py-3',
};

/**
 * The hero board's corner ticks: at each corner of the neatline (4 px outside the board), two 8 px
 * hairlines carry its edges on outwards, like the crop marks of a map inset.
 */
function CornerTicks() {
  const tick = 'pointer-events-none absolute bg-ink';
  return (
    <span aria-hidden="true">
      <span className={cx(tick, '-top-1 -left-[17px] h-px w-2')} />
      <span className={cx(tick, '-top-[17px] -left-1 h-2 w-px')} />
      <span className={cx(tick, '-top-1 -right-[17px] h-px w-2')} />
      <span className={cx(tick, '-top-[17px] -right-1 h-2 w-px')} />
      <span className={cx(tick, '-bottom-1 -left-[17px] h-px w-2')} />
      <span className={cx(tick, '-bottom-[17px] -left-1 h-2 w-px')} />
      <span className={cx(tick, '-bottom-1 -right-[17px] h-px w-2')} />
      <span className={cx(tick, '-bottom-[17px] -right-1 h-2 w-px')} />
    </span>
  );
}

/** " · " glued to the word before it, and to a last part of one word ("Commitment slices · Desk"): DESIGN §6.5. */
export const glueDots = (text: string): string => text.replace(/ · (\S+)$/, `${NBSP}·${NBSP}$1`).replace(/ · /g, `${NBSP}· `);

export function IndexBoard({ rows, title = 'Compute Price Index', caption, now, footer, ports = [], variant = 'compact', loading = false, methodologyHref = '/index', recorded = false, regionLabel, className, style }: IndexBoardProps) {
  const hero = variant === 'hero';
  const wide = variant === 'wide';
  return (
    <section aria-label={regionLabel ?? title} className={cx(NIGHT_PANEL, 'relative', hero && '@container outline outline-1 outline-offset-[3px] outline-ink', className)} style={style}>
      {hero ? <CornerTicks /> : null}
      <header className={cx('flex items-start justify-between gap-3 border-b border-rule px-4', hero ? 'h-[58px] pt-3' : 'py-3')}>
        <div className="min-w-0">
          {/* one line: the hero's header has a fixed height (the flows end at the rows under it) */}
          <h2 className="type-label whitespace-nowrap text-fg">{title}</h2>
          <p className="mt-1 text-caption leading-tight text-fg-3">{caption}</p>
        </div>
        {now ? (
          recorded ? (
            <StatusDot tone="ink" label={<span className="font-mono text-label text-fg-2">recorded {now}</span>} title="chain time of the recording" className="mt-0.5" />
          ) : (
            <StatusDot tone="live" pulse label={<span className="font-mono text-label text-fg-2">{now}</span>} title="chain time of the latest read" className="mt-0.5" />
          )
        ) : null}
      </header>
      {wide ? (
        <div aria-hidden="true" className="hidden grid-cols-[minmax(0,2.2fr)_minmax(0,1.4fr)_3rem_3.5rem_minmax(0,1fr)_6rem_7.5rem] gap-x-4 border-b border-rule px-4 py-2 lg:grid">
          {['Key', 'Period', 'n', 'Pairs', 'Volume', 'History', 'Value'].map((h) => (
            <span key={h} className={cx('type-label text-fg-3', (h === 'n' || h === 'Pairs' || h === 'Value') && 'text-right')}>
              {h}
            </span>
          ))}
        </div>
      ) : null}
      <ol>
        {rows.map((r, i) => {
          const port = ports.find((p) => p.row === i);
          const named = keyLabelName(r.label);
          const kn = named ? { g: Number(r.label.slice(5, 6)) } : r.label.startsWith('SLICE.') ? { g: 0 } : undefined;
          // under the name: the rulebook grade and the data terms ("G1 Frontier · Zero retention"), or the key's own words
          const sub = named ? `${named.grade} · ${named.privacy}` : r.name === r.label ? r.label : r.name.split(' · ').slice(1).join(' · ') || r.label;
          return (
            <li key={r.label} className={cx('relative', i < rows.length - 1 && 'border-b border-rule')}>
              <Link
                to={r.href}
                aria-label={boardRowName(r, loading)}
                className={cx(
                  'grid items-center gap-x-3 px-4 text-fg no-underline hover:bg-inset focus-visible:outline-offset-[-2px]',
                  ROW_H[variant],
                  wide ? 'grid-cols-[minmax(0,1fr)_auto] lg:grid-cols-[minmax(0,2.2fr)_minmax(0,1.4fr)_3rem_3.5rem_minmax(0,1fr)_6rem_7.5rem] lg:gap-x-4' : 'grid-cols-[minmax(0,1fr)_auto]',
                )}
              >
                <span className="flex min-w-0 items-center gap-2.5" title={`Index key ${r.label}`}>
                  {kn ? <SeriesMark grade={kn.g} size={hero ? 24 : 28} /> : null}
                  <span className="min-w-0">
                    <span className="flex items-center gap-2 text-ui font-semibold leading-4 text-fg">
                      <StatusDotMark status={r.status} />
                      <span className="truncate">{r.name}</span>
                    </span>
                    <span className={cx('mt-1 block pl-3.5 text-caption leading-4 text-fg-3', hero && 'truncate')} title={r.note ? `${sub} · ${r.note}` : sub}>
                      {/* every dot glued to the word before it (and to a last single word): no line starts with one, no word sits alone */}
                      {glueDots(r.note && wide ? `${sub} · ${r.note}` : sub)}
                    </span>
                  </span>
                </span>
                {wide ? (
                  <>
                    <span className="hidden min-w-0 text-caption text-fg-2 lg:block">{r.period ?? <Missing why="no period published yet" />}</span>
                    <span className="hidden text-right text-ui text-fg-2 lg:block">{r.n ?? <Missing why="no period published yet" />}</span>
                    <span className="hidden text-right text-ui text-fg-2 lg:block">{r.pairs ?? <Missing why="no period published yet" />}</span>
                    <span className="hidden min-w-0 text-ui text-fg-2 lg:block">
                      {r.volume ?? <Missing why="no period published yet" />}
                      {r.flags ? <span className="mt-0.5 block text-caption">{r.flags}</span> : null}
                    </span>
                    <span className="hidden lg:block">{r.spark && r.spark.length > 1 ? <BoardSpark values={r.spark} live={r.live === true} /> : null}</span>
                  </>
                ) : null}
                <span className="flex items-center gap-3">
                  {!wide && r.spark && r.spark.length > 1 ? (
                    // on a narrow hero board (352 px at 1280) the spark gives its room to the key, which is never cut
                    <span className={hero ? 'hidden @min-[23rem]:block' : 'hidden sm:block'}>
                      <BoardSpark values={r.spark} live={r.live === true} />
                    </span>
                  ) : null}
                  <span className={cx('text-right', hero ? 'w-[92px]' : 'min-w-[84px]')}>
                    <span className="block text-fig-m leading-none text-fg">
                      {loading ? <Missing why="reading the chain" /> : r.value === null ? <Missing why={r.note ?? 'no official value yet'} /> : <RollingFigure value={r.value} />}
                    </span>
                    <span className="mt-1.5 flex justify-end text-[11px] leading-none">{loading || r.value === null ? <span className="text-fg-3">{loading ? '' : 'no value'}</span> : <Delta value={r.delta} />}</span>
                  </span>
                </span>
              </Link>
              {port ? (
                <span
                  aria-hidden="true"
                  className={cx(
                    'absolute top-1/2 size-2 -translate-y-1/2 rounded-full border-[1.5px] bg-ground',
                    // magenta only where a live flow ends (never on a recording): a still flow ends at a grey port
                    port.live === true && !recorded ? 'border-live-mark' : 'border-ink-3',
                    port.side === 'l' ? '-left-1' : '-right-1',
                  )}
                />
              ) : null}
            </li>
          );
        })}
      </ol>
      {footer ?? (
        <footer className={cx('flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-rule px-4 text-caption text-fg-3', hero ? 'h-[44px]' : 'py-3')}>
          <span className="inline-flex flex-wrap items-center gap-x-3">
            <StatusDot tone="ink" label="Sufficient" className="text-fg-2" />
            <StatusDot tone="ink" hollow label="Carried forward" className="text-fg-2" />
          </span>
          <Link to={methodologyHref} className="inline-flex items-center gap-1 text-fg-2 no-underline hover:text-fg max-md:-my-2 max-md:min-h-11 pointer-coarse:-my-2 pointer-coarse:min-h-11">
            Methodology <Arrow />
          </Link>
        </footer>
      )}
    </section>
  );
}

function StatusDotMark({ status }: { status: BoardRow['status'] }) {
  return (
    <span
      aria-hidden="true"
      className={cx('inline-block size-1.5 shrink-0 rounded-full', status === 'sufficient' ? 'bg-fg-2' : status === 'carried' ? 'border border-fg-2' : 'border border-fg-3 border-dashed')}
    />
  );
}

/**
 * The row's recent official values, drawn small. Hidden from assistive technology: the row's link already
 * names the value, its change and the period behind it, and the spark has no times of its own to read.
 */
function BoardSpark({ values, live }: { values: readonly (number | null)[]; live: boolean }) {
  const points = values.map((v, i) => ({ t: i * 3_600, value: v }));
  return (
    <span aria-hidden="true" className="contents">
      <StepLine spark sparkWidth={44} height={20} points={points} unit="" valueText={(v) => String(v)} timeText={() => ''} live={live} label="Recent official values" className="pointer-events-none" />
    </span>
  );
}
