/**
 * Encodes the land of the Atlas map (docs/DESIGN.md §3.3, §9): Natural Earth 1:50m land (the file
 * land-50m.json of the world-atlas package, public domain data) rasterised on a Mercator grid of
 * square cells and written as run-length rows to src/assets/atlas/land.ts. The map components sample
 * this mask at the dot pitch of the rendered width, so one small asset serves the hero, the phone map
 * and every locator crop.
 *
 *   pnpm --filter @tne/web exec tsx scripts/atlas-map.ts path/to/world-atlas/land-50m.json
 *
 * Plain Node: no packages beyond the TypeScript runner. The TopoJSON arcs are decoded here and each
 * grid row is filled with a scanline (even-odd rule) at four latitudes per cell; a cell is land when
 * at least 40 % of it is.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The area the asset covers and its cell size (degrees of longitude; cells are square in Mercator). */
export const GRID = { west: -105, east: 45, north: 70, south: 20, cell: 0.1 } as const;

/**
 * The land layer of Natural Earth carries no lakes. The five Great Lakes are large enough to show at the
 * map's dot pitch, so their coarse outlines (lon, lat; drawn here by hand, a few km off at most) are
 * cut out of the land as holes.
 */
const GREAT_LAKES: readonly (readonly (readonly [number, number])[])[] = [
  // Superior
  [[-92.1, 46.75], [-90.0, 47.8], [-88.0, 48.75], [-86.5, 48.8], [-85.0, 47.9], [-84.6, 46.9], [-84.5, 46.5], [-86.0, 46.5], [-87.5, 46.6], [-88.2, 47.3], [-89.5, 46.8], [-91.0, 46.65], [-92.1, 46.75]],
  // Michigan
  [[-87.75, 41.65], [-86.9, 41.7], [-86.5, 42.5], [-86.25, 43.5], [-86.5, 44.5], [-85.7, 45.2], [-85.0, 45.8], [-86.0, 46.0], [-87.0, 45.75], [-87.6, 45.2], [-87.6, 44.5], [-87.85, 43.2], [-87.8, 42.3], [-87.75, 41.65]],
  // Huron and Georgian Bay
  [[-82.4, 43.0], [-81.75, 43.8], [-81.6, 45.2], [-80.0, 44.6], [-80.3, 45.8], [-81.5, 46.1], [-83.5, 46.05], [-84.6, 45.8], [-83.9, 45.0], [-83.3, 44.3], [-83.9, 43.9], [-82.7, 43.6], [-82.4, 43.0]],
  // Erie
  [[-83.4, 41.7], [-82.0, 41.5], [-81.0, 41.9], [-79.8, 42.3], [-78.9, 42.85], [-80.2, 42.75], [-81.5, 42.6], [-82.5, 42.05], [-83.2, 42.0], [-83.4, 41.7]],
  // Ontario
  [[-79.8, 43.3], [-78.5, 43.35], [-77.0, 43.3], [-76.2, 43.5], [-76.2, 44.1], [-77.0, 44.0], [-78.5, 43.95], [-79.4, 43.65], [-79.8, 43.3]],
];

const SUBROWS = 4;
const THRESHOLD = 0.4;
const RAD = Math.PI / 180;
const mercatorY = (lat: number): number => Math.log(Math.tan(Math.PI / 4 + (lat * RAD) / 2));
const mercatorLat = (y: number): number => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) / RAD;

interface Topology {
  readonly transform: { readonly scale: readonly [number, number]; readonly translate: readonly [number, number] };
  readonly arcs: readonly (readonly (readonly [number, number])[])[];
  readonly objects: Record<string, TopoObject>;
}

type TopoObject = { readonly type: 'GeometryCollection'; readonly geometries: readonly Geometry[] } | Geometry;

type Geometry = { readonly type: 'Polygon'; readonly arcs: readonly (readonly number[])[] } | { readonly type: 'MultiPolygon'; readonly arcs: readonly (readonly (readonly number[])[])[] };

type Pt = readonly [number, number];

/** Arcs as lists of [lon, lat] (delta-decoded, quantization undone). */
function decodeArcs(topo: Topology): Pt[][] {
  const [sx, sy] = topo.transform.scale;
  const [tx, ty] = topo.transform.translate;
  return topo.arcs.map((arc) => {
    let x = 0;
    let y = 0;
    return arc.map(([dx, dy]) => {
      x += dx;
      y += dy;
      return [x * sx + tx, y * sy + ty] as const;
    });
  });
}

/** The rings of every polygon of `object`. */
function rings(topo: Topology, objectName: string): Pt[][] {
  const arcs = decodeArcs(topo);
  const ring = (indexes: readonly number[]): Pt[] => {
    const out: Pt[] = [];
    indexes.forEach((i, k) => {
      const a = i >= 0 ? arcs[i]! : [...arcs[~i]!].reverse();
      out.push(...(k === 0 ? a : a.slice(1)));
    });
    return out;
  };
  const obj = topo.objects[objectName];
  // a ring that crosses the antimeridian (Chukotka) is unwrapped into one closed planar ring, so the
  // even-odd scanline pairs its crossings correctly
  const unwrap = (r: Pt[]): Pt[] => {
    let shift = 0;
    const out = r.map((p, i) => {
      if (i > 0) {
        const prev = r[i - 1]![0];
        if (p[0] - prev > 180) shift -= 360;
        else if (p[0] - prev < -180) shift += 360;
      }
      return [p[0] + shift, p[1]] as const;
    });
    // then move the whole ring by whole turns to where it overlaps the grid most (Europe stays at 0)
    const lons = out.map((p) => p[0]);
    const lo = Math.min(...lons);
    const hi = Math.max(...lons);
    let best = 0;
    let bestOverlap = -Infinity;
    for (const k of [-2, -1, 0, 1, 2]) {
      const overlap = Math.min(hi + 360 * k, GRID.east) - Math.max(lo + 360 * k, GRID.west);
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        best = k;
      }
    }
    return best === 0 ? out : out.map((p) => [p[0] + 360 * best, p[1]] as const);
  };
  if (!obj) throw new Error(`no object ${objectName} in the topology`);
  const geoms: readonly Geometry[] = obj.type === 'GeometryCollection' ? obj.geometries : [obj];
  const out: Pt[][] = [];
  for (const g of geoms) {
    if (g.type === 'Polygon') for (const r of g.arcs) out.push(unwrap(ring(r)));
    else if (g.type === 'MultiPolygon') for (const poly of g.arcs) for (const r of poly) out.push(unwrap(ring(r)));
  }
  return out;
}

interface Edge {
  readonly lon1: number;
  readonly lat1: number;
  readonly lon2: number;
  readonly lat2: number;
}

/** Land coverage (0 to 1) of every cell, row by row from the north. */
export function coverage(allRings: readonly Pt[][], grid = GRID): { readonly cols: number; readonly rows: number; readonly cells: Float32Array } {
  const cols = Math.round((grid.east - grid.west) / grid.cell);
  const yTop = mercatorY(grid.north);
  const cellY = grid.cell * RAD;
  const rows = Math.ceil((yTop - mercatorY(grid.south)) / cellY);
  // edges in 1-degree latitude bins, so a scanline tests only the edges that can cross it
  const bins = new Map<number, Edge[]>();
  for (const r of allRings) {
    for (let i = 1; i < r.length; i++) {
      const [lon1, lat1] = r[i - 1]!;
      const [lon2, lat2] = r[i]!;
      if (lat1 === lat2) continue;
      const e = { lon1, lat1, lon2, lat2 };
      for (let b = Math.floor(Math.min(lat1, lat2)); b <= Math.floor(Math.max(lat1, lat2)); b++) {
        const list = bins.get(b);
        if (list) list.push(e);
        else bins.set(b, [e]);
      }
    }
  }
  const cells = new Float32Array(cols * rows);
  for (let j = 0; j < rows; j++) {
    for (let k = 0; k < SUBROWS; k++) {
      const lat = mercatorLat(yTop - (j + (k + 0.5) / SUBROWS) * cellY);
      const xs: number[] = [];
      for (const e of bins.get(Math.floor(lat)) ?? []) {
        if (e.lat1 > lat !== e.lat2 > lat) xs.push(e.lon1 + ((lat - e.lat1) / (e.lat2 - e.lat1)) * (e.lon2 - e.lon1));
      }
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const a = Math.max(xs[i]!, grid.west);
        const b = Math.min(xs[i + 1]!, grid.east);
        if (b <= a) continue;
        const c0 = Math.floor((a - grid.west) / grid.cell);
        const c1 = Math.min(cols - 1, Math.floor((b - grid.west) / grid.cell));
        for (let c = c0; c <= c1; c++) {
          const left = grid.west + c * grid.cell;
          const overlap = Math.min(b, left + grid.cell) - Math.max(a, left);
          if (overlap > 0) cells[j * cols + c]! += overlap / grid.cell / SUBROWS;
        }
      }
    }
  }
  return { cols, rows, cells };
}

const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** A run length in base 31, least significant first: letters 31 and up continue, below 31 end the number. */
export function encodeRun(v: number): string {
  let out = '';
  let n = v;
  while (n >= 31) {
    out += DIGITS[31 + (n % 31)];
    n = Math.floor(n / 31);
  }
  return out + DIGITS[n];
}

/** Every row as alternating sea and land runs, sea first. */
export function encodeRows(land: (col: number, row: number) => boolean, cols: number, rows: number): string {
  let out = '';
  for (let j = 0; j < rows; j++) {
    let cur = false;
    let run = 0;
    for (let c = 0; c < cols; c++) {
      const v = land(c, j);
      if (v === cur) run += 1;
      else {
        out += encodeRun(run);
        cur = v;
        run = 1;
      }
    }
    out += encodeRun(run);
  }
  return out;
}

function main(): void {
  const file = process.argv[2];
  if (!file) {
    console.error('usage: tsx scripts/atlas-map.ts path/to/world-atlas/land-50m.json');
    process.exit(2);
  }
  const topo = JSON.parse(readFileSync(file, 'utf8')) as Topology;
  const { cols, rows, cells } = coverage([...rings(topo, 'land'), ...GREAT_LAKES.map((r) => [...r])]);
  const runs = encodeRows((c, j) => cells[j * cols + c]! >= THRESHOLD, cols, rows);
  const target = fileURLToPath(new URL('../src/assets/atlas/land.ts', import.meta.url));
  const body = `/**
 * Land of the North Atlantic for the Atlas map (docs/DESIGN.md §3.3). Generated by
 * scripts/atlas-map.ts from Natural Earth 1:50m land (public domain): a Mercator grid of square cells
 * (\`cell\` degrees of longitude, rows from the north), each row run-length encoded as alternating sea
 * and land runs, sea first, every run a base-31 number in letters and digits (least significant first;
 * a digit of 31 or more continues the number). Do not edit by hand: run the script.
 */
export const LAND = {
  west: ${GRID.west},
  east: ${GRID.east},
  north: ${GRID.north},
  south: ${GRID.south},
  cell: ${GRID.cell},
  cols: ${cols},
  rows: ${rows},
  runs: '${runs}',
} as const;
`;
  writeFileSync(target, body);
  console.log(`land: ${cols} x ${rows} cells, ${runs.length} characters of runs, written to ${target}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
