/**
 * Depth of one order book (docs/DESIGN.md §3.3): cumulative lots as stepped areas, bids in the up colour
 * from the best bid outwards to the left, asks in the down colour from the best ask to the right. The mid
 * price is a dashed line labelled in the axis band ("mid $4.818"), the spread a dimension line between
 * the best bid and the best ask. There is no floating tag. One side empty: the other is drawn and the
 * empty half says so.
 */
import { useMemo } from 'react';
import { cx } from './classes.js';
import { crisp, linearScale, niceTicks, thinLabels } from './chart.js';
import { LabelPlate } from './LabelPlate.js';
import { textWidth, TICK_STYLE, VALUE_STYLE } from './text.js';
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

const PAD = { top: 34, right: 44, bottom: 30, left: 6 } as const;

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

  const geo = useMemo(() => {
    if (width <= 0 || (bidSteps.length === 0 && askSteps.length === 0)) return null;
    const prices = [...bidSteps.map((s) => s.price), ...askSteps.map((s) => s.price), ...(midPrice !== null ? [midPrice] : [])];
    let lo = Math.min(...prices);
    let hi = Math.max(...prices);
    // keep the mid in the middle so both halves get the same room
    const centre = midPrice ?? (lo + hi) / 2;
    const half = Math.max(centre - lo, hi - centre, Math.abs(centre) * 0.004, 1e-9) * 1.25;
    lo = centre - half;
    hi = centre + half;
    const x = linearScale([lo, hi], [PAD.left, width - PAD.right]);
    const maxLots = Math.max(1, bidLots, askLots);
    const lotTicks = niceTicks(0, maxLots, 3).filter((v) => v > 0 && Number.isInteger(v));
    const top = lotTicks.length > 0 ? Math.max(maxLots, lotTicks[lotTicks.length - 1]!) : maxLots;
    const y = linearScale([0, top * 1.08], [height - PAD.bottom, PAD.top]);
    // price ticks in the axis band, hidden under the mid plate
    const midText = midPrice !== null ? `mid ${priceText(midPrice)}` : null;
    const midW = midText ? textWidth(midText, TICK_STYLE) : 0;
    const blocked = midPrice !== null ? [[x(midPrice) - midW / 2 - 6, x(midPrice) + midW / 2 + 6] as const] : [];
    const pt = niceTicks(lo, hi, Math.max(2, Math.floor(width / 110)));
    const keep = thinLabels(
      pt.map((p) => ({ at: x(p), width: textWidth(priceText(p), TICK_STYLE) })),
      12,
      blocked,
    ).map((i) => pt[i]!);
    return { x, y, lotTicks, keep, midText, lo, hi };
  }, [width, height, bidSteps, askSteps, midPrice, bidLots, askLots, priceText, fonts]);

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
          {/* lot gridlines and ticks on the right */}
          <g stroke="var(--a-rule)" strokeWidth={1}>
            {geo.lotTicks.map((v) => (
              <line key={v} x1={PAD.left} x2={width - PAD.right} y1={crisp(geo.y(v))} y2={crisp(geo.y(v))} />
            ))}
          </g>
          <g className="font-mono" fontSize={11} fill="var(--a-fg-3)">
            {geo.lotTicks.map((v) => (
              <text key={v} x={width - PAD.right + 6} y={geo.y(v) + 4}>
                {v}
              </text>
            ))}
            <text x={width - PAD.right + 6} y={PAD.top - 18}>
              lots
            </text>
          </g>
          {/* areas */}
          {bidSteps.length > 0 ? (
            <g>
              <path d={depthPath(bidSteps, geo.x, geo.y, PAD.left, true)} fill="var(--a-up-wash)" />
              <path d={depthPath(bidSteps, geo.x, geo.y, PAD.left, false)} fill="none" stroke="var(--a-up)" strokeWidth={1.5} strokeLinejoin="round" />
            </g>
          ) : null}
          {askSteps.length > 0 ? (
            <g>
              <path d={depthPath(askSteps, geo.x, geo.y, width - PAD.right, true)} fill="var(--a-down-wash)" />
              <path d={depthPath(askSteps, geo.x, geo.y, width - PAD.right, false)} fill="none" stroke="var(--a-down)" strokeWidth={1.5} strokeLinejoin="round" />
            </g>
          ) : null}
          {/* baseline */}
          <line x1={PAD.left} x2={width - PAD.right} y1={crisp(geo.y(0))} y2={crisp(geo.y(0))} stroke="var(--a-edge)" strokeWidth={1} />
          {/* mid: a dashed line, labelled in the axis band */}
          {midPrice !== null ? <line x1={crisp(geo.x(midPrice))} x2={crisp(geo.x(midPrice))} y1={PAD.top - 4} y2={geo.y(0)} stroke="var(--a-fg-3)" strokeWidth={1} strokeDasharray="3 3" /> : null}
          <g className="font-mono" fontSize={11} fill="var(--a-fg-3)">
            {geo.keep.map((p) => (
              <text key={p} x={geo.x(p)} y={height - 10} textAnchor="middle">
                {priceText(p)}
              </text>
            ))}
          </g>
          {midPrice !== null && geo.midText ? <LabelPlate x={geo.x(midPrice)} y={height - 10} anchor="middle" text={geo.midText} style={TICK_STYLE} fill="var(--a-fg)" plate="var(--a-inset)" /> : null}
          {/* spread: a dimension line between the best prices */}
          {spread !== null && bestBid !== null && bestAsk !== null ? <SpreadLine x0={geo.x(bestBid)} x1={geo.x(bestAsk)} y={PAD.top - 14} text={`spread ${priceText(spread)}`} width={width - PAD.right} /> : null}
          {/* an empty side says so */}
          {bidSteps.length === 0 ? <LabelPlate x={(PAD.left + geo.x(midPrice ?? (geo.lo + geo.hi) / 2)) / 2} y={(PAD.top + geo.y(0)) / 2} anchor="middle" text="No resting bids" style={VALUE_STYLE} fill="var(--a-fg-2)" plate="var(--a-inset)" /> : null}
          {askSteps.length === 0 ? <LabelPlate x={(width - PAD.right + geo.x(midPrice ?? (geo.lo + geo.hi) / 2)) / 2} y={(PAD.top + geo.y(0)) / 2} anchor="middle" text="No resting asks" style={VALUE_STYLE} fill="var(--a-fg-2)" plate="var(--a-inset)" /> : null}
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

function SpreadLine({ x0, x1, y, text, width }: { x0: number; x1: number; y: number; text: string; width: number }) {
  const w = textWidth(text, TICK_STYLE);
  const mid = (x0 + x1) / 2;
  // the label sits over the dimension line when it fits between its ends, else beside it on the free side
  const inside = x1 - x0 > w + 12;
  const tx = inside ? mid : x1 + 8 + w <= width ? x1 + 8 : x0 - 8;
  const anchor = inside ? 'middle' : x1 + 8 + w <= width ? 'start' : 'end';
  return (
    <g>
      <path d={`M${crisp(x0)} ${y - 4}V${y + 4}M${crisp(x1)} ${y - 4}V${y + 4}M${x0} ${crisp(y)}H${x1}`} stroke="var(--a-fg-2)" strokeWidth={1} fill="none" />
      <LabelPlate x={tx} y={y + 4} anchor={anchor} text={text} style={TICK_STYLE} fill="var(--a-fg-2)" plate="var(--a-surface)" />
    </g>
  );
}
