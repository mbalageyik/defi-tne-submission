/**
 * Status as a dot and a word (docs/DESIGN.md §3.2, §2.2): the chips of lib/chips.ts drawn as StatusDots.
 * Tone: accent and ok are an ink dot, critical the down dot (failure: the word in the down colour),
 * neutral and ghost a muted dot; the shortfall-type index flags (Low n, Few pairs, the concentrations,
 * Outlier and Drift hold) are caution, drawn as the diamond. Dashed (provisional, waiting) and ghost
 * draw the dot hollow. The label stays in sentence case; the description is the title.
 */
import { INDEX_FLAG_INFO, type IndexFlagName } from '@tne/sdk';
import { DRIFT_HOLD_CHIP, type Chip, type ChipTone, type ChipVariant } from '../lib/chips.js';
import { cx } from './atlas/classes.js';
import { StatusDot, type StatusTone } from './atlas/StatusDot.js';

export interface StatusChipProps {
  readonly chip?: Chip;
  readonly tone?: ChipTone;
  readonly variant?: ChipVariant;
  readonly label?: string;
  readonly title?: string | undefined;
  readonly className?: string | undefined;
}

const SHORTFALL_FLAGS: ReadonlySet<IndexFlagName> = new Set<IndexFlagName>(['LOW_N', 'LOW_PAIRS', 'PAIR_CONCENTRATION', 'CONTRIBUTOR_CONCENTRATION', 'BUYER_CONCENTRATION', 'OUTLIER_HOLD']);

/** Labels of the index flags that say a period fell short (caution), and the drift hold. */
export const CAUTION_LABELS: ReadonlySet<string> = new Set([...INDEX_FLAG_INFO.filter((f) => SHORTFALL_FLAGS.has(f.name)).map((f) => f.label), DRIFT_HOLD_CHIP.label]);

const TONE: Readonly<Record<ChipTone, StatusTone>> = { accent: 'ink', ok: 'ink', critical: 'down', neutral: 'muted', ghost: 'muted' };

/** The StatusDot a chip is drawn as (exported for tests). */
export function chipDot(tone: ChipTone, variant: ChipVariant, label: string): { readonly tone: StatusTone; readonly hollow: boolean } {
  if (CAUTION_LABELS.has(label)) return { tone: 'caution', hollow: false };
  return { tone: TONE[tone], hollow: variant === 'dashed' || tone === 'ghost' };
}

export function StatusChip(props: StatusChipProps) {
  const tone = props.chip?.tone ?? props.tone ?? 'neutral';
  const variant = props.chip?.variant ?? props.variant ?? 'outline';
  const label = props.chip?.label ?? props.label ?? '';
  const title = props.title ?? props.chip?.title;
  const dot = chipDot(tone, variant, label);
  return <StatusDot tone={dot.tone} hollow={dot.hollow} label={label} title={title} className={cx('text-ui', props.className)} />;
}

export function ChipList({ chips }: { readonly chips: readonly Chip[] }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
      {chips.map((c) => (
        <StatusChip key={c.label} chip={c} />
      ))}
    </span>
  );
}
