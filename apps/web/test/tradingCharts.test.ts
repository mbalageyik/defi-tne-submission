/**
 * Geometry of the trading team's charts (docs/DESIGN.md §3.3, §6.1, §6.3): every label of the depth chart
 * stays inside its svg (the spread label, the price ticks at the edges) and clear of the others, at the
 * widths the series page gives it (271 px at 1280, 316 px at 1440 and on phones); with one side of the
 * book empty the scale centres on the other side's best price and the "No resting …" plate sits in the
 * empty half, clear of the drawn area; the candle chart's hour ticks never cross the svg's edge; and the
 * compact time rail keeps its 56 px, putting the now plate on the line, or shortened, before it would
 * need a row of its own.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { timeTickLabels } from '../src/components/atlas/CandleChart.js';
import { DEPTH_PAD, depthLayout, depthSteps, type DepthLevel, type DepthText } from '../src/components/atlas/DepthChart.js';
import { boxesOverlap } from '../src/components/atlas/LabelPlate.js';
import { estimateTextWidth, LABEL_STYLE, TICK_STYLE, VALUE_STYLE } from '../src/components/atlas/text.js';
import { placeCompactNowPlate, railGeometry, type RailStation } from '../src/components/atlas/TimeRail.js';

const price = (v: number): string => `$${v.toFixed(3)}`;
const HEIGHT = 220;

function layout(bids: readonly DepthLevel[], asks: readonly DepthLevel[], width: number) {
  const g = depthLayout({ bids: depthSteps(bids, 'bid'), asks: depthSteps(asks, 'ask'), width, height: HEIGHT, priceText: price, measure: estimateTextWidth });
  assert.ok(g, 'a layout');
  return g;
}

function assertInside(texts: readonly DepthText[], width: number, what: string): void {
  for (const t of texts) {
    assert.ok(t.box.x >= 0, `${what}: "${t.text}" starts at ${t.box.x.toFixed(1)}, left of the svg`);
    assert.ok(t.box.x + t.box.w <= width, `${what}: "${t.text}" ends at ${(t.box.x + t.box.w).toFixed(1)}, right of the svg (${width})`);
    assert.ok(t.box.y >= 0 && t.box.y + t.box.h <= HEIGHT, `${what}: "${t.text}" leaves the svg vertically`);
  }
}

function assertApart(texts: readonly DepthText[], what: string): void {
  for (let i = 0; i < texts.length; i++)
    for (let j = i + 1; j < texts.length; j++) assert.ok(!boxesOverlap(texts[i]!.box, texts[j]!.box), `${what}: "${texts[i]!.text}" overlaps "${texts[j]!.text}"`);
}

/** Books of the shapes the review found clipped: a wide spread with the best bid near the left, deep sides, one level a side. */
const BOOKS: Record<string, { bids: DepthLevel[]; asks: DepthLevel[] }> = {
  'wide spread, best bid near the left (series 39)': { bids: [{ price: 4.8, lots: 10 }], asks: [{ price: 4.82, lots: 20 }, { price: 4.83, lots: 12 }] },
  'tight spread, deep sides (series 36)': {
    bids: [{ price: 4.81, lots: 4 }, { price: 4.8, lots: 6 }, { price: 4.79, lots: 2 }],
    asks: [{ price: 4.825, lots: 6 }, { price: 4.83, lots: 4 }, { price: 4.85, lots: 2 }],
  },
  'one level a side': { bids: [{ price: 2.44, lots: 3 }], asks: [{ price: 2.455, lots: 3 }] },
  'a far ask': { bids: [{ price: 4.83, lots: 10 }, { price: 4.835, lots: 4 }], asks: [{ price: 4.87, lots: 4 }, { price: 4.875, lots: 6 }, { price: 4.88, lots: 10 }] },
};

describe('depth chart labels', () => {
  for (const width of [271, 316, 704]) {
    for (const [name, book] of Object.entries(BOOKS)) {
      it(`keeps every label inside the svg and apart at ${width} px: ${name}`, () => {
        const g = layout(book.bids, book.asks, width);
        assertInside(g.texts, width, name);
        assertApart(g.texts, name);
        // the spread label stays left of the lot axis, where "lots" and the lot ticks are
        const spread = g.texts.find((t) => t.kind === 'spread');
        assert.ok(spread, 'a spread label');
        assert.ok(spread.box.x + spread.box.w <= width - DEPTH_PAD.right, `"${spread.text}" runs into the lot axis`);
        assert.ok(g.texts.some((t) => t.kind === 'price'), 'at least one price tick');
      });
    }
  }

  it('anchors a price tick inwards where a centred label would cross the edge', () => {
    const g = layout([{ price: 4.8, lots: 6 }, { price: 4.6, lots: 4 }], [], 316);
    const ticks = g.texts.filter((t) => t.kind === 'price');
    assert.ok(ticks.length >= 1);
    for (const t of ticks) {
      const w = estimateTextWidth(t.text, TICK_STYLE);
      if (t.anchor === 'middle') assert.ok(t.x - w / 2 >= 0 && t.x + w / 2 <= 316);
      else assert.ok(t.anchor === 'start' ? t.x >= 0 : t.x <= 316);
    }
  });
});

describe('depth chart with one side empty', () => {
  for (const width of [271, 316]) {
    it(`centres on the best bid and says "No resting asks" in the empty right half (${width} px)`, () => {
      const g = layout([{ price: 4.8, lots: 8 }, { price: 4.78, lots: 4 }, { price: 4.87, lots: 5 }], [], width);
      const plotL = DEPTH_PAD.left;
      const plotR = width - DEPTH_PAD.right;
      const bestBidX = g.x(4.87);
      assert.ok(Math.abs(bestBidX - (plotL + plotR) / 2) < 1, 'the best bid sits in the middle of the plot');
      assert.equal(g.midPrice, null, 'no mid without both sides');
      const plate = g.texts.find((t) => t.kind === 'empty');
      assert.ok(plate);
      assert.equal(plate.text, 'No resting asks');
      assert.ok(g.areas.bid && !g.areas.ask);
      assert.ok(plate.box.x >= g.areas.bid[1], `the plate (from ${plate.box.x.toFixed(1)}) starts right of the bid area (to ${g.areas.bid[1].toFixed(1)})`);
      assert.ok(plate.box.x + plate.box.w <= plotR, 'and ends inside the plot');
      assertInside(g.texts, width, 'one-sided');
      assertApart(g.texts, 'one-sided');
      assert.equal(g.spread, null);
    });

    it(`mirrors it with no bids: "No resting bids" left of the asks (${width} px)`, () => {
      const g = layout([], [{ price: 2.46, lots: 2 }, { price: 2.48, lots: 9 }], width);
      const plate = g.texts.find((t) => t.kind === 'empty');
      assert.ok(plate && g.areas.ask && !g.areas.bid);
      assert.equal(plate.text, 'No resting bids');
      assert.ok(plate.box.x + plate.box.w <= g.areas.ask[0], 'the plate ends left of the ask area');
      assert.ok(plate.box.x >= 0);
      assertInside(g.texts, width, 'no bids');
    });
  }

  it('draws nothing without orders or width', () => {
    assert.equal(depthLayout({ bids: [], asks: [], width: 300, height: HEIGHT, priceText: price }), null);
    assert.equal(depthLayout({ bids: depthSteps([{ price: 1, lots: 1 }], 'bid'), asks: [], width: 0, height: HEIGHT, priceText: price }), null);
    assert.ok(estimateTextWidth('No resting asks', VALUE_STYLE) + 8 < (271 - DEPTH_PAD.left - DEPTH_PAD.right) / 2, 'the plate fits the narrowest half');
  });
});

describe('candle chart hour ticks', () => {
  const t0 = Date.UTC(2026, 11, 6, 6) / 1000; // 06:00, a 6-hour tick at the very left of the plot
  it('anchors the first and last tick inwards so no label crosses the svg edge', () => {
    for (const width of [271, 316, 520]) {
      const x = (t: number): number => 4 + ((t - t0) / 3_600) * ((width - 68) / 12);
      const labels = timeTickLabels([t0, t0 + 6 * 3_600, t0 + 12 * 3_600], x, width, (s) => estimateTextWidth(s, TICK_STYLE));
      for (const l of labels) {
        const x0 = l.anchor === 'start' ? l.at : l.anchor === 'end' ? l.at - l.width : l.at - l.width / 2;
        assert.ok(x0 >= 0 && x0 + l.width <= width, `"${l.text}" at ${width} px spans ${x0.toFixed(1)}..${(x0 + l.width).toFixed(1)}`);
      }
      assert.equal(labels[0]!.anchor, 'start', 'the 06:00 tick at the left edge starts there');
      assert.equal(labels[1]!.anchor, 'middle');
    }
  });
});

describe('compact time rail', () => {
  const HOUR = 3_600;
  const start = Date.UTC(2026, 11, 6, 13) / 1000;
  const stations = (finalized: boolean, now: number): RailStation[] => [
    { key: 'trading', label: 'Trading', at: Math.min(now, start) - HOUR, when: 'until 13:00' },
    { key: 'delivery', label: 'Delivery', at: start, until: start + HOUR, when: '13:00–14:00' },
    { key: 'reports', label: 'Reports', at: start + HOUR, until: start + 2 * HOUR, when: 'by 15:00' },
    finalized ? { key: 'settled', label: 'Settled', at: Math.min(start + 2 * HOUR, now), when: 'finalized' } : { key: 'settlement', label: 'Settlement', at: start + 2 * HOUR, when: 'from 15:00' },
  ];
  const place = (st: RailStation[], now: number, width: number) => {
    const textWidths = st.map((s) => Math.max(estimateTextWidth(s.label, LABEL_STYLE), estimateTextWidth(s.when ?? '', TICK_STYLE)) + 8);
    const g = railGeometry(st, now, width, { textWidths, gap: 18 })!;
    assert.ok(g, 'the rail fits');
    const above = st.map((s, i) => ({ x0: g.xs[i]! - 7, x1: g.xs[i]! - 7 + estimateTextWidth(s.label, LABEL_STYLE) }));
    const below = st.map((s, i) => ({ x0: g.xs[i]! - 7, x1: g.xs[i]! - 7 + estimateTextWidth(s.when ?? '', TICK_STYLE) }));
    const rings = [...g.xs.map((x) => ({ x0: x - 9, x1: x + 9 })), ...g.breaks.map((b) => ({ x0: b.x - 9, x1: b.x + 9 }))];
    const full = estimateTextWidth('Now · 13:10 UTC', { face: 'sans', size: 12, weight: 600 }) + 8;
    const short = estimateTextWidth('13:10 UTC', { face: 'sans', size: 12, weight: 600 }) + 8;
    return { g, rings, spot: placeCompactNowPlate(g.nowX, { full, short }, above, below, rings, width), full, short, above, below };
  };

  for (const width of [540, 792, 866]) {
    it(`stays in its 56 px while a series delivers and once it is finalized (${width} px)`, () => {
      for (const [finalized, now] of [
        [false, start + 600],
        [true, start + 24 * HOUR],
      ] as const) {
        const { spot, rings, full, short, above, below } = place(stations(finalized, now), now, width);
        assert.notEqual(spot.row, 'top', `no row of its own (${finalized ? 'finalized' : 'delivering'})`);
        const w = spot.short ? short : full;
        const box = { x0: spot.x, x1: spot.x + w };
        assert.ok(box.x0 >= 0 && box.x1 <= width, 'inside the rail');
        const clear = (list: readonly { x0: number; x1: number }[]) => list.every((l) => box.x1 <= l.x0 || box.x0 >= l.x1);
        if (spot.row === 'line') assert.ok(clear(rings), 'never on a station ring or a break');
        if (spot.row === 'above') assert.ok(clear(above), 'never on a phase label');
        if (spot.row === 'below') assert.ok(clear(below), 'never on a time');
      }
    });
  }

  it('keeps the full plate in the label row when it fits there', () => {
    const now = start - 2_400; // trading, 40 min before delivery
    const { spot } = place(stations(false, now), now, 866);
    assert.equal(spot.row, 'above');
    assert.equal(spot.short, false);
  });
});
