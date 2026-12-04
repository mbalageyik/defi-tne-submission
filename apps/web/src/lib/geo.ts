/**
 * Geography for the Atlas map (docs/DESIGN.md §3.3, §4.1): where a provider is, from the free text of
 * its registry metadata ("H100 cluster, Frankfurt", "Lisbon Homelab (RTX 4090)"); the Mercator
 * projection fitted to the rendered width (map text never scales); label placement that never lets a
 * label touch another label, a symbol, a flow, the index board or the headline column; and flow routing
 * around the label plates. Pure functions, no React: the map components and the tests call them.
 */

// ── Hubs and the gazetteer ────────────────────────────────────────────────────────────────────────

export type HubCode = 'USE' | 'EUW' | 'TRC';

export interface Hub {
  readonly code: HubCode;
  /** Region number in the registry and the DGT (0 US East, 1 EU West, 2 Turkiye). */
  readonly region: number;
  readonly name: string;
  /** Where an approximate position goes: the middle of the hub, away from its named cities. */
  readonly lat: number;
  readonly lon: number;
}

export const HUBS: Readonly<Record<HubCode, Hub>> = {
  USE: { code: 'USE', region: 0, name: 'US East', lat: 39.4, lon: -79.2 },
  EUW: { code: 'EUW', region: 1, name: 'EU West', lat: 48.6, lon: 7.4 },
  TRC: { code: 'TRC', region: 2, name: 'T\u00fcrkiye', lat: 39.3, lon: 31.6 },
};

export const hubOfRegion = (region: number | null | undefined): Hub | null =>
  region === 0 ? HUBS.USE : region === 1 ? HUBS.EUW : region === 2 ? HUBS.TRC : null;

export interface City {
  readonly name: string;
  readonly hub: HubCode;
  readonly lat: number;
  readonly lon: number;
  /** Other spellings, written without diacritics (matching folds them). */
  readonly aliases?: readonly string[];
}

/**
 * The cities of the three hubs: the seed's and the common data-center cities. Positions are city
 * centres (Ashburn: the Loudoun County data-center cluster), to two decimals.
 */
export const CITIES: readonly City[] = [
  // US East
  { name: 'Ashburn', hub: 'USE', lat: 39.04, lon: -77.49, aliases: ['Loudoun', 'Northern Virginia', 'N. Virginia', 'NoVA'] },
  { name: 'Richmond', hub: 'USE', lat: 37.54, lon: -77.44 },
  { name: 'Columbus', hub: 'USE', lat: 39.96, lon: -83.0 },
  { name: 'Newark', hub: 'USE', lat: 40.74, lon: -74.17 },
  { name: 'New York', hub: 'USE', lat: 40.71, lon: -74.01, aliases: ['New York City', 'NYC', 'Manhattan'] },
  { name: 'Boston', hub: 'USE', lat: 42.36, lon: -71.06 },
  { name: 'Philadelphia', hub: 'USE', lat: 39.95, lon: -75.17 },
  { name: 'Baltimore', hub: 'USE', lat: 39.29, lon: -76.61 },
  { name: 'Washington', hub: 'USE', lat: 38.91, lon: -77.04, aliases: ['Washington DC', 'Washington D.C.', 'D.C.'] },
  { name: 'Atlanta', hub: 'USE', lat: 33.75, lon: -84.39 },
  { name: 'Charlotte', hub: 'USE', lat: 35.23, lon: -80.84 },
  { name: 'Raleigh', hub: 'USE', lat: 35.78, lon: -78.64 },
  { name: 'Pittsburgh', hub: 'USE', lat: 40.44, lon: -80.0 },
  { name: 'Toronto', hub: 'USE', lat: 43.65, lon: -79.38 },
  { name: 'Montreal', hub: 'USE', lat: 45.5, lon: -73.57 },
  // EU West
  { name: 'Frankfurt', hub: 'EUW', lat: 50.11, lon: 8.68, aliases: ['Frankfurt am Main'] },
  { name: 'Amsterdam', hub: 'EUW', lat: 52.37, lon: 4.9 },
  { name: 'Dublin', hub: 'EUW', lat: 53.35, lon: -6.26 },
  { name: 'Stockholm', hub: 'EUW', lat: 59.33, lon: 18.07 },
  { name: 'Lisbon', hub: 'EUW', lat: 38.72, lon: -9.14, aliases: ['Lisboa'] },
  { name: 'Ostrava', hub: 'EUW', lat: 49.82, lon: 18.26 },
  { name: 'London', hub: 'EUW', lat: 51.51, lon: -0.13 },
  { name: 'Paris', hub: 'EUW', lat: 48.86, lon: 2.35 },
  { name: 'Madrid', hub: 'EUW', lat: 40.42, lon: -3.7 },
  { name: 'Barcelona', hub: 'EUW', lat: 41.39, lon: 2.17 },
  { name: 'Milan', hub: 'EUW', lat: 45.46, lon: 9.19, aliases: ['Milano'] },
  { name: 'Zurich', hub: 'EUW', lat: 47.38, lon: 8.54 },
  { name: 'Vienna', hub: 'EUW', lat: 48.21, lon: 16.37, aliases: ['Wien'] },
  { name: 'Warsaw', hub: 'EUW', lat: 52.23, lon: 21.01, aliases: ['Warszawa'] },
  { name: 'Prague', hub: 'EUW', lat: 50.08, lon: 14.44, aliases: ['Praha'] },
  { name: 'Copenhagen', hub: 'EUW', lat: 55.68, lon: 12.57, aliases: ['Kobenhavn', 'Koebenhavn'] },
  { name: 'Oslo', hub: 'EUW', lat: 59.91, lon: 10.75 },
  { name: 'Helsinki', hub: 'EUW', lat: 60.17, lon: 24.94 },
  { name: 'Brussels', hub: 'EUW', lat: 50.85, lon: 4.35, aliases: ['Bruxelles', 'Brussel'] },
  { name: 'Berlin', hub: 'EUW', lat: 52.52, lon: 13.4 },
  { name: 'Munich', hub: 'EUW', lat: 48.14, lon: 11.58, aliases: ['Muenchen', 'Munchen'] },
  { name: 'Hamburg', hub: 'EUW', lat: 53.55, lon: 9.99 },
  { name: 'Marseille', hub: 'EUW', lat: 43.3, lon: 5.37, aliases: ['Marseilles'] },
  { name: 'Porto', hub: 'EUW', lat: 41.16, lon: -8.63, aliases: ['Oporto'] },
  // Turkiye
  { name: 'Istanbul', hub: 'TRC', lat: 41.01, lon: 28.98 },
  { name: 'Ankara', hub: 'TRC', lat: 39.93, lon: 32.86 },
  { name: 'Izmir', hub: 'TRC', lat: 38.42, lon: 27.14, aliases: ['Smyrna'] },
];

/**
 * Text folded for matching: diacritics removed (accented Zurich, Istanbul with a dotted capital I, Kobenhavn with a slashed o),
 * the Turkish dotless i and the
 * ligatures spelled out, lower case.
 */
export function foldText(text: string): string {
  return text
    .replace(/\u0130/g, 'I')
    .replace(/\u0131/g, 'i')
    .replace(/\u00df/g, 'ss')
    .replace(/[\u00e6\u00c6]/g, 'ae')
    .replace(/[\u00f8\u00d8]/g, 'o')
    .replace(/[\u0153\u0152]/g, 'oe')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface Matcher {
  readonly city: City;
  readonly re: RegExp;
  readonly length: number;
}

const MATCHERS: readonly Matcher[] = CITIES.flatMap((city) =>
  [city.name, ...(city.aliases ?? [])].map((spelling) => {
    const f = foldText(spelling);
    return { city, re: new RegExp(`(?:^|[^a-z0-9])${escapeRe(f)}(?![a-z0-9])`), length: f.length };
  }),
).sort((a, b) => b.length - a.length);

/** The gazetteer city named in `text` (the longest spelling wins, "New York City" before "York"); `hub` narrows the search. */
export function findCity(text: string | null | undefined, hub?: HubCode | null): City | null {
  if (!text) return null;
  const f = foldText(text);
  for (const m of MATCHERS) {
    if (hub && m.city.hub !== hub) continue;
    if (m.re.test(f)) return m.city;
  }
  return null;
}

/** Where a provider is drawn. */
export interface Place {
  readonly lat: number;
  readonly lon: number;
  /** The city named in the metadata, or null when only the hub is known. */
  readonly city: string | null;
  readonly hub: HubCode | null;
  /** "Frankfurt", or the hub's name when the position is its centre. */
  readonly label: string;
  /** True when the position is the hub's centre: drawn with a dashed ring and "approx.". */
  readonly approximate: boolean;
}

/**
 * Where a provider sits, from its metadata. The city is read from the hardware text first ("…, City",
 * then anywhere in it), then from the display name; only a city of the provider's own hub counts when
 * the hub is known. Without one, the hub's centre with `approximate: true`. Null when neither a city
 * nor a hub is known.
 */
export function parsePlace(hardware: string | null | undefined, name: string | null | undefined, region: number | null | undefined): Place | null {
  const hub = hubOfRegion(region);
  const hubCode = hub?.code ?? null;
  const tail = hardware && hardware.includes(',') ? hardware.slice(hardware.lastIndexOf(',') + 1) : null;
  const city = findCity(tail, hubCode) ?? findCity(hardware, hubCode) ?? findCity(name, hubCode);
  if (city) return { lat: city.lat, lon: city.lon, city: city.name, hub: city.hub, label: city.name, approximate: false };
  if (hub) return { lat: hub.lat, lon: hub.lon, city: null, hub: hub.code, label: hub.name, approximate: true };
  return null;
}

/** "Frankfurt" or "US East, approx." for captions and labels. */
export const placeText = (p: Place): string => (p.approximate ? `${p.label}, approx.` : p.label);

// ── Mercator ──────────────────────────────────────────────────────────────────────────────────────

const RAD = Math.PI / 180;

/** Mercator northing of a latitude, in radians of the equator. */
export const mercatorY = (lat: number): number => Math.log(Math.tan(Math.PI / 4 + (lat * RAD) / 2));

/** Latitude of a Mercator northing. */
export const mercatorLat = (y: number): number => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) / RAD;

export interface GeoBounds {
  /** West and east edges (degrees). */
  readonly west: number;
  readonly east: number;
  /** North and south edges (degrees). */
  readonly north: number;
  readonly south: number;
}

/** A projection fitted to a rendered size: px per radian `k`, and the px of lon 0 / mercator 0. */
export interface MapView {
  readonly width: number;
  readonly height: number;
  readonly k: number;
  readonly tx: number;
  readonly ty: number;
}

/**
 * The view that shows `bounds` across `width` px (the full longitude span) with the north edge at the
 * top; `height` cuts the south (or leaves room under it). The map is computed for the rendered width,
 * so text drawn on it keeps its size.
 */
export function fitWidth(bounds: GeoBounds, width: number, height?: number): MapView {
  const k = width / ((bounds.east - bounds.west) * RAD);
  const tx = -k * bounds.west * RAD;
  const ty = k * mercatorY(bounds.north);
  const h = height ?? Math.round(ty - k * mercatorY(bounds.south));
  return { width, height: h, k, tx, ty };
}

/** The view that fits `bounds` inside width × height, centred (a crop: the locator, the phone map). */
export function fitBox(bounds: GeoBounds, width: number, height: number): MapView {
  const spanX = (bounds.east - bounds.west) * RAD;
  const spanY = mercatorY(bounds.north) - mercatorY(bounds.south);
  const k = Math.min(width / spanX, height / spanY);
  const cx = ((bounds.west + bounds.east) / 2) * RAD;
  const cy = (mercatorY(bounds.north) + mercatorY(bounds.south)) / 2;
  return { width, height, k, tx: width / 2 - k * cx, ty: height / 2 + k * cy };
}

/** px of a place on a view. */
export function project(v: MapView, lon: number, lat: number): readonly [number, number] {
  return [v.tx + v.k * lon * RAD, v.ty - v.k * mercatorY(lat)];
}

/** Longitude and latitude of a px on a view. */
export function unproject(v: MapView, x: number, y: number): readonly [number, number] {
  return [(x - v.tx) / v.k / RAD, mercatorLat((v.ty - y) / v.k)];
}

/** px for `km` along a parallel at `lat` (the scale bar). */
export const kmToPx = (v: MapView, km: number, lat: number): number => ((km / 6371) * v.k) / Math.cos(lat * RAD);

// ── Boxes, segments, collisions ───────────────────────────────────────────────────────────────────

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export const rectsOverlap = (a: Rect, b: Rect, gap = 0): boolean => a.x < b.x + b.w + gap && a.x + a.w + gap > b.x && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y;

const inside = (r: Rect, bounds: Rect): boolean => r.x >= bounds.x && r.y >= bounds.y && r.x + r.w <= bounds.x + bounds.w && r.y + r.h <= bounds.y + bounds.h;

type Pt = readonly [number, number];

/** True when the segment a-b touches the rectangle (grown by `pad`): Liang-Barsky clipping, no allocation. */
export function segmentHitsRect(a: Pt, b: Pt, r: Rect, pad = 0): boolean {
  const x0 = r.x - pad;
  const y0 = r.y - pad;
  const x1 = r.x + r.w + pad;
  const y1 = r.y + r.h + pad;
  const ax = a[0];
  const ay = a[1];
  const dx = b[0] - ax;
  const dy = b[1] - ay;
  // quick reject on the bounding boxes
  if (Math.max(ax, b[0]) < x0 || Math.min(ax, b[0]) > x1 || Math.max(ay, b[1]) < y0 || Math.min(ay, b[1]) > y1) return false;
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  return clip(-dx, ax - x0) && clip(dx, x1 - ax) && clip(-dy, ay - y0) && clip(dy, y1 - ay) && t0 <= t1;
}

/** True when the polyline passes closer than `dist` px to the point `c` (a round mark and its clearance). */
export function polylineNearPoint(line: readonly Pt[], c: Pt, dist: number): boolean {
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!;
    const b = line[i]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.min(1, Math.max(0, ((c[0] - a[0]) * dx + (c[1] - a[1]) * dy) / l2)) : 0;
    if (Math.hypot(a[0] + t * dx - c[0], a[1] + t * dy - c[1]) < dist) return true;
  }
  return false;
}

/** True when a polyline touches the rectangle. */
export function polylineHitsRect(line: readonly Pt[], r: Rect, pad = 0): boolean {
  for (let i = 1; i < line.length; i++) if (segmentHitsRect(line[i - 1]!, line[i]!, r, pad)) return true;
  return false;
}

const cross = (o: Pt, a: Pt, b: Pt): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** True when the segments a-b and c-d cross (touching at a shared end point does not count). */
export function segmentsCross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** True when the segment a-b crosses the polyline. */
export function segmentCrossesLine(a: Pt, b: Pt, line: readonly Pt[]): boolean {
  for (let i = 1; i < line.length; i++) if (segmentsCross(a, b, line[i - 1]!, line[i]!)) return true;
  return false;
}

// ── Symbols that would overlap are spread apart ───────────────────────────────────────────────────

/**
 * Symbol positions with no two closer than `minDist` px: points at the same spot (two providers in one
 * city) fan out around it, near ones push apart a little, all kept inside `bounds` when given; the
 * result is deterministic for the input order.
 */
export function spreadSymbols(points: readonly Pt[], minDist = 14, bounds?: Rect): Pt[] {
  const out = points.map((p) => [p[0], p[1]] as [number, number]);
  // identical points: fan out on a small circle
  const groups = new Map<string, number[]>();
  out.forEach((p, i) => {
    const key = `${p[0].toFixed(1)},${p[1].toFixed(1)}`;
    groups.set(key, [...(groups.get(key) ?? []), i]);
  });
  for (const idx of groups.values()) {
    if (idx.length < 2) continue;
    const r = minDist / (2 * Math.sin(Math.PI / idx.length));
    idx.forEach((i, k) => {
      const a = -Math.PI / 2 + (2 * Math.PI * k) / idx.length;
      out[i] = [out[i]![0] + r * Math.cos(a), out[i]![1] + r * Math.sin(a)];
    });
  }
  // relax: push apart pairs that are still too close
  for (let iter = 0; iter < 200; iter++) {
    let moved = false;
    for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length; j++) {
        const a = out[i]!;
        const b = out[j]!;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const dist = Math.hypot(dx, dy);
        if (dist >= minDist - 0.01) continue;
        const ux = dist > 0 ? dx / dist : 1;
        const uy = dist > 0 ? dy / dist : 0;
        const push = (minDist - dist) / 2 + 0.01;
        a[0] -= ux * push;
        a[1] -= uy * push;
        b[0] += ux * push;
        b[1] += uy * push;
        moved = true;
      }
    }
    if (bounds) {
      for (const p of out) {
        p[0] = Math.min(Math.max(p[0], bounds.x), bounds.x + bounds.w);
        p[1] = Math.min(Math.max(p[1], bounds.y), bounds.y + bounds.h);
      }
    }
    if (!moved) break;
  }
  return out;
}

// ── Label placement ───────────────────────────────────────────────────────────────────────────────

export interface LabelItem {
  readonly id: string;
  /** Symbol centre and radius (px). */
  readonly x: number;
  readonly y: number;
  readonly r: number;
  /** Plate sizes (px) with the sub-line and with the name only. */
  readonly full: { readonly w: number; readonly h: number };
  readonly short: { readonly w: number; readonly h: number };
}

export interface LabelObstacles {
  /** Boxes nothing may touch: the index board, the headline column, the legend. */
  readonly boxes?: readonly Rect[];
  /** Lines nothing may sit on: the flows, sampled as polylines. */
  readonly lines?: readonly (readonly Pt[])[];
  /** The area labels must stay inside. */
  readonly bounds: Rect;
}

export interface LabelPlacement {
  readonly id: string;
  /** 'full': name and sub-line; 'name': name only; 'list': no room, the provider goes into the numbered list. */
  readonly mode: 'full' | 'name' | 'list';
  /** The plate (px); absent for 'list'. */
  readonly box?: Rect;
  /** A leader line from the symbol's edge to the plate, when the plate is away from the symbol. */
  readonly leader?: readonly [Pt, Pt];
}

/** Room left between a plate and anything else (px). */
export const LABEL_GAP = 3;

/**
 * Plate positions around a symbol: beside it first, then on leaders at growing distances. With
 * `outward` (a unit vector away from the symbol's crowded neighbours), each group is ordered by how far
 * it points away from them, so labels in a cluster fan out and their leaders do not cross.
 */
function candidates(item: LabelItem, size: { w: number; h: number }, outward: Pt | null = null): { box: Rect; leader: boolean; anchor: Pt }[] {
  const { x, y, r } = item;
  const { w, h } = size;
  const g = r + 5;
  const near: Rect[] = [
    { x: x + g, y: y - h / 2, w, h },
    { x: x + g, y: y - h + 6, w, h },
    { x: x + g, y: y - 6, w, h },
    { x: x - g - w, y: y - h / 2, w, h },
    { x: x - g - w, y: y - h + 6, w, h },
    { x: x - g - w, y: y - 6, w, h },
    { x: x - w / 2, y: y - g - h, w, h },
    { x: x - w / 2, y: y + g, w, h },
    { x: x - 6, y: y - g - h, w, h },
    { x: x - w + 6, y: y - g - h, w, h },
    { x: x - 6, y: y + g, w, h },
    { x: x - w + 6, y: y + g, w, h },
  ];
  // how well a plate centred at (cx, cy) points away from the crowd: 1 straight out, -1 straight in
  const away = (cx: number, cy: number): number => {
    if (!outward) return 0;
    const dx = cx - x;
    const dy = cy - y;
    const len = Math.hypot(dx, dy) || 1;
    return (dx * outward[0] + dy * outward[1]) / len;
  };
  const byAway = <T extends { box: Rect }>(list: T[]): T[] =>
    outward ? list.map((c, i) => ({ c, i, s: away(c.box.x + c.box.w / 2, c.box.y + c.box.h / 2) })).sort((a, b) => b.s - a.s || a.i - b.i).map((e) => e.c) : list;
  const out = byAway(near.map((box) => ({ box, leader: false, anchor: [x, y] as Pt })));
  for (const dist of [30, 44, 60, 80, 104, 132]) {
    const ring: { box: Rect; leader: boolean; anchor: Pt }[] = [];
    for (let k = 0; k < 16; k++) {
      const a = (k * Math.PI) / 8;
      const px = x + Math.cos(a) * dist;
      const py = y + Math.sin(a) * dist;
      // the plate's nearest edge faces the symbol
      const bx = Math.cos(a) >= 0.38 ? px : Math.cos(a) <= -0.38 ? px - w : px - w / 2;
      const by = Math.sin(a) >= 0.38 ? py : Math.sin(a) <= -0.38 ? py - h : py - h / 2;
      ring.push({ box: { x: bx, y: by, w, h }, leader: true, anchor: [px, py] });
    }
    out.push(...byAway(ring));
  }
  return out;
}

/** The point of a rectangle's edge nearest to p. */
function nearestOnRect(r: Rect, p: Pt): Pt {
  return [Math.min(Math.max(p[0], r.x), r.x + r.w), Math.min(Math.max(p[1], r.y), r.y + r.h)];
}

/**
 * Places every label greedily (most crowded symbol first, then by id, so the result is deterministic):
 * a plate beside its symbol where one is free, else on a leader line up to about 130 px away, else the
 * name alone, else into the numbered list. No plate touches another plate, any symbol, an obstacle box
 * or line, or leaves the bounds; no leader crosses a plate or a symbol. When a label found no room, the
 * pass runs again with the listed labels placed first (a neighbour's plate may have taken the only slot
 * it had), up to three times, and the result that lists the fewest (then names the fewest) is kept.
 */
export function placeLabels(items: readonly LabelItem[], obstacles: LabelObstacles): LabelPlacement[] {
  const symbols: Rect[] = items.map((it) => ({ x: it.x - it.r - 1, y: it.y - it.r - 1, w: 2 * it.r + 2, h: 2 * it.r + 2 }));
  const crowd = (it: LabelItem): number => items.filter((o) => o !== it && Math.hypot(o.x - it.x, o.y - it.y) < 90).length;
  // away from the centre of the neighbours within 90 px (null for a symbol on its own)
  const outwardOf = (it: LabelItem): Pt | null => {
    const near = items.filter((o) => Math.hypot(o.x - it.x, o.y - it.y) < 90);
    if (near.length < 2) return null;
    const cx = near.reduce((s, o) => s + o.x, 0) / near.length;
    const cy = near.reduce((s, o) => s + o.y, 0) / near.length;
    const dx = it.x - cx;
    const dy = it.y - cy;
    const len = Math.hypot(dx, dy);
    return len < 2 ? [1, 0] : [dx / len, dy / len];
  };
  const order = [...items].sort((a, b) => crowd(b) - crowd(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const score = (r: readonly LabelPlacement[]): number => r.filter((l) => l.mode === 'list').length * 1000 + r.filter((l) => l.mode === 'name').length;
  let best = placeInOrder(items, order, obstacles, symbols, outwardOf);
  for (let attempt = 0; attempt < 3 && score(best) > 0; attempt++) {
    const first = new Set(best.filter((l) => l.mode !== 'full').map((l) => l.id));
    const next = placeInOrder(items, [...order.filter((it) => first.has(it.id)), ...order.filter((it) => !first.has(it.id))], obstacles, symbols, outwardOf);
    if (score(next) >= score(best)) break;
    best = next;
  }
  return best;
}

/** One greedy pass of placeLabels, in the order given. */
function placeInOrder(items: readonly LabelItem[], order: readonly LabelItem[], obstacles: LabelObstacles, symbols: readonly Rect[], outwardOf: (it: LabelItem) => Pt | null): LabelPlacement[] {
  const boxes = obstacles.boxes ?? [];
  const lines = obstacles.lines ?? [];
  const placed: Rect[] = [];
  const leaders: [Pt, Pt][] = [];
  const result = new Map<string, LabelPlacement>();

  const free = (box: Rect, leader: [Pt, Pt] | null, self: number): boolean => {
    if (!inside(box, obstacles.bounds)) return false;
    if (placed.some((p) => rectsOverlap(p, box, LABEL_GAP))) return false;
    if (symbols.some((s, i) => rectsOverlap(s, box, i === self ? 1 : LABEL_GAP))) return false;
    if (boxes.some((b) => rectsOverlap(b, box, LABEL_GAP + 3))) return false;
    if (lines.some((l) => polylineHitsRect(l, box, LABEL_GAP))) return false;
    if (leaders.some(([a, b]) => segmentHitsRect(a, b, box, 2))) return false;
    if (leader) {
      const [a, b] = leader;
      if (placed.some((p) => segmentHitsRect(a, b, p, 1))) return false;
      if (symbols.some((s, i) => i !== self && segmentHitsRect(a, b, s, 1))) return false;
      if (boxes.some((bx) => segmentHitsRect(a, b, bx, 1))) return false;
      // leaders never cross each other or a flow
      if (leaders.some(([c, d]) => segmentsCross(a, b, c, d))) return false;
      if (lines.some((l) => segmentCrossesLine(a, b, l))) return false;
    }
    return true;
  };

  for (const it of order) {
    const self = items.indexOf(it);
    let done: LabelPlacement | null = null;
    for (const mode of ['full', 'name'] as const) {
      const size = mode === 'full' ? it.full : it.short;
      for (const c of candidates(it, size, outwardOf(it))) {
        let leader: [Pt, Pt] | null = null;
        if (c.leader) {
          const end = nearestOnRect(c.box, [it.x, it.y]);
          const len = Math.hypot(end[0] - it.x, end[1] - it.y);
          if (len < it.r + 2) continue;
          const start: Pt = [it.x + ((end[0] - it.x) / len) * (it.r + 2), it.y + ((end[1] - it.y) / len) * (it.r + 2)];
          leader = [start, end];
        }
        if (!free(c.box, leader, self)) continue;
        placed.push(c.box);
        if (leader) leaders.push(leader);
        done = leader ? { id: it.id, mode, box: c.box, leader } : { id: it.id, mode, box: c.box };
        break;
      }
      if (done) break;
    }
    result.set(it.id, done ?? { id: it.id, mode: 'list' });
  }
  return items.map((it) => result.get(it.id)!);
}

/** True when no two placed plates overlap and none touches a symbol, an obstacle or a line (for tests). */
export function placementsClear(items: readonly LabelItem[], placements: readonly LabelPlacement[], obstacles: LabelObstacles): boolean {
  const boxes = placements.flatMap((p) => (p.box ? [p.box] : []));
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (rectsOverlap(boxes[i]!, boxes[j]!)) return false;
  for (const p of placements) {
    if (!p.box) continue;
    if (!inside(p.box, obstacles.bounds)) return false;
    for (const it of items) {
      const s = { x: it.x - it.r, y: it.y - it.r, w: 2 * it.r, h: 2 * it.r };
      if (rectsOverlap(s, p.box)) return false;
    }
    if ((obstacles.boxes ?? []).some((b) => rectsOverlap(b, p.box!))) return false;
    if ((obstacles.lines ?? []).some((l) => polylineHitsRect(l, p.box!))) return false;
  }
  return true;
}

// ── Flows ─────────────────────────────────────────────────────────────────────────────────────────

export interface Cubic {
  readonly from: Pt;
  readonly c1: Pt;
  readonly c2: Pt;
  readonly to: Pt;
}

/** Points along a cubic curve (for collision tests). */
export function sampleCubic(c: Cubic, steps = 28): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const a = u * u * u;
    const b = 3 * u * u * t;
    const cc = 3 * u * t * t;
    const d = t * t * t;
    out.push([a * c.from[0] + b * c.c1[0] + cc * c.c2[0] + d * c.to[0], a * c.from[1] + b * c.c1[1] + cc * c.c2[1] + d * c.to[1]]);
  }
  return out;
}

export const cubicPath = (c: Cubic): string =>
  `M${c.from[0].toFixed(1)} ${c.from[1].toFixed(1)}C${c.c1[0].toFixed(1)} ${c.c1[1].toFixed(1)} ${c.c2[0].toFixed(1)} ${c.c2[1].toFixed(1)} ${c.to[0].toFixed(1)} ${c.to[1].toFixed(1)}`;

export interface FlowRoute {
  /** SVG path data. */
  readonly d: string;
  /** The path sampled as a polyline (for collision tests). */
  readonly points: readonly Pt[];
  /** True when the path touches none of the boxes it had to avoid. */
  readonly clear: boolean;
}

export interface FlowAvoid {
  /** Boxes a flow must not cross: the headline column, the board (hard). */
  readonly hard?: readonly Rect[] | undefined;
  /** Label plates and region names (strong). */
  readonly plates?: readonly Rect[] | undefined;
  /** Other providers' symbols (weak). */
  readonly symbols?: readonly Rect[] | undefined;
}

const pathLength = (pts: readonly Pt[]): number => pts.reduce((s, p, i) => (i === 0 ? 0 : s + Math.hypot(p[0] - pts[i - 1]![0], p[1] - pts[i - 1]![1])), 0);

/** The part of a flow a collision test skips: its first px (it leaves its own symbol) and its last (the junction). */
export const FLOW_HEAD = 9;
export const FLOW_TAIL = 4;

/**
 * A polyline cut `head` px from its start and `tail` px from its end, measured along it: the part a
 * collision test checks (a flow leaves its own symbol and meets its port). A long first leg keeps
 * everything past the cut, so a straight stretch from a symbol counts like any other (dropping whole
 * points would drop that stretch). Empty when the line is not longer than the two cuts.
 */
export function trimLine(points: readonly Pt[], head: number, tail = 0): Pt[] {
  const total = pathLength(points);
  const from = head;
  const to = total - tail;
  if (points.length < 2 || to <= from) return [];
  const out: Pt[] = [];
  let acc = 0;
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1]!;
    const q = points[i]!;
    const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const at = (d: number): Pt => [p[0] + ((q[0] - p[0]) * (d - acc)) / l, p[1] + ((q[1] - p[1]) * (d - acc)) / l];
    if (l > 0) {
      if (out.length === 0 && acc + l >= from) out.push(at(from));
      if (out.length > 0 && acc + l >= to) {
        out.push(at(to));
        return out;
      }
      if (out.length > 0) out.push([q[0], q[1]]);
    }
    acc += l;
  }
  return out;
}

const fx = (p: Pt): string => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`;

/**
 * A path through axis-parallel legs with rounded corners (radius up to 12 px), and its points every
 * 8 px or so for collision tests.
 */
export function elbow(corners: readonly Pt[], radius = 12): { d: string; points: Pt[] } {
  const pts = corners.filter((p, i) => i === 0 || Math.hypot(p[0] - corners[i - 1]![0], p[1] - corners[i - 1]![1]) > 0.5);
  let d = `M${fx(pts[0]!)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p0 = pts[i - 1]!;
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    const l1 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    const l2 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const r = Math.min(radius, l1 / 2, l2 / 2);
    const a: Pt = [p1[0] + ((p0[0] - p1[0]) / l1) * r, p1[1] + ((p0[1] - p1[1]) / l1) * r];
    const b: Pt = [p1[0] + ((p2[0] - p1[0]) / l2) * r, p1[1] + ((p2[1] - p1[1]) / l2) * r];
    d += `L${fx(a)}Q${fx(p1)} ${fx(b)}`;
  }
  if (pts.length > 1) d += `L${fx(pts[pts.length - 1]!)}`;
  const points: Pt[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    if (i > 0) {
      const q = pts[i - 1]!;
      const n = Math.max(1, Math.ceil(Math.hypot(p[0] - q[0], p[1] - q[1]) / 8));
      for (let k = 1; k < n; k++) points.push([q[0] + ((p[0] - q[0]) * k) / n, q[1] + ((p[1] - q[1]) * k) / n]);
    }
    points.push(p);
  }
  return { d, points };
}

/**
 * A flow from a symbol to a junction beside a board port (or above a port on the bottom edge, `down`):
 * a cubic that leaves the symbol level and arrives level with the port, or a straight leg along the
 * symbol's parallel that then bends into the port. Of all the shapes tried, the one that crosses no
 * hard box, then the fewest plates, then the fewest symbols, then the shortest; the first and last few
 * px (the symbol itself, the junction) do not count.
 */
export function routeFlow(from: Pt, to: Pt, side: 'l' | 'r' | 'down', avoid: FlowAvoid = {}, approach = 30): FlowRoute {
  const hard = avoid.hard ?? [];
  const plates = avoid.plates ?? [];
  const symbols = avoid.symbols ?? [];
  const tries: { d: string; points: Pt[] }[] = [];
  const cubic = (c: Cubic, lead: Pt[] = []): { d: string; points: Pt[] } => ({
    d: lead.length ? `M${lead[0]![0].toFixed(1)} ${lead[0]![1].toFixed(1)}L${c.from[0].toFixed(1)} ${c.from[1].toFixed(1)}${cubicPath(c).replace(/^M[^C]*/, '')}` : cubicPath(c),
    points: [...lead, ...sampleCubic(c)],
  });
  const c2: Pt = side === 'down' ? [to[0], to[1] - approach] : [to[0] + (side === 'l' ? -1 : 1) * approach, to[1]];
  for (const frac of [0.5, 0.35, 0.65, 0.2, 0.8]) {
    for (const dy of [0, -26, 26, -52, 52, -90, 90, -140, 140]) {
      const c1: Pt = side === 'down' ? [from[0] + dy, from[1] + (to[1] - from[1]) * frac] : [from[0] + (to[0] - from[0]) * frac, from[1] + dy];
      tries.push(cubic({ from, c1, c2, to }));
    }
  }
  // a straight leg first: along the symbol's parallel (or down its meridian), then a bend into the port
  const sgn = to[0] >= from[0] ? 1 : -1;
  for (const d of [40, 60, 90, 130, 180, 240]) {
    if (side === 'down') {
      if (to[1] - from[1] < d + 10) continue;
      const w: Pt = [from[0], to[1] - d];
      tries.push(cubic({ from: w, c1: [w[0], w[1] + d * 0.6], c2: [to[0], to[1] - d * 0.4], to }, [from]));
    } else {
      if (Math.abs(to[0] - from[0]) < d + 10) continue;
      const w: Pt = [to[0] - sgn * d, from[1]];
      tries.push(cubic({ from: w, c1: [w[0] + sgn * d * 0.6, w[1]], c2: [to[0] - sgn * d * 0.4, to[1]], to }, [from]));
    }
  }
  // an orthogonal route with rounded corners: along the symbol's parallel to a column on the source
  // side of the junction, along that column to the junction's height, then into it. It keeps clear of
  // the boxes the curves cut through (the headline column above, the board beside).
  if (side !== 'down') {
    const dir = side === 'l' ? -1 : 1;
    for (const off of [10, 16, 24, 36, 52, 76, 110]) {
      const xg = to[0] + dir * off;
      if ((side === 'l' && xg <= from[0] + 8) || (side === 'r' && xg >= from[0] - 8)) continue;
      tries.push(elbow([from, [xg, from[1]], [xg, to[1]], to]));
    }
  }
  let best: { route: { d: string; points: Pt[] }; score: number } | null = null;
  for (const route of tries) {
    // the route less its first 9 px (the symbol) and last 4 px (the junction), cut along its length so a
    // straight first leg through a plate or a symbol counts against it
    const body = trimLine(route.points, FLOW_HEAD, FLOW_TAIL);
    const segs = body.length > 1 ? body : route.points;
    const h = hard.filter((r) => polylineHitsRect(segs, r, 6)).length;
    const pl = plates.filter((r) => polylineHitsRect(segs, r, 2)).length;
    const sy = symbols.filter((r) => polylineHitsRect(segs, r, 1)).length;
    const score = h * 1e6 + pl * 1e4 + sy * 1e2 + pathLength(route.points) / 100;
    if (!best || score < best.score) best = { route, score };
  }
  return { d: best!.route.d, points: best!.route.points, clear: best!.score < 1e2 };
}
