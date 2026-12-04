/**
 * The dot-matrix land of the Atlas map (docs/DESIGN.md §3.3): land sampled from the encoded mask at a
 * fixed dot pitch for the rendered size (so the texture and the text keep their size at every width),
 * drawn as one SVG path per tone: land, hub density and the halo around providers. The graticule is a
 * hairline every 10 degrees with its degrees on the neatline, on plates. Map text never sits on dots:
 * pass the areas that carry text as `masks`.
 */
import { useMemo, type ReactNode } from 'react';
import { project, type MapView, type Rect } from '../../lib/geo.js';
import { cx } from './classes.js';
import { LabelPlate } from './LabelPlate.js';
import { landDots } from './landMask.js';
import { TICK_STYLE } from './text.js';

/** A circle of influence (px): dots inside it take a darker tone. */
export interface Glow {
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

const TONES = ['var(--color-dot)', 'var(--color-dot-hub)', 'var(--color-dot-halo)'] as const;

/** Dot paths by tone: 0 land, 1 within a hub glow, 2 within a provider halo. */
export function dotPaths(dots: readonly (readonly [number, number])[], hubs: readonly Glow[], glows: readonly Glow[]): [string, string, string] {
  const parts: [string[], string[], string[]] = [[], [], []];
  for (const [x, y] of dots) {
    let tone: 0 | 1 | 2 = 0;
    if (glows.some((g) => (x - g.x) ** 2 + (y - g.y) ** 2 < g.r * g.r)) tone = 2;
    else if (hubs.some((g) => (x - g.x) ** 2 + (y - g.y) ** 2 < g.r * g.r)) tone = 1;
    parts[tone].push(`M${x} ${y}h0`);
  }
  return [parts[0].join(''), parts[1].join(''), parts[2].join('')];
}

export interface DotLayerProps {
  readonly view: MapView;
  /** Dot spacing (px). */
  readonly pitch?: number | undefined;
  /** Dot radius (px); about a fifth of the pitch by default. */
  readonly radius?: number | undefined;
  readonly hubs?: readonly Glow[] | undefined;
  readonly glows?: readonly Glow[] | undefined;
  readonly masks?: readonly Rect[] | undefined;
}

/** Defaults that keep their identity between renders: the dots are laid out again only when an input changes. */
const NO_GLOWS: readonly Glow[] = [];
const NO_MASKS: readonly Rect[] = [];

/** The land as a group of three paths, for a map that composes its own SVG. */
export function DotLayer({ view, pitch = 8, radius, hubs = NO_GLOWS, glows = NO_GLOWS, masks = NO_MASKS }: DotLayerProps) {
  const paths = useMemo(() => dotPaths(landDots(view, pitch, masks).dots, hubs, glows), [view, pitch, masks, hubs, glows]);
  const r = radius ?? Math.max(0.9, pitch * 0.21);
  return (
    <g aria-hidden="true" fill="none" strokeLinecap="round" strokeWidth={r * 2}>
      {paths.map((d, i) => (d ? <path key={i} d={d} stroke={TONES[i]} /> : null))}
    </g>
  );
}

export interface GraticuleProps {
  readonly view: MapView;
  readonly lons?: readonly number[] | undefined;
  readonly lats?: readonly number[] | undefined;
  /** Degree labels on the bottom and left neatlines. */
  readonly labels?: boolean | undefined;
  /**
   * The hairlines (default true). Draw the lines under the land and the labels (`lines={false}`) over it,
   * so a degree label's plate is never covered by the dots.
   */
  readonly lines?: boolean | undefined;
  /** Keep the labels, and the lines themselves, clear of these (px): no hairline runs behind text. */
  readonly avoid?: readonly Rect[] | undefined;
}

/** The parts of [a, b] left after cutting out the given intervals. */
export function cutIntervals(a: number, b: number, cuts: readonly (readonly [number, number])[]): [number, number][] {
  const sorted = cuts.map(([c0, c1]) => [Math.max(a, c0), Math.min(b, c1)] as const).filter(([c0, c1]) => c1 > c0).sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  let at = a;
  for (const [c0, c1] of sorted) {
    if (c0 > at) out.push([at, c0]);
    at = Math.max(at, c1);
  }
  if (at < b) out.push([at, b]);
  return out;
}

/** "30° W", "0°", "10° E"; "50° N". */
export const lonText = (lon: number): string => (lon === 0 ? '0°' : `${Math.abs(lon)}° ${lon < 0 ? 'W' : 'E'}`);
export const latText = (lat: number): string => `${Math.abs(lat)}° ${lat < 0 ? 'S' : 'N'}`;

const tens = (from: number, to: number): number[] => {
  const out: number[] = [];
  for (let v = Math.ceil(from / 10) * 10; v <= to; v += 10) out.push(v);
  return out;
};

/** Hairlines every 10 degrees, and their degrees on the neatline. */
export function Graticule({ view, lons, lats, labels = true, lines = true, avoid = [] }: GraticuleProps) {
  const west = (0 - view.tx) / view.k / (Math.PI / 180);
  const east = (view.width - view.tx) / view.k / (Math.PI / 180);
  const ls = lons ?? tens(west, east);
  const ps = lats ?? [20, 30, 40, 50, 60, 70];
  const xs = ls.map((lon) => [lon, Math.round(project(view, lon, 0)[0]) + 0.5] as const).filter(([, x]) => x > 0 && x < view.width);
  const ys = ps.map((lat) => [lat, Math.round(project(view, 0, lat)[1]) + 0.5] as const).filter(([, y]) => y > 0 && y < view.height);
  const clear = (x: number, y: number, w: number): boolean => !avoid.some((r) => x < r.x + r.w && x + w > r.x && y - 12 < r.y + r.h && y + 4 > r.y);
  return (
    <g aria-hidden="true">
      {lines ? (
        <g stroke="var(--color-line)" strokeWidth={1} shapeRendering="crispEdges">
          {xs.flatMap(([lon, x]) =>
            cutIntervals(0, view.height, avoid.filter((r) => x >= r.x && x <= r.x + r.w).map((r) => [r.y, r.y + r.h] as const)).map(([y0, y1]) => <line key={`m${lon}-${y0}`} x1={x} x2={x} y1={y0} y2={y1} />),
          )}
          {ys.flatMap(([lat, y]) =>
            cutIntervals(0, view.width, avoid.filter((r) => y >= r.y && y <= r.y + r.h).map((r) => [r.x, r.x + r.w] as const)).map(([x0, x1]) => <line key={`p${lat}-${x0}`} x1={x0} x2={x1} y1={y} y2={y} />),
          )}
        </g>
      ) : null}
      {labels ? (
        <g>
          {xs.map(([lon, x]) =>
            clear(x + 4, view.height - 7, 40) && x + 44 < view.width ? <LabelPlate key={`lm${lon}`} x={x + 4} y={view.height - 7} text={lonText(lon)} style={TICK_STYLE} fill="var(--a-fg-3)" plate="var(--color-paper)" /> : null,
          )}
          {ys.map(([lat, y]) => (clear(8, y - 5, 40) && y > 18 ? <LabelPlate key={`lp${lat}`} x={8} y={y - 5} text={latText(lat)} style={TICK_STYLE} fill="var(--a-fg-3)" plate="var(--color-paper)" /> : null))}
        </g>
      ) : null}
    </g>
  );
}

export interface DotMapProps {
  readonly width: number;
  readonly height: number;
  readonly view: MapView;
  readonly hubs?: readonly Glow[] | undefined;
  readonly glows?: readonly Glow[] | undefined;
  readonly masks?: readonly Rect[] | undefined;
  readonly pitch?: number | undefined;
  readonly radius?: number | undefined;
  /** Draw the graticule (with or without its degree labels). */
  readonly graticule?: boolean | 'lines' | undefined;
  /** The map's summary sentence; without one the map is decoration and hidden from screen readers. */
  readonly label?: string | undefined;
  /** Marks drawn over the land (symbols, labels on plates). */
  readonly children?: ReactNode | undefined;
  readonly className?: string | undefined;
}

/** A map: graticule, land, then whatever the caller draws on it. */
export function DotMap({ width, height, view, hubs, glows, masks, pitch = 8, radius, graticule = false, label, children, className }: DotMapProps) {
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} className={cx('block', className)}>
      {graticule ? <Graticule view={view} labels={false} /> : null}
      <DotLayer view={view} pitch={pitch} radius={radius} hubs={hubs} glows={glows} masks={masks} />
      {graticule === true ? <Graticule view={view} lines={false} /> : null}
      {children}
    </svg>
  );
}
