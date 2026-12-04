/**
 * The Atlas map's geography (src/lib/geo.ts, docs/DESIGN.md §3.3, §4.1): every seed provider lands at
 * the city of its metadata (Halden, whose metadata names only its hub, at the hub's centre and marked
 * approximate); the gazetteer folds diacritics and aliases; the projection round-trips; labels never
 * overlap a label, a symbol, a flow, the board or the headline, at 1440 and 1024 px and with long
 * names; flows go around boxes; the land asset decodes to its grid and stays within its 40 KB budget.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import {
  CITIES,
  findCity,
  fitBox,
  fitWidth,
  foldText,
  HUBS,
  kmToPx,
  parsePlace,
  placeLabels,
  placementsClear,
  placeText,
  polylineHitsRect,
  polylineNearPoint,
  project,
  rectsOverlap,
  routeFlow,
  segmentHitsRect,
  spreadSymbols,
  trimLine,
  unproject,
  type LabelItem,
  type Rect,
} from '../src/lib/geo.js';
import { HUB_CROP, heroLayout, labelSizes, mapName, phoneInsets, subLine, type MapProvider } from '../src/components/atlas/heroLayout.js';
import { estimateTextWidth } from '../src/components/atlas/text.js';
import { decodeRuns, isLand, landDots } from '../src/components/atlas/landMask.js';
import { LAND } from '../src/assets/atlas/land.js';
import { locatorBounds, labelLines } from '../src/components/atlas/Locator.js';

/** The eleven providers of the seed (contracts/scripts/lib/seedPlan.ts) as their registry metadata reads. */
const SEED = [
  { id: 'halden', name: 'Halden Compute', kind: 'dc', region: 0, grade: 1, hardware: 'H200 cluster, US East', key: 'DGT.G1.USE.D2', city: null },
  { id: 'brightwater', name: 'Brightwater DC', kind: 'dc', region: 1, grade: 2, hardware: 'H100 cluster, Frankfurt', key: 'DGT.G2.EUW.D2', city: 'Frankfurt' },
  { id: 'kestrel', name: 'Kestrel Labs', kind: 'dc', region: 1, grade: 2, hardware: 'L40S cluster, Amsterdam', key: 'DGT.G2.EUW.D2', city: 'Amsterdam' },
  { id: 'nordlys', name: 'Nordlys AI', kind: 'dc', region: 1, grade: 1, hardware: 'H200 cluster, Stockholm', key: 'DGT.G2.EUW.D2', city: 'Stockholm' },
  { id: 'calder', name: 'Calder Cloud', kind: 'dc', region: 1, grade: 2, hardware: 'A100 cluster, Dublin', key: 'DGT.G2.EUW.D2', city: 'Dublin' },
  { id: 'lisbon', name: 'Lisbon Homelab (RTX 4090)', kind: 'local', region: 1, grade: 4, hardware: 'RTX 4090, Lisbon', key: 'DGT.G4.EUW.D0', city: 'Lisbon' },
  { id: 'ostrava', name: 'Ostrava GPU Co-op (2× Mac Studio)', kind: 'local', region: 1, grade: 3, hardware: '2× Mac Studio, Ostrava', key: 'DGT.G3.EUW.D1', city: 'Ostrava' },
  { id: 'ashgrove', name: 'Ashgrove Compute', kind: 'dc', region: 0, grade: 1, hardware: 'H200 cluster, Ashburn', key: 'DGT.G1.USE.D2', city: 'Ashburn' },
  { id: 'tidewater', name: 'Tidewater GPU Cloud', kind: 'dc', region: 0, grade: 1, hardware: 'H100 cluster, Richmond', key: 'DGT.G1.USE.D2', city: 'Richmond' },
  { id: 'cobalt', name: 'Cobalt Ridge AI', kind: 'dc', region: 0, grade: 1, hardware: 'B200 cluster, Columbus', key: 'DGT.G1.USE.D2', city: 'Columbus' },
  { id: 'harborline', name: 'Harborline Inference', kind: 'dc', region: 0, grade: 1, hardware: 'H200 cluster, Newark', key: 'DGT.G1.USE.D2', city: 'Newark' },
] as const;

const BOARD_ROWS = ['DGT.G1.USE.D2', 'DGT.G2.EUW.D2', 'DGT.G3.EUW.D1', 'DGT.G4.EUW.D0', 'SLICE.PTU.AZURE-OPENAI'];

function providers(extra: readonly { id: string; name: string; region: number; hardware: string; key: string }[] = []): MapProvider[] {
  return [...SEED, ...extra.map((e) => ({ ...e, kind: 'dc' as const, grade: 1, city: null }))].map((s) => ({
    id: s.id,
    name: s.name,
    kind: s.kind,
    grade: s.grade,
    key: s.key,
    place: parsePlace(s.hardware, s.name, s.region)!,
    status: 'active' as const,
    delivering: true,
    hardware: s.hardware,
  }));
}

/** The Overview's headline column at 1440 (kicker, two-line headline, lede, buttons, note), in map px. */
const TEXT_1440: Rect[] = [
  { x: 64, y: 88, w: 400, h: 16 },
  { x: 64, y: 124, w: 1050, h: 188 },
  { x: 64, y: 336, w: 400, h: 116 },
  { x: 64, y: 476, w: 365, h: 52 },
  { x: 64, y: 544, w: 290, h: 18 },
];

describe('the gazetteer', () => {
  it('places every seed provider at the city in its metadata', () => {
    for (const s of SEED) {
      const p = parsePlace(s.hardware, s.name, s.region);
      assert.ok(p, s.id);
      if (s.city) {
        assert.equal(p.city, s.city, s.id);
        assert.equal(p.approximate, false, s.id);
        assert.equal(p.label, s.city);
      }
    }
  });

  it('puts a provider that names only its hub at the hub centre, marked approximate', () => {
    const p = parsePlace('H200 cluster, US East', 'Halden Compute', 0)!;
    assert.equal(p.approximate, true);
    assert.equal(p.city, null);
    assert.equal(p.hub, 'USE');
    assert.deepEqual([p.lat, p.lon], [HUBS.USE.lat, HUBS.USE.lon]);
    assert.equal(placeText(p), 'US East, approx.');
    // no city of the gazetteer sits at the hub centre, so the approximate position is never a real city
    for (const c of CITIES) assert.ok(Math.hypot(c.lat - p.lat, c.lon - p.lon) > 0.5, c.name);
  });

  it('reads the city from the hardware text first, then the display name', () => {
    assert.equal(parsePlace('RTX 4090, Lisbon', 'Lisbon Homelab', 1)!.city, 'Lisbon');
    assert.equal(parsePlace(undefined, 'Lisbon Homelab (RTX 4090)', 1)!.city, 'Lisbon');
    assert.equal(parsePlace('A100 cluster in Dublin, Ireland', 'Calder', 1)!.city, 'Dublin');
    assert.equal(parsePlace('H100 rack', 'Paris Compute', 1)!.city, 'Paris');
  });

  it('folds diacritics, the Turkish i and aliases', () => {
    assert.equal(foldText('Zürich'), 'zurich');
    assert.equal(foldText('İstanbul'), 'istanbul');
    assert.equal(findCity('GPUs in Zürich')?.name, 'Zurich');
    assert.equal(findCity('rack, İzmir')?.name, 'Izmir');
    assert.equal(findCity('H100, München')?.name, 'Munich');
    assert.equal(findCity('cluster, København')?.name, 'Copenhagen');
    assert.equal(findCity('colo in NYC')?.name, 'New York');
    assert.equal(findCity('Lisboa homelab')?.name, 'Lisbon');
    assert.equal(findCity('Frankfurt am Main')?.name, 'Frankfurt');
  });

  it('matches whole words, the longest spelling first', () => {
    assert.equal(findCity('New York City racks')?.name, 'New York');
    assert.equal(findCity('Newarkian rack'), null);
    assert.equal(findCity('Parisian GPUs'), null);
  });

  it('only takes a city of the provider’s own hub, else the hub centre', () => {
    const p = parsePlace('H100 cluster, Frankfurt', 'Odd Metadata', 0)!;
    assert.equal(p.approximate, true);
    assert.equal(p.hub, 'USE');
    const t = parsePlace('H100 cluster, Istanbul', 'Bosphorus', 2)!;
    assert.equal(t.city, 'Istanbul');
    assert.equal(t.hub, 'TRC');
  });

  it('falls back to the hub for an unknown city, and gives up without hub or city', () => {
    assert.equal(parsePlace('H100 cluster, Atlantis', 'X', 1)!.approximate, true);
    assert.equal(parsePlace('H100 cluster, Atlantis', 'X', null), null);
    assert.equal(parsePlace(undefined, undefined, undefined), null);
    // without a region, any city of the gazetteer counts
    assert.equal(parsePlace('rack, Ankara', 'X', undefined)!.city, 'Ankara');
  });
});

describe('the projection', () => {
  const view = fitWidth({ west: -97, east: 35, north: 70, south: 20 }, 1440);

  it('maps the west and east edges to the sides of the rendered width', () => {
    assert.ok(Math.abs(project(view, -97, 45)[0]) < 1e-6);
    assert.ok(Math.abs(project(view, 35, 45)[0] - 1440) < 1e-6);
    assert.ok(Math.abs(project(view, 0, 70)[1]) < 1e-6);
  });

  it('round-trips through unproject', () => {
    for (const [lon, lat] of [[-77.49, 39.04], [8.68, 50.11], [28.98, 41.01]] as const) {
      const [x, y] = project(view, lon, lat);
      const [lon2, lat2] = unproject(view, x, y);
      assert.ok(Math.abs(lon - lon2) < 1e-9 && Math.abs(lat - lat2) < 1e-9);
    }
  });

  it('keeps the north up and Europe east of America', () => {
    const [fx, fy] = project(view, 8.68, 50.11);
    const [ax, ay] = project(view, -77.49, 39.04);
    assert.ok(fx > ax && fy < ay);
  });

  it('fits a crop inside a box and scales the scale bar with the latitude', () => {
    const v = fitBox({ west: -20, east: 20, north: 60, south: 40 }, 350, 240);
    const [x0, y0] = project(v, -20, 60);
    const [x1, y1] = project(v, 20, 40);
    assert.ok(x0 >= -1e-6 && y0 >= -1e-6 && x1 <= 350 + 1e-6 && y1 <= 240 + 1e-6);
    assert.ok(kmToPx(view, 1000, 60) > kmToPx(view, 1000, 50));
  });
});

describe('geometry helpers', () => {
  it('tests segments against boxes', () => {
    const r = { x: 10, y: 10, w: 10, h: 10 };
    assert.equal(segmentHitsRect([0, 15], [30, 15], r), true);
    assert.equal(segmentHitsRect([0, 0], [30, 5], r), false);
    assert.equal(segmentHitsRect([0, 0], [30, 5], r, 6), true);
    assert.equal(segmentHitsRect([12, 12], [13, 13], r), true);
    assert.equal(polylineHitsRect([[0, 0], [5, 30], [30, 30]], r), false);
  });

  it('spreads symbols that share a city, and leaves distant ones alone', () => {
    const out = spreadSymbols([[100, 100], [100, 100], [100, 100], [400, 100]], 16);
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) assert.ok(Math.hypot(out[i]![0] - out[j]![0], out[i]![1] - out[j]![1]) >= 15.9);
    assert.deepEqual(out[3], [400, 100]);
  });
});

describe('label placement', () => {
  const measure = estimateTextWidth;

  it('labels every seed provider at 1440 with nothing touching', () => {
    const l = heroLayout({ width: 1440, height: 750, maxHeight: 1040, providers: providers(), boardRows: BOARD_ROWS, text: TEXT_1440, legend: { x: 64, w: 1100, h: 50 }, legendBottom: 20, measure }, 'desktop');
    assert.ok(l, 'the desktop composition fits at 1440');
    assert.ok(l.board);
    assert.equal(l.listed.length, 0);
    const items: LabelItem[] = providers().map((p, i) => ({ id: p.id, x: l.symbols[i]!.x, y: l.symbols[i]!.y, r: l.symbols[i]!.r, ...labelSizes(p, measure) }));
    const boxes = l.labels.flatMap((x) => (x.box ? [x.box] : []));
    assert.equal(boxes.length, 11);
    assert.ok(placementsClear(items, l.labels, { bounds: { x: 0, y: 0, w: 1440, h: l.height }, boxes: [...TEXT_1440, l.board!, ...l.regions.map((r) => r.box)] }));
    // no plate under the board or the headline column, no symbol under the text
    for (const b of boxes) assert.ok(!rectsOverlap(b, l.board!) && TEXT_1440.every((t) => !rectsOverlap(b, t)));
    for (const s of l.symbols) assert.ok(TEXT_1440.every((t) => !rectsOverlap({ x: s.x - s.r, y: s.y - s.r, w: 2 * s.r, h: 2 * s.r }, t)));
    // US East to the left of the board, the rest to its right
    for (const [i, p] of providers().entries()) {
      if (p.place.hub === 'USE') assert.ok(l.symbols[i]!.x < l.board!.x);
      else assert.ok(l.symbols[i]!.x > l.board!.x + l.board!.w);
    }
  });

  it('keeps labels apart at 1024 (map under the headline), with leaders or the numbered list when crowded', () => {
    const l = heroLayout({ width: 1024, height: 480, providers: providers(), boardRows: BOARD_ROWS, text: [], legend: { x: 0, w: 1024, h: 10 }, legendBottom: 0, measure }, 'tablet')!;
    const items: LabelItem[] = providers().map((p, i) => ({ id: p.id, x: l.symbols[i]!.x, y: l.symbols[i]!.y, r: l.symbols[i]!.r, ...labelSizes(p, measure) }));
    assert.ok(placementsClear(items, l.labels, { bounds: { x: 0, y: 0, w: 1024, h: 480 }, boxes: l.regions.map((r) => r.box) }));
    assert.ok(l.labels.filter((x) => x.mode !== 'list').length >= 8);
    assert.deepEqual(l.listed, l.labels.filter((x) => x.mode === 'list').map((x) => x.id));
  });

  it('keeps labels apart with long names and more providers in one city', () => {
    const many = providers([
      { id: 'f2', name: 'Mainhattan Sovereign Inference Cooperative', region: 1, hardware: 'H100 cluster, Frankfurt', key: 'DGT.G2.EUW.D2' },
      { id: 'f3', name: 'Rhein-Main GPU Exchange Partners of Frankfurt am Main', region: 1, hardware: 'B200 cluster, Frankfurt', key: 'DGT.G2.EUW.D2' },
      { id: 'nyc', name: 'Hudson Yards GPU Partners of New York City', region: 0, hardware: 'H200 cluster, New York City', key: 'DGT.G1.USE.D2' },
    ]);
    for (const [width, variant] of [[1440, 'desktop'], [1024, 'tablet']] as const) {
      const l = heroLayout({ width, height: variant === 'desktop' ? 750 : 480, maxHeight: 1040, providers: many, boardRows: BOARD_ROWS, text: variant === 'desktop' ? TEXT_1440 : [], legend: { x: 64, w: 900, h: 50 }, legendBottom: 20, measure }, variant);
      assert.ok(l, `${width}`);
      const items: LabelItem[] = many.map((p, i) => ({ id: p.id, x: l.symbols[i]!.x, y: l.symbols[i]!.y, r: l.symbols[i]!.r, ...labelSizes(p, measure) }));
      assert.ok(placementsClear(items, l.labels, { bounds: { x: 0, y: 0, w: width, h: l.height }, boxes: [...(variant === 'desktop' ? TEXT_1440 : []), ...(l.board ? [l.board] : [])] }), `${width}`);
      // the three Frankfurt providers do not share a spot
      const f = ['brightwater', 'f2', 'f3'].map((id) => l.symbols.find((s) => s.id === id)!);
      for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) assert.ok(Math.hypot(f[i]!.x - f[j]!.x, f[i]!.y - f[j]!.y) >= 15.9);
    }
  });

  it('places greedily and deterministically, the name alone or the list when there is no room', () => {
    const tight: LabelItem[] = [0, 1, 2].map((i) => ({ id: `p${i}`, x: 50 + i * 4, y: 50, r: 6, full: { w: 120, h: 31 }, short: { w: 60, h: 20 } }));
    const a = placeLabels(tight, { bounds: { x: 0, y: 0, w: 200, h: 100 } });
    const b = placeLabels(tight, { bounds: { x: 0, y: 0, w: 200, h: 100 } });
    assert.deepEqual(a, b);
    assert.ok(placementsClear(tight, a, { bounds: { x: 0, y: 0, w: 200, h: 100 } }));
    assert.ok(a.some((x) => x.mode !== 'full'));
  });

  it('never lets a label sit on a flow', () => {
    const items: LabelItem[] = [{ id: 'a', x: 100, y: 100, r: 6, full: { w: 80, h: 31 }, short: { w: 40, h: 20 } }];
    const lines = [[[0, 100], [300, 100]] as const, [[100, 0], [100, 300]] as const] as const;
    const [p] = placeLabels(items, { bounds: { x: 0, y: 0, w: 300, h: 300 }, lines: lines.map((l) => [...l]) });
    assert.ok(p!.box);
    for (const l of lines) assert.equal(polylineHitsRect([...l], p!.box!), false);
  });

  it('writes the label lines from the metadata', () => {
    const lisbon = providers().find((p) => p.id === 'lisbon')!;
    assert.equal(mapName(lisbon.name, lisbon.hardware), 'Lisbon Homelab');
    assert.equal(subLine(lisbon), 'RTX 4090 · G4 · Lisbon');
    const halden = providers().find((p) => p.id === 'halden')!;
    assert.equal(subLine(halden), 'H200 · G1 · US East, approx.');
    assert.equal(mapName('Ostrava GPU Co-op (2× Mac Studio)', '2× Mac Studio, Ostrava'), 'Ostrava GPU Co-op');
    assert.equal(mapName('Acme (Berlin office)', 'H100, Berlin'), 'Acme (Berlin office)');
  });
});

describe('flows', () => {
  it('route around a box in the way', () => {
    const box = { x: 140, y: 80, w: 40, h: 40 };
    const r = routeFlow([100, 100], [300, 100], 'l', { plates: [box] });
    assert.equal(r.clear, true);
    assert.equal(polylineHitsRect(r.points.slice(1, -1), box, 1), false);
  });

  it('count a straight first leg through a plate against the route (it is never clear), and find the way round it', () => {
    // a 'down' route from (100, 60) to a junction straight below it: its straight leg down the meridian
    // runs through the plate under the symbol
    const plate = { x: 70, y: 180, w: 90, h: 20 };
    for (const to of [
      [110, 440],
      [160, 440],
      [220, 440],
    ] as [number, number][]) {
      const r = routeFlow([100, 60], to, 'down', { plates: [plate] }, 40);
      assert.equal(polylineHitsRect(trimLine(r.points, 9, 4), plate), !r.clear, `to ${to}: clear says what the route does`);
      assert.equal(polylineHitsRect(r.points, plate), false, `to ${to}: the route goes round the plate`);
    }
    // with no way round (a wall of plates across the map), the route crosses one and says so
    const wall = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => ({ x: -200 + i * 80, y: 180, w: 80, h: 20 }));
    const blocked = routeFlow([100, 60], [110, 440], 'down', { plates: wall }, 40);
    assert.equal(blocked.clear, false);
    // and sideways (the desktop's ports): a straight leg along the parallel through a plate is no shortcut
    const side = routeFlow([100, 100], [420, 100], 'l', { plates: [{ x: 180, y: 92, w: 60, h: 16 }] });
    assert.equal(polylineHitsRect(side.points, { x: 180, y: 92, w: 60, h: 16 }), false);
  });

  it('cut a line along its length, keeping a straight first leg', () => {
    const line: [number, number][] = [
      [0, 0],
      [0, 100],
      [50, 100],
    ];
    assert.deepEqual(trimLine(line, 9, 4), [
      [0, 9],
      [0, 100],
      [46, 100],
    ]);
    assert.deepEqual(trimLine(line, 120), [
      [20, 100],
      [50, 100],
    ]);
    assert.deepEqual(trimLine(line, 100, 60), []);
    assert.equal(polylineNearPoint(line, [5, 50], 6), true);
    assert.equal(polylineNearPoint(line, [7, 50], 6), false);
  });

  it('end every desktop flow at its board row, US East from the left', () => {
    const l = heroLayout({ width: 1440, height: 750, maxHeight: 1040, providers: providers(), boardRows: BOARD_ROWS, text: TEXT_1440, legend: { x: 64, w: 1100, h: 50 }, legendBottom: 20, measure: estimateTextWidth }, 'desktop')!;
    assert.deepEqual(new Set(l.ports.map((p) => `${p.row}${p.side}`)), new Set(['0l', '1r', '2r', '3r']));
    assert.ok(l.flows.every((f) => !/NaN|Infinity/.test(f.d)));
  });
});

describe('the phone map', () => {
  it('draws the hubs from their usual crop while the providers are read, then from the providers', () => {
    // before the providers arrive: US East and EU West, land only, no markers
    const reading = phoneInsets([], 350, ['USE', 'EUW']);
    assert.deepEqual(reading.map((i) => [i.hub, i.markers.length]), [['USE', 0], ['EUW', 0]]);
    for (const inset of reading) assert.ok(inset.height >= 180 && inset.height <= 280, `${inset.hub} ${inset.height}`);
    // every crop holds its hub's centre
    for (const hub of ['USE', 'EUW', 'TRC'] as const) {
      const b = HUB_CROP[hub];
      const c = { USE: [-79.2, 39.4], EUW: [7.4, 48.6], TRC: [31.6, 39.3] }[hub];
      assert.ok(c[0]! > b.west && c[0]! < b.east && c[1]! > b.south && c[1]! < b.north, hub);
    }
    // with the providers: every one numbered, each in its hub's inset, nothing drawn for an empty hub
    const insets = phoneInsets(providers(), 350);
    assert.deepEqual(insets.map((i) => i.hub), ['USE', 'EUW']);
    assert.deepEqual(insets.flatMap((i) => i.markers.map((m) => m.n)).sort((a, b) => a - b), [...Array(11).keys()].map((i) => i + 1));
    assert.deepEqual(phoneInsets([], 350), []);
  });
});

describe('the land asset', () => {
  it('decodes to whole rows of its grid', () => {
    const runs = decodeRuns(LAND.runs);
    assert.equal(runs.reduce((a, b) => a + b, 0), LAND.cols * LAND.rows);
  });

  it('has land and sea where they are', () => {
    for (const [lon, lat] of [[8.68, 50.11], [-77.49, 39.04], [-8.0, 53.3], [-1.5, 52.5], [32.86, 39.93], [-100, 40]] as const) assert.equal(isLand(lon, lat), true, `${lon},${lat}`);
    for (const [lon, lat] of [[-40, 40], [-30, 55], [-86.9, 44], [5, 55], [18, 35], [200, 40]] as const) assert.equal(isLand(lon, lat), false, `${lon},${lat}`);
  });

  it('draws dots on land only, outside the masks', () => {
    const view = fitWidth({ west: -97, east: 35, north: 70, south: 20 }, 1440, 760);
    const mask = { x: 0, y: 0, w: 600, h: 300 };
    const { dots } = landDots(view, 8, [mask]);
    assert.ok(dots.length > 2000 && dots.length < 12000, `${dots.length}`);
    assert.ok(dots.every(([x, y]) => !(x >= mask.x && x <= mask.x + mask.w && y >= mask.y && y <= mask.y + mask.h)));
  });

  it('stays within the 40 KB gzip budget for map assets', () => {
    const file = fileURLToPath(new URL('../src/assets/atlas/land.ts', import.meta.url));
    const size = gzipSync(readFileSync(file)).length;
    assert.ok(size < 40_000, `${size} bytes gzipped`);
  });

  it('keeps locator crops inside the asset, and wraps a long name in two lines', () => {
    const b = locatorBounds(parsePlace('H100 cluster, Ankara', 'X', 2));
    assert.ok(b.east <= LAND.east && b.west >= LAND.west && b.north <= LAND.north && b.south >= LAND.south);
    assert.ok(b.east - b.west === 34);
    const lines = labelLines('Anatolian Sovereign Compute Cooperative', 160, (t) => estimateTextWidth(t, { face: 'sans', size: 13, weight: 600 }));
    assert.equal(lines.length, 2);
    assert.equal(lines.join(' '), 'Anatolian Sovereign Compute Cooperative');
  });
});
