/**
 * Atlas tokens for code (docs/DESIGN.md §2): the palette and the ground-aware roles as hex values, for
 * SVG and canvas charts, tests and anything that computes with colour; CSS variable references for
 * marks that must follow the ground they sit on (day page or night panel); breakpoints; chart text
 * sizes; motion; and the colour-semantics helpers every page uses for deltas, delivery and book sides.
 *
 * src/styles/atlas.css holds the same values for CSS. test/atlasTokens.test.ts keeps the two in step
 * and checks every contrast ratio the design doc promises. Plain TypeScript: no React, no app imports,
 * so a chart module can import it without pulling anything else in.
 */

// ── Palette: fixed values ──────────────────────────────────────────────────────────────────────────

export const PALETTE = {
  white: '#ffffff',
  paper: '#f3f5f5',
  'paper-2': '#eaeeee',
  card: '#ffffff',
  ink: '#0b1519',
  'ink-2': '#3f5058',
  'ink-3': '#5a6a71',
  line: '#dde3e5',
  'line-2': '#c7d0d3',
  'line-3': '#74858c',
  night: '#0a1316',
  'night-2': '#111d21',
  'night-3': '#18262b',
  'night-line': '#213037',
  'night-line-2': '#2e4149',
  'night-line-3': '#5f737b',
  'night-ink': '#eef3f4',
  'night-ink-2': '#a7b6bb',
  'night-ink-3': '#7f9096',
  magenta: '#b3168f',
  'magenta-deep': '#9a1279',
  'magenta-bright': '#c42aa0',
  'magenta-night': '#f06ad6',
  'magenta-wash': '#f8e6f3',
  'magenta-night-wash': '#28182a',
  green: '#0b7a4b',
  'green-night': '#4cd39a',
  'green-wash': '#e3f2ea',
  'green-night-wash': '#122a24',
  red: '#c2352b',
  'red-night': '#ff7468',
  'red-wash': '#fbe9e7',
  'red-night-wash': '#3a1c1c',
  ochre: '#6b4500',
  'ochre-mark': '#b7791f',
  'ochre-night': '#f2b84b',
  'ochre-wash': '#fbf1de',
  'ochre-night-wash': '#2a2416',
  dot: '#c9d2d5',
  'dot-hub': '#93a5ab',
  'dot-halo': '#6a7f87',
} as const;

export type PaletteName = keyof typeof PALETTE;

// ── Ground-aware roles ─────────────────────────────────────────────────────────────────────────────

/** The day page, or a night instrument panel (a subtree with the `night` class). */
export type Ground = 'day' | 'night';

/** Role names, as Tailwind colours (`text-fg-3`, `bg-surface`, `stroke-live-mark`) and CSS variables (`--a-fg-3`). */
export const ROLE_NAMES = [
  'ground',
  'surface',
  'inset',
  'fg',
  'fg-2',
  'fg-3',
  'rule',
  'rule-2',
  'edge',
  'focus',
  'primary',
  'primary-hover',
  'on-primary',
  'live',
  'live-mark',
  'live-wash',
  'up',
  'up-wash',
  'down',
  'down-wash',
  'caution',
  'caution-mark',
  'caution-wash',
  'grade-1',
  'grade-2',
  'grade-3',
  'grade-4',
] as const;

export type RoleName = (typeof ROLE_NAMES)[number];
export type Roles = Readonly<Record<RoleName, string>>;

/** Role values on the day page. */
export const DAY: Roles = {
  ground: PALETTE.paper,
  surface: PALETTE.card,
  inset: PALETTE['paper-2'],
  fg: PALETTE.ink,
  'fg-2': PALETTE['ink-2'],
  'fg-3': PALETTE['ink-3'],
  rule: PALETTE.line,
  'rule-2': PALETTE['line-2'],
  edge: PALETTE['line-3'],
  focus: PALETTE.ink,
  primary: PALETTE.magenta,
  'primary-hover': PALETTE['magenta-deep'],
  'on-primary': PALETTE.white,
  live: PALETTE.magenta,
  'live-mark': PALETTE['magenta-bright'],
  'live-wash': PALETTE['magenta-wash'],
  up: PALETTE.green,
  'up-wash': PALETTE['green-wash'],
  down: PALETTE.red,
  'down-wash': PALETTE['red-wash'],
  caution: PALETTE.ochre,
  'caution-mark': PALETTE['ochre-mark'],
  'caution-wash': PALETTE['ochre-wash'],
  'grade-1': '#0b1519',
  'grade-2': '#344952',
  'grade-3': '#55707a',
  'grade-4': '#738a92',
};

/** Role values inside a night instrument panel. */
export const NIGHT: Roles = {
  ground: PALETTE.night,
  surface: PALETTE['night-2'],
  inset: PALETTE['night-3'],
  fg: PALETTE['night-ink'],
  'fg-2': PALETTE['night-ink-2'],
  'fg-3': PALETTE['night-ink-3'],
  rule: PALETTE['night-line'],
  'rule-2': PALETTE['night-line-2'],
  edge: PALETTE['night-line-3'],
  focus: PALETTE['night-ink'],
  primary: PALETTE['magenta-bright'],
  'primary-hover': PALETTE.magenta,
  'on-primary': PALETTE.white,
  live: PALETTE['magenta-night'],
  'live-mark': PALETTE['magenta-night'],
  'live-wash': PALETTE['magenta-night-wash'],
  up: PALETTE['green-night'],
  'up-wash': PALETTE['green-night-wash'],
  down: PALETTE['red-night'],
  'down-wash': PALETTE['red-night-wash'],
  caution: PALETTE['ochre-night'],
  'caution-mark': PALETTE['ochre-night'],
  'caution-wash': PALETTE['ochre-night-wash'],
  'grade-1': PALETTE['night-ink'],
  'grade-2': PALETTE['night-ink-2'],
  'grade-3': PALETTE['night-ink-3'],
  'grade-4': PALETTE['night-line-3'],
};

export const ROLES: Readonly<Record<Ground, Roles>> = { day: DAY, night: NIGHT };

/**
 * `var(--a-fg-3)`: for an SVG fill or stroke that must follow the ground it is drawn on (a chart that
 * appears on the day page and in a night panel). In JSX prefer the Tailwind classes (`fill-fg-3`).
 */
export const roleVar = (name: RoleName): string => `var(--a-${name})`;

/** The hex value of a role on a ground (canvas drawing, contrast checks, exported images). */
export const roleColor = (name: RoleName, ground: Ground = 'day'): string => ROLES[ground][name];

// ── Contrast (WCAG 2.x) ────────────────────────────────────────────────────────────────────────────

const channel = (c: number): number => {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};

/** Relative luminance of a `#rrggbb` colour. */
export function relativeLuminance(hex: string): number {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) throw new TypeError(`not a #rrggbb colour: ${hex}`);
  const [r, g, b] = [m[1]!, m[2]!, m[3]!].map((h) => channel(parseInt(h, 16)));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** Contrast ratio of two `#rrggbb` colours (1 to 21). Text needs 4.5 (AA), marks and control edges 3. */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** The minimum ratios of docs/DESIGN.md §7. */
export const MIN_CONTRAST = { text: 4.5, large: 3, mark: 3 } as const;

// ── Faces, chart text, layout, motion ─────────────────────────────────────────────────────────────

export const FONT = {
  sans: "'Funnel Sans Variable', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif",
  display: "'Funnel Display Variable', 'Funnel Sans Variable', ui-sans-serif, system-ui, sans-serif",
  mono: "'Spline Sans Mono Variable', ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace",
} as const;

/**
 * Text inside SVG charts and maps, in px (SVG user units at 1:1). Nothing smaller than 11. Line boxes:
 * Funnel's glyphs reach 0.21em below the baseline and 0.94em above it; Spline Sans Mono's 0.23em and
 * 0.96em, so a label plate is the font size × 1.25 tall plus its padding.
 */
export const CHART_TEXT = {
  tick: 11,
  label: 11,
  value: 12,
  name: 13,
  figure: 24,
  descent: 0.23,
  ascent: 0.96,
} as const;

/** Tailwind's breakpoints (min-width, px) as atlas.css sets them. */
export const BREAKPOINTS = { sm: 640, md: 768, lg: 1024, xl: 1280, '2xl': 1440 } as const;
export type Breakpoint = keyof typeof BREAKPOINTS;

/** The widths every page is designed and checked at (docs/DESIGN.md §2.4). */
export const REFERENCE_WIDTHS = { phone: 390, tablet: 768, laptop: 1024, desktop: 1440 } as const;

/** `(min-width: 1024px)` for matchMedia. */
export const minWidth = (bp: Breakpoint): string => `(min-width: ${BREAKPOINTS[bp]}px)`;

/** Page column: max content width, the side gutter at each width and the sticky header's height (px). */
export const LAYOUT = {
  content: 1312,
  gutter: { phone: 20, tablet: 32, laptop: 40, desktop: 64 },
  header: 64,
  /** The header below 768 px. CSS reads both from `--a-header`. */
  headerPhone: 56,
  minTap: 44,
} as const;

/** Durations (ms) and easings (docs/DESIGN.md §2.8). */
export const MOTION = {
  micro: 120,
  ui: 200,
  panel: 320,
  reveal: 600,
  flow: 1500,
  ping: 2400,
} as const;

export const EASE = {
  atlas: 'cubic-bezier(0.22, 1, 0.36, 1)',
  move: 'cubic-bezier(0.65, 0, 0.35, 1)',
} as const;

/** True when the reader asked for reduced motion (false outside a browser). SMIL and JS motion must check it. */
export function prefersReducedMotion(): boolean {
  return typeof globalThis.matchMedia === 'function' && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// ── Colour semantics (docs/DESIGN.md §2.2) ─────────────────────────────────────────────────────────

/**
 * U+2212 MINUS SIGN, for negative figures (the hyphen is shorter and reads as a dash). Source files
 * write it as `MINUS` or the escape, never pasted (docs/DESIGN.md §2.3; test/copy.test.ts).
 */
export const MINUS = '\u2212';

/**
 * U+00A0 NO-BREAK SPACE: glues a separator or a unit to the word before it ("Sheet 2{NBSP}· Market").
 * Invisible in source, so always written as `NBSP` or the escape, never pasted.
 */
export const NBSP = '\u00a0';

export type DeltaTone = 'up' | 'down' | 'flat';

export interface DeltaParts {
  readonly tone: DeltaTone;
  /** '+', MINUS or '' (flat). */
  readonly sign: string;
  /** The magnitude as shown: '0.31'. */
  readonly magnitude: string;
  /** What is printed next to the triangle: '+0.31%'. */
  readonly text: string;
  /** What a screen reader hears instead of the triangle: 'up 0.31%'. */
  readonly words: string;
}

/**
 * A change in percent, ready to print with its triangle: the tone follows the value as shown, so a
 * change that rounds to zero is flat ('0.00%', 'unchanged'), never a green triangle over zero.
 */
export function deltaParts(percent: number, digits = 2): DeltaParts {
  if (!Number.isFinite(percent)) throw new RangeError(`not a finite change: ${percent}`);
  const magnitude = Math.abs(percent).toFixed(digits);
  const shown = Number(magnitude);
  const unit = '%';
  if (shown === 0) return { tone: 'flat', sign: '', magnitude, text: `${magnitude}${unit}`, words: 'unchanged' };
  const up = percent > 0;
  return {
    tone: up ? 'up' : 'down',
    sign: up ? '+' : MINUS,
    magnitude,
    text: `${up ? '+' : MINUS}${magnitude}${unit}`,
    words: `${up ? 'up' : 'down'} ${magnitude}${unit}`,
  };
}

/** Percent change from `from` to `to` (null when `from` is zero or either is missing). */
export function percentChange(from: number | null | undefined, to: number | null | undefined): number | null {
  if (from === null || from === undefined || to === null || to === undefined || from === 0) return null;
  return ((to - from) / from) * 100;
}

/** Delivery against what was sold, in basis points: in full reads in ink, anything short in caution. */
export type DeliveryTone = 'full' | 'short';

export const deliveryTone = (deliveredBps: number): DeliveryTone => (deliveredBps >= 10_000 ? 'full' : 'short');

/** Order book sides: bids in the up colour, asks in the down colour, always with the words Bid and Ask. */
export type BookSide = 'bid' | 'ask';

export const sideTone = (side: BookSide): 'up' | 'down' => (side === 'bid' ? 'up' : 'down');

/** What a trade action looks like: Buy is the primary (magenta) action, Sell is ink. */
export type TradeAction = 'buy' | 'sell';

export const actionStyle = (action: TradeAction): 'primary' | 'ink' => (action === 'buy' ? 'primary' : 'ink');

/** The role colour of a tone (for marks drawn in code). */
export function toneColor(tone: DeltaTone | DeliveryTone | 'live' | 'caution', ground: Ground = 'day'): string {
  const r = ROLES[ground];
  switch (tone) {
    case 'up':
      return r.up;
    case 'down':
      return r.down;
    case 'flat':
    case 'full':
      return r['fg-2'];
    case 'short':
    case 'caution':
      return r.caution;
    case 'live':
      return r.live;
  }
}

/** A grade's colour in charts that split by grade (G1 darkest on day, lightest on night). */
export const gradeVar = (grade: number): string => roleVar(`grade-${Math.min(4, Math.max(1, Math.trunc(grade)))}` as RoleName);
