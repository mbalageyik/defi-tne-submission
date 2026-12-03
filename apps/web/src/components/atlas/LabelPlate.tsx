/**
 * Text on a solid backing inside SVG (docs/DESIGN.md §3.3, §6.4): chart value tags, map labels and the
 * time rail's now plate never sit on dots, lines or flows without one. The plate is the text's measured
 * width plus 4 × 2 px of padding, `rounded-xs`, opaque.
 */
import { CHART_TEXT } from './tokens.js';
import { textWidth, type TextStyle } from './text.js';

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export type Anchor = 'start' | 'middle' | 'end';

export const PLATE_PAD = { x: 4, y: 2 } as const;

/** The plate around text of `width` whose baseline starts (or centres, or ends) at x, y. */
export function plateBox(x: number, y: number, width: number, size: number, anchor: Anchor = 'start', pad: { x: number; y: number } = PLATE_PAD): Box {
  const left = anchor === 'start' ? x : anchor === 'middle' ? x - width / 2 : x - width;
  const top = y - CHART_TEXT.ascent * size;
  return { x: left - pad.x, y: top - pad.y, w: width + 2 * pad.x, h: (CHART_TEXT.ascent + CHART_TEXT.descent) * size + 2 * pad.y };
}

/** True when two boxes overlap (touching edges do not count); `gap` widens the test. */
export function boxesOverlap(a: Box, b: Box, gap = 0): boolean {
  return a.x < b.x + b.w + gap && a.x + a.w + gap > b.x && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y;
}

const FACE_CLASS = { sans: 'font-sans', display: 'font-display', mono: 'font-mono' } as const;

export interface LabelPlateProps {
  /** Baseline position of the text. */
  readonly x: number;
  readonly y: number;
  readonly text: string;
  readonly anchor?: Anchor | undefined;
  readonly style?: TextStyle | undefined;
  /** Text colour (a CSS colour, usually a role variable: `var(--a-fg)`). */
  readonly fill?: string | undefined;
  /** Plate colour; the ground of the chart by default. */
  readonly plate?: string | undefined;
  /** A hairline around the plate (value tags on a line). */
  readonly stroke?: string | undefined;
  readonly className?: string | undefined;
}

export function LabelPlate({ x, y, text, anchor = 'start', style = { face: 'mono', size: CHART_TEXT.label }, fill = 'var(--a-fg)', plate = 'var(--a-ground)', stroke, className }: LabelPlateProps) {
  const w = textWidth(text, style);
  const b = plateBox(x, y, w, style.size, anchor);
  return (
    <g className={className}>
      <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={2} fill={plate} stroke={stroke} strokeWidth={stroke ? 1 : undefined} />
      <text
        x={x}
        y={y}
        textAnchor={anchor}
        className={FACE_CLASS[style.face]}
        fontSize={style.size}
        fontWeight={style.weight}
        letterSpacing={style.tracking ? `${style.tracking}em` : undefined}
        fill={fill}
      >
        {style.caps ? text.toUpperCase() : text}
      </text>
    </g>
  );
}
