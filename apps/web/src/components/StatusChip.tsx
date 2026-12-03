/** Status chip (docs/DESIGN.md §6): tone × variant, uppercase mono label, the description as its title. */
import type { Chip, ChipTone, ChipVariant } from '../lib/chips.js';

export interface StatusChipProps {
  readonly chip?: Chip;
  readonly tone?: ChipTone;
  readonly variant?: ChipVariant;
  readonly label?: string;
  readonly title?: string | undefined;
}

export function StatusChip(props: StatusChipProps) {
  const tone = props.chip?.tone ?? props.tone ?? 'neutral';
  const variant = props.chip?.variant ?? props.variant ?? 'outline';
  const label = props.chip?.label ?? props.label ?? '';
  const title = props.title ?? props.chip?.title;
  const cls = ['chip', tone === 'neutral' ? '' : `chip--${tone}`, variant === 'outline' ? '' : `chip--${variant}`].filter(Boolean).join(' ');
  return (
    <span className={cls} title={title}>
      {label}
    </span>
  );
}

export function ChipList({ chips }: { readonly chips: readonly Chip[] }) {
  return (
    <span className="chips">
      {chips.map((c) => (
        <StatusChip key={c.label} chip={c} />
      ))}
    </span>
  );
}
