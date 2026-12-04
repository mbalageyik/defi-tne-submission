/**
 * Small parts the Provide and Use pages share (docs/DESIGN.md §2.2, §3.3): a series phase as a status
 * dot and its word, caution text that keeps its diamond and may wrap (a StatusDot never wraps), a
 * key-value list ruled like a title block, and the head row of a night instrument panel.
 */
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { countText, timeCell, timeText } from '../../lib/format.js';
import { PHASE_INFO, type SeriesPhase } from '../../lib/seriesState.js';
import { cx, LABEL } from '../atlas/classes.js';
import { KeyText } from '../atlas/KeyDecoder.js';
import { StatusDot, type StatusTone } from '../atlas/StatusDot.js';
import { NBSP } from '../atlas/tokens.js';
import { useMediaQuery } from '../atlas/useMediaQuery.js';

/** A time's words joined by no-break spaces ("5 Dec 14:00"), so a line never breaks inside it (docs/DESIGN.md §6.5). */
export const glueTime = (text: string): string => text.replace(/ /g, NBSP);

/** A chain time in a note or a sentence, glued with its zone: "5 Dec 14:00 UTC" moves to the next line as a whole. */
export const gluedUtc = (ts: bigint): string => `${glueTime(timeCell(ts))}${NBSP}UTC`;

const two = (n: number): string => String(n).padStart(2, '0');

/**
 * The parts of a delivery window for a table cell whose head carries "(UTC)" (docs/DESIGN.md §6.8: no
 * year, no zone): ["6 Dec", "15:00–16:00"] within a day, ["6 Dec 00:00 –", "7 Dec 00:00"] across days.
 * Each part stays on one line; the cell may break only between them.
 */
export function windowCellParts(start: bigint, end: bigint): readonly [string, string] {
  const s = new Date(Number(start) * 1000);
  const e = new Date(Number(end) * 1000);
  const sameDay = s.getUTCFullYear() === e.getUTCFullYear() && s.getUTCMonth() === e.getUTCMonth() && s.getUTCDate() === e.getUTCDate();
  if (sameDay) {
    const [day = '', month = '', clock = ''] = timeCell(start).split(' ');
    return [`${day} ${month}`, `${clock}–${two(e.getUTCHours())}:${two(e.getUTCMinutes())}`];
  }
  return [`${timeCell(start)} –`, timeCell(end)];
}

/** A delivery window in a table cell under a "(UTC)" head: "6 Dec 15:00–16:00", breaking only between date and hours. */
export function WindowCell({ start, end }: { readonly start: bigint; readonly end: bigint }) {
  const [a, b] = windowCellParts(start, end);
  return (
    <span>
      <span className="whitespace-nowrap">{a}</span> <span className="whitespace-nowrap">{b}</span>
    </span>
  );
}

/**
 * Whether the page is between the phone layout and 1024 px (640–1023 px): dense tables leave out their
 * secondary columns there, so they fit a tablet's column instead of wrapping every cell. Phones keep them
 * (the stacked rows have room) and so do the tests (no matchMedia: false).
 */
export const useTabletTable = (): boolean => useMediaQuery('(min-width: 640px) and (max-width: 1023.98px)');

/** A link in running text or a table: ink with a quiet underline that darkens on hover (never magenta). */
export const LINK = 'text-fg underline decoration-rule-2 underline-offset-4 transition-colors duration-150 ease-atlas hover:decoration-fg';

/**
 * A series ticker as a link to its page, for tables: mono, wrapping only at its dots, never narrower than
 * its 16-character key part (so it takes two lines at most, docs/DESIGN.md §6.5); in the stacked phone
 * rows a 44 px tap target (§6.9). `id` lets a row's button name its object (aria-describedby).
 */
export function TickerLink({ seriesId, ticker, id }: { readonly seriesId: bigint; readonly ticker: string; readonly id?: string | undefined }) {
  return (
    <span className="type-key inline-block min-w-[16ch] max-w-full">
      <Link to={`/series/${seriesId}`} id={id} className={cx(LINK, 'max-sm:inline-flex max-sm:min-h-11 max-sm:items-center')}>
        <KeyText text={ticker} />
      </Link>
    </span>
  );
}

/**
 * How each phase of a series reads (docs/DESIGN.md §2.2): delivering is live (the hour in progress);
 * waiting on the attestors' reports is caution; trading and settling are hollow (on the way), finalized
 * is filled; closed is muted. On the Demo snapshot nothing is live: delivering reads in ink.
 */
export function phaseTone(phase: SeriesPhase, recorded: boolean): { readonly tone: StatusTone; readonly hollow: boolean } {
  switch (phase) {
    case 'delivering':
      return { tone: recorded ? 'ink' : 'live', hollow: false };
    case 'awaiting-reports':
      return { tone: 'caution', hollow: false };
    case 'trading':
    case 'settling':
      return { tone: 'ink', hollow: true };
    case 'finalized':
      return { tone: 'ink', hollow: false };
    case 'closed':
      return { tone: 'muted', hollow: true };
  }
}

/** A series phase as a dot and its word, the phase's description as the title. */
export function PhaseDot({ phase, recorded }: { readonly phase: SeriesPhase; readonly recorded: boolean }) {
  const info = PHASE_INFO[phase];
  const { tone, hollow } = phaseTone(phase, recorded);
  return <StatusDot tone={tone} hollow={hollow} label={info.label} title={info.description} />;
}

/**
 * Text in the caution colour after a small diamond (the caution shape): for shortfalls that need a
 * sentence (a StatusDot keeps its word on one line). The diamond is decoration; the words say it.
 */
export function CautionText({ children, title, className }: { readonly children: ReactNode; readonly title?: string | undefined; readonly className?: string | undefined }) {
  return (
    <span className={cx('text-caution', className)} title={title}>
      <span aria-hidden="true" className="mr-1.5 inline-block size-1.5 -translate-y-px rotate-45 bg-caution-mark align-middle" />
      {children}
    </span>
  );
}

export interface KeyValue {
  readonly label: string;
  readonly value: ReactNode;
  /** Title of the value (the full text of something shortened, or what it means). */
  readonly title?: string | undefined;
  /** Mono (identifiers, hashes, addresses), wrapping anywhere. */
  readonly code?: boolean | undefined;
}

/**
 * Labels and values in a ruled list: the label in the label face over the value, cells laid out in
 * `columns` from 768 px (three columns become two on phones, two become one) with hairlines between
 * rows, like the title block of a drawing. The DOM is a plain definition list (label, value, …).
 */
export function KeyValues({ items, columns = 2, className }: { readonly items: readonly KeyValue[]; readonly columns?: 1 | 2 | 3; readonly className?: string | undefined }) {
  return (
    <dl className={cx('grid border-t border-fg', columns === 3 ? 'grid-cols-2 gap-x-4 md:grid-cols-3 md:gap-x-6' : columns === 2 ? 'grid-cols-1 md:grid-cols-2 md:gap-x-6' : 'grid-cols-1', className)}>
      {items.map((item) => (
        <div key={item.label} className="min-w-0 border-b border-rule py-3">
          <dt className={LABEL}>{item.label}</dt>
          <dd className={cx('mt-1 min-w-0 text-ui text-fg', item.code && 'break-code font-mono text-caption')} title={item.title}>
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * A table column head on two lines ("Price ·" over "$/M dTok"), so a dense table fits its column instead
 * of scrolling: below 1024 px only (a tablet), or always for tables that sit side by side. Its text, and so
 * the column's accessible name, is the same at every width. Give the column a plain `label` for the
 * stacked phone layout.
 */
export function Head2({ first, second, always = false }: { readonly first: string; readonly second: string; readonly always?: boolean }) {
  return (
    <>
      {first} <span className={always ? 'block' : 'max-lg:block'}>{second}</span>
    </>
  );
}

/**
 * The head row of a night instrument panel (docs/DESIGN.md §3.4): its label and caption on the left,
 * a status or controls on the right.
 */
export function PanelHead({ label, caption, aside, className }: { readonly label: ReactNode; readonly caption?: ReactNode; readonly aside?: ReactNode; readonly className?: string | undefined }) {
  return (
    <div className={cx('flex flex-wrap items-start justify-between gap-x-6 gap-y-2', className)}>
      <div className="min-w-0">
        <p className={LABEL}>{label}</p>
        {caption ? <p className="mt-1 text-caption text-fg-2">{caption}</p> : null}
      </div>
      {aside ? <div className="min-w-0 text-caption text-fg-2">{aside}</div> : null}
    </div>
  );
}

/**
 * Where a sheet's figures come from, as a sheet aside: the contract and chain on one line, the block
 * and chain time on the next, the time glued so it never breaks inside ("5 Dec 2026 13:04 UTC").
 */
export function SourceLine({ source, chainId, block, at }: { readonly source: string; readonly chainId: number; readonly block: bigint; readonly at: bigint }) {
  return (
    <span className="block">
      <span className="block">
        {source} · chain {chainId}
      </span>
      <span className="block">
        block {countText(block)} · {timeText(at).replace(/ /g, NBSP)}
      </span>
    </span>
  );
}
