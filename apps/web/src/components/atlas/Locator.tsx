/**
 * A small map with one place on it (docs/DESIGN.md §3.3): where a node is ("your node on the map" on
 * Provide, updated as the hardware text changes), or an empty crop of the Atlantic as an illustration
 * (Not found). The place is a symbol on the dot land with its label on a plate; an approximate place
 * (only the hub is known) has a dashed ring and says "approx.".
 */
import { useMemo } from 'react';
import { LAND } from '../../assets/atlas/land.js';
import { fitBox, placeText, project, type GeoBounds, type Place } from '../../lib/geo.js';
import { cx } from './classes.js';
import { DotLayer, Graticule } from './DotMap.js';
import { NAME_STYLE, textWidth, TICK_STYLE } from './text.js';
import { useElementWidth, useFontsReady } from './useMeasure.js';

export interface LocatorProps {
  /** The place to show; null draws the land alone (an illustration). */
  readonly place: Place | null;
  /** The name on the plate ("Lisbon Homelab"). */
  readonly label: string;
  /** The line under the name; default the place ("Lisbon", "US East, approx."). */
  readonly sub?: string | undefined;
  /** Width (px); the container's width when omitted. */
  readonly width?: number | undefined;
  /** Height (px); 0.57 of the width by default (200 px on phones). */
  readonly height?: number | undefined;
  /** The symbol: a data center (square) or a node at home (ring). */
  readonly kind?: 'dc' | 'local' | undefined;
  readonly className?: string | undefined;
}

/** The area the land asset covers: a crop never reaches past it (no land would be drawn there). */
const ASSET = { west: LAND.west, east: LAND.east, north: LAND.north, south: LAND.south } as const;

/**
 * The crop around a place: 34 degrees of longitude with the place a little left of the middle, moved
 * (not shrunk) to stay inside the land asset.
 */
export function locatorBounds(place: Place | null): GeoBounds {
  if (!place) return { west: -60, east: 10, north: 62, south: 28 };
  let west = place.lon - 15;
  let east = place.lon + 19;
  if (east > ASSET.east) {
    west -= east - ASSET.east;
    east = ASSET.east;
  }
  if (west < ASSET.west) {
    east += ASSET.west - west;
    west = ASSET.west;
  }
  let north = place.lat + 9;
  let south = place.lat - 9;
  if (north > ASSET.north) {
    south -= north - ASSET.north;
    north = ASSET.north;
  }
  if (south < ASSET.south) {
    north += ASSET.south - south;
    south = ASSET.south;
  }
  return { west, east, north, south };
}

/** A label in at most two lines that fit `max` px: split at the space nearest the middle. */
export function labelLines(text: string, max: number, measure: (t: string) => number): string[] {
  if (measure(text) <= max || !text.includes(' ')) return [text];
  const words = text.split(' ');
  let best: string[] = [text];
  let bestW = Infinity;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' ');
    const b = words.slice(i).join(' ');
    const w = Math.max(measure(a), measure(b));
    if (w < bestW) {
      bestW = w;
      best = [a, b];
    }
  }
  return best;
}

export function Locator({ place, label, sub, width, height, kind = 'dc', className }: LocatorProps) {
  const [ref, measured] = useElementWidth<HTMLDivElement>();
  const fonts = useFontsReady();
  const w = width ?? measured;
  const h = height ?? Math.max(180, Math.round(w * 0.57));
  const view = useMemo(() => (w > 0 ? fitBox(locatorBounds(place), w, h) : null), [place, w, h]);
  const subText = sub ?? (place ? placeText(place) : '');
  const geo = useMemo(() => {
    if (!view || !place) return null;
    const [x, y] = project(view, place.lon, place.lat);
    // the name in one line, or two when it is wider than the room beside the symbol
    const room = Math.max(x - 22, w - x - 22);
    const lines = labelLines(label, room - 8, (t) => textWidth(t, NAME_STYLE));
    const nameW = Math.max(...lines.map((l) => textWidth(l, NAME_STYLE)));
    const subW = textWidth(subText, TICK_STYLE);
    const pw = Math.max(nameW, subW) + 8;
    const ph = (subText ? 31 : 20) + (lines.length - 1) * 16;
    // the plate on the right of the symbol, or on the left when it would leave the map, else below it
    const right = x + 14 + pw <= w - 4;
    const left = x - 14 - pw >= 4;
    const below = !right && !left;
    const px = right ? x + 14 : left ? x - 14 - pw : Math.min(Math.max(4, x - pw / 2), w - pw - 4);
    const py = below ? Math.min(y + 14, h - ph - 4) : Math.min(Math.max(4, y - ph / 2), h - ph - 4);
    return { x, y, px, py, pw, ph, lines };
  }, [view, place, label, subText, w, h, fonts]);
  const summary = place ? `Map: ${label}, ${subText}.` : undefined;
  return (
    <div ref={width === undefined ? ref : undefined} className={cx('min-w-0', className)} style={width !== undefined ? { width } : undefined}>
      {view ? (
        <svg width={w} height={h} role={summary ? 'img' : undefined} aria-label={summary} aria-hidden={summary ? undefined : true} className="block">
          <rect width={w} height={h} fill="var(--color-paper)" />
          <Graticule view={view} labels={false} />
          <DotLayer view={view} pitch={6} glows={geo ? [{ x: geo.x, y: geo.y, r: 20 }] : []} masks={geo ? [{ x: geo.px - 4, y: geo.py - 4, w: geo.pw + 8, h: geo.ph + 8 }] : []} />
          {geo && place ? (
            <g>
              {place.approximate ? <circle cx={geo.x} cy={geo.y} r={10} fill="none" stroke="var(--color-ink-3)" strokeWidth={1.25} strokeDasharray="2 2" /> : null}
              {kind === 'dc' ? (
                <rect x={geo.x - 4.75} y={geo.y - 4.75} width={9.5} height={9.5} fill="var(--color-ink)" stroke="var(--color-paper)" strokeWidth={2} paintOrder="stroke" />
              ) : (
                <circle cx={geo.x} cy={geo.y} r={4.75} fill="var(--color-paper)" stroke="var(--color-ink)" strokeWidth={1.9} />
              )}
              <rect x={geo.px} y={geo.py} width={geo.pw} height={geo.ph} rx={2} fill="var(--color-paper)" />
              {geo.lines.map((line, i) => (
                <text key={i} x={geo.px + 4} y={geo.py + (subText ? 14.5 : 15) + i * 16} className="font-sans" fontSize={13} fontWeight={600} fill="var(--color-ink)">
                  {line}
                </text>
              ))}
              {subText ? (
                <text x={geo.px + 4} y={geo.py + 28.5 + (geo.lines.length - 1) * 16} className="font-mono" fontSize={11} fill="var(--color-ink-3)">
                  {subText}
                </text>
              ) : null}
            </g>
          ) : null}
        </svg>
      ) : (
        <div style={{ height: h > 0 ? h : 180 }} />
      )}
    </div>
  );
}
