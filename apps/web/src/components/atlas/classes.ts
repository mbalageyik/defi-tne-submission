/**
 * Class-name helpers for Atlas JSX (docs/DESIGN.md §3.1 and §10.2): `cx` joins class names, and the
 * recipes below are the few controls every team draws (buttons, fields, panels, labels), so a Buy
 * button or an input looks the same on every page. Plain strings of Tailwind classes, no React.
 */

export type ClassValue = string | false | null | undefined | 0;

/**
 * `cx('px-4', active && 'text-fg', size === 'sm' ? 'h-9' : 'h-11')`: skips false, null, undefined, 0
 * and empty strings. It does not merge conflicting utilities: a component that takes a `className`
 * prop puts it last and keeps its own classes free of conflicts with it.
 */
export function cx(...parts: readonly ClassValue[]): string {
  let out = '';
  for (const part of parts) {
    if (!part) continue;
    out = out === '' ? part : `${out} ${part}`;
  }
  return out;
}

/**
 * primary: the one main action of a view, in the signal colour (Buy, Buy compute, Register).
 * ink: a strong action that is not the main one (Sell, Connect wallet).
 * secondary: everything else (Place ask, Copy, Retry, take buttons in the order book).
 * ghost: quiet actions inside dense rows and menus. danger: cancel or revoke.
 */
export type ButtonVariant = 'primary' | 'ink' | 'secondary' | 'ghost' | 'danger';

/** sm 32 px, md 40 px, lg 52 px tall; every size is 44 px on touch screens and below 768 px. */
export type ButtonSize = 'sm' | 'md' | 'lg';

const BUTTON_BASE =
  'inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-md font-sans font-semibold leading-none select-none transition-colors duration-150 ease-atlas disabled:cursor-not-allowed';

const BUTTON_SIZE: Readonly<Record<ButtonSize, string>> = {
  sm: 'h-8 px-3 text-caption max-md:h-11 max-md:px-4 pointer-coarse:h-11',
  md: 'h-10 px-4 text-ui max-md:h-11 pointer-coarse:h-11',
  lg: 'h-13 px-6 text-body',
};

const BUTTON_VARIANT: Readonly<Record<ButtonVariant, string>> = {
  primary: 'bg-primary text-on-primary hover:bg-primary-hover disabled:bg-inset disabled:text-fg-3',
  ink: 'bg-fg text-ground hover:bg-fg-2 disabled:bg-inset disabled:text-fg-3',
  secondary: 'border border-edge bg-surface text-fg hover:border-fg disabled:border-rule disabled:text-fg-3',
  ghost: 'text-fg hover:bg-inset disabled:text-fg-3',
  danger: 'border border-edge bg-surface text-down hover:border-down disabled:border-rule disabled:text-fg-3',
};

/** The classes of a button (or a link styled as one). */
export function buttonClass(variant: ButtonVariant = 'secondary', size: ButtonSize = 'md', block = false): string {
  return cx(BUTTON_BASE, BUTTON_SIZE[size], BUTTON_VARIANT[variant], block && 'w-full');
}

/**
 * A text input or select: 40 px (44 px on phones and touch screens), the control edge at 3:1, red edge
 * when aria-invalid. Radius 6 px like every control.
 */
export const FIELD =
  'h-10 w-full min-w-0 rounded-md border border-edge bg-surface px-3 text-ui text-fg placeholder:text-fg-3 disabled:bg-inset disabled:text-fg-3 aria-invalid:border-down max-md:h-11 pointer-coarse:h-11';

/** A numeric input: the field, right-aligned with tabular figures. */
export const FIELD_NUMBER = `${FIELD} text-right tabular-nums`;

/**
 * The label of a form field: sentence case, Funnel Sans 500 at 14 px in the secondary text colour. The
 * DOM text is the label as the e2e journeys select it ("Lots", "Price", "Ask").
 */
export const FIELD_LABEL = 'mb-1.5 block text-ui font-medium text-fg-2';

/**
 * The label above a figure, a column or a sheet (not a form field): mono caps, 11 px. Uppercase comes
 * from CSS; the DOM text stays in sentence case.
 */
export const LABEL = 'type-label text-fg-3';

/**
 * A segmented control (Window, Which series, Key lifetime, Backend, Which slices, chart ranges, the
 * ticket's tabs): an inset well of items. 36 px tall; on phones and touch screens each item is a 44 px
 * tap target (docs/DESIGN.md §6.9), so the well is 48 px.
 */
export const SEGMENT = 'inline-flex max-w-full items-stretch gap-0.5 rounded-md bg-inset p-0.5';

/**
 * One item of a SEGMENT. The selected look follows the ARIA state, so it cannot drift from what
 * assistive technology hears: `aria-pressed` in a toggle group, `aria-selected` on a `role="tab"`,
 * `aria-checked` on a `role="radio"`, or a checked native radio inside a label. Selected: the surface
 * fill with a 1 px control edge (3.28:1 on the inset by day, 3.13 at night) and weight 600 in fg;
 * others fg-2. The focus ring sits inside the item.
 */
export const SEGMENT_ITEM =
  'inline-flex h-8 min-w-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-sm border border-transparent px-3 text-ui text-fg-2 transition-colors duration-150 ease-atlas hover:text-fg focus-visible:outline-offset-[-2px] disabled:cursor-not-allowed disabled:text-fg-3 max-md:h-11 pointer-coarse:h-11 aria-pressed:border-edge aria-pressed:bg-surface aria-pressed:font-semibold aria-pressed:text-fg aria-selected:border-edge aria-selected:bg-surface aria-selected:font-semibold aria-selected:text-fg aria-checked:border-edge aria-checked:bg-surface aria-checked:font-semibold aria-checked:text-fg has-checked:border-edge has-checked:bg-surface has-checked:font-semibold has-checked:text-fg';

/** A row of underlined tabs (role="tablist"), for tabs that switch a whole panel (Quickstart's Language). */
export const TAB_LIST = 'flex min-w-0 items-end gap-5 border-b border-rule';

/**
 * One underlined tab (role="tab"): the selected tab has a 2 px fg underline and weight 600; never magenta.
 * 40 px tall, 44 px on phones and touch screens.
 */
export const TAB_ITEM =
  '-mb-px inline-flex h-10 cursor-pointer items-center whitespace-nowrap border-b-2 border-transparent px-0.5 text-ui text-fg-2 transition-colors duration-150 ease-atlas hover:text-fg focus-visible:outline-offset-[-2px] max-md:h-11 pointer-coarse:h-11 aria-selected:border-fg aria-selected:font-semibold aria-selected:text-fg';

/** A day panel: white card with a hairline, 4 px corners (one per sheet row at most; never a grid of equal cards). */
export const PANEL = 'rounded-sm border border-rule bg-surface';

/** A night instrument panel: its subtree reads the night values of every role. */
export const NIGHT_PANEL = 'night rounded-sm border border-night-line bg-night-2 text-fg';

/** An inset well on either ground (code, quiet notes, empty states). */
export const INSET = 'rounded-sm bg-inset';
