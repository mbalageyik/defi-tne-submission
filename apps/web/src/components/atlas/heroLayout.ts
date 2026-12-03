/**
 * Geometry of the hero map (docs/DESIGN.md §4.1), as pure functions so the tests can check it: where
 * each provider's symbol goes (spread apart where cities are close), where the index board floats (on
 * a meridian, clear of the headline column and of both hubs), every label plate (no overlap with
 * anything), the flows from the providers into the board's rows, and the phone's numbered markers.
 */
import { fitBox, HUBS, kmToPx, mercatorY, placeLabels, placeText, polylineHitsRect, project, rectsOverlap, routeFlow, sampleCubic, spreadSymbols, type GeoBounds, type HubCode, type LabelItem, type LabelPlacement, type MapView, type Place, type Rect } from '../../lib/geo.js';
import { boardHeight, boardRowCentre, BOARD_HERO } from './IndexBoard.js';
import { LABEL_STYLE, NAME_STYLE, TICK_STYLE, type TextStyle } from './text.js';

export interface MapProvider {
  readonly id: string;
  readonly name: string;
  readonly kind: 'dc' | 'local';
  readonly grade: number;
  /** The board key its prints feed ("DGT.G2.EUW.D2"), or null. */
  readonly key: string | null;
  readonly place: Place;
  readonly status: 'active' | 'at-risk' | 'idle';
  /** Connected to the gateway and serving a series in delivery now (or, on a recording, at the recorded time). */
  readonly delivering: boolean;
  /**
   * Live (docs/DESIGN.md §2.2.1): printed in the current index period or delivering now. Its flow is
   * magenta and moves; every other flow is still. Default: `delivering`.
   */
  readonly live?: boolean | undefined;
  /** The hardware text of its metadata ("H100 cluster, Frankfurt"). */
  readonly hardware?: string | undefined;
}

/** Whether a provider's flow is live (its `live`, else whether it delivers now). */
export const isLive = (p: MapProvider): boolean => p.live ?? p.delivering;

export type Measure = (text: string, style: TextStyle) => number;

type Pt = readonly [number, number];

/** The display name on the map: a trailing "(RTX 4090)" that repeats the hardware is dropped. */
export function mapName(name: string, hardware?: string | undefined): string {
  const m = /^(.*\S)\s*\(([^()]*)\)\s*$/.exec(name);
  if (m && hardware && foldSpace(hardware).includes(foldSpace(m[2]!))) return m[1]!;
  return name;
}

const foldSpace = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** "H100", "2x Mac Studio": the hardware before its comma, without "cluster". */
export function hardwareShort(hardware?: string | undefined): string | null {
  if (!hardware) return null;
  const head = hardware.split(',')[0]!.replace(/\s+cluster$/i, '').trim();
  return head === '' ? null : head;
}

/** The label's second line: "H100 · G2 · Frankfurt", ending in "approx." when only the hub is known. */
export function subLine(p: MapProvider): string {
  return [hardwareShort(p.hardware), `G${p.grade}`, placeText(p.place)].filter(Boolean).join(' · ');
}

/** Plate sizes for a provider's label (px): name over sub-line, and the name alone. */
export function labelSizes(p: MapProvider, measure: Measure): { full: { w: number; h: number }; short: { w: number; h: number } } {
  const name = measure(mapName(p.name, p.hardware), NAME_STYLE);
  const sub = measure(subLine(p), TICK_STYLE);
  return { full: { w: Math.max(name, sub) + 8, h: 31 }, short: { w: name + 8, h: 20 } };
}

/** Baselines inside a plate (px from its top). */
export const PLATE_LINES = { name: 14.5, sub: 28.5, nameOnly: 15 } as const;

const REGION_STYLE: TextStyle = { face: 'sans', size: 11, weight: 600, tracking: 0.32, caps: true };

/** The symbol's clearance radius (px): rings around approximate or at-risk providers need more. */
export const symbolRadius = (p: MapProvider): number => (p.place.approximate || p.status === 'at-risk' ? 10 : 7);

export interface HeroSymbol {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly r: number;
  /** Where the place really is, when spreading moved the symbol away from it. */
  readonly at: Pt;
}

export interface HeroFlow {
  readonly id: string;
  readonly row: number;
  readonly d: string;
  /** The path sampled as a polyline (for collision tests). */
  readonly points: readonly Pt[];
  readonly clear: boolean;
  /** A live provider's flow (or a collector's, when one of its providers is live). */
  readonly live: boolean;
}

export interface HeroTrunk {
  readonly row: number;
  readonly side: 'l' | 'r' | 'down';
  readonly d: string;
  /** Live when any flow into it is. */
  readonly live: boolean;
}

export interface RegionLabel {
  readonly code: HubCode;
  readonly text: string;
  readonly box: Rect;
}

export interface HeroLayout {
  readonly variant: 'desktop' | 'tablet';
  /** The map's height (px): the desktop map grows until everything fits. */
  readonly height: number;
  readonly view: MapView;
  /** The board's box on the map (desktop), or null when the board sits under the map (tablet). */
  readonly board: Rect | null;
  readonly symbols: readonly HeroSymbol[];
  readonly labels: readonly LabelPlacement[];
  readonly flows: readonly HeroFlow[];
  readonly trunks: readonly HeroTrunk[];
  readonly ports: readonly { readonly row: number; readonly side: 'l' | 'r' }[];
  readonly regions: readonly RegionLabel[];
  /** Ids of providers whose label did not fit, in list order (numbered markers). */
  readonly listed: readonly string[];
  /** Areas with text over the map, where the land is not drawn. */
  readonly masks: readonly Rect[];
  /** Scale bar: 1,000 km at 50 degrees north (px). */
  readonly scale: { readonly x: number; readonly y: number; readonly length: number };
}

export interface HeroInput {
  readonly width: number;
  /** The smallest height to try (px); the desktop map grows (up to `maxHeight`) until everything fits. */
  readonly height: number;
  readonly maxHeight?: number | undefined;
  readonly providers: readonly MapProvider[];
  readonly boardRows: readonly string[];
  /** Boxes of the headline column's parts (kicker, headline, lede, buttons, note), relative to the map. */
  readonly text: readonly Rect[];
  /** The legend and provenance block, anchored `legendBottom` px above the map's bottom edge. */
  readonly legend?: { readonly x: number; readonly w: number; readonly h: number } | undefined;
  readonly legendBottom?: number | undefined;
  readonly measure: Measure;
  /** Board height when it is not the hero board of `boardRows` (a notice in its place). */
  readonly boardHeight?: number | undefined;
}

/** Desktop and tablet map bounds: the North Atlantic from 97 W to 35 E. */
export const HERO_BOUNDS: GeoBounds = { west: -97, east: 35, north: 70, south: 20 };

/** The desktop view: the full width, US East's hub a fixed distance above the bottom. */
export function heroView(width: number, height: number, hubY: number): MapView {
  const RAD = Math.PI / 180;
  const k = width / ((HERO_BOUNDS.east - HERO_BOUNDS.west) * RAD);
  const tx = -k * HERO_BOUNDS.west * RAD;
  const ty = hubY + k * mercatorY(HUBS.USE.lat);
  return { width, height, k, tx, ty };
}

const grow = (r: Rect, by: number): Rect => ({ x: r.x - by, y: r.y - by, w: r.w + 2 * by, h: r.h + 2 * by });

function hubOf(p: MapProvider): HubCode {
  return p.place.hub ?? (p.place.lon < -30 ? 'USE' : p.place.lon > 26 ? 'TRC' : 'EUW');
}

/** Symbols for a view: projected, then spread so that no two are closer than `minDist`. */
export function heroSymbols(view: MapView, providers: readonly MapProvider[], minDist = 16): HeroSymbol[] {
  const at = providers.map((p) => project(view, p.place.lon, p.place.lat));
  const spread = spreadSymbols(at, minDist);
  return providers.map((p, i) => ({ id: p.id, x: spread[i]![0], y: spread[i]![1], r: symbolRadius(p), at: at[i]! }));
}

/** Region names above their hub's symbols (or beside them), clear of the text and the board. */
function placeRegions(providers: readonly MapProvider[], symbols: readonly HeroSymbol[], measure: Measure, avoid: readonly Rect[], bounds: Rect, lines: readonly (readonly Pt[])[] = []): RegionLabel[] {
  const out: RegionLabel[] = [];
  for (const code of ['USE', 'EUW', 'TRC'] as const) {
    const mine = symbols.filter((_, i) => hubOf(providers[i]!) === code);
    if (mine.length === 0) continue;
    const text = HUBS[code].name;
    const w = measure(text, REGION_STYLE) + 8;
    const h = 18;
    const top = Math.min(...mine.map((s) => s.y));
    const bottom = Math.max(...mine.map((s) => s.y));
    const left = Math.min(...mine.map((s) => s.x));
    const right = Math.max(...mine.map((s) => s.x));
    const cx = (left + right) / 2;
    const tries: Rect[] = [
      { x: cx - w / 2, y: top - 58, w, h },
      { x: cx - w / 2, y: top - 80, w, h },
      { x: left - w - 40, y: top - 30, w, h },
      { x: right + 40, y: top - 30, w, h },
      { x: cx - w / 2, y: bottom + 52, w, h },
      { x: cx - w / 2, y: bottom + 76, w, h },
    ];
    const taken = [...avoid, ...out.map((r) => r.box), ...symbols.map((s) => ({ x: s.x - s.r, y: s.y - s.r, w: 2 * s.r, h: 2 * s.r }))];
    const box = tries.find((b) => b.x >= bounds.x && b.y >= bounds.y && b.x + b.w <= bounds.x + bounds.w && b.y + b.h <= bounds.y + bounds.h && !taken.some((t) => rectsOverlap(t, b, 6)) && !lines.some((l) => polylineHitsRect(l, b, 3)));
    if (box) out.push({ code, text, box });
  }
  return out;
}

/** Room left between the headline column and the board's left edge, for the flows that turn up into its left ports (px). */
export const BOARD_GUTTER = 64;

/** The board's neatline sits 4 px outside its edge (a 1 px outline 3 px out): its edge is 4 px in from the graticule line. */
export const NEATLINE = 4;

/** The parallel the board's top edge sits on (degrees north). */
export const BOARD_PARALLEL = 60;

/** Room kept under the lowest symbol for its label (px). */
const LABEL_ROOM = 72;

/** x of the meridians the graticule draws (every 10 degrees), as the Graticule rounds them. */
export function graticuleXs(view: MapView): number[] {
  const out: number[] = [];
  for (let lon = -180; lon <= 180; lon += 10) {
    const x = Math.round(project(view, lon, 0)[0]);
    if (x > 0 && x < view.width) out.push(x);
  }
  return out;
}

/** y of the parallels the graticule draws (20 to 70 degrees north). */
export function graticuleYs(view: MapView): number[] {
  return [70, 60, 50, 40, 30, 20].map((lat) => Math.round(project(view, 0, lat)[1])).filter((y) => y > 0 && y < view.height);
}

/** The desktop view whose `lat` parallel falls on the row `y` (px): the map is placed from the board. */
export function viewWithParallel(width: number, height: number, lat: number, y: number): MapView {
  const RAD = Math.PI / 180;
  const k = width / ((HERO_BOUNDS.east - HERO_BOUNDS.west) * RAD);
  return { width, height, k, tx: -k * HERO_BOUNDS.west * RAD, ty: y + k * mercatorY(lat) };
}

/**
 * Where the board sits for a given top: a map inset whose neatline lies on a meridian of the graticule
 * (its left edge), near the middle of the Atlantic; clear of every text box (with a gutter between the
 * headline column and the board for the flows that turn up into its left ports), the legend and every
 * symbol, with US East's symbols to its left and the others to its right. Null when no meridian works.
 */
export function placeBoard(view: MapView, symbols: readonly HeroSymbol[], providers: readonly MapProvider[], text: readonly Rect[], rows: number, top: number, heightOverride?: number | undefined, legend?: Rect | undefined): Rect | null {
  const west = symbols.filter((_, i) => hubOf(providers[i]!) === 'USE');
  const east = symbols.filter((_, i) => hubOf(providers[i]!) !== 'USE');
  const xw = west.length ? Math.max(...west.map((s) => s.x)) : project(view, -70, 40)[0];
  const xe = east.length ? Math.min(...east.map((s) => s.x)) : project(view, -10, 45)[0];
  const ideal = (xw + xe) / 2;
  const h = heightOverride ?? boardHeight(rows);
  const lefts = graticuleXs(view).map((x) => x + NEATLINE);
  for (const w of [BOARD_HERO.width, 352, 320]) {
    const xs = [...lefts].sort((a, b) => Math.abs(a + w / 2 - ideal) - Math.abs(b + w / 2 - ideal));
    for (const x of xs) {
      if (x < 24 || x + w > view.width - 24) continue;
      if (west.some((s) => s.x > x - 56) || east.some((s) => s.x < x + w + 36)) continue;
      const r = { x, y: top, w, h };
      if (r.y < 72 || r.y + r.h > view.height - 16) continue;
      if (text.some((t) => rectsOverlap(t, r, 14))) continue;
      // a text block to the left that shares the board's height leaves a gutter for the flows
      if (text.some((t) => t.x < r.x && t.y < r.y + r.h && t.y + t.h > r.y && r.x - (t.x + t.w) < BOARD_GUTTER)) continue;
      if (legend && rectsOverlap(legend, r, 12)) continue;
      if (symbols.some((s) => rectsOverlap({ x: s.x - s.r, y: s.y - s.r, w: 2 * s.r, h: 2 * s.r }, r, 24))) continue;
      return r;
    }
  }
  return null;
}

/** The whole hero map for a size, or null when the desktop composition does not fit (use the tablet one). */
export function heroLayout(input: HeroInput, variant: 'desktop' | 'tablet'): HeroLayout | null {
  const { width, providers, boardRows, measure } = input;
  const text = input.text;
  const legendBottom = input.legendBottom ?? 20;
  const legendAt = (height: number): Rect => (input.legend ? { x: input.legend.x, y: height - legendBottom - input.legend.h, w: input.legend.w, h: input.legend.h } : { x: 0, y: height - 72, w: width, h: 72 });
  // desktop: the board's top edge sits on the 60 degrees north parallel and the map is placed from it;
  // the board (and the map with it) moves down until the symbols clear the headline column, and the
  // map is as tall as the board, the labels under the lowest symbol and the legend need
  let height = input.height;
  let view = heroView(width, height, variant === 'desktop' ? height - 170 : height - 120);
  let symbols = heroSymbols(view, providers);
  let board: Rect | null = null;
  if (variant === 'desktop') {
    const max = input.maxHeight ?? input.height + 160;
    const bh = input.boardHeight ?? boardHeight(boardRows.length);
    const legendH = input.legend?.h ?? 72;
    for (let top = 72; top + bh + 16 <= max; top += 4) {
      const probe = viewWithParallel(width, max, BOARD_PARALLEL, top - NEATLINE);
      const placed = heroSymbols(probe, providers);
      if (placed.some((sy) => text.some((t) => rectsOverlap(t, { x: sy.x - sy.r, y: sy.y - sy.r, w: 2 * sy.r, h: 2 * sy.r }, 10)))) continue;
      const lowest = placed.length ? Math.max(...placed.map((sy) => sy.y)) : 0;
      const need = Math.max(input.height, Math.ceil(lowest + LABEL_ROOM + 12 + legendH + legendBottom));
      // the legend sits under the board where they share columns: try without it first, then under it
      for (const h of [need, Math.max(need, Math.ceil(top + bh + 12 + legendH + legendBottom))]) {
        if (h > max) continue;
        const v = viewWithParallel(width, h, BOARD_PARALLEL, top - NEATLINE);
        const b = placeBoard(v, placed, providers, text, boardRows.length, top, input.boardHeight, legendAt(h));
        if (b) {
          board = b;
          height = h;
          view = v;
          symbols = placed;
          break;
        }
      }
      if (board) break;
    }
    if (!board) return null;
  }
  const legend = legendAt(height);
  const bounds: Rect = { x: 44, y: 8, w: width - 52, h: legend.y - 12 };
  const textObstacles = text.map((t) => grow(t, 14));
  // the board's neatline and corner ticks reach 16 px outside it
  const boardObstacle = board ? [grow(board, 18)] : [];

  // ports and junctions: one per board row fed from each side
  const fed = providers.map((p) => (p.key ? boardRows.indexOf(p.key) : -1));
  const sideOf = (i: number): 'l' | 'r' | 'down' => (variant === 'tablet' ? 'down' : hubOf(providers[i]!) === 'USE' ? 'l' : 'r');
  const portOf = (row: number, side: 'l' | 'r' | 'down'): Pt => {
    if (side === 'down') {
      const n = boardRows.length;
      return [width / 2 + (row - (n - 1) / 2) * 28, height];
    }
    const b = board!;
    return [side === 'l' ? b.x : b.x + b.w, b.y + boardRowCentre(row)];
  };
  const junctionOf = (row: number, side: 'l' | 'r' | 'down'): Pt => {
    const p = portOf(row, side);
    return side === 'down' ? [p[0], p[1] - 26] : [p[0] + (side === 'l' ? -30 : 34), p[1]];
  };
  const symbolBox = (sy: HeroSymbol): Rect => ({ x: sy.x - 6, y: sy.y - 6, w: 12, h: 12 });
  const hard = [...textObstacles, ...boardObstacle];
  // providers that feed the same row from a tight cluster meet at a collector beside the cluster, and
  // one flow carries their prints on to the board (fewer lines through the cluster's labels)
  const groups = new Map<string, number[]>();
  providers.forEach((_, i) => {
    if (fed[i]! < 0) return;
    const key = `${fed[i]}${sideOf(i)}`;
    groups.set(key, [...(groups.get(key) ?? []), i]);
  });
  const collectorOf = new Map<number, Pt>();
  for (const idx of groups.values()) {
    if (idx.length < 2) continue;
    const xs = idx.map((i) => symbols[i]!.x);
    const ys = idx.map((i) => symbols[i]!.y);
    const side = sideOf(idx[0]!);
    if (Math.max(...xs) - Math.min(...xs) > 180 || Math.max(...ys) - Math.min(...ys) > 140) continue;
    const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const k: Pt = side === 'down' ? [(Math.min(...xs) + Math.max(...xs)) / 2, Math.max(...ys) + 30] : side === 'l' ? [Math.max(...xs) + 30, cy] : [Math.min(...xs) - 30, cy];
    for (const i of idx) collectorOf.set(i, k);
  }
  type Leg = { readonly id: string; readonly row: number; readonly from: Pt; readonly to: Pt; readonly side: 'l' | 'r' | 'down'; readonly self: HeroSymbol | null; readonly feeder: boolean; readonly live: boolean };
  const legs: Leg[] = [];
  const collectorLive = new Map<string, boolean>();
  providers.forEach((p, i) => {
    const k = collectorOf.get(i);
    if (k) collectorLive.set(`${k[0]},${k[1]}`, (collectorLive.get(`${k[0]},${k[1]}`) ?? false) || isLive(p));
  });
  const seenCollector = new Set<string>();
  providers.forEach((p, i) => {
    const row = fed[i]!;
    if (row < 0) return;
    const side = sideOf(i);
    const sy = symbols[i]!;
    const k = collectorOf.get(i);
    if (k) {
      legs.push({ id: p.id, row, from: [sy.x, sy.y], to: k, side, self: sy, feeder: true, live: isLive(p) });
      const key = `${k[0]},${k[1]}`;
      if (!seenCollector.has(key)) {
        seenCollector.add(key);
        legs.push({ id: `collector-${row}-${side}`, row, from: k, to: junctionOf(row, side), side, self: null, feeder: false, live: collectorLive.get(key) ?? false });
      }
    } else legs.push({ id: p.id, row, from: [sy.x, sy.y], to: junctionOf(row, side), side, self: sy, feeder: false, live: isLive(p) });
  });
  // a feeder runs from a symbol to its collector: straight, or bowed around the cluster's other symbols
  const feeder = (leg: Leg, plates: readonly Rect[]): { d: string; points: Pt[]; clear: boolean } => {
    const others = symbols.filter((o) => o !== leg.self).map(symbolBox);
    const [x0, y0] = leg.from;
    const [x1, y1] = leg.to;
    const len = Math.hypot(x1 - x0, y1 - y0) || 1;
    const nx = -(y1 - y0) / len;
    const ny = (x1 - x0) / len;
    let best: { d: string; points: Pt[]; score: number } | null = null;
    for (const bow of [0, 12, -12, 24, -24, 36, -36]) {
      const c1: Pt = [x0 + (x1 - x0) / 3 + nx * bow, y0 + (y1 - y0) / 3 + ny * bow];
      const c2: Pt = [x0 + ((x1 - x0) * 2) / 3 + nx * bow, y0 + ((y1 - y0) * 2) / 3 + ny * bow];
      const points = sampleCubic({ from: leg.from, c1, c2, to: leg.to }, 16);
      const inner = points.filter((pt) => Math.hypot(pt[0] - x0, pt[1] - y0) > 8);
      const score =
        hard.filter((r) => polylineHitsRect(inner, r, 2)).length * 1e6 + others.filter((r) => polylineHitsRect(inner, r, 1)).length * 10 + plates.filter((r) => polylineHitsRect(inner, r, 1)).length * 100 + Math.abs(bow) / 100;
      const d = `M${x0.toFixed(1)} ${y0.toFixed(1)}C${c1[0].toFixed(1)} ${c1[1].toFixed(1)} ${c2[0].toFixed(1)} ${c2[1].toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}`;
      if (!best || score < best.score) best = { d, points, score };
    }
    return { d: best!.d, points: best!.points, clear: best!.score < 1 };
  };
  const route = (leg: Leg, plates: readonly Rect[]) =>
    leg.feeder ? feeder(leg, plates) : routeFlow(leg.from, leg.to, leg.side, { hard, plates, symbols: symbols.filter((o) => o !== leg.self).map(symbolBox) }, leg.side === 'down' ? 40 : 30);
  // first pass: flows clear of the text and the board, for the region names and labels to avoid
  const draft = legs.map((leg) => route(leg, []));
  const lines = draft.map((r) => (r.points.length > 2 ? r.points.slice(2) : r.points));
  const regions = placeRegions(providers, symbols, measure, hard, bounds, lines);
  const items: LabelItem[] = providers.map((p, i) => ({ id: p.id, x: symbols[i]!.x, y: symbols[i]!.y, r: symbols[i]!.r, ...labelSizes(p, measure) }));
  const scaleLength = kmToPx(view, 1000, 50);
  const scaleBox: Rect = { x: width - 40 - scaleLength - 6, y: legend.y - 34, w: scaleLength + 12, h: 30 };
  const labels = placeLabels(items, { bounds, boxes: [...hard, ...regions.map((r) => r.box), ...(variant === 'desktop' ? [scaleBox] : [])], lines });
  // second pass: flows around the plates
  const plates = [...labels.flatMap((l) => (l.box ? [l.box] : [])), ...regions.map((r) => r.box)];
  const flows: HeroFlow[] = legs.map((leg) => {
    const r = route(leg, plates);
    return { id: leg.id, row: leg.row, d: r.d, points: r.points, clear: r.clear, live: leg.live };
  });
  const trunkRows = new Map<string, { row: number; side: 'l' | 'r' | 'down'; live: boolean }>();
  for (const leg of legs) {
    const key = `${leg.row}${leg.side}`;
    trunkRows.set(key, { row: leg.row, side: leg.side, live: (trunkRows.get(key)?.live ?? false) || leg.live });
  }
  const trunks: HeroTrunk[] = [...trunkRows.values()].map(({ row, side, live }) => {
    const j = junctionOf(row, side);
    const p = portOf(row, side);
    return { row, side, live, d: `M${j[0].toFixed(1)} ${j[1].toFixed(1)}L${p[0].toFixed(1)} ${p[1].toFixed(1)}` };
  });
  const ports = [...trunkRows.values()].filter((t) => t.side !== 'down').map((t) => ({ row: t.row, side: t.side as 'l' | 'r' }));
  const listed = labels.filter((l) => l.mode === 'list').map((l) => l.id);
  const length = scaleLength;
  return {
    variant,
    height,
    view,
    board,
    symbols,
    labels,
    flows,
    trunks,
    ports,
    regions,
    listed,
    masks: [...text.map((t) => grow(t, 20)), grow(legend, 4)],
    scale: { x: width - 40 - length, y: legend.y - 14, length },
  };
}

// ── Phone: the hub map with numbered markers ──────────────────────────────────────────────────────

export interface PhoneMarker {
  readonly id: string;
  readonly n: number;
  readonly x: number;
  readonly y: number;
  readonly at: Pt;
}

/** The crop around every provider (with a margin), for the phone's hub map. */
export function hubBounds(providers: readonly MapProvider[]): GeoBounds {
  if (providers.length === 0) return { west: -85, east: 25, north: 62, south: 32 };
  const lons = providers.map((p) => p.place.lon);
  const lats = providers.map((p) => p.place.lat);
  return { west: Math.min(...lons) - 10, east: Math.max(...lons) + 10, north: Math.min(70, Math.max(...lats) + 6), south: Math.max(20, Math.min(...lats) - 6) };
}

/** Numbered markers on the phone map: projected, then spread so that their rings (22 px) never touch. */
export function phoneMarkers(providers: readonly MapProvider[], width: number, height: number): { view: MapView; markers: PhoneMarker[] } {
  const view = fitBox(hubBounds(providers), width, height);
  const at = providers.map((p) => project(view, p.place.lon, p.place.lat));
  const spread = spreadSymbols(at, 28, { x: 12, y: 12, w: width - 24, h: height - 24 });
  const markers = providers.map((p, i) => {
    const [x, y] = spread[i]!;
    return { id: p.id, n: i + 1, x, y, at: at[i]! };
  });
  return { view, markers };
}

// ── Phone: one inset map per hub, numbered markers on plates ──────────────────────────────────────

/** A numbered marker's plate (px): 20 px square, so two plates never touch when centres are 26 px apart. */
export const MARKER_PLATE = 20;

export interface PhoneInset {
  readonly hub: HubCode;
  /** "US East". */
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly view: MapView;
  /** The hub's providers; `n` is the provider's number in the whole list (1-based, list order). */
  readonly markers: readonly PhoneMarker[];
}

const RAD = Math.PI / 180;

/** The crop of one hub: its providers with a margin, never smaller than 6 by 3.5 degrees. */
export function insetBounds(group: readonly MapProvider[]): GeoBounds {
  const lons = group.map((p) => p.place.lon);
  const lats = group.map((p) => p.place.lat);
  const cx = (Math.min(...lons) + Math.max(...lons)) / 2;
  const cy = (Math.min(...lats) + Math.max(...lats)) / 2;
  const halfX = Math.max(3, (Math.max(...lons) - Math.min(...lons)) / 2 + 2.5);
  const halfY = Math.max(1.75, (Math.max(...lats) - Math.min(...lats)) / 2 + 1.6);
  return { west: cx - halfX, east: cx + halfX, north: Math.min(70, cy + halfY), south: Math.max(20, cy - halfY) };
}

/**
 * The phone's hub maps (docs/DESIGN.md §4.1): one inset per hub that has providers (US East, EU West,
 * then Türkiye), each `width` px wide and 180 to 280 px tall, its providers as numbered markers spread so
 * that no two plates touch, numbered like the list under the maps.
 */
export function phoneInsets(providers: readonly MapProvider[], width: number): PhoneInset[] {
  const out: PhoneInset[] = [];
  for (const hub of ['USE', 'EUW', 'TRC'] as const) {
    const group = providers.map((p, i) => ({ p, n: i + 1 })).filter(({ p }) => hubOf(p) === hub);
    if (group.length === 0) continue;
    const b = insetBounds(group.map((g) => g.p));
    const spanX = (b.east - b.west) * RAD;
    const spanY = mercatorY(b.north) - mercatorY(b.south);
    const height = Math.round(Math.min(280, Math.max(180, (width * spanY) / spanX)));
    const view = fitBox(b, width, height);
    const at = group.map(({ p }) => project(view, p.place.lon, p.place.lat));
    const pad = MARKER_PLATE / 2 + 6;
    const spread = spreadSymbols(at, MARKER_PLATE + 6, { x: pad, y: pad + 18, w: width - 2 * pad, h: height - 2 * pad - 18 });
    out.push({
      hub,
      name: HUBS[hub].name,
      width,
      height,
      view,
      markers: group.map(({ p, n }, k) => ({ id: p.id, n, x: spread[k]![0], y: spread[k]![1], at: at[k]! })),
    });
  }
  return out;
}

export { LABEL_STYLE, REGION_STYLE };
