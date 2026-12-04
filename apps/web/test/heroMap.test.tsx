/**
 * The hero map's open items (docs/DESIGN.md §2.2.1, §3.3, §4.1, §10.5): at 1280 and 1440, with the
 * seed's eleven providers and with the gallery's long names, no plate touches another plate, a symbol,
 * the board, the headline column or a flow, and no flow enters the headline column; a crowded hub (the
 * seed's five US East data centers) is drawn enlarged in a framed inset that holds all its labels; the
 * phone's numbered markers never touch; a live flow moves in magenta, every other flow is a still dash,
 * and on a recording nothing is live.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { parsePlace, polylineHitsRect, polylineNearPoint, project, rectsOverlap, trimLine, type Rect } from '../src/lib/geo.js';
import {
  FEEDER_CLEARANCE,
  graticuleXs,
  heroLayout,
  markRadius,
  MARKER_PLATE,
  NEATLINE,
  numberPlateSize,
  phoneInsets,
  zoomText,
  type HeroLayout,
  type MapProvider,
} from '../src/components/atlas/heroLayout.js';
import { degreeLabelAvoid, Flows, ProviderMark } from '../src/components/atlas/HeroMap.js';
import { estimateTextWidth } from '../src/components/atlas/text.js';

type Seed = { id: string; name: string; kind: 'dc' | 'local'; region: number; grade: number; hardware: string; key: string };

/** The eleven providers of the seed as their registry metadata reads. */
const SEED: readonly Seed[] = [
  { id: 'halden', name: 'Halden Compute', kind: 'dc', region: 0, grade: 1, hardware: 'H200 cluster, US East', key: 'DGT.G1.USE.D2' },
  { id: 'brightwater', name: 'Brightwater DC', kind: 'dc', region: 1, grade: 2, hardware: 'H100 cluster, Frankfurt', key: 'DGT.G2.EUW.D2' },
  { id: 'kestrel', name: 'Kestrel Labs', kind: 'dc', region: 1, grade: 2, hardware: 'L40S cluster, Amsterdam', key: 'DGT.G2.EUW.D2' },
  { id: 'nordlys', name: 'Nordlys AI', kind: 'dc', region: 1, grade: 1, hardware: 'H200 cluster, Stockholm', key: 'DGT.G2.EUW.D2' },
  { id: 'calder', name: 'Calder Cloud', kind: 'dc', region: 1, grade: 2, hardware: 'A100 cluster, Dublin', key: 'DGT.G2.EUW.D2' },
  { id: 'lisbon', name: 'Lisbon Homelab (RTX 4090)', kind: 'local', region: 1, grade: 4, hardware: 'RTX 4090, Lisbon', key: 'DGT.G4.EUW.D0' },
  { id: 'ostrava', name: 'Ostrava GPU Co-op (2x Mac Studio)', kind: 'local', region: 1, grade: 3, hardware: '2x Mac Studio, Ostrava', key: 'DGT.G3.EUW.D1' },
  { id: 'ashgrove', name: 'Ashgrove Compute', kind: 'dc', region: 0, grade: 1, hardware: 'H200 cluster, Ashburn', key: 'DGT.G1.USE.D2' },
  { id: 'tidewater', name: 'Tidewater GPU Cloud', kind: 'dc', region: 0, grade: 1, hardware: 'H100 cluster, Richmond', key: 'DGT.G1.USE.D2' },
  { id: 'cobalt', name: 'Cobalt Ridge AI', kind: 'dc', region: 0, grade: 1, hardware: 'B200 cluster, Columbus', key: 'DGT.G1.USE.D2' },
  { id: 'harborline', name: 'Harborline Inference', kind: 'dc', region: 0, grade: 1, hardware: 'H200 cluster, Newark', key: 'DGT.G1.USE.D2' },
];

/** The gallery's long-name set: the seed and three more, one of them in Turkiye. */
const LONG: readonly Seed[] = [
  ...SEED,
  { id: 'frankfurt2', name: 'Mainhattan Sovereign Inference Cooperative', kind: 'dc', region: 1, grade: 2, hardware: 'H100 cluster, Frankfurt', key: 'DGT.G2.EUW.D2' },
  { id: 'istanbul', name: 'Bosphorus Compute', kind: 'dc', region: 2, grade: 2, hardware: 'H100 cluster, Istanbul', key: 'DGT.G2.EUW.D2' },
  { id: 'nyc', name: 'Hudson Yards GPU Exchange Partners of New York City', kind: 'dc', region: 0, grade: 1, hardware: 'H200 cluster, New York City', key: 'DGT.G1.USE.D2' },
];

/**
 * The seed as the chain reads it after a run: each provider's flow goes to the key of its latest
 * primary trade (a G1 or G2 data center also sells G3 and G4 lots), so the EU West flows cross to
 * three rows and hem Brightwater in between Kestrel's plate, Ostrava's symbol and two flows.
 */
const RUN: readonly Seed[] = SEED.map((s) => ({ ...s, key: ({ brightwater: 'DGT.G3.EUW.D1', calder: 'DGT.G4.EUW.D0', nordlys: 'DGT.G3.EUW.D1', ostrava: 'DGT.G4.EUW.D0' } as Record<string, string>)[s.id] ?? s.key }));
const LIVE_IN_RUN = new Set(['ashgrove', 'halden', 'brightwater', 'kestrel', 'lisbon', 'ostrava']);

/** The Demo snapshot's keys: every EU West provider's flow to the G4 row, every US East one to G1. */
const SNAP: readonly Seed[] = SEED.map((s) => ({ ...s, key: s.region === 0 ? 'DGT.G1.USE.D2' : 'DGT.G4.EUW.D0' }));

const ROWS = ['DGT.G1.USE.D2', 'DGT.G2.EUW.D2', 'DGT.G3.EUW.D1', 'DGT.G4.EUW.D0', 'SLICE.PTU.AZURE-OPENAI'];

const mapped = (set: readonly Seed[], live: (s: Seed) => boolean = () => false): MapProvider[] =>
  set.map((s) => ({
    id: s.id,
    name: s.name,
    kind: s.kind,
    grade: s.grade,
    key: s.key,
    place: parsePlace(s.hardware, s.name, s.region)!,
    status: 'active',
    delivering: false,
    live: live(s),
    hardware: s.hardware,
  }));

/**
 * The headline column's boxes as the page measures them (kicker, headline, lede, the buttons); from
 * 1280 px the network note and the terms sit under the map.
 */
const TEXT: Readonly<Record<1280 | 1440, Rect[]>> = {
  1440: [
    { x: 64, y: 40, w: 396, h: 16 },
    { x: 64, y: 76, w: 1050, h: 188 },
    { x: 64, y: 288, w: 384, h: 88 },
    { x: 64, y: 400, w: 374, h: 40 },
  ],
  1280: [
    { x: 40, y: 40, w: 396, h: 16 },
    { x: 40, y: 76, w: 978, h: 175 },
    { x: 40, y: 275, w: 352, h: 118 },
    { x: 40, y: 417, w: 352, h: 84 },
  ],
};

const desktop = (width: 1280 | 1440, set: readonly Seed[], live?: (s: Seed) => boolean): HeroLayout => {
  const text = TEXT[width];
  const l = heroLayout({ width, height: 720, maxHeight: 1040, providers: mapped(set, live), boardRows: ROWS, text, legend: { x: text[0]!.x, w: width - 2 * text[0]!.x, h: 50 }, legendBottom: 20, measure: estimateTextWidth }, 'desktop');
  assert.ok(l, `the desktop composition fits at ${width}`);
  return l;
};

const tablet = (width: number, set: readonly Seed[], measure = estimateTextWidth): HeroLayout =>
  heroLayout({ width, height: width >= 1024 ? 480 : 440, providers: mapped(set), boardRows: ROWS, text: [], legend: { x: 0, w: width, h: 10 }, legendBottom: 0, measure }, 'tablet')!;

/** Text 10% wider than the estimate (the real faces at some sizes, a font that loads late). */
const wider: typeof estimateTextWidth = (text, style) => estimateTextWidth(text, style) * 1.1;

const symbolBox = (s: { x: number; y: number; r: number }): Rect => ({ x: s.x - s.r, y: s.y - s.r, w: 2 * s.r, h: 2 * s.r });

/**
 * A flow's sampled points, less the few px at each end where it leaves its symbol and meets its port,
 * cut along its length: a straight first leg from the symbol is part of the flow.
 */
const body = (points: readonly (readonly [number, number])[]): (readonly [number, number])[] => trimLine(points, 10, 6);

/**
 * Flows that come near another provider's symbol: through it (within 6 px of its centre), or, for a
 * feeder into a collector, within FEEDER_CLEARANCE px of its mark and ring.
 */
function nearSymbols(l: HeroLayout, set: readonly Seed[]): string[] {
  const out: string[] = [];
  const providers = mapped(set);
  const collectors = new Set(l.flows.filter((f) => f.id.startsWith('collector-')).map((f) => `${f.points[0]![0].toFixed(1)},${f.points[0]![1].toFixed(1)}`));
  for (const f of l.flows) {
    const start = f.points[0]!;
    const end = f.points[f.points.length - 1]!;
    const feeder = !f.id.startsWith('collector-') && collectors.has(`${end[0].toFixed(1)},${end[1].toFixed(1)}`);
    const line = trimLine(f.points, 9);
    l.symbols.forEach((s, i) => {
      if (Math.hypot(s.x - start[0], s.y - start[1]) < 1) return;
      if (polylineNearPoint(line, [s.x, s.y], 6)) out.push(`flow ${f.id} through the symbol of ${s.id}`);
      else if (feeder && polylineNearPoint(line, [s.x, s.y], markRadius(providers[i]!) + FEEDER_CLEARANCE)) out.push(`feeder ${f.id} within ${FEEDER_CLEARANCE} px of ${s.id}`);
    });
  }
  return out;
}

/** Every rule of DESIGN §6.3 that a layout can break, as a list of what touches what. */
function collisions(l: HeroLayout, text: readonly Rect[], width: number): string[] {
  const out: string[] = [];
  const plates = l.labels.flatMap((x) => (x.box ? [{ id: x.id, box: x.box }] : []));
  const fixed = [...l.regions.map((r) => ({ id: `region ${r.code}`, box: r.box })), ...l.insets.flatMap((i) => [{ id: 'inset name', box: i.title }, { id: 'inset scale', box: i.note }])];
  for (let i = 0; i < plates.length; i++) {
    const a = plates[i]!;
    if (a.box.x < 0 || a.box.y < 0 || a.box.x + a.box.w > width || a.box.y + a.box.h > l.height) out.push(`${a.id} leaves the map`);
    for (const b of [...plates.slice(i + 1), ...fixed]) if (rectsOverlap(a.box, b.box)) out.push(`${a.id} on ${b.id}`);
    l.symbols.forEach((s) => {
      if (rectsOverlap(a.box, symbolBox(s))) out.push(`${a.id} on the symbol of ${s.id}`);
    });
    if (l.board && rectsOverlap(a.box, l.board)) out.push(`${a.id} on the board`);
    if (text.some((t) => rectsOverlap(a.box, t))) out.push(`${a.id} on the headline column`);
    for (const f of l.flows) if (polylineHitsRect(body(f.points), a.box)) out.push(`flow ${f.id} across ${a.id}`);
  }
  for (const f of l.flows) {
    for (const p of fixed) if (polylineHitsRect(body(f.points), p.box)) out.push(`flow ${f.id} across ${p.id}`);
    if (text.some((t) => polylineHitsRect(f.points, t))) out.push(`flow ${f.id} enters the headline column`);
    if (l.board && polylineHitsRect(body(f.points), l.board)) out.push(`flow ${f.id} crosses the board`);
  }
  for (const s of l.symbols) if (text.some((t) => rectsOverlap(symbolBox(s), t))) out.push(`symbol ${s.id} under the headline column`);
  // the numbered plates of providers whose label went to the list: clear of every plate and of each other
  const numbers = l.markers.map((m) => ({ id: m.id, box: { x: m.x - numberPlateSize(m.n).w / 2, y: m.y - numberPlateSize(m.n).h / 2, ...numberPlateSize(m.n) } }));
  numbers.forEach((a, i) => {
    for (const b of [...plates, ...fixed, ...numbers.slice(i + 1)]) if (rectsOverlap(a.box, b.box)) out.push(`number of ${a.id} on ${b.id}`);
  });
  assert.deepEqual(l.markers.map((m) => m.id), l.listed);
  return out;
}

describe('the hero map at 1280 and 1440', () => {
  for (const width of [1440, 1280] as const) {
    for (const [name, set] of [['the seed', SEED], ['the long names', LONG]] as const) {
      it(`keeps every label, plate, ring and flow apart, and out of the headline column, with ${name} at ${width}`, () => {
        const l = desktop(width, set);
        assert.deepEqual(collisions(l, TEXT[width], width), []);
        assert.deepEqual(nearSymbols(l, set), []);
        // a crowded hub is drawn enlarged: US East's providers, symbols and labels inside its frame
        assert.equal(l.insets.length, 1);
        const inset = l.insets[0]!;
        assert.equal(inset.hub, 'USE');
        assert.ok(inset.zoom > 1.4, `zoom ${inset.zoom}`);
        assert.ok(!rectsOverlap(inset.box, l.board!, 16) && TEXT[width].every((t) => !rectsOverlap(inset.box, t)));
        set.forEach((s, i) => {
          const sym = l.symbols[i]!;
          const lab = l.labels[i]!;
          const inside = rectsOverlap(symbolBox(sym), inset.box) ;
          assert.equal(inside, s.region === 0, `${s.id} in the inset`);
          if (lab.box) assert.equal(rectsOverlap(lab.box, inset.box), s.region === 0, `${s.id}'s label`);
        });
        if (set === SEED) assert.deepEqual(l.labels.filter((x) => x.mode === 'list' && SEED.find((s) => s.id === x.id)!.region === 0).map((x) => x.id), [], 'every US East provider is labelled');
        // no leader line crosses a flow or a feeder (the US East cluster reads cleanly)
        assert.equal(l.crossings, 0, 'leaders across flows');
        // the board is a map inset: its left edge 4 px right of a meridian, its top edge 4 px under the 60 degree parallel
        assert.ok(graticuleXs(l.view).includes(l.board!.x - NEATLINE), `board left ${l.board!.x}`);
        assert.ok(Math.abs(project(l.view, 0, 60)[1] - (l.board!.y - NEATLINE)) <= 1, `board top ${l.board!.y}`);
        assert.ok(l.flows.every((f) => !/NaN|Infinity/.test(f.d)));
      });
    }
    it(`labels every provider of a seeded run at ${width}, whatever row each flow feeds`, () => {
      const l = desktop(width, RUN, (s) => LIVE_IN_RUN.has(s.id));
      assert.deepEqual(collisions(l, TEXT[width], width), []);
      assert.deepEqual(nearSymbols(l, RUN), []);
      assert.deepEqual(l.listed, [], 'no provider is left to the numbered list');
      assert.equal(l.crossings, 0, 'leaders across flows');
      // at 1440 every label keeps its sub-line; the narrower inset at 1280 may set one name alone
      assert.ok(l.labels.filter((x) => x.mode === 'name').length <= (width === 1440 ? 0 : 1), l.labels.filter((x) => x.mode === 'name').map((x) => x.id).join(', '));
      assert.equal(l.flows.filter((f) => f.live).length > 0, true);
    });
  }

  it('says the enlargement in words', () => {
    assert.equal(zoomText(2.09), 'enlarged 2.1×');
  });
});

describe('the hero map on a tablet', () => {
  for (const width of [1024, 768]) {
    it(`keeps the labels and numbers of a seeded run apart at ${width}`, () => {
      const l = heroLayout({ width, height: width >= 1024 ? 480 : 440, providers: mapped(RUN, (s) => LIVE_IN_RUN.has(s.id)), boardRows: ROWS, text: [], legend: { x: 0, w: width, h: 10 }, legendBottom: 0, measure: estimateTextWidth }, 'tablet')!;
      assert.deepEqual(collisions(l, [], width), []);
      // the estimate widths err wide: in the real faces 1024 lists one provider and 768 two
      assert.ok(l.listed.length <= (width >= 1024 ? 2 : 3), l.listed.join(', '));
      // no flow from outside the inset crosses its frame: the ports sit beside it, or the flows pass under it
      const inset = l.insets[0];
      if (inset) {
        const outside = l.flows.filter((f) => !rectsOverlap({ x: f.points[0]![0] - 1, y: f.points[0]![1] - 1, w: 2, h: 2 }, inset.box));
        assert.ok(outside.length > 0);
        for (const f of outside) assert.ok(!polylineHitsRect(f.points, inset.box), `flow ${f.id} crosses the inset at ${width}`);
      }
    });
    it(`keeps labels apart at ${width}, US East in its inset`, () => {
      const l = tablet(width, SEED);
      assert.deepEqual(collisions(l, [], width), []);
      assert.equal(l.insets[0]?.hub, 'USE');
      // the providers without room are numbered, and the list says who they are
      assert.deepEqual(l.listed, l.labels.filter((x) => x.mode === 'list').map((x) => x.id));
      assert.ok(l.labels.filter((x) => x.mode !== 'list').length >= 9, `${l.listed.join(', ')}`);
    });
  }
});

describe('the hero map on a tablet, every width between 768 and 1279', () => {
  // the founder's example: "a flow line crossed Calder Cloud's sub-label". No flow may pass under a
  // plate or through another provider's symbol, with the seed's keys, a seeded run's and the Demo
  // snapshot's (every EU West flow into one row), whether the text measures as estimated or 10% wider
  for (const [name, set] of [
    ['the seed', SEED],
    ['a seeded run', RUN],
    ["the Demo snapshot's keys", SNAP],
  ] as const) {
    for (const width of [768, 834, 912, 1024, 1180]) {
      it(`keeps every flow off the plates and the other symbols with ${name} at ${width}`, () => {
        for (const measure of [estimateTextWidth, wider]) {
          const l = tablet(width, set, measure);
          assert.deepEqual(collisions(l, [], width), [], `${measure === wider ? 'wider text' : 'estimated text'}`);
          assert.deepEqual(nearSymbols(l, set), [], `${measure === wider ? 'wider text' : 'estimated text'}`);
          // the providers without room are numbered: at most three of the eleven
          assert.ok(l.listed.length <= 3, `${l.listed.join(', ')}`);
          assert.ok(l.flows.every((f) => !/NaN|Infinity/.test(f.d)));
        }
      });
    }
  }
});

describe('the degree labels of the tablet map', () => {
  it('keep out of the inset and its column down to the bottom edge, off every plate and symbol', () => {
    const l = tablet(768, SNAP);
    const avoid = degreeLabelAvoid(l);
    const inset = l.insets[0]!;
    // a label under the frame would read as the inset's own: its column is kept clear to the bottom edge
    assert.ok(avoid.some((r) => r.x <= inset.box.x - 16 && r.x + r.w >= inset.box.x + inset.box.w + 16 && r.y <= inset.box.y && r.y + r.h >= l.height));
    for (const lab of l.labels) if (lab.box) assert.ok(avoid.some((r) => r === lab.box || (r.x <= lab.box!.x && r.y <= lab.box!.y && r.x + r.w >= lab.box!.x + lab.box!.w && r.y + r.h >= lab.box!.y + lab.box!.h)), lab.id);
    for (const sy of l.symbols) assert.ok(avoid.some((r) => r.x <= sy.x - 10 && r.x + r.w >= sy.x + 10 && r.y <= sy.y - 10 && r.y + r.h >= sy.y + 10), sy.id);
  });
});

describe('the phone map', () => {
  it('draws one inset per hub, its numbered markers never touching', () => {
    for (const set of [SEED, LONG]) {
      const insets = phoneInsets(mapped(set), 350);
      assert.deepEqual(insets.map((i) => i.hub), set === LONG ? ['USE', 'EUW', 'TRC'] : ['USE', 'EUW']);
      assert.deepEqual(insets.flatMap((i) => i.markers.map((m) => m.n)).sort((a, b) => a - b), set.map((_, i) => i + 1));
      for (const inset of insets) {
        assert.ok(inset.height >= 180 && inset.height <= 280);
        const plates = inset.markers.map((m) => ({ id: m.id, x: m.x - MARKER_PLATE / 2, y: m.y - MARKER_PLATE / 2, w: MARKER_PLATE, h: MARKER_PLATE }));
        for (const p of plates) assert.ok(p.x >= 0 && p.y >= 18 && p.x + p.w <= inset.width && p.y + p.h <= inset.height, `${p.id} inside ${inset.name}`);
        for (let i = 0; i < plates.length; i++) for (let j = i + 1; j < plates.length; j++) assert.ok(!rectsOverlap(plates[i]!, plates[j]!, 1), `${plates[i]!.id} and ${plates[j]!.id}`);
      }
    }
  });
});

describe('live and recorded flows', () => {
  const line = (id: string, live: boolean) => ({ id, row: 0, d: 'M0 0C10 0 20 0 30 0', points: [[0, 0], [30, 0]] as [number, number][], clear: true, live });
  const svg = (recorded: boolean, reduced = false): string =>
    renderToStaticMarkup(
      <svg>
        <Flows layout={{ flows: [line('live', true), line('still', false)], trunks: [{ row: 0, side: 'l', d: 'M30 0L60 0', live: true }] }} reduced={reduced} recorded={recorded} />
      </svg>,
    );

  it('moves a live flow in magenta and keeps every other flow a still dash', () => {
    const out = svg(false);
    assert.equal((out.match(/stroke="var\(--color-magenta-bright\)"[^>]*stroke-dasharray="1 5"[^>]*class="motion-safe:animate-flow"/g) ?? []).length, 1);
    assert.equal((out.match(/stroke="var\(--a-fg-3\)"[^>]*stroke-dasharray="2 4"/g) ?? []).length, 1);
    assert.equal((out.match(/<animateMotion/g) ?? []).length, 2);
    // paper casings under every flow knock the land out
    assert.ok((out.match(/stroke="var\(--color-paper\)"/g) ?? []).length >= 3);
  });

  it('draws no particles under reduced motion, and the still drawing says the same', () => {
    const out = svg(false, true);
    assert.ok(!out.includes('<animateMotion'));
    assert.match(out, /stroke="var\(--color-magenta-bright\)"/);
  });

  it('keeps everything still and in ink on a recording', () => {
    const out = svg(true);
    assert.ok(!out.includes('magenta'));
    assert.ok(!out.includes('animate-flow') && !out.includes('<animateMotion'));
    const ring = renderToStaticMarkup(
      <svg>
        <ProviderMark p={{ ...mapped(SEED)[0]!, delivering: true }} x={10} y={10} reduced={false} recorded />
      </svg>,
    );
    assert.match(ring, /stroke="var\(--color-ink\)"/);
    assert.ok(!ring.includes('animate-ping') && !ring.includes('magenta'));
    const live = renderToStaticMarkup(
      <svg>
        <ProviderMark p={{ ...mapped(SEED)[0]!, delivering: true }} x={10} y={10} reduced={false} recorded={false} />
      </svg>,
    );
    assert.match(live, /magenta-bright[\s\S]*animate-ping/);
  });
});
