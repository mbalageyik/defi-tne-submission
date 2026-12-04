/**
 * Depth of one order book (docs/DESIGN.md §3.3): cumulative lots as stepped areas, bids in the up colour
 * from the best bid outwards to the left, asks in the down colour from the best ask to the right. The mid
 * price is a dashed line labelled in the axis band ("mid $4.818"), the spread a dimension line between
 * the best bid and the best ask. There is no floating tag. One side empty: the scale centres on the best
 * price of the other side, so that side fills the left (bids) or right (asks) half, and the empty half
 * says so.
 *
 * Every label stays inside the drawing (§6.1, §6.3): price ticks at the edges are anchored inwards, the
 * spread label sits on its dimension line, beside it or above it, never past the svg's edge or into the
 * lot axis. `depthLayout` computes all of it as plain numbers, so the tests check the boxes.
 */
import { useMemo } from 'react';
import { cx } from './classes.js';
import { crisp, linearScale, niceTicks, thinLabels, type Scale } from './chart.js';
import { LabelPlate, plateBox, type Anchor, type Box } from './LabelPlate.js';
import { textWidth, TICK_STYLE, VALUE_STYLE, type TextStyle } from './text.js';
import { useElementWidth, useFontsReady } from './useMeasure.js';

export interface DepthLevel {
  readonly price: number;
  readonly lots: number;
}

export interface DepthChartProps {
  readonly bids: readonly DepthLevel[];
  readonly asks: readonly DepthLevel[];
  /** Unit of the prices ("$/M dTok"). */
  readonly unit: string;
  /** Mid price; default halfway between the best bid and the best ask when both exist. */
  readonly mid?: number | null | undefined;
  readonly height?: number | undefined;
  readonly priceText: (v: number) => string;
  /** Accessible name ("Depth of series #34"). */
  readonly label?: string | undefined;
  readonly className?: string | undefined;
}

export interface DepthStep {
  readonly price: number;
  /** Lots at this price and better. */
  readonly cumulative: number;
}

/** Cumulative depth from the best price outwards: bids by price descending, asks ascending; equal prices merge. */
export function depthSteps(levels: readonly DepthLevel[], side: 'bid' | 'ask'): DepthStep[] {
  const byPrice = new Map<number, number>();
  for (const l of levels) if (l.lots > 0 && Number.isFinite(l.price)) byPrice.set(l.price, (byPrice.get(l.price) ?? 0) + l.lots);
  const prices = [...byPrice.keys()].sort((a, b) => (side === 'bid' ? b - a : a - b));
  let cum = 0;
  return prices.map((price) => {
    cum += byPrice.get(price)!;
    return { price, cumulative: cum };
  });
}

/** The stepped outline of one side as SVG path data, closed down to the baseline (for the area). */
export function depthPath(steps: readonly DepthStep[], x: (p: number) => number, y: (lots: number) => number, edge: number, closed: boolean): string {
  if (steps.length === 0) return '';
  const base = y(0);
  let d = `M${x(steps[0]!.price).toFixed(1)} ${base.toFixed(1)}`;
  steps.forEach((s, i) => {
    const px = x(s.price);
    const py = y(s.cumulative);
    d += `L${px.toFixed(1)} ${py.toFixed(1)}`;
    const nextX = i < steps.length - 1 ? x(steps[i + 1]!.price) : edge;
    d += `L${nextX.toFixed(1)} ${py.toFixed(1)}`;
  });
  if (closed) d += `L${edge.toFixed(1)} ${base.toFixed(1)}Z`;
  return d;
}

/** Room around the plot: the spread's dimension line above it, lot ticks on the right, prices below. */
export const DEPTH_PAD = { top: 40, right: 44, bottom: 30, left: 6 } as const;

/** A piece of text the chart draws: where its baseline anchor sits, and the box it (or its plate) covers. */
export interface DepthText {
  readonly kind: 'lot' | 'lots' | 'price' | 'mid' | 'spread' | 'empty';
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly anchor: Anchor;
  readonly style: TextStyle;
  /** Drawn on a plate (LabelPlate) rather than as bare text. */
  readonly plate: boolean;
  readonly box: Box;
}

export interface DepthLayout {
  readonly x: Scale;
  readonly y: Scale;
  readonly lotTicks: readonly number[];
  readonly midPrice: number | null;
  /** The spread's dimension line, between the best bid and the best ask. */
  readonly spread: { readonly x0: number; readonly x1: number; readonly y: number } | null;
  /** The x extent each drawn area covers (from its best price to its edge of the plot). */
  readonly areas: { readonly bid: readonly [number, number] | null; readonly ask: readonly [number, number] | null };
  readonly texts: readonly DepthText[];
}

export interface DepthLayoutInput {
  readonly bids: readonly DepthStep[];
  readonly asks: readonly DepthStep[];
  readonly mid?: number | null | undefined;
  readonly width: number;
  readonly height: number;
  readonly priceText: (v: number) => string;
  /** Text width in px; the canvas measurement by default (the estimate without a document). */
  readonly measure?: ((text: string, style: TextStyle) => number) | undefined;
}

/** The box of bare text (no plate) whose baseline anchor is at x, y. */
function textBox(x: number, y: number, w: number, size: number, anchor: Anchor): Box {
  return plateBox(x, y, w, size, anchor, { x: 0, y: 0 });
}

/**
 * Everything the depth chart draws, as numbers: the scales, the areas' extents, the spread line and each
 * text with its box. Null when there is nothing to draw (no width, or no order on either side).
 */
export function depthLayout({ bids, asks, mid, width, height, priceText, measure = textWidth }: DepthLayoutInput): DepthLayout | null {
  if (width <= 0 || (bids.length === 0 && asks.length === 0)) return null;
  const P = DEPTH_PAD;
  const plotL = P.left;
  const plotR = width - P.right;
  const bestBid = bids[0]?.price ?? null;
  const bestAsk = asks[0]?.price ?? null;
  const midPrice = mid !== undefined && mid !== null ? mid : bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : null;

  // the centre of the scale: the mid when both sides rest, else the best price of the side that does,
  // so that side fills its own half (bids left, asks right) and the other half stays empty
  const one = bestBid === null || bestAsk === null;
  const centre = one ? (bestBid ?? bestAsk)! : (midPrice ?? (bestBid! + bestAsk!) / 2);
  const prices = [...bids.map((s) => s.price), ...asks.map((s) => s.price), ...(midPrice !== null ? [midPrice] : [])];
  const lo0 = Math.min(...prices);
  const hi0 = Math.max(...prices);
  const half = Math.max(centre - lo0, hi0 - centre, Math.abs(centre) * 0.004, 1e-9) * 1.25;
  const lo = centre - half;
  const hi = centre + half;
  const x = linearScale([lo, hi], [plotL, plotR]);

  const bidLots = bids[bids.length - 1]?.cumulative ?? 0;
  const askLots = asks[asks.length - 1]?.cumulative ?? 0;
  const maxLots = Math.max(1, bidLots, askLots);
  const lotTicks = niceTicks(0, maxLots, 3).filter((v) => v > 0 && Number.isInteger(v));
  const top = lotTicks.length > 0 ? Math.max(maxLots, lotTicks[lotTicks.length - 1]!) : maxLots;
  const y = linearScale([0, top * 1.08], [height - P.bottom, P.top]);

  const texts: DepthText[] = [];
  const bare = (kind: DepthText['kind'], text: string, tx: number, ty: number, anchor: Anchor, style: TextStyle = TICK_STYLE): DepthText => ({
    kind,
    text,
    x: tx,
    y: ty,
    anchor,
    style,
    plate: false,
    box: textBox(tx, ty, measure(text, style), style.size, anchor),
  });
  const plated = (kind: DepthText['kind'], text: string, tx: number, ty: number, anchor: Anchor, style: TextStyle = TICK_STYLE): DepthText => ({
    kind,
    text,
    x: tx,
    y: ty,
    anchor,
    style,
    plate: true,
    box: plateBox(tx, ty, measure(text, style), style.size, anchor),
  });

  // lot ticks on the right, and the axis' unit word above them
  for (const v of lotTicks) texts.push(bare('lot', String(v), plotR + 6, y(v) + 4, 'start'));
  texts.push(bare('lots', 'lots', plotR + 6, P.top - 18, 'start'));

  // the mid: a plate in the axis band, kept inside the drawing
  const priceY = height - 10;
  let midText: DepthText | null = null;
  if (midPrice !== null) {
    const t = `mid ${priceText(midPrice)}`;
    const w = measure(t, TICK_STYLE);
    const cx0 = Math.min(Math.max(x(midPrice), w / 2 + 4), width - w / 2 - 4);
    midText = plated('mid', t, cx0, priceY, 'middle');
  }

  // price ticks: centred on their price, anchored inwards where a centred label would cross the edge;
  // a tick under the mid plate, or too close to another, is dropped. Coarse steps first, finer ones when
  // the mid plate hides most of a coarse set, so the axis always carries prices beside the mid.
  const blocked = midText ? [[midText.box.x, midText.box.x + midText.box.w] as const] : [];
  let kept: { p: number; t: string; at: number; w: number; anchor: Anchor }[] = [];
  for (const count of [Math.max(3, Math.floor(width / 90)), 5, 8]) {
    const candidates = niceTicks(lo, hi, count).map((p) => {
      const t = priceText(p);
      const w = measure(t, TICK_STYLE);
      const at = x(p);
      const anchor: Anchor = at - w / 2 < 0 ? 'start' : at + w / 2 > width ? 'end' : 'middle';
      return { p, t, at, w, anchor };
    });
    const keep = thinLabels(
      candidates.map((c) => ({ at: c.at, width: c.w, anchor: c.anchor })),
      12,
      blocked,
    ).map((i) => candidates[i]!);
    if (keep.length > kept.length) kept = keep;
    if (kept.length >= 2) break;
  }
  for (const c of kept) texts.push(bare('price', c.t, c.at, priceY, c.anchor));
  if (midText) texts.push(midText);

  // the spread: a dimension line between the best prices; its label on the line when it fits between the
  // ends, else beside it on the free side, else above it, always inside [0, the lot axis]
  let spread: DepthLayout['spread'] = null;
  if (bestBid !== null && bestAsk !== null) {
    const sy = P.top - 16;
    const x0 = x(bestBid);
    const x1 = x(bestAsk);
    spread = { x0, x1, y: sy };
    const t = `spread ${priceText(bestAsk - bestBid)}`;
    const w = measure(t, TICK_STYLE);
    const left = Math.min(x0, x1);
    const right = Math.max(x0, x1);
    const middle = (left + right) / 2;
    if (right - left >= w + 16) texts.push(plated('spread', t, middle, sy + 4, 'middle'));
    else if (right + 8 + w + 4 <= plotR) texts.push(plated('spread', t, right + 8, sy + 4, 'start'));
    else if (left - 8 - w - 4 >= 0) texts.push(plated('spread', t, left - 8, sy + 4, 'end'));
    else texts.push(plated('spread', t, Math.min(Math.max(middle, w / 2 + 4), plotR - w / 2 - 4), sy - 9, 'middle'));
  }

  // an empty side says so in its own half, clear of the other side's area
  const plotMidY = (P.top + y(0)) / 2;
  const emptyHalf = (from: number, to: number, words: string): void => {
    const w = measure(words, VALUE_STYLE);
    const centreX = (from + to) / 2;
    const cx0 = to - from >= w + 16 ? centreX : Math.min(Math.max(centreX, w / 2 + 4), plotR - w / 2 - 4);
    texts.push(plated('empty', words, cx0, plotMidY + 4, 'middle', VALUE_STYLE));
  };
  if (bids.length === 0 && bestAsk !== null) emptyHalf(plotL, x(bestAsk), 'No resting bids');
  if (asks.length === 0 && bestBid !== null) emptyHalf(x(bestBid), plotR, 'No resting asks');

  return {
    x,
    y,
    lotTicks,
    midPrice,
    spread,
    areas: { bid: bestBid !== null ? [plotL, x(bestBid)] : null, ask: bestAsk !== null ? [x(bestAsk), plotR] : null },
    texts,
  };
}

export function DepthChart({ bids, asks, unit, mid, height = 220, priceText, label = 'Order book depth', className }: DepthChartProps) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const fonts = useFontsReady();
  const bidSteps = useMemo(() => depthSteps(bids, 'bid'), [bids]);
  const askSteps = useMemo(() => depthSteps(asks, 'ask'), [asks]);
  const bestBid = bidSteps[0]?.price ?? null;
  const bestAsk = askSteps[0]?.price ?? null;
  const midPrice = mid !== undefined && mid !== null ? mid : bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : null;
  const bidLots = bidSteps[bidSteps.length - 1]?.cumulative ?? 0;
  const askLots = askSteps[askSteps.length - 1]?.cumulative ?? 0;

  // fonts: lay the labels out again once the web fonts are in (widths change)
  const geo = useMemo(() => depthLayout({ bids: bidSteps, asks: askSteps, mid, width, height, priceText }), [bidSteps, askSteps, mid, width, height, priceText, fonts]);
  const P = DEPTH_PAD;

  const spread = bestBid !== null && bestAsk !== null ? bestAsk - bestBid : null;
  const summary = `${label}: ${
    askSteps.length > 0 ? `${askLots} ${askLots === 1 ? 'lot' : 'lots'} offered from ${priceText(bestAsk!)} up to ${priceText(askSteps[askSteps.length - 1]!.price)}` : 'no resting asks'
  }; ${bidSteps.length > 0 ? `${bidLots} ${bidLots === 1 ? 'lot' : 'lots'} bid from ${priceText(bestBid!)} down to ${priceText(bidSteps[bidSteps.length - 1]!.price)}` : 'no resting bids'}${
    midPrice !== null ? `; mid ${priceText(midPrice)}` : ''
  }${spread !== null ? `; spread ${priceText(spread)}` : ''}. Prices in ${unit}.`;

  return (
    <div ref={ref} role="img" aria-label={summary} className={cx('relative min-w-0', className)} style={{ height }}>
      {geo ? (
        <svg width={width} height={height} aria-hidden="true" focusable="false" className="block">
          {/* lot gridlines */}
          <g stroke="var(--a-rule)" strokeWidth={1}>
            {geo.lotTicks.map((v) => (
              <line key={v} x1={P.left} x2={width - P.right} y1={crisp(geo.y(v))} y2={crisp(geo.y(v))} />
            ))}
          </g>
          {/* areas */}
          {bidSteps.length > 0 ? (
            <g>
              <path d={depthPath(bidSteps, geo.x, geo.y, P.left, true)} fill="var(--a-up-wash)" />
              <path d={depthPath(bidSteps, geo.x, geo.y, P.left, false)} fill="none" stroke="var(--a-up)" strokeWidth={1.5} strokeLinejoin="round" />
            </g>
          ) : null}
          {askSteps.length > 0 ? (
            <g>
              <path d={depthPath(askSteps, geo.x, geo.y, width - P.right, true)} fill="var(--a-down-wash)" />
              <path d={depthPath(askSteps, geo.x, geo.y, width - P.right, false)} fill="none" stroke="var(--a-down)" strokeWidth={1.5} strokeLinejoin="round" />
            </g>
          ) : null}
          {/* baseline */}
          <line x1={P.left} x2={width - P.right} y1={crisp(geo.y(0))} y2={crisp(geo.y(0))} stroke="var(--a-edge)" strokeWidth={1} />
          {/* mid: a dashed line, labelled in the axis band */}
          {geo.midPrice !== null ? <line x1={crisp(geo.x(geo.midPrice))} x2={crisp(geo.x(geo.midPrice))} y1={P.top - 4} y2={geo.y(0)} stroke="var(--a-fg-3)" strokeWidth={1} strokeDasharray="3 3" /> : null}
          {/* spread: a dimension line between the best prices */}
          {geo.spread ? (
            <path
              d={`M${crisp(geo.spread.x0)} ${geo.spread.y - 4}V${geo.spread.y + 4}M${crisp(geo.spread.x1)} ${geo.spread.y - 4}V${geo.spread.y + 4}M${geo.spread.x0} ${crisp(geo.spread.y)}H${geo.spread.x1}`}
              stroke="var(--a-fg-2)"
              strokeWidth={1}
              fill="none"
            />
          ) : null}
          {/* every label: bare ticks, and plates for the mid, the spread and an empty side */}
          {geo.texts.map((t, i) =>
            t.plate ? (
              <LabelPlate
                key={`${t.kind}-${i}`}
                x={t.x}
                y={t.y}
                anchor={t.anchor}
                text={t.text}
                style={t.style}
                fill={t.kind === 'mid' ? 'var(--a-fg)' : 'var(--a-fg-2)'}
                plate={t.kind === 'spread' ? 'var(--a-surface)' : 'var(--a-inset)'}
              />
            ) : (
              <text key={`${t.kind}-${i}`} x={t.x} y={t.y} textAnchor={t.anchor} className="font-mono" fontSize={t.style.size} fill="var(--a-fg-3)">
                {t.text}
              </text>
            ),
          )}
        </svg>
      ) : null}
      {bidSteps.length === 0 && askSteps.length === 0 ? (
        <div className="absolute inset-0 grid place-items-center">
          <p className="rounded-xs bg-inset px-3 py-1.5 text-caption text-fg-2">No resting orders</p>
        </div>
      ) : null}
    </div>
  );
}
