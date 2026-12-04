/**
 * Small parts the Provide and Use pages share (docs/DESIGN.md §2.2, §3.3): a series phase as a status
 * dot and its word, caution text that keeps its diamond and may wrap (a StatusDot never wraps), a
 * key-value list ruled like a title block, and the head row of a night instrument panel.
 */
import { Fragment, useEffect, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { chainClock, useChainNow } from '../../lib/clock.js';
import { countText, timeCell, timeText } from '../../lib/format.js';
import { PHASE_INFO, type SeriesPhase } from '../../lib/seriesState.js';
import { isSnapshotChain } from '../../lib/snapshot.js';
import { GATEWAY_PLACEHOLDER, placeholderNote } from '../../lib/use.js';
import { cx, LABEL } from '../atlas/classes.js';
import { KeyText } from '../atlas/KeyDecoder.js';
import { StatusDot, type StatusTone } from '../atlas/StatusDot.js';
import { NBSP } from '../atlas/tokens.js';
import { useMediaQuery } from '../atlas/useMediaQuery.js';

/** A time's words joined by no-break spaces ("5 Dec 14:00"), so a line never breaks inside it (docs/DESIGN.md §6.5). */
export const glueTime = (text: string): string => text.replace(/ /g, NBSP);

/**
 * The last two words of a note joined by a no-break space, so a wrapped note never ends on one word alone
 * (docs/DESIGN.md §6.5: "until they settle", not "until they" / "settle"). Not for words the e2e journeys
 * or the video recorder match with a plain space ("nothing to redeem", "served by", "at least $").
 */
export const glueLast = (text: string): string => text.replace(/ (?=\S+$)/, NBSP);

/**
 * A sheet's dek as it wraps (docs/DESIGN.md §6.5): each count glued to the word after it ("16 settled",
 * never "16" / "settled") and the last two words glued together.
 */
export const glueDek = (text: string): string => glueLast(text.replace(/(\d) (?=[A-Za-z])/g, `$1${NBSP}`));

/**
 * Text whose last `words` words never break apart: a nowrap span whose spaces stay plain, so the e2e
 * journeys and the video recorder still match them ("Collateral: 10% of open notional, at least $5,000.00"
 * ends on "at least $5,000.00" as one piece, never "$5,000.00" alone).
 */
export function KeepTail({ text, words = 2 }: { readonly text: string; readonly words?: number }) {
  const all = text.split(' ');
  if (all.length <= words) return <span className="whitespace-nowrap">{text}</span>;
  return (
    <>
      {`${all.slice(0, -words).join(' ')} `}
      <span className="whitespace-nowrap">{all.slice(-words).join(' ')}</span>
    </>
  );
}

/**
 * A code word in a sentence (a URL, a header name, a command): mono and never broken inside, so
 * "https://<your-gateway>" or "X-TNE-Series" never splits at a hyphen (docs/DESIGN.md §6.5, §6.7).
 */
export function CodeWord({ children }: { readonly children: string }) {
  return <span className="whitespace-nowrap font-mono">{children}</span>;
}

/** Split `text` around each code word it contains, the code words set as CodeWord. */
export function withCodeWords(text: string, words: readonly string[]): ReactNode {
  const found = words.filter((w) => text.includes(w));
  if (found.length === 0) return text;
  const pattern = new RegExp(`(${found.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`);
  return text.split(pattern).map((piece, i) => (found.includes(piece) ? <CodeWord key={i}>{piece}</CodeWord> : piece));
}

/**
 * The note beside code samples that use the placeholder address (lib/use.ts placeholderNote), as it reads
 * on the page: the placeholder and the command set as code words, so "https://<your-gateway>" never splits
 * at its hyphen (docs/DESIGN.md §6.5, §6.7).
 */
export function PlaceholderNote({ snapshot }: { readonly snapshot: boolean }) {
  return <>{withCodeWords(placeholderNote(snapshot), [GATEWAY_PLACEHOLDER, 'pnpm dev'])}</>;
}

/** The separator between the parts of a caption, by default. */
const SEP = ' · ';
/** Parts at most this long never break inside ("6 Dec 2026 13:56 UTC", "n = 27 of 60 series held"). */
const WHOLE = 40;
/** A last part at most this long, and of one word, travels with the part before it ("· D0–D3"). */
const SHORT_LAST = 12;

/**
 * A caption of parts joined by " · " (a provenance line: "chain 31337 · block 1,119 · 6 Dec 2026 13:56 UTC
 * · n = 4 asks") that breaks only between its parts (docs/DESIGN.md §6.5): each part of up to 40
 * characters stays whole, each dot is glued to the part before it by a no-break space, and a short last
 * part of one word travels with the part before it, so no line starts with a dot or holds a word alone.
 * The words are those of `text`; only the space before each dot becomes a no-break space.
 */
export function CaptionLine({ text, sep = SEP }: { readonly text: string; readonly sep?: string }) {
  const parts = text.split(sep).filter((p) => p !== '');
  const mark = sep.trim();
  return (
    <>
      {parts.map((part, i) => {
        const next = parts[i + 1];
        const gluedNext = i === parts.length - 2 && next !== undefined && next.length <= SHORT_LAST && !/\s/.test(next);
        return (
          <Fragment key={i}>
            {part.length <= WHOLE ? <span className="whitespace-nowrap">{part}</span> : glueLast(part)}
            {next === undefined ? null : `${NBSP}${mark}${gluedNext ? NBSP : ' '}`}
          </Fragment>
        );
      })}
    </>
  );
}

/** How far ahead of the page's clock a gateway's chain time may be and still move it (one day). */
export const GATEWAY_MAX_LEAD = 86_400n;

/**
 * Whether the page's chain clock follows a chain time the metering gateway reports: on a running stack,
 * when it is ahead of the page's "now" by at most GATEWAY_MAX_LEAD (further ahead, the gateway is not
 * following the chain this page reads, and its estimate is left out). Never on the Demo snapshot, whose
 * clock stands still at the recording.
 */
export function followsGateway(now: bigint, gatewayChainTime: bigint | undefined, recorded: boolean): boolean {
  return !recorded && gatewayChainTime !== undefined && gatewayChainTime > now && gatewayChainTime - now <= GATEWAY_MAX_LEAD;
}

/**
 * The page's chain time beside what the metering gateway reports (docs/DESIGN.md §6.2): the gateway's
 * chain-time estimate feeds the app's chain clock, so on an idle local devnet (where the clock otherwise
 * dates the head block from when the page first saw it) a probe or a receipt is never later than the
 * captions' "now", and every caption on the page catches up with it.
 */
export function useGatewayNow(chainId: number, gatewayChainTime: bigint | undefined): bigint {
  const now = useChainNow(chainId);
  const follow = followsGateway(now, gatewayChainTime, isSnapshotChain(chainId));
  useEffect(() => {
    if (follow && gatewayChainTime !== undefined) chainClock(chainId).observe(gatewayChainTime);
  }, [chainId, follow, gatewayChainTime]);
  return follow && gatewayChainTime !== undefined ? gatewayChainTime : now;
}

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
 * its 16-character key part (144 px holds "DGT.G3.EUW.D1.H." at 14 px, so it takes two lines at most,
 * docs/DESIGN.md §6.5); in the stacked phone rows a 44 px tap target (§6.9). `id` lets a row's button name
 * its object (aria-describedby).
 */
export function TickerLink({ seriesId, ticker, id }: { readonly seriesId: bigint; readonly ticker: string; readonly id?: string | undefined }) {
  return (
    <span className="type-key inline-block min-w-36 max-w-full">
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
      <span className="block">{`${source}${NBSP}· chain${NBSP}${chainId}`}</span>
      <span className="block">{`block${NBSP}${countText(block)}${NBSP}· ${glueTime(timeText(at))}`}</span>
    </span>
  );
}

/**
 * Where a sheet's gateway figures come from, as a sheet aside: the metering gateway and the address
 * people can call, or the recorded gateway on the Demo snapshot. The address never breaks inside.
 */
export function GatewaySourceLine({ address }: { readonly address: string | null }) {
  return (
    <span className="block">
      <span className="block">Metering gateway</span>
      <span className="block">{address === null ? 'recorded on the Demo snapshot' : <CodeWord>{address}</CodeWord>}</span>
    </span>
  );
}
