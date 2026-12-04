/**
 * Atlas tokens (src/components/atlas/tokens.ts, src/styles/atlas.css, docs/DESIGN.md §2): the code and the
 * stylesheet carry the same values, every pairing the design doc promises meets its contrast ratio, the
 * colour-semantics helpers (deltas, delivery, book sides, trade actions) say what the doc says, the class
 * recipes draw selection and labels as the doc says, no source file uses a utility the Atlas theme does
 * not generate, and the build preloads the three faces.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import {
  actionStyle,
  BREAKPOINTS,
  contrastRatio,
  DAY,
  deliveryTone,
  deltaParts,
  gradeVar,
  MIN_CONTRAST,
  MINUS,
  NBSP,
  NIGHT,
  PALETTE,
  percentChange,
  relativeLuminance,
  ROLE_NAMES,
  roleColor,
  roleVar,
  sideTone,
  toneColor,
  type RoleName,
} from '../src/components/atlas/tokens.js';
import { buttonClass, cx, FIELD, FIELD_LABEL, FIELD_NUMBER, INSET, LABEL, NIGHT_PANEL, PANEL, SEGMENT, SEGMENT_ITEM, TAB_ITEM } from '../src/components/atlas/classes.js';
import { fontPreloadTags } from '../vite.config.js';

const CSS = readFileSync(fileURLToPath(new URL('../src/styles/atlas.css', import.meta.url)), 'utf8');

/** `--prefix-name: #hex;` declarations of a CSS block, as a map name → hex. */
function declarations(block: string, prefix: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of block.matchAll(new RegExp(`--${prefix}-([a-z0-9-]+):\\s*(#[0-9a-f]{6})\\s*;`, 'gi'))) out.set(m[1]!, m[2]!.toLowerCase());
  return out;
}

/** The body of the first `selector { ... }` block after `from` (blocks without nested braces). */
function block(selector: RegExp, from: string): string {
  const start = CSS.indexOf(from);
  assert.ok(start >= 0, `atlas.css has ${from}`);
  const m = selector.exec(CSS.slice(start));
  assert.ok(m, `atlas.css has ${selector} after ${from}`);
  return m[1]!;
}

describe('atlas.css and tokens.ts agree', () => {
  it('has every palette colour with the same value', () => {
    const palette = declarations(block(/@theme static\s*\{([\s\S]*?)\n\}/, '@theme static'), 'color');
    assert.deepEqual(Object.fromEntries(palette), Object.fromEntries(Object.entries(PALETTE)));
  });

  it('has every ground-aware role, by day and inside a night panel, with the same value', () => {
    const day = declarations(block(/:root\s*\{([^}]*)\}/, '@layer atlas'), 'a');
    const night = declarations(block(/\.night\s*\{([^}]*)\}/, '@layer atlas'), 'a');
    assert.deepEqual(Object.fromEntries(day), { ...DAY });
    assert.deepEqual(Object.fromEntries(night), { ...NIGHT });
    for (const name of ROLE_NAMES) assert.match(CSS, new RegExp(`--color-${name}: var\\(--a-${name}\\);`), `Tailwind colour ${name}`);
  });

  it('sets the 1440 breakpoint, and the breakpoints grow', () => {
    assert.match(CSS, /--breakpoint-2xl: 90rem;/);
    const widths = Object.values(BREAKPOINTS);
    assert.deepEqual(widths, [...widths].sort((a, b) => a - b));
    assert.equal(BREAKPOINTS['2xl'], 1440);
  });

  it('keeps labels at 11 px or more and body text at 15 px', () => {
    assert.match(CSS, /--text-label: 0\.6875rem;/);
    assert.match(CSS, /--text-body: 0\.9375rem;/);
  });

  it('squares the corners: plates 2 px, panels 4 px, controls 6 px, and nothing rounder; one shadow, for things that pop', () => {
    const theme = block(/@theme static\s*\{([\s\S]*?)\n\}/, '@theme static');
    assert.match(theme, /--radius-\*: initial;/);
    const radii = Object.fromEntries([...theme.matchAll(/--radius-([a-z0-9]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
    assert.deepEqual(radii, { xs: '2px', sm: '4px', md: '6px' });
    const shadows = [...theme.matchAll(/--shadow-([a-z0-9*]+):/g)].map((m) => m[1]);
    assert.deepEqual(shadows, ['*', 'pop']);
  });

  it('sets the sticky header height for sticky parts and scrolling, 56 px on phones', () => {
    assert.match(CSS, /--a-header: 64px;/);
    assert.match(CSS, /@media \(max-width: 767\.98px\) \{\s*:root \{\s*--a-header: 56px;/);
    assert.match(CSS, /scroll-padding-top: calc\(var\(--a-header\) \+ 12px\);/);
  });

  it('keeps legacy class names that are also utilities out of the utilities, and the legacy grid off the grid utility', () => {
    assert.match(CSS, /@source not inline\('table table-caption'\);/);
    const bridge = CSS.slice(CSS.indexOf('@layer legacy-bridge {'));
    assert.match(bridge, /\.grid \{\s*grid-template-columns: none;\s*gap: normal;\s*\}/);
  });
});

/** Pairs the roles of either ground must meet: [foreground roles, background roles, minimum ratio]. */
function promises(): [RoleName[], RoleName[], number][] {
  const grounds: RoleName[] = ['ground', 'surface', 'inset'];
  const washes: RoleName[] = ['live-wash', 'up-wash', 'down-wash', 'caution-wash'];
  return [
    // text: AA on every ground of the side it sits on
    [['fg', 'fg-2', 'fg-3', 'live', 'up', 'down', 'caution'], grounds, MIN_CONTRAST.text],
    // control edges, chart marks and the focus ring: 3:1 against what is around them
    [['edge', 'live-mark', 'caution-mark', 'up', 'down', 'focus', 'primary'], grounds, MIN_CONTRAST.mark],
    [['grade-1', 'grade-2', 'grade-3', 'grade-4'], ['ground', 'surface'], MIN_CONTRAST.mark],
    // the primary button's label, at rest and on hover
    [['on-primary'], ['primary', 'primary-hover'], MIN_CONTRAST.text],
    // text on the washes behind live rows, up and down cells (depth bars) and caution notes
    [['fg', 'fg-2', 'fg-3'], washes, MIN_CONTRAST.text],
    // a light mark outlined in the edge colour (ribbons), the future route, a selected segment's edge
    [['edge'], ['ground', 'surface', 'inset'], MIN_CONTRAST.mark],
    [['live-mark'], ['live-wash'], MIN_CONTRAST.mark],
    [['live'], ['live-wash'], MIN_CONTRAST.text],
    [['up'], ['up-wash'], MIN_CONTRAST.text],
    [['down'], ['down-wash'], MIN_CONTRAST.text],
    [['caution'], ['caution-wash'], MIN_CONTRAST.text],
  ];
}

describe('contrast', () => {
  for (const [name, roles] of [
    ['day', DAY],
    ['night', NIGHT],
  ] as const) {
    it(`meets every promised ratio on the ${name} side`, () => {
      const misses: string[] = [];
      for (const [fgs, bgs, min] of promises()) {
        for (const f of fgs) {
          for (const b of bgs) {
            const ratio = contrastRatio(roles[f], roles[b]);
            if (ratio < min) misses.push(`${f} on ${b}: ${ratio.toFixed(2)} < ${min}`);
          }
        }
      }
      assert.deepEqual(misses, []);
    });
  }

  it('measures as WCAG does', () => {
    assert.equal(contrastRatio('#000000', '#ffffff'), 21);
    assert.equal(contrastRatio('#ffffff', '#ffffff'), 1);
    assert.equal(relativeLuminance('#ffffff'), 1);
    assert.throws(() => relativeLuminance('#fff'), TypeError);
    // the documented headline pairs (docs/DESIGN.md §2.1)
    assert.equal(contrastRatio(PALETTE.ink, PALETTE.paper).toFixed(1), '16.9');
    assert.equal(contrastRatio(PALETTE.white, PALETTE.magenta).toFixed(2), '6.13');
    assert.equal(contrastRatio(PALETTE['red-night'], PALETTE['night-2']).toFixed(2), '6.51');
  });

  it('keeps map marks at 3:1 on the paper they are knocked out onto, and the land dots a texture', () => {
    for (const mark of ['magenta-bright', 'ochre-mark', 'ink', 'line-3'] as const) assert.ok(contrastRatio(PALETTE[mark], PALETTE.paper) >= MIN_CONTRAST.mark, mark);
    // a flow over the dots without its paper casing would still read, but only just
    assert.ok(contrastRatio(PALETTE['magenta-bright'], PALETTE.dot) >= MIN_CONTRAST.mark);
    // the white label on the primary fill inside a night panel, and the fill's boundary there
    assert.ok(contrastRatio(PALETTE.white, NIGHT.primary) >= MIN_CONTRAST.text);
    for (const g of ['ground', 'surface', 'inset'] as const) assert.ok(contrastRatio(NIGHT.primary, NIGHT[g]) >= MIN_CONTRAST.mark, g);
  });

  it('tells caution from down by lightness as well as hue (colour-blind readers)', () => {
    // caution text is a clear step darker than red, so "2 of 6" in caution next to a red ask reads apart
    const step = (relativeLuminance(DAY.down) + 0.05) / (relativeLuminance(DAY.caution) + 0.05);
    assert.ok(step >= 1.5, `step ${step.toFixed(2)}`);
    // the signal sits on the violet side of magenta, away from red: more blue than red light is not needed, but more blue than green is
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(DAY.primary.slice(i, i + 2), 16)) as [number, number, number];
    assert.ok(b > g && b > 0x80 && r > b, DAY.primary);
  });
});

describe('colour semantics', () => {
  it('prints a change with its sign and words, the tone following the value as shown', () => {
    assert.deepEqual(deltaParts(0.31), { tone: 'up', sign: '+', magnitude: '0.31', text: '+0.31%', words: 'up 0.31%' });
    assert.deepEqual(deltaParts(-0.16), { tone: 'down', sign: MINUS, magnitude: '0.16', text: `${MINUS}0.16%`, words: 'down 0.16%' });
    assert.deepEqual(deltaParts(0.004), { tone: 'flat', sign: '', magnitude: '0.00', text: '0.00%', words: 'unchanged' });
    assert.equal(deltaParts(-0.004).tone, 'flat');
    assert.equal(deltaParts(1.56, 1).text, '+1.6%');
    assert.throws(() => deltaParts(Number.NaN), RangeError);
    assert.equal(MINUS, '\u2212');
    assert.equal(NBSP, '\u00a0');
  });

  it('works out a percent change, and none from zero or a missing value', () => {
    assert.equal(percentChange(4.79, 4.805)!.toFixed(4), '0.3132');
    assert.equal(percentChange(2, 1), -50);
    assert.equal(percentChange(0, 1), null);
    assert.equal(percentChange(null, 1), null);
    assert.equal(percentChange(1, undefined), null);
  });

  it('marks delivery short in caution, never in the signal colour', () => {
    assert.equal(deliveryTone(10_000), 'full');
    assert.equal(deliveryTone(9_999), 'short');
    assert.equal(deliveryTone(0), 'short');
    assert.equal(toneColor('short'), PALETTE.ochre);
    assert.equal(toneColor('short', 'night'), PALETTE['ochre-night']);
    assert.notEqual(toneColor('short'), PALETTE.magenta);
    assert.equal(toneColor('full'), DAY['fg-2']);
  });

  it('keeps bids and asks, Buy and Sell, apart', () => {
    assert.equal(sideTone('bid'), 'up');
    assert.equal(sideTone('ask'), 'down');
    assert.equal(actionStyle('buy'), 'primary');
    assert.equal(actionStyle('sell'), 'ink');
    assert.equal(toneColor('up', 'night'), PALETTE['green-night']);
    assert.equal(toneColor('down'), PALETTE.red);
  });

  it('keeps the signal colour for the primary action and live marks only', () => {
    const magentas = new Set<string>([PALETTE.magenta, PALETTE['magenta-deep'], PALETTE['magenta-bright'], PALETTE['magenta-night'], PALETTE['magenta-wash'], PALETTE['magenta-night-wash']]);
    const allowed = new Set<RoleName>(['primary', 'primary-hover', 'live', 'live-mark', 'live-wash']);
    for (const roles of [DAY, NIGHT]) {
      for (const name of ROLE_NAMES) if (magentas.has(roles[name])) assert.ok(allowed.has(name), `${name} is magenta`);
    }
  });

  it('refers to roles by CSS variable and to grades by number', () => {
    assert.equal(roleVar('fg-3'), 'var(--a-fg-3)');
    assert.equal(roleColor('live', 'night'), PALETTE['magenta-night']);
    assert.equal(gradeVar(1), 'var(--a-grade-1)');
    assert.equal(gradeVar(0), 'var(--a-grade-1)');
    assert.equal(gradeVar(7), 'var(--a-grade-4)');
  });
});

describe('class names', () => {
  it('joins the truthy parts', () => {
    assert.equal(cx('a', false, null, undefined, 0, '', 'b'), 'a b');
    assert.equal(cx(), '');
  });

  it('draws the primary button in the signal role, Sell in ink, and every size 44 px on phones', () => {
    assert.match(buttonClass('primary'), /\bbg-primary\b.*\btext-on-primary\b/);
    assert.match(buttonClass('ink'), /\bbg-fg\b/);
    assert.doesNotMatch(buttonClass('secondary'), /primary|magenta/);
    for (const size of ['sm', 'md'] as const) assert.match(buttonClass('secondary', size), /max-md:h-11/);
    assert.match(buttonClass('primary', 'lg', true), /\bh-13\b.*\bw-full$/);
    assert.match(FIELD_NUMBER, /text-right tabular-nums$/);
    assert.match(NIGHT_PANEL, /^night /);
  });

  it('makes fields 44 px on phones and touch screens, and labels them in sentence case, not in mono caps', () => {
    assert.match(FIELD, /max-md:h-11/);
    assert.match(FIELD, /pointer-coarse:h-11/);
    assert.doesNotMatch(FIELD_LABEL, /type-label|uppercase|font-mono/);
    assert.match(FIELD_LABEL, /\btext-ui\b.*\bfont-medium\b.*\btext-fg-2\b/);
    assert.match(LABEL, /^type-label /);
  });

  it('shows the selected segment or tab by its ARIA state, with a 3:1 edge or an ink underline, never magenta', () => {
    for (const state of ['aria-pressed', 'aria-selected', 'aria-checked', 'has-checked']) {
      for (const look of ['border-edge', 'bg-surface', 'font-semibold', 'text-fg']) assert.match(SEGMENT_ITEM, new RegExp(`(^| )${state}:${look}( |$)`), `${state}:${look}`);
    }
    assert.match(SEGMENT_ITEM, /focus-visible:outline-offset-\[-2px\]/);
    assert.match(SEGMENT, /\bbg-inset\b.*\bp-0\.5\b/);
    assert.match(TAB_ITEM, /aria-selected:border-fg/);
    for (const recipe of [SEGMENT, SEGMENT_ITEM, TAB_ITEM]) assert.doesNotMatch(recipe, /primary|live|magenta/);
    // the selected edge against the inset it sits in, by day and at night
    assert.ok(contrastRatio(DAY.edge, DAY.inset) >= MIN_CONTRAST.mark);
    assert.ok(contrastRatio(NIGHT.edge, NIGHT.inset) >= MIN_CONTRAST.mark);
  });

  it('makes every segment item and tab a 44 px tap target on phones and touch screens (DESIGN §6.9)', () => {
    for (const recipe of [SEGMENT_ITEM, TAB_ITEM]) {
      assert.match(recipe, /(^| )max-md:h-11( |$)/);
      assert.match(recipe, /(^| )pointer-coarse:h-11( |$)/);
      // nothing shorter left behind for phones or touch screens (the well grows to 48 px around 44 px items)
      assert.doesNotMatch(recipe, /(max-md|pointer-coarse):h-(8|9|10)\b/);
    }
    assert.match(SEGMENT_ITEM, /(^| )h-8( |$)/);
    assert.match(TAB_ITEM, /(^| )h-10( |$)/);
  });

  it('draws panels and insets with 4 px corners and controls with 6 px', () => {
    for (const recipe of [PANEL, NIGHT_PANEL, INSET]) assert.match(recipe, /\brounded-sm\b/);
    assert.match(buttonClass('primary'), /\brounded-md\b/);
    assert.match(FIELD, /\brounded-md\b/);
  });
});

/** Source files whose string literals hold class names. */
const SRC = fileURLToPath(new URL('../src', import.meta.url));
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));

/** String literals and template text of a script (not comments, not JSX text). */
function literals(file: string): string[] {
  const source = readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateLiteralToken(node)) out.push(node.text);
    node.forEachChild(visit);
  };
  visit(sf);
  return out;
}

/**
 * Utilities the Atlas theme does not generate (docs/DESIGN.md §10.2): Tailwind's default type scale,
 * shadows, radii and palette were removed, so these compile to nothing (or, for bare `rounded`, to the
 * legacy --radius that goes away with the legacy sheets) and fail silently.
 */
const NOT_IN_THEME =
  /^(?:[a-z0-9-]+:)*!?(?:text-(?:xs|sm|base|lg|xl|[2-9]xl)|shadow-(?:2xs|xs|sm|md|lg|xl|2xl|inner|instrument)|rounded(?:-[trblse]{1,2})?-(?:lg|xl|2xl|3xl|4xl)|(?:text|bg|border|fill|stroke|ring|outline|from|via|to|divide|placeholder|decoration|caret|accent|shadow)-(?:slate|gray|zinc|neutral|stone|orange|amber|yellow|lime|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|red|green)-\d{2,3}|(?:text|bg|border|fill|stroke)-black)$/;
/** Bare words that are also utilities: flagged only inside a list of classes. */
const BARE = /^(?:[a-z0-9-]+:)*!?(?:rounded|shadow)$/;
/** A literal that reads as a list of classes: at least two tokens, one of them a hyphenated utility. */
const isClassList = (tokens: readonly string[]): boolean => tokens.length >= 2 && tokens.some((t) => /^(?:[a-z0-9-]+:)*!?-?[a-z]+-[a-z0-9[\]().%/_-]+$/.test(t));

describe('utilities', () => {
  it('recognises utilities outside the theme, and lets the theme and prose through', () => {
    for (const t of ['text-sm', 'md:text-xs', 'shadow-md', 'rounded-lg', 'rounded-t-xl', 'bg-gray-100', 'hover:text-red-500', 'text-black', 'shadow-instrument']) assert.match(t, NOT_IN_THEME, t);
    for (const t of ['text-ui', 'text-fig-l', 'shadow-pop', 'rounded-md', 'rounded-sm', 'bg-red-wash', 'text-red', 'text-fg-3', 'border-edge']) assert.doesNotMatch(t, NOT_IN_THEME, t);
    assert.ok(isClassList(['rounded', 'border', 'px-3']));
    assert.ok(!isClassList(['prices', 'are', 'rounded', 'down']));
  });

  it('uses no utility the Atlas theme does not generate', () => {
    const hits: string[] = [];
    for (const file of walk(SRC).filter((f) => /\.tsx?$/.test(f))) {
      for (const lit of literals(file)) {
        const tokens = lit.split(/\s+/).filter(Boolean);
        const classList = isClassList(tokens);
        for (const t of tokens) if (NOT_IN_THEME.test(t) || (classList && BARE.test(t))) hits.push(`${relative(SRC, file)}: ${t}`);
      }
    }
    assert.deepEqual(hits, []);
  });
});

describe('font preloads', () => {
  it('preloads the latin cut of each face, relative to the page', () => {
    const tags = fontPreloadTags([
      'assets/index-abc123.js',
      'assets/funnel-sans-latin-wght-normal-Ab12_x.woff2',
      'assets/funnel-sans-latin-ext-wght-normal-Zz99.woff2',
      'assets/spline-sans-mono-latin-wght-normal-Q1w2.woff2',
      'assets/spline-sans-mono-latin-wght-italic-Q1w2.woff2',
      'assets/funnel-display-latin-wght-normal-Kk-3.woff2',
    ]);
    assert.deepEqual(
      tags.map((t) => t.attrs.href),
      ['./assets/funnel-display-latin-wght-normal-Kk-3.woff2', './assets/funnel-sans-latin-wght-normal-Ab12_x.woff2', './assets/spline-sans-mono-latin-wght-normal-Q1w2.woff2'],
    );
    assert.deepEqual(tags[0], {
      tag: 'link',
      attrs: { rel: 'preload', href: './assets/funnel-display-latin-wght-normal-Kk-3.woff2', as: 'font', type: 'font/woff2', crossorigin: true },
      injectTo: 'head',
    });
  });
});
