/**
 * Where the money of one settled series went (docs/DESIGN.md §3.3): from 1024 px a flow in three
 * columns — paid into escrow by the buyers, delivered as metered by each seller, and paid out (to the
 * sellers after their fee, back to the buyers). Light ribbons outlined in the control edge colour (3:1); the undelivered
 * part a caution hatch; the imbalance taken from the sellers' collateral solid caution; Assurance Fund
 * cover dashed caution. No magenta. Below 1024 px one split bar per seller. The drawing is `role="img"`
 * with the whole story as one sentence; props are plain numbers so pages wire real settlement data.
 */
import { useId, useMemo } from 'react';
import { cx } from './classes.js';
import { LabelPlate } from './LabelPlate.js';
import { NAME_STYLE, textWidth, TICK_STYLE } from './text.js';
import { useElementWidth, useFontsReady } from './useMeasure.js';

export interface FlowBuyer {
  readonly id: string;
  readonly name: string;
  /** What the buyer paid into escrow (tUSDC). */
  readonly notional: number;
  readonly lots: number;
}

export interface FlowSeller {
  readonly id: string;
  readonly name: string;
  /** Notional the seller sold (tUSDC). */
  readonly notional: number;
  /** Delivered share in basis points (10,000 = all of it). */
  readonly deliveredBps: number;
  /** Paid to the seller after its fee. */
  readonly payout: number;
  readonly sellerFee: number;
  /** Undelivered notional back to the buyers. */
  readonly refund: number;
  /** The imbalance payment to the buyers for the shortfall. */
  readonly imbalance: number;
  /** Part of the imbalance taken from the seller's collateral. */
  readonly slashed: number;
  /** Part of the imbalance the Assurance Fund paid. */
  readonly cover: number;
}

export interface FlowLink {
  readonly buyer: string;
  readonly seller: string;
  readonly notional: number;
}

export interface SettlementFlowProps {
  /** What settled ("DGT.G4.EUW.D0.D.2026-12-02"). */
  readonly title: string;
  readonly buyers: readonly FlowBuyer[];
  readonly sellers: readonly FlowSeller[];
  readonly links: readonly FlowLink[];
  readonly moneyText: (v: number) => string;
  readonly className?: string | undefined;
}

// ── Totals and layout (pure) ──────────────────────────────────────────────────────────────────────

export interface FlowTotals {
  readonly escrow: number;
  readonly delivered: number;
  readonly undelivered: number;
  readonly paidToSellers: number;
  readonly fees: number;
  readonly refund: number;
  readonly imbalance: number;
  readonly slashed: number;
  readonly cover: number;
  readonly backToBuyers: number;
}

const sum = (xs: readonly number[]): number => xs.reduce((s, v) => s + (Number.isFinite(v) ? v : 0), 0);

export function flowTotals(buyers: readonly FlowBuyer[], sellers: readonly FlowSeller[]): FlowTotals {
  const paidToSellers = sum(sellers.map((s) => s.payout));
  const fees = sum(sellers.map((s) => s.sellerFee));
  const refund = sum(sellers.map((s) => s.refund));
  const imbalance = sum(sellers.map((s) => s.imbalance));
  return {
    escrow: sum(buyers.map((b) => b.notional)),
    delivered: paidToSellers + fees,
    undelivered: refund,
    paidToSellers,
    fees,
    refund,
    imbalance,
    slashed: sum(sellers.map((s) => s.slashed)),
    cover: sum(sellers.map((s) => s.cover)),
    backToBuyers: refund + imbalance,
  };
}

export interface FlowNode {
  readonly key: string;
  readonly x: number;
  readonly y: number;
  readonly h: number;
}

export interface FlowRibbon {
  readonly key: string;
  readonly kind: 'paid' | 'delivered' | 'short' | 'collateral' | 'cover';
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  /** Thickness (px). */
  readonly h: number;
  readonly value: number;
}

export interface SankeyLayout {
  readonly columns: { readonly a: number; readonly b: number; readonly c: number; readonly bar: number };
  readonly buyers: readonly FlowNode[];
  readonly sellers: readonly (FlowNode & { readonly deliveredH: number })[];
  readonly collateral: FlowNode | null;
  readonly fund: FlowNode | null;
  readonly paid: FlowNode & { readonly feeH: number };
  readonly back: FlowNode;
  readonly ribbons: readonly FlowRibbon[];
  readonly height: number;
  /** px per unit of money. */
  readonly scale: number;
}

/**
 * Node and ribbon geometry for a width. Heights are proportional to money (`bandHeight` px for the
 * escrow column); ribbons leave and enter their nodes stacked in order, so every node's ribbons add up
 * to its height.
 */
export function sankeyLayout(buyers: readonly FlowBuyer[], sellers: readonly FlowSeller[], links: readonly FlowLink[], width: number, opts: { bandHeight?: number; gap?: number; top?: number; leftLabel?: number; rightLabel?: number } = {}): SankeyLayout {
  const t = flowTotals(buyers, sellers);
  const bandHeight = opts.bandHeight ?? 300;
  const gap = opts.gap ?? 18;
  const top = opts.top ?? 40;
  const bar = 12;
  const a = opts.leftLabel ?? 200;
  const c = Math.max(a + 300, width - (opts.rightLabel ?? 230));
  const b = Math.round((a + c) / 2 - bar / 2);
  const scale = t.escrow > 0 ? bandHeight / Math.max(t.escrow, sum(sellers.map((s) => s.notional))) : 0;
  const hOf = (v: number): number => Math.max(v > 0 ? 1.5 : 0, v * scale);

  let y = top;
  const buyerNodes: FlowNode[] = buyers.map((bu) => {
    const n = { key: bu.id, x: a, y, h: hOf(bu.notional) };
    y += n.h + gap;
    return n;
  });
  y = top;
  const sellerNodes = sellers.map((s) => {
    const h = hOf(s.notional);
    const deliveredH = Math.min(h, hOf((s.notional * Math.min(10_000, Math.max(0, s.deliveredBps))) / 10_000));
    const n = { key: s.id, x: b, y, h, deliveredH };
    y += h + gap;
    return n;
  });
  const sellersBottom = y - gap;
  const collateralH = hOf(t.slashed);
  const coverH = hOf(t.cover);
  const collateral = t.slashed > 0 ? { key: 'collateral', x: b, y: sellersBottom + 34, h: collateralH } : null;
  const fund = t.cover > 0 ? { key: 'fund', x: b, y: (collateral ? collateral.y + collateral.h : sellersBottom) + 34, h: coverH } : null;

  const paidH = sum(sellerNodes.map((n) => n.deliveredH));
  const feeH = Math.min(paidH, hOf(t.fees));
  const paid = { key: 'paid', x: c, y: top, h: paidH, feeH };
  const shortH = sum(sellerNodes.map((n) => n.h - n.deliveredH));
  const backH = shortH + collateralH + coverH;
  const backY = Math.max(top + paidH + gap * 2, (fund ? fund.y + fund.h : collateral ? collateral.y + collateral.h : sellersBottom) - backH);
  const back = { key: 'back', x: c, y: backY, h: backH };

  const ribbons: FlowRibbon[] = [];
  // buyers to sellers: leave each buyer in seller order, enter each seller in buyer order
  const outCursor = new Map(buyerNodes.map((n) => [n.key, n.y]));
  const inCursor = new Map(sellerNodes.map((n) => [n.key, n.y]));
  const sellerIndex = new Map(sellers.map((s, i) => [s.id, i]));
  const buyerIndex = new Map(buyers.map((bu, i) => [bu.id, i]));
  const ordered = [...links].filter((l) => sellerIndex.has(l.seller) && buyerIndex.has(l.buyer)).sort((p, q) => buyerIndex.get(p.buyer)! - buyerIndex.get(q.buyer)! || sellerIndex.get(p.seller)! - sellerIndex.get(q.seller)!);
  const byIn = [...ordered].sort((p, q) => sellerIndex.get(p.seller)! - sellerIndex.get(q.seller)! || buyerIndex.get(p.buyer)! - buyerIndex.get(q.buyer)!);
  const inY = new Map<FlowLink, number>();
  for (const l of byIn) {
    const yy = inCursor.get(l.seller)!;
    inY.set(l, yy);
    inCursor.set(l.seller, yy + hOf(l.notional));
  }
  for (const l of ordered) {
    const y0 = outCursor.get(l.buyer)!;
    const h = hOf(l.notional);
    outCursor.set(l.buyer, y0 + h);
    ribbons.push({ key: `ab-${l.buyer}-${l.seller}`, kind: 'paid', x0: a + bar, y0, x1: b, y1: inY.get(l)!, h, value: l.notional });
  }
  // sellers to the outcomes
  let paidCursor = paid.y;
  let backCursor = back.y;
  sellerNodes.forEach((n, i) => {
    const s = sellers[i]!;
    if (n.deliveredH > 0) {
      ribbons.push({ key: `bc-${n.key}`, kind: 'delivered', x0: b + bar, y0: n.y, x1: c, y1: paidCursor, h: n.deliveredH, value: s.payout + s.sellerFee });
      paidCursor += n.deliveredH;
    }
  });
  sellerNodes.forEach((n, i) => {
    const s = sellers[i]!;
    const shortH = n.h - n.deliveredH;
    if (shortH > 0.25) {
      ribbons.push({ key: `bs-${n.key}`, kind: 'short', x0: b + bar, y0: n.y + n.deliveredH, x1: c, y1: backCursor, h: shortH, value: s.refund });
      backCursor += shortH;
    }
  });
  if (collateral) {
    ribbons.push({ key: 'col', kind: 'collateral', x0: b + bar, y0: collateral.y, x1: c, y1: backCursor, h: collateral.h, value: t.slashed });
    backCursor += collateral.h;
  }
  if (fund) {
    ribbons.push({ key: 'fund', kind: 'cover', x0: b + bar, y0: fund.y, x1: c, y1: backCursor, h: fund.h, value: t.cover });
    backCursor += fund.h;
  }
  const height = Math.max(back.y + back.h, fund ? fund.y + fund.h : 0, collateral ? collateral.y + collateral.h : 0, sellersBottom, y) + 56;
  return { columns: { a, b, c, bar }, buyers: buyerNodes, sellers: sellerNodes, collateral, fund, paid, back, ribbons, height, scale };
}

/** A ribbon between two vertical bars: a band with curved edges. */
export function ribbonPath(r: FlowRibbon): string {
  const xm = (r.x0 + r.x1) / 2;
  return `M${r.x0} ${r.y0}C${xm} ${r.y0} ${xm} ${r.y1} ${r.x1} ${r.y1}L${r.x1} ${r.y1 + r.h}C${xm} ${r.y1 + r.h} ${xm} ${r.y0 + r.h} ${r.x0} ${r.y0 + r.h}Z`;
}

const pct = (bps: number): string => (bps / 100).toFixed(2);
const shortPct = (bps: number): string => String(Math.round((10_000 - bps) / 100));

/** "82.00% delivered · 18% short" (or "100.00% delivered"). */
export function deliveredWords(bps: number): string {
  return bps >= 10_000 ? `${pct(Math.min(bps, 10_000))}% delivered` : `${pct(bps)}% delivered · ${shortPct(bps)}% short`;
}

/** The flow as one sentence. */
export function flowSentence(title: string, buyers: readonly FlowBuyer[], sellers: readonly FlowSeller[], money: (v: number) => string): string {
  const t = flowTotals(buyers, sellers);
  const delivered = sellers.map((s) => `${s.name} ${pct(s.deliveredBps)}%`).join(', ');
  const fund = t.cover > 0 ? `the Assurance Fund paid ${money(t.cover)}` : 'the Assurance Fund paid nothing';
  return `Settlement of ${title}: buyers paid ${money(t.escrow)} into escrow; delivered as metered: ${delivered}; sellers were paid ${money(t.paidToSellers)} after ${money(t.fees)} of fees; buyers got ${money(t.backToBuyers)} back, ${money(t.refund)} undelivered and ${money(t.imbalance)} of imbalance, ${money(t.slashed)} of it from the sellers' collateral; ${fund}.`;
}

// ── Component ─────────────────────────────────────────────────────────────────────────────────────

const SANKEY_MIN = 880;

export function SettlementFlow({ title, buyers, sellers, links, moneyText, className }: SettlementFlowProps) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const fonts = useFontsReady();
  const hatch = useId().replace(/:/g, '');
  const totals = flowTotals(buyers, sellers);
  const sentence = flowSentence(title, buyers, sellers, moneyText);
  const wide = width >= SANKEY_MIN;
  const layout = useMemo(() => {
    if (!wide) return null;
    const leftLabel = Math.max(170, ...buyers.map((b) => Math.max(textWidth(b.name, NAME_STYLE), textWidth(`${moneyText(b.notional)} · ${b.lots} lots`, TICK_STYLE)) + 28));
    return sankeyLayout(buyers, sellers, links, width, { leftLabel: Math.min(leftLabel, 260), rightLabel: 250 });
  }, [wide, buyers, sellers, links, width, moneyText, fonts]);

  return (
    <div ref={ref} className={cx('min-w-0', className)}>
      {layout ? (
        <svg width={width} height={layout.height} role="img" aria-label={sentence} className="block">
          <defs>
            <pattern id={`${hatch}-h`} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="5" height="5" fill="var(--a-caution-wash)" />
              <line x1="0" y1="0" x2="0" y2="5" stroke="var(--a-caution-mark)" strokeWidth="1.4" />
            </pattern>
          </defs>
          {/* column heads */}
          <g className="font-mono" fontSize={11} fontWeight={500} letterSpacing="0.08em" fill="var(--a-fg-3)">
            <text x={layout.columns.a + layout.columns.bar} y={20} textAnchor="end">
              PAID INTO ESCROW
            </text>
            <text x={layout.columns.b} y={20}>
              DELIVERED, AS METERED
            </text>
            <text x={layout.columns.c} y={20}>
              WHERE THE MONEY WENT
            </text>
          </g>
          {/* ribbons */}
          {layout.ribbons.map((r) => (
            <path
              key={r.key}
              d={ribbonPath(r)}
              fill={r.kind === 'paid' ? 'var(--a-inset)' : r.kind === 'delivered' ? 'var(--a-rule-2)' : r.kind === 'short' ? `url(#${hatch}-h)` : r.kind === 'collateral' ? 'var(--a-caution-mark)' : 'none'}
              stroke={r.kind === 'cover' ? 'var(--a-caution)' : r.kind === 'short' || r.kind === 'collateral' ? 'var(--a-caution-mark)' : 'var(--a-edge)'}
              strokeWidth={r.kind === 'cover' ? 1.25 : r.kind === 'short' ? 0.75 : r.kind === 'collateral' ? 0 : 1}
              strokeDasharray={r.kind === 'cover' ? '4 3' : undefined}
            />
          ))}
          {/* nodes */}
          {layout.buyers.map((n) => (
            <rect key={n.key} x={n.x} y={n.y} width={layout.columns.bar} height={n.h} fill="var(--a-fg)" />
          ))}
          {layout.sellers.map((n) => (
            <g key={n.key}>
              <rect x={n.x} y={n.y} width={layout.columns.bar} height={n.deliveredH} fill="var(--a-fg)" />
              {n.h - n.deliveredH > 0.25 ? <rect x={n.x} y={n.y + n.deliveredH} width={layout.columns.bar} height={n.h - n.deliveredH} fill={`url(#${hatch}-h)`} stroke="var(--a-caution-mark)" strokeWidth={1} /> : null}
            </g>
          ))}
          {layout.collateral ? <rect x={layout.collateral.x} y={layout.collateral.y} width={layout.columns.bar} height={layout.collateral.h} fill="var(--a-caution-mark)" /> : null}
          {layout.fund ? <rect x={layout.fund.x} y={layout.fund.y} width={layout.columns.bar} height={layout.fund.h} fill="var(--a-surface)" stroke="var(--a-caution)" strokeWidth={1.25} strokeDasharray="4 3" /> : null}
          <rect x={layout.paid.x} y={layout.paid.y} width={layout.columns.bar} height={Math.max(0, layout.paid.h - layout.paid.feeH)} fill="var(--a-fg)" />
          {layout.paid.feeH > 0 ? <rect x={layout.paid.x} y={layout.paid.y + layout.paid.h - layout.paid.feeH} width={layout.columns.bar} height={layout.paid.feeH} fill="var(--a-fg-3)" /> : null}
          {layout.back.h > 0 ? <rect x={layout.back.x} y={layout.back.y} width={layout.columns.bar} height={layout.back.h} fill="var(--a-caution-mark)" /> : null}
          {/* buyer labels, left of their bars */}
          {layout.buyers.map((n, i) => {
            const b = buyers[i]!;
            return (
              <g key={`l-${n.key}`}>
                <text x={n.x - 12} y={n.y + 13} textAnchor="end" className="font-sans" fontSize={13} fontWeight={600} fill="var(--a-fg)">
                  {b.name}
                </text>
                <text x={n.x - 12} y={n.y + 29} textAnchor="end" className="font-mono" fontSize={11} fill="var(--a-fg-3)">
                  {`${moneyText(b.notional)} · ${b.lots} ${b.lots === 1 ? 'lot' : 'lots'}`}
                </text>
              </g>
            );
          })}
          {/* seller labels, right of their bars, on plates over the ribbons */}
          {layout.sellers.map((n, i) => {
            const s = sellers[i]!;
            const short = s.deliveredBps < 10_000;
            return (
              <g key={`s-${n.key}`}>
                <LabelPlate x={n.x + layout.columns.bar + 10} y={n.y + 13} text={s.name} style={NAME_STYLE} fill="var(--a-fg)" plate="var(--a-ground)" />
                <LabelPlate x={n.x + layout.columns.bar + 10} y={n.y + 31} text={deliveredWords(s.deliveredBps)} style={TICK_STYLE} fill={short ? 'var(--a-caution)' : 'var(--a-fg-3)'} plate="var(--a-ground)" />
              </g>
            );
          })}
          {layout.collateral ? (
            <g>
              <text x={layout.collateral.x - 12} y={layout.collateral.y + 13} textAnchor="end" className="font-sans" fontSize={13} fontWeight={600} fill="var(--a-fg)">
                {"Sellers' collateral"}
              </text>
              <text x={layout.collateral.x - 12} y={layout.collateral.y + 29} textAnchor="end" className="font-mono" fontSize={11} fill="var(--a-caution)">
                {`imbalance ${moneyText(totals.slashed)}`}
              </text>
            </g>
          ) : null}
          {layout.fund ? (
            <text x={layout.fund.x - 12} y={layout.fund.y + 12} textAnchor="end" className="font-mono" fontSize={11} fill="var(--a-caution)">
              {`Assurance Fund cover ${moneyText(totals.cover)}`}
            </text>
          ) : (
            <text x={layout.columns.b - 12} y={(layout.collateral ? layout.collateral.y + layout.collateral.h : layout.back.y + layout.back.h) + 30} textAnchor="end" className="font-mono" fontSize={11} fill="var(--a-fg-3)">
              Assurance Fund paid nothing
            </text>
          )}
          {/* outcomes */}
          <Outcome x={layout.paid.x + layout.columns.bar + 16} y={layout.paid.y} title="Paid to sellers" figure={moneyText(totals.paidToSellers)} lines={['for what arrived,', `after ${moneyText(totals.fees)} of seller fees`]} />
          {totals.backToBuyers > 0 ? (
            <Outcome
              x={layout.back.x + layout.columns.bar + 16}
              y={Math.max(layout.back.y, layout.paid.y + 112)}
              title="Back to buyers"
              figure={moneyText(totals.backToBuyers)}
              lines={[`${moneyText(totals.refund)} undelivered`, `${moneyText(totals.imbalance)} imbalance`, ...(totals.cover > 0 ? [`${moneyText(totals.cover)} of it from the Fund`] : [])]}
            />
          ) : null}
        </svg>
      ) : (
        <SettlementBars buyers={buyers} sellers={sellers} links={links} moneyText={moneyText} sentence={sentence} totals={totals} measured={width > 0} />
      )}
    </div>
  );
}

function Outcome({ x, y, title, figure, lines }: { x: number; y: number; title: string; figure: string; lines: readonly string[] }) {
  return (
    <g>
      <text x={x} y={y + 14} className="font-sans" fontSize={13} fontWeight={600} fill="var(--a-fg)">
        {title}
      </text>
      <text x={x} y={y + 50} className="font-display" fontSize={32} fontWeight={600} letterSpacing="-0.025em" fill="var(--a-fg)">
        {figure}
      </text>
      {lines.map((l, i) => (
        <text key={i} x={x} y={y + 72 + i * 16} className="font-mono" fontSize={11} fill="var(--a-fg-3)">
          {l}
        </text>
      ))}
    </g>
  );
}

/** Below 1024 px: one split bar per seller, then the two totals. */
function SettlementBars({
  buyers,
  sellers,
  links,
  moneyText,
  sentence,
  totals,
  measured,
}: {
  buyers: readonly FlowBuyer[];
  sellers: readonly FlowSeller[];
  links: readonly FlowLink[];
  moneyText: (v: number) => string;
  sentence: string;
  totals: FlowTotals;
  measured: boolean;
}) {
  const names = new Map(buyers.map((b) => [b.id, b.name]));
  return (
    <div className={cx(!measured && 'min-h-40')}>
      <p className="sr-only">{sentence}</p>
      <ul className="space-y-5">
        {sellers.map((s) => {
          const short = s.deliveredBps < 10_000;
          const to = links.filter((l) => l.seller === s.id).map((l) => names.get(l.buyer) ?? l.buyer);
          const delivered = Math.min(100, Math.max(0, s.deliveredBps / 100));
          return (
            <li key={s.id}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <p className="text-ui font-semibold text-fg">{s.name}</p>
                <p className={cx('font-mono text-label', short ? 'text-caution' : 'text-fg-3')}>{deliveredWords(s.deliveredBps)}</p>
              </div>
              <p className="mt-0.5 text-caption text-fg-3">
                {to.length > 0 ? `to ${to.join(', ')} · ` : ''}
                {moneyText(s.notional)} in escrow
              </p>
              <div aria-hidden="true" className="mt-2 flex h-2.5 overflow-hidden rounded-xs bg-inset">
                <span className="bg-fg" style={{ width: `${delivered}%` }} />
                {short ? <span className="border-l border-surface bg-caution-mark" style={{ width: `${100 - delivered}%` }} /> : null}
              </div>
              <p className="mt-1.5 flex flex-wrap justify-between gap-x-3 font-mono text-label text-fg-3">
                <span>seller paid {moneyText(s.payout)}</span>
                <span className={short ? 'text-caution' : undefined}>{short ? `buyers got ${moneyText(s.refund + s.imbalance)} back` : 'nothing to refund'}</span>
              </p>
              {short && (s.slashed > 0 || s.cover > 0) ? (
                <p className="mt-0.5 font-mono text-label text-fg-3">
                  imbalance {moneyText(s.imbalance)}: {moneyText(s.slashed)} from collateral
                  {s.cover > 0 ? `, ${moneyText(s.cover)} from the Assurance Fund` : ''}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
      <dl className="mt-5 grid grid-cols-2 gap-4 border-t border-rule pt-4">
        <div>
          <dt className="type-label text-fg-3">Paid to sellers</dt>
          <dd className="type-figure mt-1 text-fig-m text-fg sm:text-fig-l">{moneyText(totals.paidToSellers)}</dd>
        </div>
        <div>
          <dt className="type-label text-fg-3">Back to buyers</dt>
          <dd className="type-figure mt-1 text-fig-m text-fg sm:text-fig-l">{moneyText(totals.backToBuyers)}</dd>
        </div>
      </dl>
    </div>
  );
}
