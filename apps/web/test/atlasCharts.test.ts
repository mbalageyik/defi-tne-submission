/**
 * The arithmetic of the Atlas charts (docs/DESIGN.md §3.3, §6.3): scales and round ticks, tick labels
 * at least 8 px apart whichever way the axis runs, hour ticks at least 64 px apart, plates that stack
 * instead of overlapping, hollow up and filled down candles at 3:1 or more on the night panel, depth
 * steps, the hour in progress and the peak, step segments with carried values and gaps, Sankey totals
 * that add up, the time rail's positions and its now plate, the stat strip's layout, rolling digits.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { crisp, extent, hourTickText, labelsClear, linearScale, niceDomain, niceStep, niceTicks, stackPlates, thinLabels, timeTicks, brokenPath } from '../src/components/atlas/chart.js';
import { candleShape } from '../src/components/atlas/CandleChart.js';
import { depthPath, depthSteps } from '../src/components/atlas/DepthChart.js';
import { hourInProgress, peakBar } from '../src/components/atlas/HourBars.js';
import { stepSegments } from '../src/components/atlas/StepLine.js';
import { deliveredWords, flowSentence, flowTotals, ribbonPath, sankeyLayout, type FlowBuyer, type FlowLink, type FlowSeller } from '../src/components/atlas/SettlementFlow.js';
import { BREAK_AFTER, currentStation, placeNowPlate, railGeometry, type RailStation } from '../src/components/atlas/TimeRail.js';
import { stripColumns, stripLayout } from '../src/components/atlas/StatStrip.js';
import { changedFromRight } from '../src/components/atlas/RollingFigure.js';
import { contrastRatio, NIGHT, PALETTE, DAY } from '../src/components/atlas/tokens.js';
import { estimateTextWidth, TICK_STYLE } from '../src/components/atlas/text.js';
import { boxesOverlap, plateBox } from '../src/components/atlas/LabelPlate.js';

const HOUR = 3_600;

describe('scales and ticks', () => {
  it('maps a domain onto a range and back', () => {
    const s = linearScale([0, 10], [100, 0]);
    assert.equal(s(0), 100);
    assert.equal(s(10), 0);
    assert.equal(s.invert(50), 5);
    assert.equal(linearScale([3, 3], [0, 10])(3), 5);
    assert.deepEqual(extent([3, null, -1, 7, undefined, Number.NaN]), [-1, 7]);
    assert.equal(extent([null]), null);
  });

  it('picks round tick steps and covering domains', () => {
    assert.equal(niceStep(10, 5), 2);
    assert.equal(niceStep(0.06, 5), 0.02);
    assert.deepEqual(niceTicks(4.762, 4.833, 5), [4.78, 4.8, 4.82]);
    assert.deepEqual(niceTicks(0, 11, 3), [0, 5, 10]);
    const [lo, hi] = niceDomain(4.78, 4.83);
    assert.ok(lo < 4.78 && hi > 4.83);
    assert.equal(crisp(10.2), 10.5);
    assert.equal(brokenPath([[0, 0], [1, 1], null, [3, 3]]), 'M0.0 0.0L1.0 1.0M3.0 3.0');
  });

  it('thins tick labels to at least 8 px apart, whichever way the axis runs', () => {
    const labels = Array.from({ length: 30 }, (_, i) => ({ at: i * 12, width: 20 }));
    const keep = thinLabels(labels, 8);
    assert.ok(keep.length > 5 && keep.length < 30);
    assert.ok(labelsClear(keep.map((i) => labels[i]!), 8));
    // a value axis: ticks ascending in value run upwards in px
    const up = Array.from({ length: 6 }, (_, i) => ({ at: 300 - i * 46, width: 14 }));
    assert.equal(thinLabels(up, 4).length, 6);
    // a plate on the axis hides what it covers
    const hidden = thinLabels(up, 4, [[100, 130]]);
    assert.ok(hidden.length < 6);
    for (const i of hidden) assert.ok(up[i]!.at + 7 < 98 || up[i]!.at - 7 > 132);
  });

  it('puts hour ticks on whole UTC hours, at least 64 px apart', () => {
    const t0 = Date.UTC(2026, 11, 4, 10, 30) / 1000;
    const t1 = t0 + 24 * HOUR;
    for (const width of [300, 600, 1100]) {
      const ticks = timeTicks(t0, t1, width, 64);
      assert.ok(ticks.length >= 2, `${width}`);
      const px = (t: number) => ((t - t0) / (t1 - t0)) * width;
      for (let i = 1; i < ticks.length; i++) assert.ok(px(ticks[i]!) - px(ticks[i - 1]!) >= 64 - 1e-9);
      for (const t of ticks) assert.equal(t % HOUR, 0);
    }
    assert.deepEqual(timeTicks(t0, t1, 1100, 64, [6, 24]).map(hourTickText), ['12:00', '18:00', '5 Dec', '06:00']);
  });

  it('stacks value plates so that they never overlap and stay on the axis', () => {
    const ys = stackPlates([100, 104, 300], 18, 0, 200, 2);
    assert.ok(Math.abs(ys[0]! - ys[1]!) >= 20);
    assert.ok(ys.every((y) => y - 9 >= 0 && y + 9 <= 200));
    const a = plateBox(10, 50, 40, 11);
    assert.ok(boxesOverlap(a, plateBox(30, 55, 40, 11)));
    assert.ok(!boxesOverlap(a, plateBox(10, 80, 40, 11)));
  });
});

describe('candles', () => {
  const y = linearScale([4.7, 4.9], [200, 0]);

  it('draws a rise hollow and a fall filled, bodies at least 1 px', () => {
    const up = candleShape({ t: 0, o: 4.78, h: 4.81, l: 4.77, c: 4.8 }, 50, 8, y);
    const down = candleShape({ t: 0, o: 4.8, h: 4.81, l: 4.77, c: 4.78 }, 50, 8, y);
    const flat = candleShape({ t: 0, o: 4.8, h: 4.8, l: 4.8, c: 4.8 }, 50, 8, y);
    assert.equal(up.hollow, true);
    assert.equal(down.hollow, false);
    assert.equal(up.up, true);
    assert.ok(flat.body.h >= 1);
    assert.ok(up.wick.y1 < up.body.y && up.wick.y2 > up.body.y + up.body.h);
  });

  it('marks both kinds at 3:1 or more against the night panel (6:1 in fact)', () => {
    for (const ground of [NIGHT.surface, NIGHT.ground, NIGHT.inset]) {
      assert.ok(contrastRatio(NIGHT.up, ground) >= 6, `up on ${ground}`);
      assert.ok(contrastRatio(NIGHT.down, ground) >= 5.5, `down on ${ground}`);
    }
    // volume bars in the control-edge tone
    assert.ok(contrastRatio(NIGHT.edge, PALETTE['night-2']) >= 3);
    assert.ok(contrastRatio(DAY.up, DAY.surface) >= 4.5 && contrastRatio(DAY.down, DAY.surface) >= 4.5);
  });
});

describe('depth', () => {
  it('accumulates lots from the best price outwards, merging equal prices', () => {
    const bids = depthSteps([{ price: 4.77, lots: 6 }, { price: 4.79, lots: 4 }, { price: 4.79, lots: 1 }, { price: 4.785, lots: 2 }], 'bid');
    assert.deepEqual(bids, [{ price: 4.79, cumulative: 5 }, { price: 4.785, cumulative: 7 }, { price: 4.77, cumulative: 13 }]);
    const asks = depthSteps([{ price: 4.83, lots: 3 }, { price: 4.805, lots: 5 }, { price: 4.81, lots: 0 }], 'ask');
    assert.deepEqual(asks, [{ price: 4.805, cumulative: 5 }, { price: 4.83, cumulative: 8 }]);
  });

  it('draws steps, never slopes', () => {
    const d = depthPath([{ price: 1, cumulative: 2 }, { price: 2, cumulative: 5 }], (p) => p * 10, (l) => 100 - l, 40, true);
    assert.equal(d, 'M10.0 100.0L10.0 98.0L20.0 98.0L20.0 95.0L40.0 95.0L40.0 100.0Z');
    assert.equal(depthPath([], (p) => p, (l) => l, 0, false), '');
  });
});

describe('hours', () => {
  const t0 = Date.UTC(2026, 11, 5, 0) / 1000;
  const bars = Array.from({ length: 11 }, (_, i) => ({ t: t0 + i * HOUR, value: i === 6 ? 900 : i * 10 }));

  it('finds the hour in progress and the peak', () => {
    assert.equal(hourInProgress(bars, t0 + 10 * HOUR + 240), 10);
    assert.equal(hourInProgress(bars, t0 + 11 * HOUR + 1), null);
    assert.equal(peakBar(bars), 6);
    assert.equal(peakBar([{ t: 0, value: 0 }]), null);
  });
});

describe('step lines', () => {
  it('holds each value to the next period, dashes carried ones, opens gaps', () => {
    const pts = [
      { t: 0, value: 1 },
      { t: 1, value: 2, carried: true },
      { t: 2, value: null },
      { t: 3, value: 3 },
    ];
    const segs = stepSegments(pts, (t) => t * 10, (v) => 100 - v, (i) => (pts[i + 1]?.t ?? 4) * 10);
    assert.equal(segs.length, 3);
    assert.equal(segs[1]!.carried, true);
    assert.equal(segs[1]!.fromY, 99);
    assert.equal(segs[2]!.fromY, null);
    assert.deepEqual([segs[0]!.x0, segs[0]!.x1], [0, 10]);
  });
});

describe('settlement flow', () => {
  const sellers: FlowSeller[] = [
    { id: 'o', name: 'Ostrava GPU Co-op', notional: 134.14, deliveredBps: 10_000, payout: 130.12, sellerFee: 4.02, refund: 0, imbalance: 0, slashed: 0, cover: 0 },
    { id: 'k', name: 'Kestrel Labs', notional: 178.56, deliveredBps: 8_200, payout: 142.03, sellerFee: 4.39, refund: 32.14, imbalance: 12.96, slashed: 12.96, cover: 0 },
    { id: 'l', name: 'Lisbon Homelab', notional: 294.15, deliveredBps: 4_000, payout: 114.13, sellerFee: 3.53, refund: 176.49, imbalance: 71.28, slashed: 51.28, cover: 20 },
  ];
  const buyers: FlowBuyer[] = [
    { id: 'a', name: 'Atlas Robotics', notional: 134.14, lots: 15 },
    { id: 'm', name: 'Meridian Bank AI team', notional: 178.56, lots: 20 },
    { id: 'q', name: 'Kuzey Research Lab', notional: 294.15, lots: 33 },
  ];
  const links: FlowLink[] = [
    { buyer: 'a', seller: 'o', notional: 134.14 },
    { buyer: 'm', seller: 'k', notional: 178.56 },
    { buyer: 'q', seller: 'l', notional: 294.15 },
  ];

  it('adds up: escrow in, sellers paid plus fees plus refunds out, imbalance from collateral and the Fund', () => {
    const t = flowTotals(buyers, sellers);
    assert.ok(Math.abs(t.escrow - 606.85) < 1e-9);
    assert.ok(Math.abs(t.paidToSellers + t.fees + t.refund - t.escrow) < 0.02);
    assert.ok(Math.abs(t.slashed + t.cover - t.imbalance) < 1e-9);
    assert.ok(Math.abs(t.backToBuyers - (t.refund + t.imbalance)) < 1e-9);
  });

  it('lays out nodes whose ribbons add up to their heights', () => {
    const l = sankeyLayout(buyers, sellers, links, 1200);
    const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
    for (const n of l.buyers) assert.ok(Math.abs(sum(l.ribbons.filter((r) => r.kind === 'paid' && r.key.startsWith(`ab-${n.key}-`)).map((r) => r.h)) - n.h) < 1e-6);
    for (const n of l.sellers) {
      assert.ok(Math.abs(sum(l.ribbons.filter((r) => r.kind === 'paid' && r.key.endsWith(`-${n.key}`)).map((r) => r.h)) - n.h) < 1e-6);
      const out = l.ribbons.filter((r) => (r.kind === 'delivered' || r.kind === 'short') && r.key.endsWith(`-${n.key}`));
      assert.ok(Math.abs(sum(out.map((r) => r.h)) - n.h) < 0.3);
    }
    assert.ok(Math.abs(sum(l.ribbons.filter((r) => r.kind === 'delivered').map((r) => r.h)) - l.paid.h) < 1e-6);
    assert.ok(Math.abs(sum(l.ribbons.filter((r) => r.kind !== 'paid' && r.kind !== 'delivered').map((r) => r.h)) - l.back.h) < 0.3);
    assert.ok(l.collateral && l.fund);
    assert.ok(l.columns.a < l.columns.b && l.columns.b < l.columns.c);
    assert.ok(l.ribbons.every((r) => !/NaN/.test(ribbonPath(r))));
  });

  it('says it in words, shortfall in its own terms', () => {
    assert.equal(deliveredWords(8_200), '82.00% delivered · 18% short');
    assert.equal(deliveredWords(10_000), '100.00% delivered');
    const s = flowSentence('DGT.G4.EUW.D0.D.2026-12-02', buyers, sellers, (v) => `$${v.toFixed(2)}`);
    assert.match(s, /^Settlement of DGT\.G4\.EUW\.D0\.D\.2026-12-02: buyers paid \$606\.85 into escrow/);
    assert.match(s, /Kestrel Labs 82\.00%/);
    assert.match(s, /the Assurance Fund paid \$20\.00/);
  });
});

describe('time rail', () => {
  const start = Date.UTC(2026, 11, 5, 11) / 1000;
  const stations: RailStation[] = [
    { key: 'register', label: 'Register', at: Date.UTC(2026, 11, 3, 13, 29) / 1000 },
    { key: 'trade', label: 'Trade', at: Date.UTC(2026, 11, 4, 18) / 1000 },
    { key: 'deliver', label: 'Deliver', at: start, until: start + HOUR },
    { key: 'report', label: 'Report', at: start + HOUR, until: start + 2 * HOUR },
    { key: 'settle', label: 'Settle', at: start + 2 * HOUR },
  ];
  const now = Date.UTC(2026, 11, 5, 10, 4) / 1000;
  const widths = stations.map((s) => estimateTextWidth(s.label.toUpperCase(), { ...TICK_STYLE, tracking: 0.08 }) + 8);

  it('keeps stations in order, their text apart, breaks over long gaps, now in its place', () => {
    const g = railGeometry(stations, now, 900, { textWidths: widths, gap: 20 })!;
    assert.ok(g);
    for (let i = 1; i < g.xs.length; i++) assert.ok(g.xs[i]! >= g.xs[i - 1]! + widths[i - 1]! + 20 - 1e-6);
    assert.ok(g.xs[g.xs.length - 1]! + widths[widths.length - 1]! <= 900);
    assert.deepEqual(g.breaks.map((b) => b.after), [0, 1]);
    assert.ok(stations[1]!.at - stations[0]!.at > BREAK_AFTER);
    assert.ok(g.nowX > g.xs[1]! && g.nowX < g.xs[2]!);
    assert.ok(g.untilXs[2]! > g.xs[2]!);
    assert.equal(railGeometry(stations, now, 150, { textWidths: widths }), null);
  });

  it('names the current station', () => {
    assert.equal(currentStation(stations, now), 1);
    assert.equal(currentStation(stations, stations[0]!.at - 1), null);
    assert.equal(currentStation(stations, start + 5 * HOUR), 4);
  });

  it('puts the now plate beside the line, flips it near the ends, never on a label', () => {
    const above = [{ x0: 0, x1: 60 }, { x0: 210, x1: 270 }];
    const below = [{ x0: 0, x1: 80 }, { x0: 200, x1: 290 }];
    const mid = placeNowPlate(120, 70, above, below, 400);
    assert.equal(mid.row, 'above');
    assert.ok(mid.x >= 126);
    const nearEnd = placeNowPlate(380, 70, above, below, 400);
    assert.equal(nearEnd.row, 'above');
    assert.ok(nearEnd.x + 70 <= 374 + 1e-9);
    const crowded = placeNowPlate(230, 70, [{ x0: 100, x1: 400 }], [{ x0: 100, x1: 400 }], 400);
    assert.equal(crowded.row, 'top');
    for (const spot of [mid, nearEnd]) {
      const box = { x0: spot.x, x1: spot.x + 70 };
      assert.ok(above.every((l) => box.x1 + 6 <= l.x0 || box.x0 >= l.x1 + 6));
    }
  });
});

describe('stat strip', () => {
  it('gives the lead two columns and never shows five equal cells', () => {
    for (const range of ['phone', 'tablet', 'laptop', 'desktop'] as const) {
      const l = stripLayout(6, true, range);
      assert.equal(l.cells[0]!.span, 2);
      assert.ok(l.cells.slice(1).every((c) => c.span === 1));
      assert.ok(stripColumns(5, false, range) <= 4);
    }
    assert.equal(stripColumns(6, true, 'desktop'), 7);
    assert.equal(stripColumns(6, true, 'laptop'), 6);
  });

  it('puts the lead on its own row on phones, then two per row', () => {
    const l = stripLayout(5, true, 'phone');
    assert.equal(l.columns, 2);
    assert.deepEqual(l.cells.map((c) => c.rowStart), [true, true, false, true, false]);
    assert.deepEqual(l.cells.map((c) => c.firstRow), [true, false, false, false, false]);
  });

  it('wraps at 1024 after the lead and four', () => {
    const l = stripLayout(7, true, 'laptop');
    assert.equal(l.columns, 6);
    assert.deepEqual(l.cells.map((c) => c.firstRow), [true, true, true, true, true, false, false]);
    assert.equal(l.cells[5]!.rowStart, true);
  });
});

describe('rolling figures', () => {
  it('rolls only the characters that changed, digits aligned from the right', () => {
    assert.deepEqual(changedFromRight('$4.805', '$4.812'), [false, false, false, false, true, true]);
    assert.deepEqual(changedFromRight('$9.99', '$10.01'), [true, true, true, false, true, true]);
  });
});
