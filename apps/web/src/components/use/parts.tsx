/**
 * Small parts the Provide and Use pages share (docs/DESIGN.md §2.2, §3.3): a series phase as a status
 * dot and its word, caution text that keeps its diamond and may wrap (a StatusDot never wraps), a
 * key-value list ruled like a title block, and the head row of a night instrument panel.
 */
import type { ReactNode } from 'react';
import { countText, timeText } from '../../lib/format.js';
import { PHASE_INFO, type SeriesPhase } from '../../lib/seriesState.js';
import { cx, LABEL } from '../atlas/classes.js';
import { StatusDot, type StatusTone } from '../atlas/StatusDot.js';
import { NBSP } from '../atlas/tokens.js';

/** A link in running text or a table: ink with a quiet underline that darkens on hover (never magenta). */
export const LINK = 'text-fg underline decoration-rule-2 underline-offset-4 transition-colors duration-150 ease-atlas hover:decoration-fg';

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
