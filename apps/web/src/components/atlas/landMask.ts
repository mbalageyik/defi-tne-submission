/**
 * The land mask of the Atlas map (src/assets/atlas/land.ts, docs/DESIGN.md §3.3): decoded once into a
 * bitmap, then sampled at the dot pitch of whatever view is drawn. A dot is land when at least two of
 * five samples (its centre and four points around it) fall on land, so thin coasts still show.
 */
import { LAND } from '../../assets/atlas/land.js';
import { mercatorY, unproject, type MapView, type Rect } from '../../lib/geo.js';

const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** The run lengths of the asset, in order (sea and land alternating per row, sea first). */
export function decodeRuns(runs: string): number[] {
  const out: number[] = [];
  let acc = 0;
  let mult = 1;
  for (const ch of runs) {
    const i = DIGITS.indexOf(ch);
    if (i < 0) throw new RangeError(`not a run digit: ${ch}`);
    if (i >= 31) {
      acc += (i - 31) * mult;
      mult *= 31;
    } else {
      out.push(acc + i * mult);
      acc = 0;
      mult = 1;
    }
  }
  return out;
}

let bitmap: Uint8Array | null = null;

/** The land bitmap, one byte per cell, rows from the north (decoded on first use). */
export function landBitmap(): Uint8Array {
  if (bitmap) return bitmap;
  const runs = decodeRuns(LAND.runs);
  const out = new Uint8Array(LAND.cols * LAND.rows);
  let k = 0;
  for (let j = 0; j < LAND.rows; j++) {
    let c = 0;
    let land = false;
    while (c < LAND.cols) {
      const n = runs[k++];
      if (n === undefined) throw new RangeError('land runs end early');
      if (land) out.fill(1, j * LAND.cols + c, j * LAND.cols + c + n);
      c += n;
      land = !land;
    }
    if (c !== LAND.cols) throw new RangeError(`land row ${j} has ${c} cells`);
  }
  bitmap = out;
  return out;
}

const RAD = Math.PI / 180;
const Y_TOP = mercatorY(LAND.north);
const CELL_Y = LAND.cell * RAD;

/** True when the cell holding lon, lat is land (false outside the asset's area). */
export function isLand(lon: number, lat: number): boolean {
  const c = Math.floor((lon - LAND.west) / LAND.cell);
  if (c < 0 || c >= LAND.cols || lat >= 85 || lat <= -85) return false;
  const j = Math.floor((Y_TOP - mercatorY(lat)) / CELL_Y);
  if (j < 0 || j >= LAND.rows) return false;
  return landBitmap()[j * LAND.cols + c] === 1;
}

/** True when px x, y of a view is land. */
export function isLandAt(view: MapView, x: number, y: number): boolean {
  const [lon, lat] = unproject(view, x, y);
  return isLand(lon, lat);
}

export interface DotGrid {
  /** Dot centres (px), row by row. */
  readonly dots: readonly (readonly [number, number])[];
  readonly pitch: number;
}

/**
 * Land dots of a view on a square grid of `pitch` px; dots inside a mask (the headline column, a
 * legend) are left out, so no text ever sits on the texture.
 */
export function landDots(view: MapView, pitch: number, masks: readonly Rect[] = []): DotGrid {
  const dots: [number, number][] = [];
  const q = pitch * 0.28;
  const offsets: readonly (readonly [number, number])[] = [
    [0, 0],
    [q, 0],
    [-q, 0],
    [0, q],
    [0, -q],
  ];
  for (let y = pitch / 2; y < view.height; y += pitch) {
    for (let x = pitch / 2; x < view.width; x += pitch) {
      if (masks.some((m) => x >= m.x && x <= m.x + m.w && y >= m.y && y <= m.y + m.h)) continue;
      let hits = 0;
      for (const [dx, dy] of offsets) {
        if (isLandAt(view, x + dx, y + dy)) hits += 1;
        if (hits >= 2) break;
      }
      if (hits >= 2) dots.push([Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
    }
  }
  return { dots, pitch };
}
