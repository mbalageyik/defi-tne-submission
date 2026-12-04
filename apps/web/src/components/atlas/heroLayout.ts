/**
 * Geometry of the hero map (docs/DESIGN.md §4.1), as pure functions so the tests can check it: where
 * each provider's symbol goes (spread apart where cities are close), where the index board floats (on
 * a meridian, clear of the headline column and of both hubs), every label plate (no overlap with
 * anything), the flows from the providers into the board's rows, and the phone's numbered markers.
 */
import { fitBox, FLOW_HEAD, HUBS, kmToPx, mercatorY, placeLabels, placeText, polylineHitsRect, polylineNearPoint, project, rectsOverlap, routeFlow, sampleCubic, segmentCrossesLine, spreadSymbols, trimLine, type GeoBounds, type HubCode, type LabelItem, type LabelPlacement, type MapView, type Place, type Rect } from '../../lib/geo.js';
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
export function subLine(p: MapProvider, hubNamed = false): string {
  // inside a hub's inset the hub is named on the frame: an approximate place says "approx." alone
  const place = hubNamed && p.place.approximate ? 'approx.' : placeText(p.place);
  return [hardwareShort(p.hardware), `G${p.grade}`, place].filter(Boolean).join(' · ');
}

/** Plate sizes for a provider's label (px): name over sub-line, and the name alone. */
export function labelSizes(p: MapProvider, measure: Measure, hubNamed = false): { full: { w: number; h: number }; short: { w: number; h: number } } {
  const name = measure(mapName(p.name, p.hardware), NAME_STYLE);
  const sub = measure(subLine(p, hubNamed), TICK_STYLE);
  return { full: { w: Math.max(name, sub) + 8, h: 31 }, short: { w: name + 8, h: 20 } };
}

/** Baselines inside a plate (px from its top). */
export const PLATE_LINES = { name: 14.5, sub: 28.5, nameOnly: 15 } as const;

const REGION_STYLE: TextStyle = { face: 'sans', size: 11, weight: 600, tracking: 0.32, caps: true };

/** The symbol's clearance radius (px): rings around approximate or at-risk providers need more. */
export const symbolRadius = (p: MapProvider): number => (p.place.approximate || p.status === 'at-risk' ? 10 : 7);

/** How far a provider's drawn mark reaches from its centre (px): its ring with the ring's stroke, else the 9.5 px square or disc (ProviderMark). */
export const markRadius = (p: MapProvider): number => (p.place.approximate ? 10 : p.status === 'at-risk' ? 9.75 : p.delivering ? 8 : 4.75);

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

/**
 * A hub drawn enlarged in a framed inset (docs/DESIGN.md §4.1): its providers sit too close together on
 * the main map for a label each (the seed's five US East data centers fall within about 100 by 55 px at
 * 1440). The inset is the phone's device carried to the wider maps: its own projection, its own land,
 * the hub's name on a plate and the enlargement in words; the hub's flows leave from it.
 */
export interface HeroInset {
  readonly hub: HubCode;
  /** "US East". */
  readonly name: string;
  /** The frame on the map (px). */
  readonly box: Rect;
  /** The projection inside the frame; its (0, 0) sits at `origin` on the map, its width and height are the land's. */
  readonly view: MapView;
  readonly origin: Pt;
  /** The inset's scale over the main map's ("1.8" times). */
  readonly zoom: number;
  /** The hub's name plate, top left inside the frame (px). */
  readonly title: Rect;
  /** The plate with the enlargement in words, bottom right inside the frame (px). */
  readonly note: Rect;
  /** "enlarged 1.8×". */
  readonly noteText: string;
}

/** The number plate of a provider whose label went to the numbered list. */
export interface NumberMarker {
  readonly id: string;
  /** Its number in the list (1-based). */
  readonly n: number;
  /** Centre of the plate (px). */
  readonly x: number;
  readonly y: number;
}

/** A number plate's size (px): 15 wide for one digit, 20 for two, 16 tall. */
export const numberPlateSize = (n: number): { readonly w: number; readonly h: number } => ({ w: n >= 10 ? 20 : 15, h: 16 });

/**
 * Number plates beside the symbols of the listed providers: the first of eight places around the symbol
 * (top right first) that touches no label plate, no other symbol and no other number plate; the top
 * right when none is free.
 */
export function placeNumberMarkers(listed: readonly string[], symbols: readonly HeroSymbol[], plates: readonly Rect[]): NumberMarker[] {
  const out: NumberMarker[] = [];
  const taken: Rect[] = [];
  const offsets: readonly Pt[] = [
    [11, -11],
    [-11, -11],
    [11, 11],
    [-11, 11],
    [17, 0],
    [-17, 0],
    [0, -17],
    [0, 17],
  ];
  listed.forEach((id, i) => {
    const s = symbols.find((x) => x.id === id);
    if (!s) return;
    const n = i + 1;
    const { w, h } = numberPlateSize(n);
    const boxAt = ([dx, dy]: Pt): Rect => ({ x: s.x + dx - w / 2, y: s.y + dy - h / 2, w, h });
    const others = symbols.filter((o) => o.id !== id).map((o) => ({ x: o.x - o.r, y: o.y - o.r, w: 2 * o.r, h: 2 * o.r }));
    const free = offsets.find((o) => {
      const b = boxAt(o);
      return !plates.some((p) => rectsOverlap(p, b, 2)) && !others.some((r) => rectsOverlap(r, b, 1)) && !taken.some((t) => rectsOverlap(t, b, 2));
    });
    const at = free ?? offsets[0]!;
    taken.push(boxAt(at));
    out.push({ id, n, x: s.x + at[0], y: s.y + at[1] });
  });
  return out;
}

export interface HeroLayout {
  readonly variant: 'desktop' | 'tablet';
  /** The map's height (px): the desktop map grows until everything fits. */
  readonly height: number;
  readonly view: MapView;
  /** The board's box on the map (desktop), or null when the board sits under the map (tablet). */
  readonly board: Rect | null;
  /** Hubs drawn enlarged in an inset (at most one); their providers' symbols and labels sit inside it. */
  readonly insets: readonly HeroInset[];
  readonly symbols: readonly HeroSymbol[];
  readonly labels: readonly LabelPlacement[];
  readonly flows: readonly HeroFlow[];
  readonly trunks: readonly HeroTrunk[];
  /** The board's ports (desktop): the row and side a flow ends at, live when a live flow does. */
  readonly ports: readonly { readonly row: number; readonly side: 'l' | 'r'; readonly live: boolean }[];
  readonly regions: readonly RegionLabel[];
  /** Ids of providers whose label did not fit, in list order (numbered markers). */
  readonly listed: readonly string[];
  /** The numbered plate of each listed provider (its centre, px), beside its symbol where no plate, symbol or other number sits. */
  readonly markers: readonly NumberMarker[];
  /** Areas with text over the map, where the land is not drawn. */
  readonly masks: readonly Rect[];
  /** Scale bar: 1,000 km at 50 degrees north (px). */
  readonly scale: { readonly x: number; readonly y: number; readonly length: number };
  /** Leader lines that cross a flow (0 in a clean layout; the layout keeps a label rather than list it). */
  readonly crossings: number;
  /** Tablet: where the inset's frame went (see TabletFrame). */
  readonly frame?: TabletFrame | undefined;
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
  /**
   * Keep the room of a crowded hub's inset although no provider is known yet (desktop): the providers are
   * being read, and the map must not grow under the reader when they arrive.
   */
  readonly reserveInset?: boolean | undefined;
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

/** How far the board's corner ticks reach out of its edges (px; IndexBoard's CornerTicks). */
export const BOARD_TICKS = 17;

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
      // the neatline's corner ticks reach 17 px out of the board: the legend keeps clear of them
      if (legend && rectsOverlap(legend, r, BOARD_TICKS + 5)) continue;
      if (symbols.some((s) => rectsOverlap({ x: s.x - s.r, y: s.y - s.r, w: 2 * s.r, h: 2 * s.r }, r, 24))) continue;
      return r;
    }
  }
  return null;
}

// ── The enlarged inset of a crowded hub ───────────────────────────────────────────────────────────

/** The inset's frame: padding around the land, room for the name plate on top (px). */
export const INSET = { padX: 10, padTop: 28, padBottom: 10, height: 232, minWidth: 300, maxWidth: 440, gap: 18 } as const;

/** How far a feeder keeps from another provider's mark and its ring (px). */
export const FEEDER_CLEARANCE = 6;

/**
 * The bows a feeder tries (px off the straight line at its first and second third): straight, evenly
 * bowed, then lopsided; the least bowed first, so the first clear one is the one to keep.
 */
const FEEDER_BOWS: readonly (readonly [number, number])[] = (() => {
  const even = [12, 24, 36, 50, 66, 84].flatMap((b): [number, number][] => [
    [b, b],
    [-b, -b],
  ]);
  const lopsided = [24, 48, 72].flatMap((b): [number, number][] => [
    [b, 0],
    [-b, 0],
    [0, b],
    [0, -b],
  ]);
  const all: [number, number][] = [[0, 0], ...even, ...lopsided];
  return all.sort((p, q) => Math.abs(p[0]) + Math.abs(p[1]) - (Math.abs(q[0]) + Math.abs(q[1])));
})();

/** Room between the inset's right edge and the board, for the hub's flow that turns up into the board's left port (px). */
const INSET_FLOW_GAP = 56;

/** Tablet: room kept between an inset and the map's bottom edge, where the flows run to their ports (px). */
const TABLET_FLOW_BAND = 48;

/** Tablet: room between an inset's side and the nearest port on the bottom edge, for the flows that turn down into it (px). */
const TABLET_PORT_GAP = 36;

/** Tablet: the distance between two ports on the bottom edge (px). */
const TABLET_PORT_STEP = 28;

/**
 * The hub whose providers crowd the main map: at least three of them within 180 by 110 px (the most
 * crowded such hub). Null when every hub has room for its labels.
 */
export function crowdedHub(symbols: readonly HeroSymbol[], providers: readonly MapProvider[]): HubCode | null {
  let best: { hub: HubCode; n: number } | null = null;
  for (const hub of ['USE', 'EUW', 'TRC'] as const) {
    const mine = symbols.filter((_, i) => hubOf(providers[i]!) === hub);
    if (mine.length < 3) continue;
    const xs = mine.map((s) => s.x);
    const ys = mine.map((s) => s.y);
    if (Math.max(...xs) - Math.min(...xs) > 180 || Math.max(...ys) - Math.min(...ys) > 110) continue;
    if (!best || mine.length > best.n) best = { hub, n: mine.length };
  }
  return best?.hub ?? null;
}

/** "enlarged 1.8×": the inset's scale over the main map's, to one decimal. */
export const zoomText = (zoom: number): string => `enlarged ${zoom.toFixed(1)}×`;

/** Room the inset keeps around its providers for their labels: beside them, and above and below (px). */
const INSET_MARGIN = { x: 84, y: 50 } as const;

/** The inset of `hub` in the frame `box`: the hub's providers with room around them for their labels. */
export function heroInset(hub: HubCode, group: readonly MapProvider[], box: Rect, mainK: number, measure: Measure): HeroInset {
  const inner = { w: box.w - 2 * INSET.padX, h: box.h - INSET.padTop - INSET.padBottom };
  const lons = group.map((p) => p.place.lon);
  const ys = group.map((p) => mercatorY(p.place.lat));
  const spanX = Math.max(0.5, Math.max(...lons) - Math.min(...lons)) * RAD;
  const spanY = Math.max(0.004, Math.max(...ys) - Math.min(...ys));
  // the providers take the middle of the frame, as large as the margins for their labels allow (never smaller than the main map)
  const k = Math.max(mainK, Math.min((inner.w - 2 * INSET_MARGIN.x) / spanX, (inner.h - 2 * INSET_MARGIN.y) / spanY, mainK * 3));
  const cx = ((Math.min(...lons) + Math.max(...lons)) / 2) * RAD;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const view: MapView = { width: inner.w, height: inner.h, k, tx: inner.w / 2 - k * cx, ty: inner.h / 2 + k * cy };
  const name = HUBS[hub].name;
  const title = { x: box.x + 6, y: box.y + 6, w: measure(name, REGION_STYLE) + 8, h: 18 };
  const zoom = view.k / mainK;
  const noteText = zoomText(zoom);
  const nw = measure(noteText, TICK_STYLE) + 8;
  return {
    hub,
    name,
    box,
    view,
    origin: [box.x + INSET.padX, box.y + INSET.padTop],
    zoom,
    title,
    // top right, level with the name: the hub's flow leaves the frame through its side or its bottom
    note: { x: box.x + box.w - 6 - nw, y: box.y + 7, w: nw, h: 16 },
    noteText,
  };
}

/** Symbols of the inset's providers: projected in the inset, spread so that no two rings touch. */
function insetSymbols(inset: HeroInset, group: readonly MapProvider[]): HeroSymbol[] {
  const at = group.map((p) => {
    const [x, y] = project(inset.view, p.place.lon, p.place.lat);
    return [x + inset.origin[0], y + inset.origin[1]] as Pt;
  });
  const inner: Rect = { x: inset.origin[0] + 12, y: inset.origin[1] + 12, w: inset.view.width - 24, h: inset.view.height - 24 };
  const spread = spreadSymbols(at, 30, inner);
  return group.map((p, i) => ({ id: p.id, x: spread[i]![0], y: spread[i]![1], r: symbolRadius(p), at: at[i]! }));
}

/** The whole hero map for a size, or null when the desktop composition does not fit (use the tablet one). */
export function heroLayout(input: HeroInput, variant: 'desktop' | 'tablet'): HeroLayout | null {
  // a crowded hub in an inset (on the tablet, beside the flows' ports or above a band they run in),
  // else on the map with its labels on leaders: whichever labels the most providers, in that order
  const crowded = crowdedHub(heroSymbols(variant === 'tablet' ? tabletView(input) : heroView(input.width, 900, 730), input.providers), input.providers);
  const tries =
    variant === 'tablet'
      ? (['beside', 'free', 'narrow', 'band'] as const).map((frame) => composeLayout(input, 'tablet', crowded, frame)).concat(composeLayout(input, 'tablet', null, 'free'))
      : [composeLayout(input, 'desktop', crowded, 'free'), composeLayout(input, 'desktop', null, 'free')];
  // the fewest providers in the numbered list, then the fewest leaders across a flow
  const better = (l: HeroLayout | null, than: HeroLayout | null): boolean => l !== null && (than === null || l.listed.length < than.listed.length || (l.listed.length === than.listed.length && l.crossings < than.crossings));
  let best: HeroLayout | null = null;
  for (const l of tries) if (better(l, best)) best = l;
  // an inset whose labels did not all fit, or whose leaders cross a feeder: its flows may leave the
  // cluster lower or higher instead
  if (best && best.insets.length > 0 && (best.listed.length > 0 || best.crossings > 0)) {
    const hub = best.insets[0]!.hub;
    // the frame that won keeps its place; only where its flows leave the cluster changes
    const tabletFrame: TabletFrame = best.frame ?? 'free';
    for (const exit of ['low', 'high', 'far'] as const) {
      const l: HeroLayout | null = variant === 'tablet' ? composeLayout(input, 'tablet', crowded, tabletFrame, exit) : composeLayout(input, 'desktop', hub, 'free', exit);
      if (better(l, best)) best = l;
    }
  }
  return best;
}

const tabletView = (input: HeroInput): MapView => heroView(input.width, input.height, input.height - 120);

/**
 * Where a tablet inset goes: `beside` the flows' ports in the middle of the bottom edge, over the hub's
 * own place (`free`, as wide as it can be; `narrow`, about two fifths of the map, so the ports beside it
 * stay near the middle), or above a `band` kept clear for the flows that pass under it. Outside a band
 * frame the ports move beside the inset, so no flow from elsewhere crosses its land.
 */
type TabletFrame = 'beside' | 'free' | 'narrow' | 'band';

/** Where an inset's feeders meet, beside its cluster: level with its middle, or by its lower or upper edge. */
type InsetExit = 'mid' | 'low' | 'high' | 'far';

function composeLayout(input: HeroInput, variant: 'desktop' | 'tablet', crowded: HubCode | null, tabletFrame: TabletFrame, exit: InsetExit = 'mid'): HeroLayout | null {
  const { width, providers, boardRows, measure } = input;
  const text = input.text;
  const legendBottom = input.legendBottom ?? 20;
  const legendAt = (height: number): Rect => (input.legend ? { x: input.legend.x, y: height - legendBottom - input.legend.h, w: input.legend.w, h: input.legend.h } : { x: 0, y: height - 72, w: width, h: 72 });
  const inInset = (i: number): boolean => crowded !== null && hubOf(providers[i]!) === crowded;
  const group = providers.filter((_, i) => inInset(i));
  const outside = providers.filter((_, i) => !inInset(i));
  const textBottom = text.length ? Math.max(...text.map((t) => t.y + t.h)) : 0;
  const textLeft = text.length ? Math.min(...text.map((t) => t.x)) : 44;
  // desktop: the board's top edge sits on the 60 degrees north parallel and the map is placed from it;
  // the board (and the map with it) moves down until the symbols clear the headline column, and the
  // map is as tall as the board, the labels under the lowest symbol, the inset and the legend need
  let height = input.height;
  let view = variant === 'desktop' ? heroView(width, height, height - 170) : tabletView(input);
  let symbols = heroSymbols(view, providers);
  let board: Rect | null = null;
  let inset: HeroInset | null = null;
  if (variant === 'desktop') {
    const max = input.maxHeight ?? input.height + 160;
    const bh = input.boardHeight ?? boardHeight(boardRows.length);
    const legendH = input.legend?.h ?? 72;
    for (let top = 72; top + bh + 16 <= max; top += 4) {
      const probe = viewWithParallel(width, max, BOARD_PARALLEL, top - NEATLINE);
      const placed = heroSymbols(probe, providers);
      if (placed.some((sy, i) => !inInset(i) && text.some((t) => rectsOverlap(t, { x: sy.x - sy.r, y: sy.y - sy.r, w: 2 * sy.r, h: 2 * sy.r }, 10)))) continue;
      const free = placed.filter((_, i) => !inInset(i));
      const lowest = free.length ? Math.max(...free.map((sy) => sy.y)) : 0;
      let need = Math.max(input.height, Math.ceil(lowest + LABEL_ROOM + 12 + legendH + legendBottom));
      if (crowded || input.reserveInset) need = Math.max(need, Math.ceil(textBottom + INSET.gap + INSET.height + 16 + legendH + legendBottom));
      // the legend sits under the board where they share columns: try without it first, then under it
      for (const h of [need, Math.max(need, Math.ceil(top + bh + BOARD_TICKS + 5 + legendH + legendBottom))]) {
        if (h > max) continue;
        const v = viewWithParallel(width, h, BOARD_PARALLEL, top - NEATLINE);
        const b = placeBoard(v, free, outside, text, boardRows.length, top, input.boardHeight, legendAt(h));
        if (!b) continue;
        if (crowded) {
          // under the headline column, from its left edge to the gutter beside the board
          const box: Rect = { x: textLeft, y: Math.ceil(textBottom + INSET.gap), w: Math.min(INSET.maxWidth, Math.floor(b.x - INSET_FLOW_GAP - textLeft)), h: INSET.height };
          if (box.w < INSET.minWidth || rectsOverlap(box, legendAt(h), 12) || free.some((s) => rectsOverlap({ x: s.x - s.r, y: s.y - s.r, w: 2 * s.r, h: 2 * s.r }, box, 16))) continue;
          inset = heroInset(crowded, group, box, v.k, measure);
        }
        board = b;
        height = h;
        view = v;
        symbols = placed;
        break;
      }
      if (board) break;
    }
    if (!board) return null;
  } else if (crowded) {
    // tablet: the frame over the hub's own place on the map, clear of every other symbol
    const mine = symbols.filter((_, i) => inInset(i));
    const cx = (Math.min(...mine.map((s) => s.x)) + Math.max(...mine.map((s) => s.x))) / 2;
    const cy = (Math.min(...mine.map((s) => s.y)) + Math.max(...mine.map((s) => s.y))) / 2;
    // the tablet map has room to spare on the hub's side: a taller frame, as wide as the other hubs allow
    const h = Math.max(INSET.height, Math.min(256, Math.round(height * 0.55)));
    const legend = legendAt(height);
    const others = symbols.filter((_, i) => !inInset(i)).map((s) => ({ x: s.x - s.r, y: s.y - s.r, w: 2 * s.r, h: 2 * s.r }));
    // the flows run to ports in the middle of the bottom edge: a frame left (or right) of them lets the
    // hub's flow leave through its side; where there is no room for that, a band under the frame
    const portsLeft = width / 2 - ((boardRows.length - 1) * TABLET_PORT_STEP) / 2 - 24;
    const portsRight = width / 2 + ((boardRows.length - 1) * TABLET_PORT_STEP) / 2 + 24;
    const frame = (w: number): Rect => {
      let x = Math.min(Math.max(cx - w / 2, 44), width - 8 - w);
      if (tabletFrame === 'beside') x = cx < width / 2 ? Math.min(x, portsLeft - w) : Math.max(x, portsRight);
      return { x: Math.round(x), y: Math.round(Math.min(Math.max(cy - h / 2, 8), legend.y - 12 - (tabletFrame === 'band' ? TABLET_FLOW_BAND : 0) - h)), w, h };
    };
    // `narrow`: a frame that leaves the middle of the bottom edge to the ports beside it
    const widest = tabletFrame === 'narrow' ? Math.max(INSET.minWidth, Math.min(INSET.maxWidth, Math.floor((width * 0.42) / 20) * 20)) : INSET.maxWidth;
    for (let w = widest; w >= INSET.minWidth; w -= 20) {
      const box = frame(w);
      if (box.x < 44 || box.x + box.w > width - 8) continue;
      if (others.some((o) => rectsOverlap(o, box, 16))) continue;
      inset = heroInset(crowded, group, box, view.k, measure);
      break;
    }
    if (!inset) return null;
  }
  if (inset) {
    const inner = insetSymbols(inset, group);
    let k = 0;
    symbols = symbols.map((s, i) => (inInset(i) ? inner[k++]! : s));
  }
  const inInsetNow = (i: number): boolean => inset !== null && inInset(i);
  const legend = legendAt(height);
  const bounds: Rect = { x: 44, y: 8, w: width - 52, h: legend.y - 12 };
  const textObstacles = text.map((t) => grow(t, 14));
  // the board's neatline and corner ticks reach 16 px outside it
  const boardObstacle = board ? [grow(board, 18)] : [];
  const insetObstacle = inset ? [grow(inset.box, 6)] : [];

  // ports and junctions: one per board row fed from each side
  const fed = providers.map((p) => (p.key ? boardRows.indexOf(p.key) : -1));
  const sideOf = (i: number): 'l' | 'r' | 'down' => (variant === 'tablet' ? 'down' : hubOf(providers[i]!) === 'USE' ? 'l' : 'r');
  // tablet: the ports sit in the middle of the bottom edge, or beside an inset that would cover them (in
  // a `band` frame the flows pass under the inset instead), so no flow from outside the inset has to
  // cross its land to reach its port
  const portSpan = (boardRows.length - 1) * TABLET_PORT_STEP;
  let portStart = width / 2 - portSpan / 2;
  if (variant === 'tablet' && inset && tabletFrame !== 'band') {
    const b = inset.box;
    if (portStart < b.x + b.w + TABLET_PORT_GAP && portStart + portSpan > b.x - TABLET_PORT_GAP) {
      const after = b.x + b.w + TABLET_PORT_GAP;
      const before = b.x - TABLET_PORT_GAP - portSpan;
      if (after + portSpan <= width - 24) portStart = after;
      else if (before >= 24) portStart = before;
    }
  }
  const portOf = (row: number, side: 'l' | 'r' | 'down'): Pt => {
    if (side === 'down') return [portStart + row * TABLET_PORT_STEP, height];
    const b = board!;
    return [side === 'l' ? b.x : b.x + b.w, b.y + boardRowCentre(row)];
  };
  const junctionOf = (row: number, side: 'l' | 'r' | 'down'): Pt => {
    const p = portOf(row, side);
    return side === 'down' ? [p[0], p[1] - 26] : [p[0] + (side === 'l' ? -30 : 34), p[1]];
  };
  // a symbol as the flows see it: its drawn mark (with its ring) and 2 px around it
  const markOf = new Map(providers.map((p) => [p.id, markRadius(p)] as const));
  const symbolBox = (sy: HeroSymbol): Rect => {
    const r = Math.max(6, (markOf.get(sy.id) ?? 4.75) + 2);
    return { x: sy.x - r, y: sy.y - r, w: 2 * r, h: 2 * r };
  };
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
    // an inset's providers always meet at one collector, inside the frame, so one flow leaves it
    const framed = inset !== null && idx.every(inInsetNow);
    if (!framed && (Math.max(...xs) - Math.min(...xs) > 180 || Math.max(...ys) - Math.min(...ys) > 140)) continue;
    const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    let k: Pt = side === 'down' ? [(Math.min(...xs) + Math.max(...xs)) / 2, Math.max(...ys) + 30] : side === 'l' ? [Math.max(...xs) + 30, cy] : [Math.min(...xs) - 30, cy];
    if (framed) {
      // beside the cluster, on the side that faces the board, so the room above and below stays for the labels
      const b = inset!.box;
      const east = side === 'l' || (side === 'down' && b.x + b.w / 2 < width / 2);
      const ky = exit === 'low' ? Math.max(...ys) + 24 : exit === 'high' ? Math.min(...ys) - 24 : cy;
      // `far`: level with the middle, by the frame's side, so the feeders can pass round the labels beside the cluster
      k = exit === 'far' ? [east ? b.x + b.w - 14 : b.x + 14, ky] : east ? [Math.max(...xs) + (exit === 'mid' ? 30 : 24), ky] : [Math.min(...xs) - (exit === 'mid' ? 30 : 24), ky];
      k = [Math.min(Math.max(k[0], b.x + 12), b.x + b.w - 12), Math.min(Math.max(k[1], b.y + INSET.padTop + 6), b.y + b.h - 12)];
    }
    for (const i of idx) collectorOf.set(i, k);
  }
  type Leg = {
    readonly id: string;
    readonly row: number;
    readonly from: Pt;
    readonly to: Pt;
    readonly side: 'l' | 'r' | 'down';
    readonly self: HeroSymbol | null;
    readonly feeder: boolean;
    readonly live: boolean;
    /** Starts inside the inset (it may cross the frame; every other flow keeps out of it). */
    readonly framed: boolean;
  };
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
    const framed = inInsetNow(i);
    if (k) {
      legs.push({ id: p.id, row, from: [sy.x, sy.y], to: k, side, self: sy, feeder: true, live: isLive(p), framed });
      const key = `${k[0]},${k[1]}`;
      if (!seenCollector.has(key)) {
        seenCollector.add(key);
        legs.push({ id: `collector-${row}-${side}`, row, from: k, to: junctionOf(row, side), side, self: null, feeder: false, live: collectorLive.get(key) ?? false, framed });
      }
    } else legs.push({ id: p.id, row, from: [sy.x, sy.y], to: junctionOf(row, side), side, self: sy, feeder: false, live: isLive(p), framed });
  });
  // a feeder runs from a symbol to its collector: straight, or bowed around the cluster's other symbols
  // (kept FEEDER_CLEARANCE px from their marks, as far as the plates), the plates and the labels' leader lines
  const feeder = (leg: Leg, plates: readonly Rect[], leaders: readonly (readonly [Pt, Pt])[]): { d: string; points: Pt[]; clear: boolean } => {
    const others = symbols.filter((o) => o !== leg.self).map((o) => ({ c: [o.x, o.y] as Pt, r: (markOf.get(o.id) ?? 4.75) + FEEDER_CLEARANCE }));
    const [x0, y0] = leg.from;
    const [x1, y1] = leg.to;
    const len = Math.hypot(x1 - x0, y1 - y0) || 1;
    const nx = -(y1 - y0) / len;
    const ny = (x1 - x0) / len;
    let best: { d: string; points: Pt[]; score: number } | null = null;
    for (const [b1, b2] of FEEDER_BOWS) {
      const c1: Pt = [x0 + (x1 - x0) / 3 + nx * b1, y0 + (y1 - y0) / 3 + ny * b1];
      const c2: Pt = [x0 + ((x1 - x0) * 2) / 3 + nx * b2, y0 + ((y1 - y0) * 2) / 3 + ny * b2];
      const points = sampleCubic({ from: leg.from, c1, c2, to: leg.to }, 16);
      const inner = trimLine(points, FLOW_HEAD);
      const score =
        hard.filter((r) => polylineHitsRect(inner, r, 2)).length * 1e6 +
        others.filter((o) => polylineNearPoint(inner, o.c, o.r)).length * 100 +
        plates.filter((r) => polylineHitsRect(inner, r, 1)).length * 100 +
        leaders.filter(([a, b]) => segmentCrossesLine(a, b, inner)).length * 50 +
        (Math.abs(b1) + Math.abs(b2)) / 200;
      const d = `M${x0.toFixed(1)} ${y0.toFixed(1)}C${c1[0].toFixed(1)} ${c1[1].toFixed(1)} ${c2[0].toFixed(1)} ${c2[1].toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}`;
      if (!best || score < best.score) best = { d, points, score };
      if (score < 1) break;
    }
    return { d: best!.d, points: best!.points, clear: best!.score < 1 };
  };
  // desktop: the flow that leaves the inset keeps to its collector's band until it is out of the frame
  // (the frame above and below the band counts as a plate), so the room around the cluster stays for its labels
  const bandOf = (leg: Leg): Rect[] => {
    if (!inset || !leg.framed || leg.feeder || leg.side === 'down') return [];
    const b = inset.box;
    const y = leg.from[1];
    return [
      { x: b.x, y: b.y, w: b.w, h: y - 10 - b.y },
      { x: b.x, y: y + 10, w: b.w, h: b.y + b.h - y - 10 },
    ].filter((r) => r.h > 0);
  };
  const route = (leg: Leg, plates: readonly Rect[], leaders: readonly (readonly [Pt, Pt])[] = []) =>
    leg.feeder
      ? feeder(leg, plates, leaders)
      : routeFlow(leg.from, leg.to, leg.side, { hard: leg.framed ? hard : [...hard, ...insetObstacle], plates: [...plates, ...bandOf(leg)], symbols: symbols.filter((o) => o !== leg.self).map(symbolBox) }, leg.side === 'down' ? 40 : 30);
  // first pass: flows clear of the text and the board, for the region names and labels to avoid
  const draft = legs.map((leg) => route(leg, []));
  // what the labels keep clear of: each flow less the few px where it leaves its symbol, cut along its
  // length as the router cuts it (a straight first leg is part of the flow)
  const lines = draft.map((r) => trimLine(r.points, FLOW_HEAD));
  const mainIdx = providers.map((_, i) => i).filter((i) => !inInsetNow(i));
  const regions = placeRegions(
    mainIdx.map((i) => providers[i]!),
    mainIdx.map((i) => symbols[i]!),
    measure,
    [...hard, ...insetObstacle],
    bounds,
    lines,
  );
  const items: LabelItem[] = providers.map((p, i) => ({ id: p.id, x: symbols[i]!.x, y: symbols[i]!.y, r: symbols[i]!.r, ...labelSizes(p, measure, inInsetNow(i)) }));
  const scaleLength = kmToPx(view, 1000, 50);
  const scaleBox: Rect = { x: width - 40 - scaleLength - 6, y: legend.y - 34, w: scaleLength + 12, h: 30 };
  // the map's labels keep out of the inset; the inset's stay inside its frame, clear of its two plates
  const mainLabels = placeLabels(
    mainIdx.map((i) => items[i]!),
    { bounds, boxes: [...hard, ...insetObstacle, ...regions.map((r) => r.box), ...(variant === 'desktop' ? [scaleBox] : [])], lines },
  );
  // the inset's labels first keep clear of the flow that leaves the frame only; the feeders inside it
  // are then routed around the plates and the leader lines, and a feeder that still crosses a plate (or,
  // strictly, a leader) becomes an obstacle for the next try (at worst every feeder is one, as on the main
  // map). No plate ever sits on a feeder; no leader crosses one either, unless keeping every leader clear
  // would send a provider's label to the numbered list.
  let framedLabels: LabelPlacement[] = [];
  if (inset) {
    const framedItems = items.filter((_, i) => inInsetNow(i));
    const frameBounds: Rect = { x: inset.box.x + 4, y: inset.box.y + 4, w: inset.box.w - 8, h: inset.box.h - 8 };
    const feeders = legs.map((leg, k) => ({ leg, k })).filter(({ leg }) => leg.framed && leg.feeder);
    const placeFramed = (strict: boolean): LabelPlacement[] => {
      let out: LabelPlacement[] = [];
      const blocking = new Set<number>();
      for (let attempt = 0; attempt <= feeders.length; attempt++) {
        const insetLines = lines.filter((_, k) => !(legs[k]!.framed && legs[k]!.feeder) || blocking.has(k));
        out = placeLabels(framedItems, { bounds: frameBounds, boxes: [inset.title, inset.note], lines: insetLines });
        const insetPlates = [...out.flatMap((l) => (l.box ? [l.box] : [])), inset.title, inset.note];
        const insetLeaders = out.flatMap((l) => (l.leader ? [l.leader] : []));
        const crossing = feeders.filter(({ leg, k }) => {
          if (blocking.has(k)) return false;
          const pts = trimLine(route(leg, insetPlates, strict ? insetLeaders : []).points, FLOW_HEAD);
          return insetPlates.some((pl) => polylineHitsRect(pts, pl, 1)) || (strict && insetLeaders.some(([a, b]) => segmentCrossesLine(a, b, pts)));
        });
        if (crossing.length === 0) break;
        for (const { k } of crossing) blocking.add(k);
      }
      return out;
    };
    const cost = (r: readonly LabelPlacement[]): number => r.filter((l) => l.mode === 'list').length * 1000 + r.filter((l) => l.mode === 'name').length;
    framedLabels = placeFramed(true);
    if (cost(framedLabels) > 0) {
      const lenient = placeFramed(false);
      if (cost(lenient) < cost(framedLabels)) framedLabels = lenient;
    }
  }
  const byId = new Map([...mainLabels, ...framedLabels].map((l) => [l.id, l] as const));
  const placed = providers.map((p) => byId.get(p.id)!);
  // second pass: flows around the plates
  const placedPlates = [...placed.flatMap((l) => (l.box ? [l.box] : [])), ...regions.map((r) => r.box), ...(inset ? [inset.title, inset.note] : [])];
  const flows: HeroFlow[] = legs.map((leg) => {
    const r = route(
      leg,
      placedPlates,
      placed.flatMap((l) => (l.leader ? [l.leader] : [])),
    );
    return { id: leg.id, row: leg.row, d: r.d, points: r.points, clear: r.clear, live: leg.live };
  });
  // last check: a plate that a final flow still crosses (a route that found no clear way round it) goes,
  // its provider to the numbered list and a region name off the map, so no flow is ever drawn under a label
  const bodies = flows.map((f) => trimLine(f.points, FLOW_HEAD));
  const struck = (box: Rect): boolean => bodies.some((b) => polylineHitsRect(b, box));
  const labels: LabelPlacement[] = placed.map((l) => (l.box && struck(l.box) ? { id: l.id, mode: 'list' } : l));
  const shownRegions = regions.filter((r) => !struck(r.box));
  const plates = [...labels.flatMap((l) => (l.box ? [l.box] : [])), ...shownRegions.map((r) => r.box), ...(inset ? [inset.title, inset.note] : [])];
  const leaders = labels.flatMap((l) => (l.leader ? [l.leader] : []));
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
  const ports = [...trunkRows.values()].filter((t) => t.side !== 'down').map((t) => ({ row: t.row, side: t.side as 'l' | 'r', live: t.live }));
  const listed = labels.filter((l) => l.mode === 'list').map((l) => l.id);
  const markers = placeNumberMarkers(listed, symbols, plates);
  const length = scaleLength;
  let crossings = 0;
  for (const [a, b] of leaders) for (const f of flows) if (segmentCrossesLine(a, b, f.points.slice(1, -1))) crossings += 1;
  return {
    variant,
    height,
    view,
    board,
    insets: inset ? [inset] : [],
    symbols,
    labels,
    flows,
    trunks,
    ports,
    regions: shownRegions,
    listed,
    markers,
    masks: [...text.map((t) => grow(t, 20)), grow(legend, 4), ...(inset ? [inset.box] : [])],
    scale: { x: width - 40 - length, y: legend.y - 14, length },
    crossings,
    ...(variant === 'tablet' ? { frame: tabletFrame } : {}),
  };
}

export interface PhoneMarker {
  readonly id: string;
  readonly n: number;
  readonly x: number;
  readonly y: number;
  readonly at: Pt;
}

// ── Phone: one inset map per hub, numbered markers on plates ──────────────────────────────────────

/** A numbered marker's plate (px): a 20 px square. */
export const MARKER_PLATE = 20;

/** The distance kept between two markers' centres (px): two square plates never touch, even corner to corner. */
export const MARKER_SPACING = Math.ceil(MARKER_PLATE * Math.SQRT2) + 2;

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
 * The crop of a hub whose providers are not known yet (the phone while they are read): the region its
 * providers usually fall in.
 */
export const HUB_CROP: Readonly<Record<HubCode, GeoBounds>> = {
  USE: { west: -86, east: -71, north: 43, south: 35.5 },
  EUW: { west: -11, east: 21, north: 60, south: 37 },
  TRC: { west: 25, east: 45, north: 43, south: 35 },
};

/**
 * The phone's hub maps (docs/DESIGN.md §4.1): one inset per hub that has providers (US East, EU West,
 * then Turkiye), each `width` px wide and 180 to 280 px tall, its providers as numbered markers spread so
 * that no two plates touch, numbered like the list under the maps. The hubs in `always` are drawn even
 * without providers, from their usual crop (their land while the providers are read).
 */
export function phoneInsets(providers: readonly MapProvider[], width: number, always: readonly HubCode[] = []): PhoneInset[] {
  const out: PhoneInset[] = [];
  for (const hub of ['USE', 'EUW', 'TRC'] as const) {
    const group = providers.map((p, i) => ({ p, n: i + 1 })).filter(({ p }) => hubOf(p) === hub);
    if (group.length === 0 && !always.includes(hub)) continue;
    const b = group.length > 0 ? insetBounds(group.map((g) => g.p)) : HUB_CROP[hub];
    const spanX = (b.east - b.west) * RAD;
    const spanY = mercatorY(b.north) - mercatorY(b.south);
    const height = Math.round(Math.min(280, Math.max(180, (width * spanY) / spanX)));
    const view = fitBox(b, width, height);
    const at = group.map(({ p }) => project(view, p.place.lon, p.place.lat));
    const pad = MARKER_PLATE / 2 + 6;
    const spread = spreadSymbols(at, MARKER_SPACING, { x: pad, y: pad + 18, w: width - 2 * pad, h: height - 2 * pad - 18 });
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
