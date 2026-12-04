/**
 * Text measurement for SVG layout (charts, the map, the key decoder, the time rail): label plates,
 * collision tests and tick thinning need a label's width before it is drawn. In a browser the width
 * comes from a canvas with the real face; elsewhere (unit tests, server rendering) from a per-face
 * estimate that errs wide, so a layout computed there never overlaps in the browser either.
 */
import { FONT } from './tokens.js';

export type Face = 'sans' | 'display' | 'mono';

export interface TextStyle {
  readonly face: Face;
  /** px */
  readonly size: number;
  readonly weight?: number;
  /** Extra space per character, in em (type-label: 0.08). */
  readonly tracking?: number;
  /** Rendered in capitals (type-label, type-region). */
  readonly caps?: boolean;
}

/** Labels on charts and maps: mono 11 px. */
export const TICK_STYLE: TextStyle = { face: 'mono', size: 11 };
/** Value plates and annotations: sans 12 px. */
export const VALUE_STYLE: TextStyle = { face: 'sans', size: 12, weight: 500 };
/** Names on the map: sans 600 13 px. */
export const NAME_STYLE: TextStyle = { face: 'sans', size: 13, weight: 600 };
/** Caps labels (type-label): mono 11 px, 0.08 em tracking, capitals. */
export const LABEL_STYLE: TextStyle = { face: 'mono', size: 11, weight: 500, tracking: 0.08, caps: true };

/** Average advance per character, in em, by face; slightly wide on purpose. */
const ESTIMATE: Readonly<Record<Face, { lower: number; upper: number; digit: number; narrow: number; space: number }>> = {
  sans: { lower: 0.53, upper: 0.66, digit: 0.56, narrow: 0.27, space: 0.25 },
  display: { lower: 0.53, upper: 0.66, digit: 0.58, narrow: 0.27, space: 0.24 },
  mono: { lower: 0.62, upper: 0.62, digit: 0.62, narrow: 0.62, space: 0.62 },
};

/** The width of `text` without a canvas: a per-character estimate. */
export function estimateTextWidth(text: string, style: TextStyle): number {
  const e = ESTIMATE[style.face];
  const shown = style.caps ? text.toUpperCase() : text;
  let em = 0;
  for (const ch of shown) {
    if (ch === ' ') em += e.space;
    else if (/[0-9]/.test(ch)) em += e.digit;
    else if (/[.,:;'|!il1()[\]]/.test(ch)) em += e.narrow;
    else if (/[A-Z]/.test(ch)) em += e.upper;
    else em += e.lower;
  }
  const weight = style.weight ?? 400;
  const bold = weight >= 600 && style.face !== 'mono' ? 1.04 : 1;
  return Math.ceil((em * bold + (style.tracking ?? 0) * [...shown].length) * style.size);
}

let ctx: CanvasRenderingContext2D | null | undefined;

function context(): CanvasRenderingContext2D | null {
  if (ctx !== undefined) return ctx;
  ctx = null;
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    try {
      ctx = document.createElement('canvas').getContext('2d');
    } catch {
      ctx = null;
    }
  }
  return ctx;
}

const cache = new Map<string, number>();

/** The rendered width of `text` in px (canvas with the app's faces when there is a document). */
export function textWidth(text: string, style: TextStyle): number {
  const key = `${style.face}|${style.size}|${style.weight ?? 400}|${style.tracking ?? 0}|${style.caps ? 1 : 0}|${text}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const c = context();
  let width: number;
  if (c) {
    const shown = style.caps ? text.toUpperCase() : text;
    const font = `${style.weight ?? 400} ${style.size}px ${FONT[style.face]}`;
    c.font = font;
    width = Math.ceil(c.measureText(shown).width + (style.tracking ?? 0) * style.size * [...shown].length);
    // Before the face has loaded the canvas measures a fallback face: never keep that width, and never
    // size a plate smaller than the estimate, which errs wide (useFontsReady lays out again on load).
    if (!faceLoaded(font, shown)) return Math.max(width, estimateTextWidth(text, style));
  } else {
    width = estimateTextWidth(text, style);
  }
  cache.set(key, width);
  return width;
}

/** True when the web face of `font` is loaded for `text` (true where the Font Loading API is missing). */
function faceLoaded(font: string, text: string): boolean {
  const fonts = typeof document !== 'undefined' ? (document as Document & { fonts?: FontFaceSet }).fonts : undefined;
  if (!fonts || typeof fonts.check !== 'function') return true;
  try {
    return fonts.check(font, text);
  } catch {
    return true;
  }
}

/** Forget measured widths (after the web fonts finish loading, widths change). */
export function clearTextWidths(): void {
  cache.clear();
}

/** The CSS font shorthand of a style, for SVG text that must match its measurement. */
export function fontFamily(face: Face): string {
  return FONT[face];
}
