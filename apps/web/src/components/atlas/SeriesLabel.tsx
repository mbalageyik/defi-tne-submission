/**
 * A series by its name (`@tne/sdk` seriesName): "Pulsar Flare · EU West" on the first line, the rulebook
 * grade, the window and the data terms under it ("G2 Workhorse · 6 Dec, 14:00–15:00 UTC · Zero retention"). The contract code
 * (`DGT.G2.EUW.D2.H.2026-12-06T14`) is one hover away, in the tooltip, and in full on the series page's
 * "Contract code" disclosure. As a link its accessible name is the full name, which carries every term
 * and so is unique per series. Text that is not a ticker falls back to the code itself.
 */
import { Link } from 'react-router-dom';
import { GRADE_PURPOSE, parseTicker, seriesNameOfTicker, type Grade, type SeriesName } from '@tne/sdk';
import { cx } from './classes.js';
import { KeyText } from './KeyDecoder.js';
import { SeriesMark } from './SeriesMark.js';

/** The plain name of a ticker, or undefined when it is not one. */
export const nameOf = (ticker: string): SeriesName | undefined => seriesNameOfTicker(ticker);

/** The full plain name of a ticker, or the ticker itself (for aria-labels and option text). */
export const fullNameOf = (ticker: string): string => nameOf(ticker)?.full ?? ticker;

/** The tooltip: the contract code and what the grade is for. */
export function codeTitle(ticker: string): string {
  try {
    const t = parseTicker(ticker);
    return `Contract code ${ticker}\n${nameOf(ticker)?.grade ?? ''}: ${GRADE_PURPOSE[t.grade as Grade]}`;
  } catch {
    return ticker;
  }
}

export interface SeriesLabelProps {
  readonly ticker: string;
  /** Link to the series page (`/series/:id`), or a plain label. */
  readonly seriesId?: bigint | undefined;
  /** The window and data terms on a second line (default), or the name alone. */
  readonly sub?: boolean;
  /** One line: "Workhorse Hour · EU West, 6 Dec, 14:00–15:00 UTC" (captions, prose). */
  readonly inline?: boolean;
  readonly id?: string | undefined;
  readonly className?: string | undefined;
  /** The series' logo (SeriesMark) before the name, as a pair's coin mark. */
  readonly mark?: boolean;
}

const LINK = 'text-fg underline decoration-rule-2 underline-offset-4 transition-colors duration-150 ease-atlas hover:decoration-fg';

export function SeriesLabel({ ticker, seriesId, sub = true, inline = false, id, className, mark = false }: SeriesLabelProps) {
  const n = nameOf(ticker);
  if (!n) {
    const code = <KeyText text={ticker} />;
    return seriesId !== undefined ? (
      <Link to={`/series/${seriesId}`} id={id} className={cx(LINK, className)}>
        {code}
      </Link>
    ) : (
      <span className={className}>{code}</span>
    );
  }
  const title = codeTitle(ticker);
  const head = (
    <>
      <span className="whitespace-nowrap font-semibold text-fg">{n.title}</span>
      <span className={cx('text-fg-2', !inline && 'whitespace-nowrap')}>{` · ${n.place}${inline ? `, ${n.when}` : ''}`}</span>
    </>
  );
  const name =
    seriesId !== undefined ? (
      <Link to={`/series/${seriesId}`} id={id} aria-label={n.full} title={title} className={cx(LINK, 'max-sm:inline-flex max-sm:min-h-11 max-sm:flex-wrap max-sm:items-center max-sm:gap-x-1')}>
        {head}
      </Link>
    ) : (
      <span id={id} title={title}>
        {head}
      </span>
    );
  const body =
    inline || !sub ? (
      <span className={cx('min-w-0', !mark && className)}>{name}</span>
    ) : (
      <span className={cx('inline-flex min-w-0 flex-col gap-0.5', !mark && className)}>
        <span className="text-ui">{name}</span>
        <span className="text-caption text-fg-3">{`${n.grade} · ${n.when} · ${n.privacy}`}</span>
      </span>
    );
  if (!mark) return body;
  const terms = parseTicker(ticker);
  return (
    <span className={cx('inline-flex min-w-0 items-center gap-3', className)}>
      <SeriesMark grade={terms.grade} window={terms.window} size={sub && !inline ? 34 : 24} />
      {body}
    </span>
  );
}
