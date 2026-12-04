/**
 * The flags of an index point as StatusDots (docs/DESIGN.md §2.2, §4.4): a dot and the word, the flag's
 * description as the tooltip. Sufficient and Released are ink; Carried is a hollow ink dot (a value carried
 * forward, provisional in look); No trades is a hollow muted dot; every shortfall of the sufficiency tests
 * (Low n, Few pairs, the concentrations) and every hold (Outlier hold, Drift hold) is caution, drawn as a
 * diamond, so a thin period reads as a warning and never as a failure. Where a row has one line for them
 * (the index board), `FlagSummary` folds the failed sufficiency tests into one caution line.
 */
import { decodeIndexFlags, type IndexFlagName } from '@tne/sdk';
import { indexFlagChips } from '../../lib/chips.js';
import { cx } from '../atlas/classes.js';
import { StatusDot, type StatusTone } from '../atlas/StatusDot.js';

/** How each flag is drawn. */
export const FLAG_LOOK: Readonly<Record<IndexFlagName, { readonly tone: StatusTone; readonly hollow: boolean }>> = {
  SUFFICIENT: { tone: 'ink', hollow: false },
  LOW_N: { tone: 'caution', hollow: false },
  LOW_PAIRS: { tone: 'caution', hollow: false },
  PAIR_CONCENTRATION: { tone: 'caution', hollow: false },
  CONTRIBUTOR_CONCENTRATION: { tone: 'caution', hollow: false },
  BUYER_CONCENTRATION: { tone: 'caution', hollow: false },
  OUTLIER_HOLD: { tone: 'caution', hollow: false },
  CARRIED: { tone: 'ink', hollow: true },
  NO_TRADES: { tone: 'muted', hollow: true },
  RELEASED: { tone: 'ink', hollow: false },
};

/** The flags a failed sufficiency test sets (the methodology's Sufficiency rule: "each failed test sets its flag"). */
export const SUFFICIENCY_TESTS: ReadonlySet<IndexFlagName> = new Set<IndexFlagName>(['LOW_N', 'LOW_PAIRS', 'PAIR_CONCENTRATION', 'CONTRIBUTOR_CONCENTRATION', 'BUYER_CONCENTRATION']);

export interface FlagDot {
  /** The flag (a drift hold is the OUTLIER_HOLD flag with the drift test's words). */
  readonly name: IndexFlagName;
  readonly label: string;
  /** The flag's description (typographic apostrophes made plain). */
  readonly title: string | undefined;
  readonly tone: StatusTone;
  readonly hollow: boolean;
}

/** Typographic apostrophes in SDK prose become plain ones. */
export const plainText = (s: string | undefined): string | undefined => s?.replace(/\u2019/g, "'");

/**
 * The dots of a flags bitmask, in bit order. With the point's value and VWAP, a hold the drift test raised
 * reads Drift hold (lib/chips.ts tells the two holds apart).
 */
export function flagDots(flags: number, point?: { readonly value: bigint; readonly vwap: bigint }, outlierBandBps?: number): FlagDot[] {
  const names = decodeIndexFlags(flags).map((f) => f.name);
  return indexFlagChips(flags, point, outlierBandBps).map((chip, i) => {
    const name = names[i] ?? 'NO_TRADES';
    const look = FLAG_LOOK[name];
    return { name, label: chip.label, title: plainText(chip.title), tone: look.tone, hollow: look.hollow };
  });
}

/** One summary dot standing for several failed sufficiency tests. */
export interface FlagFold {
  readonly kind: 'tests';
  /** "5 tests failed". */
  readonly label: string;
  /** The failed tests by name, for screen readers ("Low n, Few pairs, …"). */
  readonly names: string;
  /** Each failed test with its description, for the tooltip. */
  readonly title: string;
}

/**
 * The dots of a flags bitmask for a single line: two or more failed sufficiency tests fold into one caution
 * dot ("5 tests failed"), named in full for screen readers and in the tooltip; the other flags (Carried, No
 * trades, a hold, Sufficient, Released) stay as they are, in bit order after the fold.
 */
export function flagSummary(flags: number, point?: { readonly value: bigint; readonly vwap: bigint }, outlierBandBps?: number): (FlagDot | FlagFold)[] {
  const dots = flagDots(flags, point, outlierBandBps);
  const tests = dots.filter((d) => SUFFICIENCY_TESTS.has(d.name));
  if (tests.length < 2) return dots;
  const fold: FlagFold = {
    kind: 'tests',
    label: `${tests.length} tests failed`,
    names: tests.map((d) => d.label).join(', '),
    title: `Sufficiency tests failed: ${tests.map((d) => (d.title ? `${d.label} (${d.title.charAt(0).toLowerCase()}${d.title.slice(1)})` : d.label)).join('; ')}`,
  };
  return [fold, ...dots.filter((d) => !SUFFICIENCY_TESTS.has(d.name))];
}

/** Words in the tones that warn take the tone's colour (the same as StatusDot's). */
const WORD: Readonly<Partial<Record<StatusTone, string>>> = { down: 'text-down', caution: 'text-caution' };

/**
 * A flag whose words may wrap in a narrow cell: the dot stays with the first word (one StatusDot), the
 * rest follows as text in the same colour, so "Contributor concentration" breaks between its words and
 * never runs out of its cell.
 */
function WrappingDot({ dot }: { readonly dot: FlagDot }) {
  const [first = '', ...rest] = dot.label.split(' ');
  return (
    // a hanging indent: the words of a second line start under the first word, not under the dot
    <span className={cx('min-w-0 pl-3 -indent-3', WORD[dot.tone])} title={dot.title}>
      {/* indent-0: the dot and its word are not shifted by the hanging indent they sit in */}
      <StatusDot tone={dot.tone} hollow={dot.hollow} label={first} className="indent-0" />
      {rest.length > 0 ? ` ${rest.join(' ')}` : null}
    </span>
  );
}

export function FlagDots({
  flags,
  point,
  outlierBandBps,
  wrap = false,
  className,
}: {
  readonly flags: number;
  readonly point?: { readonly value: bigint; readonly vwap: bigint } | undefined;
  readonly outlierBandBps?: number | undefined;
  /** Let a flag's words wrap (the dot kept with the first word): for cells narrower than the longest flag. */
  readonly wrap?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  const dots = flagDots(flags, point, outlierBandBps);
  if (dots.length === 0) return null;
  return (
    <span className={cx('inline-flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1', className)}>
      {dots.map((d) => (wrap ? <WrappingDot key={d.label} dot={d} /> : <StatusDot key={d.label} tone={d.tone} hollow={d.hollow} label={d.label} title={d.title} />))}
    </span>
  );
}

/**
 * The flags on one line (the index board's Latest period): the failed sufficiency tests folded into one
 * caution dot, the full list in its tooltip and, for screen readers, in its words.
 */
export function FlagSummary({
  flags,
  point,
  outlierBandBps,
  className,
}: {
  readonly flags: number;
  readonly point?: { readonly value: bigint; readonly vwap: bigint } | undefined;
  readonly outlierBandBps?: number | undefined;
  readonly className?: string | undefined;
}) {
  const items = flagSummary(flags, point, outlierBandBps);
  if (items.length === 0) return null;
  return (
    <span className={cx('inline-flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1', className)}>
      {items.map((d) =>
        'kind' in d ? (
          <StatusDot
            key="tests"
            tone="caution"
            title={d.title}
            label={
              <>
                {d.label}
                <span className="sr-only">: {d.names}</span>
              </>
            }
          />
        ) : (
          <StatusDot key={d.label} tone={d.tone} hollow={d.hollow} label={d.label} title={d.title} />
        ),
      )}
    </span>
  );
}
