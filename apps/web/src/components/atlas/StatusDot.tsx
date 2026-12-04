/**
 * Status as a dot and a word (docs/DESIGN.md §3.3), never a pill and never a dot alone. The dot carries
 * the tone (caution also its own shape); the word says the status, so colour is never the only carrier. Works on the day page and in
 * night panels through the ground-aware roles.
 */
import type { ReactNode } from 'react';
import { cx } from './classes.js';

export type StatusTone = 'live' | 'ink' | 'muted' | 'up' | 'down' | 'caution';

export interface StatusDotProps {
  readonly tone: StatusTone;
  /** The word (or short phrase) that says the status. Required: a status is never a dot alone. */
  readonly label: ReactNode;
  /** An outlined dot: provisional, carried, approximate, idle. */
  readonly hollow?: boolean | undefined;
  /** A slow ring around the dot (live only: fresh chain data, delivering now). Still under reduced motion. */
  readonly pulse?: boolean | undefined;
  /** The dot itself fades in and out (`animate-live`: the network status while blocks arrive). Still under reduced motion. */
  readonly blink?: boolean | undefined;
  /** A longer description, shown as the tooltip. */
  readonly title?: string | undefined;
  /** sm: a 6 px dot (default); md: 8 px. */
  readonly size?: 'sm' | 'md' | undefined;
  readonly className?: string | undefined;
}

/** The fill (or outline) of the dot for each tone: marks at 3:1 or more on every ground. */
const DOT: Readonly<Record<StatusTone, { fill: string; ring: string }>> = {
  live: { fill: 'bg-live-mark', ring: 'border-live-mark' },
  ink: { fill: 'bg-fg', ring: 'border-fg' },
  muted: { fill: 'bg-fg-3', ring: 'border-fg-3' },
  up: { fill: 'bg-up', ring: 'border-up' },
  down: { fill: 'bg-down', ring: 'border-down' },
  caution: { fill: 'bg-caution-mark', ring: 'border-caution-mark' },
};

/**
 * Caution is the one tone drawn as a small diamond (a warning sign's shape), so a shortfall is told apart
 * from a failure (down) without telling ochre from red.
 */
const SHAPE = (tone: StatusTone): string => (tone === 'caution' ? 'rotate-45 scale-85 rounded-[1px]' : 'rounded-full');

/** Words in the tones that warn (failure, shortfall) take the tone's text colour; the others inherit. */
const WORD: Readonly<Partial<Record<StatusTone, string>>> = {
  down: 'text-down',
  caution: 'text-caution',
};

export function StatusDot({ tone, label, hollow = false, pulse = false, blink = false, title, size = 'sm', className }: StatusDotProps) {
  const dot = DOT[tone];
  const box = size === 'md' ? 'size-2' : 'size-1.5';
  return (
    // The word gives the line its baseline (items-baseline), so in running text it sits on its neighbours'
    // baseline; the dot is centred on the word (self-center). With items-center the dot's bottom edge
    // would be the baseline and the word would sit 2 px low.
    <span className={cx('inline-flex items-baseline gap-1.5 whitespace-nowrap', WORD[tone], className)} title={title}>
      <span aria-hidden="true" className={cx('relative inline-flex shrink-0 self-center', box)}>
        {pulse ? <span className={cx('absolute inset-0 rounded-full motion-safe:animate-ping', dot.fill)} /> : null}
        <span className={cx('relative inline-block', SHAPE(tone), box, hollow ? cx('border bg-transparent', dot.ring) : dot.fill, blink && 'motion-safe:animate-live')} />
      </span>
      <span>{label}</span>
    </span>
  );
}
