/**
 * Status chip mappings (docs/DESIGN.md §6): every on-chain enum the app shows maps to one tone ×
 * variant and a label. Dashed = provisional or waiting on someone; solid = a settled or blocking state.
 */
import {
  decodeIndexFlags,
  INDEX_FLAG_INFO,
  PROVIDER_STATUS_LABELS,
  SLICE_STATE_LABELS,
  SOURCE_LABELS,
  type IndexFlagName,
} from '@tne/sdk';

export type ChipTone = 'accent' | 'ok' | 'critical' | 'neutral' | 'ghost';
export type ChipVariant = 'outline' | 'solid' | 'dashed';

export interface ChipSpec {
  readonly tone: ChipTone;
  readonly variant: ChipVariant;
}

export interface Chip extends ChipSpec {
  readonly label: string;
  /** Longer explanation (the chip's title). */
  readonly title?: string;
}

const PROVIDER_STATUS_CHIPS: Readonly<Record<number, ChipSpec>> = {
  0: { tone: 'ghost', variant: 'outline' },
  1: { tone: 'neutral', variant: 'dashed' },
  2: { tone: 'ok', variant: 'outline' },
  3: { tone: 'critical', variant: 'outline' },
  4: { tone: 'critical', variant: 'solid' },
};

/** IProviderRegistry ProviderStatus → chip. */
export function providerStatusChip(status: number): Chip {
  const spec = PROVIDER_STATUS_CHIPS[status] ?? { tone: 'ghost', variant: 'outline' };
  const label = PROVIDER_STATUS_LABELS[status as keyof typeof PROVIDER_STATUS_LABELS] ?? `Status ${status}`;
  return { ...spec, label };
}

const SLICE_CHIPS: Readonly<Record<number, ChipSpec>> = {
  1: { tone: 'neutral', variant: 'outline' },
  2: { tone: 'neutral', variant: 'outline' },
  3: { tone: 'neutral', variant: 'outline' },
  4: { tone: 'neutral', variant: 'outline' },
  5: { tone: 'accent', variant: 'outline' },
  6: { tone: 'accent', variant: 'dashed' },
  7: { tone: 'accent', variant: 'dashed' },
  8: { tone: 'accent', variant: 'dashed' },
  9: { tone: 'accent', variant: 'dashed' },
  10: { tone: 'ok', variant: 'outline' },
  11: { tone: 'ok', variant: 'solid' },
  12: { tone: 'critical', variant: 'outline' },
  13: { tone: 'ghost', variant: 'outline' },
  14: { tone: 'ghost', variant: 'outline' },
  15: { tone: 'critical', variant: 'outline' },
  16: { tone: 'critical', variant: 'outline' },
  17: { tone: 'neutral', variant: 'solid' },
};

/** ICommitmentDesk SliceState → chip. */
export function sliceStateChip(state: number): Chip {
  const spec = SLICE_CHIPS[state] ?? { tone: 'ghost', variant: 'outline' };
  const label = SLICE_STATE_LABELS[state as keyof typeof SLICE_STATE_LABELS] ?? `State ${state}`;
  return { ...spec, label };
}

const FLAG_CHIPS: Readonly<Record<IndexFlagName, ChipSpec>> = {
  SUFFICIENT: { tone: 'ok', variant: 'outline' },
  LOW_N: { tone: 'neutral', variant: 'dashed' },
  LOW_PAIRS: { tone: 'neutral', variant: 'dashed' },
  PAIR_CONCENTRATION: { tone: 'neutral', variant: 'dashed' },
  CONTRIBUTOR_CONCENTRATION: { tone: 'neutral', variant: 'dashed' },
  BUYER_CONCENTRATION: { tone: 'neutral', variant: 'dashed' },
  OUTLIER_HOLD: { tone: 'critical', variant: 'outline' },
  CARRIED: { tone: 'neutral', variant: 'outline' },
  NO_TRADES: { tone: 'ghost', variant: 'outline' },
  RELEASED: { tone: 'accent', variant: 'outline' },
};

/** IndexFlags bitmask → chips, in bit order; the description is each chip's title. */
export function indexFlagChips(flags: number): readonly Chip[] {
  return decodeIndexFlags(flags).map((f) => ({ ...FLAG_CHIPS[f.name], label: f.label, title: f.description }));
}

/** Every flag chip (methodology legends). */
export const ALL_INDEX_FLAG_CHIPS: readonly Chip[] = INDEX_FLAG_INFO.map((f) => ({
  ...FLAG_CHIPS[f.name],
  label: f.label,
  title: f.description,
}));

export type TxChipState = 'pending' | 'confirmed' | 'failed';

export function txChip(state: TxChipState): Chip {
  switch (state) {
    case 'pending':
      return { tone: 'accent', variant: 'dashed', label: 'Pending' };
    case 'confirmed':
      return { tone: 'ok', variant: 'outline', label: 'Confirmed' };
    case 'failed':
      return { tone: 'critical', variant: 'outline', label: 'Failed' };
  }
}

/** Order source (Primary / Resale) → neutral outline chip. */
export function sourceChip(source: number): Chip {
  return { tone: 'neutral', variant: 'outline', label: SOURCE_LABELS[source as keyof typeof SOURCE_LABELS] ?? `Source ${source}` };
}

/** Marks the connected account's own orders. */
export const YOURS_CHIP: Chip = { tone: 'accent', variant: 'outline', label: 'Yours' };
