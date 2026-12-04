/**
 * The hero of the Overview (docs/DESIGN.md §4.1): the North Atlantic as a dot map, every provider at
 * the city of its metadata, and the prints of its trades flowing into the Compute Price Index board.
 * Desktop: the map full-bleed behind the headline column (passed as children; the land under it is not
 * drawn), the board floating in the Atlantic on a meridian, flows ending at the board's rows. Tablet:
 * the headline first, the map under it with the flows ending at its bottom edge, the board below.
 * Phone: the hub map with numbered markers, the numbered list, then the board. Labels sit on plates and
 * never touch anything (lib/geo.ts placeLabels); a label without room moves into the numbered list.
 * Motion carries data and stops under reduced motion; the still map says the same.
 */
import { cloneElement, Fragment, isValidElement, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { fitBox, placeText, type GeoBounds, type HubCode, type Rect } from '../../lib/geo.js';
import { cx } from './classes.js';
import { DotLayer, Graticule, type Glow } from './DotMap.js';
import { BOARD_HERO, boardRowCentre, type BoardPort } from './IndexBoard.js';
import { hardwareShort, heroLayout, isLive, mapName, MARKER_PLATE, numberPlateSize, phoneInsets, PLATE_LINES, REGION_STYLE, subLine, type HeroInset, type HeroLayout, type MapProvider, type PhoneInset } from './heroLayout.js';
import { Symbol } from './icons.js';
import { StatusDot } from './StatusDot.js';
import { textWidth } from './text.js';
import { useElementWidth, useFontsReady, useIsoLayoutEffect } from './useMeasure.js';
import { useReducedMotion } from './useReducedMotion.js';

export type { MapProvider } from './heroLayout.js';

export interface HeroMapProps {
  readonly providers: readonly MapProvider[];
  /** The index board (an IndexBoard, `hero` variant on desktop): HeroMap gives it its ports. */
  readonly board: ReactNode;
  /** Key labels of the board's rows, in board order. */
  readonly boardRows: readonly string[];
  /** Provenance in corner brackets: chain, block, chain time, how positions are found, "Mercator". */
  readonly caption: ReactNode;
  /** `auto`: desktop from 1280 px where it fits; `stacked`: never the desktop, the phone below 768 px. */
  readonly variant?: 'auto' | 'stacked' | 'desktop' | 'tablet' | 'phone' | undefined;
  /** The headline column (kicker, headline, lede, buttons), set on the map's north-west. */
  readonly children?: ReactNode | undefined;
  /**
   * What follows the headline column (the network note and the terms): in the column on the tablet and
   * the phone; from 1280 px a row under the map, so the first screen holds the map with both hubs.
   */
  readonly notes?: ReactNode | undefined;
  /**
   * The providers' read when it has not succeeded (docs/DESIGN.md §4.1). `loading` and `error` draw the
   * land at once (the phone's hub maps from the hubs alone) and keep the room of the providers' inset;
   * `none` means there is nothing to read on this network (the phone draws a strip of land). `note` is
   * said in the provider list's place: "Reading chain 31337…", or an ErrorState with Retry.
   */
  readonly providersRead?: { readonly state: 'loading' | 'error' | 'none'; readonly note?: ReactNode } | undefined;
  /** A note in the legend (no gateway in this build: no delivering marks). */
  readonly legendNote?: ReactNode | undefined;
  /**
   * A recording (the Demo snapshot) or a stale head (docs/DESIGN.md §2.2.1): nothing is live. No flow
   * moves, no ring pings, marks are ink, and the legend says "at the recorded time".
   */
  readonly recorded?: boolean | undefined;
  readonly className?: string | undefined;
}

/** Desktop needs about 1280 px for headline, board and both hubs side by side. */
export const HERO_DESKTOP_MIN = 1280;

const hubCounts = (providers: readonly MapProvider[]): string => {
  const n = { USE: 0, EUW: 0, TRC: 0 };
  for (const p of providers) if (p.place.hub) n[p.place.hub] += 1;
  const parts = [n.USE ? `${n.USE} in US East` : '', n.EUW ? `${n.EUW} in EU West` : '', n.TRC ? `${n.TRC} in T\u00fcrkiye` : ''].filter(Boolean);
  return parts.length ? parts.join(', ') : 'none yet';
};

/** The map's summary sentence. */
export function heroSummary(providers: readonly MapProvider[], flows: number): string {
  return `Map of the providers: ${hubCounts(providers)}${flows > 0 ? '; their prints flow into the Compute Price Index' : ''}.`;
}

/** Boxes of the direct children of `el`, relative to `base`. */
function childRects(el: HTMLElement | null, base: HTMLElement | null): Rect[] {
  if (!el || !base) return [];
  const b = base.getBoundingClientRect();
  return Array.from(el.children).flatMap((c) => {
    const r = c.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? [{ x: r.left - b.left, y: r.top - b.top, w: r.width, h: r.height }] : [];
  });
}

const sameRects = (a: readonly Rect[], b: readonly Rect[]): boolean =>
  a.length === b.length && a.every((r, i) => Math.abs(r.x - b[i]!.x) < 1 && Math.abs(r.y - b[i]!.y) < 1 && Math.abs(r.w - b[i]!.w) < 1 && Math.abs(r.h - b[i]!.h) < 1);

type LegendBox = { readonly x: number; readonly w: number; readonly h: number };

/**
 * The headline column and the legend are always rendered, in the same places, whatever the layout:
 * so their boxes can be measured first and the layout chosen from them (no flip-flopping between a
 * desktop that does not fit and a tablet that would).
 */
export function HeroMap({ providers, board, boardRows, caption, variant = 'auto', children, notes, legendNote, recorded = false, providersRead, className }: HeroMapProps) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const heroRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLDivElement | null>(null);
  const legendRef = useRef<HTMLDivElement | null>(null);
  const [boxes, setBoxes] = useState<{ text: Rect[]; legend: LegendBox | null }>({ text: [], legend: null });
  const fonts = useFontsReady();

  const wantDesktop = variant === 'desktop' || (variant === 'auto' && width >= HERO_DESKTOP_MIN);
  // while the providers are read, the desktop keeps the room their inset takes, so nothing jumps when they arrive
  const reserveInset = providersRead?.state === 'loading' || providersRead?.state === 'error';
  const desktop = useMemo(() => {
    if (!wantDesktop || width === 0 || boxes.text.length === 0) return null;
    const minHeight = Math.round(Math.min(720, Math.max(640, width * 0.46)));
    return heroLayout({ width, height: minHeight, maxHeight: 1100, providers, boardRows, text: boxes.text, legend: boxes.legend ?? undefined, legendBottom: 20, measure: textWidth, reserveInset }, 'desktop');
  }, [wantDesktop, width, boxes, providers, boardRows, fonts, reserveInset]);
  const mode = desktop ? 'desktop' : width === 0 ? 'pending' : variant === 'phone' || ((variant === 'auto' || variant === 'stacked') && width < 768) ? 'phone' : 'tablet';
  // from 1280 px the notes leave the column for a row under the map (decided on the width, so the column
  // measured for the desktop layout is the one the desktop shows)
  const notesBelow = wantDesktop;
  // measured again whenever the layout changes (the legend moves into another parent) or the fonts
  // arrive: an observer of an element no longer on the page would leave the layout on stale boxes
  useIsoLayoutEffect(() => {
    const read = (): void => {
      const text = childRects(textRef.current, heroRef.current);
      const base = heroRef.current?.getBoundingClientRect();
      const lr = legendRef.current?.getBoundingClientRect();
      const legend = base && lr && lr.width > 0 ? { x: lr.left - base.left, w: lr.width, h: lr.height } : null;
      setBoxes((prev) => {
        const sameLegend = prev.legend === legend || (prev.legend !== null && legend !== null && Math.abs(prev.legend.x - legend.x) < 1 && Math.abs(prev.legend.w - legend.w) < 1 && Math.abs(prev.legend.h - legend.h) < 1);
        return sameRects(prev.text, text) && sameLegend ? prev : { text, legend };
      });
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(read);
    if (heroRef.current) ro.observe(heroRef.current);
    if (textRef.current) ro.observe(textRef.current);
    if (legendRef.current) ro.observe(legendRef.current);
    return () => ro.disconnect();
  }, [mode, fonts]);
  const listed = desktop?.listed ?? [];
  const fed = providers.filter((p) => p.key !== null && boardRows.includes(p.key));
  const readNote = providersRead?.note ?? null;
  const legend = (
    <div ref={legendRef} className="w-fit max-w-full">
      <Legend
        caption={caption}
        // the phone says it in the list's place
        status={mode !== 'phone' && providersRead?.state === 'loading' ? readNote : null}
        note={legendNote}
        recorded={recorded}
        // a map without a market (nothing deployed, the RPC down, no provider registered) draws no symbol;
        // while the providers are read the entries stay, so the legend keeps its height when they arrive
        symbols={providers.length > 0 || providersRead?.state === 'loading'}
        liveFlows={mode !== 'phone' && !recorded && fed.some(isLive)}
        stillFlows={mode !== 'phone' && fed.some((p) => recorded || !isLive(p))}
        delivering={providers.some((p) => p.delivering)}
        atRisk={providers.some((p) => p.status === 'at-risk')}
        approximate={providers.some((p) => p.place.approximate)}
      />
    </div>
  );
  const column = (inner: ReactNode, extra?: string) => (
    <div className={cx('px-5 md:px-8 lg:px-10 2xl:px-16', extra)}>
      <div className="mx-auto max-w-page">{inner}</div>
    </div>
  );
  return (
    <div ref={ref} className={cx('relative w-full min-w-0', className)}>
      {/* clipped sideways only: the headline column's terms open as a panel that may reach below the map */}
      <div ref={heroRef} className={cx('relative', mode === 'desktop' && 'overflow-x-clip')} style={desktop ? { height: desktop.height } : undefined}>
        {desktop ? <DesktopLayer width={width} layout={desktop} providers={providers} recorded={recorded} /> : null}
        {column(
          <div ref={textRef} className={cx('pointer-events-auto relative flex flex-col items-start', mode === 'phone' ? 'pt-8' : 'pt-10')}>
            {children}
            {notesBelow ? null : notes}
          </div>,
          'pointer-events-none relative',
        )}
        {desktop?.board ? (
          <div className="absolute z-10" style={{ left: desktop.board.x, top: desktop.board.y, width: desktop.board.w }}>
            {withPorts(board, desktop.ports)}
          </div>
        ) : null}
        {mode === 'desktop' ? column(legend, 'absolute right-0 bottom-0 left-0 pb-5') : null}
      </div>
      {/* the desktop composition did not fit (a very tall column): the notes right under the column */}
      {notesBelow && notes && mode !== 'desktop' ? column(<div className="flex flex-col items-start">{notes}</div>) : null}
      {/* providers whose label found no room on the map, by their number (kept out of the legend, whose height the map depends on) */}
      {mode === 'desktop' && listed.length > 0 ? column(<ProviderList providers={providers} listed={listed} visible recorded={recorded} />, 'mt-1') : null}
      {mode === 'desktop' && providersRead?.state === 'error' && readNote ? column(<div className="mt-4">{readNote}</div>) : null}
      {mode === 'desktop' && notes ? column(<div className="flex flex-col items-start gap-x-10 lg:flex-row lg:items-start lg:[&>*]:mt-0">{notes}</div>, 'mt-6') : null}
      {mode === 'tablet' ? <TabletLayer width={width} providers={providers} boardRows={boardRows} board={offMap(board)} legend={legend} column={column} recorded={recorded} readError={providersRead?.state === 'error' ? readNote : null} /> : null}
      {mode === 'phone' ? <PhoneLayer width={width} providers={providers} board={offMap(board)} legend={legend} recorded={recorded} read={providersRead} /> : null}
      {/* before the first measurement (and on the server): the board and the legend under the headline */}
      {mode === 'pending' ? column(<div className="mt-8">{offMap(board)}<div className="mt-4">{legend}</div></div>) : null}
      {/* the phone's visible list already names every provider */}
      {mode !== 'phone' ? <ProviderList providers={providers} listed={listed} visible={false} recorded={recorded} /> : null}
    </div>
  );
}

// ── Parts drawn on every layout ───────────────────────────────────────────────────────────────────

function LegendItem({ children, mark }: { children: ReactNode; mark: ReactNode }) {
  return (
    <li className="flex items-center gap-1.5 whitespace-nowrap">
      {mark}
      {children}
    </li>
  );
}

const RingMark = ({ stroke, dash }: { stroke: string; dash?: string }) => (
  <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" className="shrink-0">
    <circle cx="9" cy="9" r="6.5" fill="none" stroke={stroke} strokeWidth="1.25" strokeDasharray={dash} />
    <circle cx="9" cy="9" r="3" fill="var(--color-ink)" />
  </svg>
);

const FlowMark = ({ live }: { live: boolean }) => (
  <svg width="26" height="6" aria-hidden="true" className="shrink-0">
    {live ? (
      <path d="M1 3H25" stroke="var(--color-magenta-bright)" strokeWidth="1.4" strokeDasharray="1 5" strokeLinecap="round" />
    ) : (
      <path d="M1 3H25" stroke="var(--a-fg-3)" strokeWidth="1.25" strokeDasharray="2 4" strokeLinecap="round" />
    )}
  </svg>
);

function Legend({
  caption,
  status,
  note,
  recorded,
  symbols,
  liveFlows,
  stillFlows,
  delivering,
  atRisk,
  approximate,
}: {
  caption: ReactNode;
  /** Providers are drawn (or about to be): the two symbols get their entries. */
  symbols: boolean;
  /** What the provider layer is doing ("Reading chain 31337…"). */
  status?: ReactNode;
  note?: ReactNode;
  recorded: boolean;
  liveFlows: boolean;
  stillFlows: boolean;
  delivering: boolean;
  atRisk: boolean;
  approximate: boolean;
}) {
  return (
    <div className="flex flex-wrap items-end gap-x-10 gap-y-3">
      <div className="relative max-w-full shrink-0 px-3 py-2 font-mono text-label text-fg-3">
        <span aria-hidden="true" className="absolute top-0 left-0 size-2 border-t border-l border-fg-3" />
        <span aria-hidden="true" className="absolute top-0 right-0 size-2 border-t border-r border-fg-3" />
        <span aria-hidden="true" className="absolute bottom-0 left-0 size-2 border-b border-l border-fg-3" />
        <span aria-hidden="true" className="absolute right-0 bottom-0 size-2 border-r border-b border-fg-3" />
        <div className="break-code">{caption}</div>
      </div>
      {/* a map with nothing drawn on it (no market here) has no legend, only its edition line */}
      {symbols || approximate || delivering || atRisk || liveFlows || stillFlows || status || note ? (
        <ul aria-label="Legend" className="flex min-w-0 flex-1 basis-80 flex-wrap items-center gap-x-5 gap-y-1 pb-2 text-caption text-fg-2">
          {symbols ? (
            <>
              <LegendItem mark={<Symbol kind="dc" className="text-fg" />}>Data center</LegendItem>
              <LegendItem mark={<Symbol kind="local" className="text-fg" />}>GPU or Mac at home</LegendItem>
            </>
          ) : null}
          {approximate ? <LegendItem mark={<RingMark stroke="var(--color-ink-3)" dash="2 2" />}>Approximate: only the hub is known</LegendItem> : null}
          {delivering ? (
            <LegendItem mark={<RingMark stroke={recorded ? 'var(--color-ink)' : 'var(--color-magenta-bright)'} />}>{recorded ? 'Delivering at the recorded time' : 'Delivering now'}</LegendItem>
          ) : null}
          {atRisk ? <LegendItem mark={<RingMark stroke="var(--color-ochre-mark)" />}>At risk</LegendItem> : null}
          {liveFlows ? <LegendItem mark={<FlowMark live />}>Prints flowing into the index now</LegendItem> : null}
          {stillFlows ? <LegendItem mark={<FlowMark live={false} />}>{recorded ? 'Prints, at the recorded time' : 'Prints of earlier periods'}</LegendItem> : null}
          {status ? <li className="text-fg-3">{status}</li> : null}
          {note ? <li className="text-fg-3">{note}</li> : null}
        </ul>
      ) : null}
    </div>
  );
}

/** A provider's symbol with its rings: delivering (magenta and pinging; ink and still on a recording), at risk, approximate. */
export function ProviderMark({ p, x, y, reduced, recorded }: { p: MapProvider; x: number; y: number; reduced: boolean; recorded: boolean }) {
  return (
    <g>
      {p.delivering ? (
        <>
          <circle cx={x} cy={y} r={7.5} fill="none" stroke={recorded ? 'var(--color-ink)' : 'var(--color-magenta-bright)'} strokeWidth={1.25} />
          {!reduced && !recorded ? (
            <circle cx={x} cy={y} r={7.5} fill="none" stroke="var(--color-magenta-bright)" strokeWidth={1.25} className="motion-safe:animate-ping" style={{ transformBox: 'fill-box', transformOrigin: 'center', animationDelay: `${-((x * 7) % 24) / 10}s` }} />
          ) : null}
        </>
      ) : null}
      {p.status === 'at-risk' ? <circle cx={x} cy={y} r={9} fill="none" stroke="var(--color-ochre-mark)" strokeWidth={1.5} /> : null}
      {p.place.approximate ? <circle cx={x} cy={y} r={9.5} fill="none" stroke="var(--color-ink-3)" strokeWidth={1.25} strokeDasharray="2 2" /> : null}
      {p.kind === 'dc' ? (
        <rect x={x - 4.75} y={y - 4.75} width={9.5} height={9.5} fill="var(--color-ink)" stroke="var(--color-paper)" strokeWidth={2} paintOrder="stroke" />
      ) : (
        <circle cx={x} cy={y} r={4.75} fill="var(--color-paper)" stroke="var(--color-ink)" strokeWidth={1.9} />
      )}
    </g>
  );
}

/** Paper discs under every symbol, drawn before the flows: symbols and their rings sit on paper, never on the land dots. */
function Knockouts({ layout }: { layout: HeroLayout }) {
  return (
    <g aria-hidden="true" fill="var(--color-paper)">
      {layout.symbols.map((s) => (
        <circle key={s.id} cx={s.x} cy={s.y} r={11.5} />
      ))}
    </g>
  );
}

/**
 * Flows from the providers into the board's rows, over a paper casing that knocks the land out. A live
 * flow (docs/DESIGN.md §2.2.1) is magenta and moves; every other flow is a still fg-3 dash. Nothing is
 * live on a recording.
 */
export function Flows({ layout, reduced, recorded }: { layout: Pick<HeroLayout, 'flows' | 'trunks'>; reduced: boolean; recorded: boolean }) {
  return (
    <g fill="none" strokeLinecap="round" aria-hidden="true">
      {layout.flows.map((f) => {
        const live = f.live && !recorded;
        return (
          <g key={f.id}>
            <path d={f.d} stroke="var(--color-paper)" strokeWidth={4} />
            {live ? (
              <path d={f.d} stroke="var(--color-magenta-bright)" strokeWidth={1.35} strokeDasharray="1 5" className="motion-safe:animate-flow" />
            ) : (
              <path d={f.d} stroke="var(--a-fg-3)" strokeWidth={1.25} strokeDasharray="2 4" />
            )}
            {live && !reduced
              ? [0, 0.5].map((off) => (
                  <circle key={off} r={2.4} fill="var(--color-magenta-bright)">
                    <animateMotion dur="3.6s" repeatCount="indefinite" path={f.d} begin={`${-off * 3.6}s`} />
                  </circle>
                ))
              : null}
          </g>
        );
      })}
      {layout.trunks.map((t) => {
        const live = t.live && !recorded;
        return (
          <g key={`${t.row}${t.side}`}>
            <path d={t.d} stroke="var(--color-paper)" strokeWidth={5.5} />
            <path d={t.d} stroke={live ? 'var(--color-magenta-bright)' : 'var(--a-fg-3)'} strokeWidth={live ? 2.25 : 1.5} />
          </g>
        );
      })}
    </g>
  );
}

function Labels({ layout, providers }: { layout: HeroLayout; providers: readonly MapProvider[] }) {
  const byId = new Map(providers.map((p) => [p.id, p]));
  return (
    <g aria-hidden="true">
      {layout.labels.map((l) => {
        const p = byId.get(l.id);
        if (!p || !l.box) return null;
        return (
          <g key={l.id}>
            {l.leader ? <line x1={l.leader[0][0]} y1={l.leader[0][1]} x2={l.leader[1][0]} y2={l.leader[1][1]} stroke="var(--color-ink-3)" strokeWidth={1} /> : null}
            <rect x={l.box.x} y={l.box.y} width={l.box.w} height={l.box.h} rx={2} fill="var(--color-paper)" />
            <text x={l.box.x + 4} y={l.box.y + (l.mode === 'full' ? PLATE_LINES.name : PLATE_LINES.nameOnly)} className="font-sans" fontSize={13} fontWeight={600} fill="var(--color-ink)">
              {mapName(p.name, p.hardware)}
            </text>
            {l.mode === 'full' ? (
              <text x={l.box.x + 4} y={l.box.y + PLATE_LINES.sub} className="font-mono" fontSize={11} fill="var(--color-ink-3)">
                {subLine(p, layout.insets.some((inset) => inset.hub === p.place.hub))}
              </text>
            ) : null}
          </g>
        );
      })}
      {layout.markers.map((m) => (
        <NumberPlate key={m.id} x={m.x} y={m.y} n={m.n} />
      ))}
    </g>
  );
}

function NumberPlate({ x, y, n }: { x: number; y: number; n: number }) {
  const { w, h } = numberPlateSize(n);
  return (
    <g>
      <rect x={x - w / 2} y={y - h / 2} width={w} height={h} rx={2} fill="var(--color-ink)" />
      <text x={x} y={y + 4} textAnchor="middle" className="font-mono" fontSize={11} fontWeight={600} fill="var(--color-paper)">
        {n}
      </text>
    </g>
  );
}

/** Eight px crop ticks carrying a frame's edges on outwards from each corner (like the board's). */
function CornerTicks({ box }: { box: Rect }) {
  const x0 = box.x;
  const y0 = box.y;
  const x1 = box.x + box.w;
  const y1 = box.y + box.h;
  const d = [
    `M${x0 - 13} ${y0 + 0.5}h8M${x0 + 0.5} ${y0 - 13}v8`,
    `M${x1 + 5} ${y0 + 0.5}h8M${x1 - 0.5} ${y0 - 13}v8`,
    `M${x0 - 13} ${y1 - 0.5}h8M${x0 + 0.5} ${y1 + 5}v8`,
    `M${x1 + 5} ${y1 - 0.5}h8M${x1 - 0.5} ${y1 + 5}v8`,
  ].join('');
  return <path d={d} stroke="var(--color-ink)" strokeWidth={1} fill="none" shapeRendering="crispEdges" />;
}

/**
 * A crowded hub drawn enlarged (docs/DESIGN.md §4.1): an ink frame with crop ticks on paper, the hub's
 * land and its five-degree graticule in the inset's own projection, the hub's name and the enlargement
 * in words on plates. The providers' symbols, labels and flows are drawn over it with everything else.
 */
function InsetFrame({ inset, glows }: { inset: HeroInset; glows: readonly Glow[] }) {
  const { box, view, origin, title, note } = inset;
  const west = (0 - view.tx) / view.k / (Math.PI / 180);
  const east = (view.width - view.tx) / view.k / (Math.PI / 180);
  const lons: number[] = [];
  for (let lon = Math.ceil(west / 5) * 5; lon <= east; lon += 5) lons.push(lon);
  // the inset's dots are laid out once per layout, not on every render
  const local = useMemo(() => glows.map((g) => ({ x: g.x - origin[0], y: g.y - origin[1], r: g.r })), [glows, origin]);
  return (
    <g aria-hidden="true">
      <rect x={box.x + 0.5} y={box.y + 0.5} width={box.w - 1} height={box.h - 1} fill="var(--color-paper)" stroke="var(--color-ink)" strokeWidth={1} />
      <CornerTicks box={box} />
      <g transform={`translate(${origin[0]} ${origin[1]})`}>
        <Graticule view={view} lons={lons} lats={[25, 30, 35, 40, 45, 50, 55, 60, 65]} labels={false} />
        <DotLayer view={view} pitch={6} glows={local} />
      </g>
      <rect x={title.x} y={title.y} width={title.w} height={title.h} rx={2} fill="var(--color-paper)" />
      <text x={title.x + 4} y={title.y + 13} className="font-sans" fontSize={11} fontWeight={600} letterSpacing="0.32em" fill="var(--color-ink-2)">
        {inset.name.toUpperCase()}
      </text>
      <rect x={note.x} y={note.y} width={note.w} height={note.h} rx={2} fill="var(--color-paper)" />
      <text x={note.x + 4} y={note.y + 12} className="font-mono" fontSize={11} fill="var(--color-ink-3)">
        {inset.noteText}
      </text>
    </g>
  );
}

function Regions({ layout }: { layout: HeroLayout }) {
  return (
    <g aria-hidden="true">
      {layout.regions.map((r) => (
        <g key={r.code}>
          <rect x={r.box.x} y={r.box.y} width={r.box.w} height={r.box.h} rx={2} fill="var(--color-paper)" />
          <text x={r.box.x + 4} y={r.box.y + 13} className="font-sans" fontSize={11} fontWeight={600} letterSpacing="0.32em" fill="var(--color-ink-2)">
            {r.text.toUpperCase()}
          </text>
        </g>
      ))}
    </g>
  );
}

function ScaleBar({ x, y, length }: { x: number; y: number; length: number }) {
  return (
    <g aria-hidden="true" className="font-mono" fontSize={11}>
      <rect x={x - 6} y={y - 20} width={length + 12} height={30} rx={2} fill="var(--color-paper)" />
      <rect x={x} y={y} width={length / 2} height={4} fill="var(--color-ink)" />
      <rect x={x + length / 2} y={y + 0.5} width={length / 2} height={3} fill="var(--color-paper)" stroke="var(--color-ink)" strokeWidth={1} />
      <text x={x} y={y - 6} fill="var(--color-ink-3)">
        0
      </text>
      <text x={x + length} y={y - 6} textAnchor="end" fill="var(--color-ink-3)">
        {'1,000 km at 50° N'}
      </text>
    </g>
  );
}

/** A provider list for screen readers (desktop and tablet), and visible where labels did not fit. */
function ProviderList({ providers, listed, visible, recorded }: { providers: readonly MapProvider[]; listed: readonly string[]; visible: boolean; recorded: boolean }) {
  const shown = visible ? providers.filter((p) => listed.includes(p.id)) : providers;
  if (shown.length === 0) return null;
  return (
    <ol className={visible ? 'mt-3 flex flex-wrap gap-x-6 gap-y-1 text-caption text-fg-2' : 'sr-only'} aria-label={visible ? 'Providers without a label on the map' : 'Providers on the map'}>
      {shown.map((p) => {
        const n = listed.indexOf(p.id) + 1;
        return (
          <li key={p.id} className="flex items-center gap-1.5">
            {visible ? <span className="rounded-xs bg-fg px-1 font-mono text-label text-ground">{n}</span> : null}
            <span className="font-semibold text-fg">{mapName(p.name, p.hardware)}</span>
            <span>
              {[hardwareShort(p.hardware), `G${p.grade}`, placeText(p.place)].filter(Boolean).join(' · ')}
              {p.delivering ? (recorded ? ' · delivering at the recorded time' : ' · delivering now') : ''}
              {p.status === 'at-risk' ? ' · at risk' : ''}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function withPorts(board: ReactNode, ports: readonly BoardPort[]): ReactNode {
  // each port says whether a live flow ends at it (magenta), else it is a grey ring
  if (isValidElement(board) && typeof board.type !== 'string') return cloneElement(board as ReactElement<{ ports?: readonly BoardPort[] }>, { ports });
  return board;
}

/** Off the map (tablet and phone) a `hero` board becomes the `compact` one, full column width. */
function offMap(board: ReactNode): ReactNode {
  if (isValidElement(board) && typeof board.type !== 'string' && (board.props as { variant?: unknown }).variant === 'hero') {
    return cloneElement(board as ReactElement<{ variant?: string }>, { variant: 'compact' });
  }
  return board;
}

// ── Desktop: the map behind the headline column ───────────────────────────────────────────────────

function DesktopLayer({ width, layout, providers, recorded }: { width: number; layout: HeroLayout; providers: readonly MapProvider[]; recorded: boolean }) {
  const reduced = useReducedMotion();
  const glows: Glow[] = useMemo(() => layout.symbols.map((s) => ({ x: s.x, y: s.y, r: 24 })), [layout]);
  return (
    <svg width={width} height={layout.height} role="img" aria-label={heroSummary(providers, layout.flows.length)} className="absolute inset-0 block">
      <Graticule view={layout.view} avoid={layout.masks} labels={false} />
      <DotLayer view={layout.view} pitch={8} glows={glows} masks={layout.masks} />
      <Graticule view={layout.view} avoid={layout.masks} lines={false} />
      {layout.insets.map((inset) => (
        <InsetFrame key={inset.hub} inset={inset} glows={glows} />
      ))}
      <Regions layout={layout} />
      <Knockouts layout={layout} />
      <Flows layout={layout} reduced={reduced} recorded={recorded} />
      {layout.symbols.map((s, i) => (
        <ProviderMark key={s.id} p={providers[i]!} x={s.x} y={s.y} reduced={reduced} recorded={recorded} />
      ))}
      <Labels layout={layout} providers={providers} />
      <ScaleBar x={layout.scale.x} y={layout.scale.y} length={layout.scale.length} />
    </svg>
  );
}

// ── Tablet: the map under the headline, the board under the map ───────────────────────────────────

/**
 * Where a tablet map's degree labels may not go: the inset's column, every plate and symbol, and the
 * flows where they run along the map's left and bottom edges (the labels' places), each point with a few
 * px round it.
 */
export function degreeLabelAvoid(layout: Pick<HeroLayout, 'insets' | 'labels' | 'regions' | 'symbols' | 'flows' | 'trunks' | 'view'>): Rect[] {
  const { width, height } = layout.view;
  const near = (x: number, y: number): boolean => y > height - 32 || x < 64 || x > width - 64;
  const dot = (x: number, y: number, r: number): Rect => ({ x: x - r, y: y - r, w: 2 * r, h: 2 * r });
  return [
    // the inset with its corner ticks, down to the bottom edge: a degree label under the frame would read
    // as the inset's own (it has its own scale)
    ...layout.insets.map((i) => ({ x: i.box.x - 20, y: i.box.y - 20, w: i.box.w + 40, h: height - (i.box.y - 20) })),
    ...layout.labels.flatMap((l) => (l.box ? [l.box] : [])),
    ...layout.regions.map((r) => r.box),
    ...layout.symbols.map((s) => dot(s.x, s.y, 12)),
    ...layout.flows.flatMap((f) => f.points.filter(([x, y]) => near(x, y)).map(([x, y]) => dot(x, y, 5))),
    // a trunk runs from its junction straight down into its port on the bottom edge
    ...layout.trunks.flatMap((t) => {
      const m = /^M([\d.-]+) ([\d.-]+)L([\d.-]+) ([\d.-]+)$/.exec(t.d);
      if (!m) return [];
      const [x0, y0, x1, y1] = m.slice(1).map(Number) as [number, number, number, number];
      return [{ x: Math.min(x0, x1) - 5, y: Math.min(y0, y1) - 5, w: Math.abs(x1 - x0) + 10, h: Math.abs(y1 - y0) + 10 }];
    }),
  ];
}

function TabletLayer({
  width,
  providers,
  boardRows,
  board,
  legend,
  column,
  recorded,
  readError,
}: {
  width: number;
  providers: readonly MapProvider[];
  boardRows: readonly string[];
  board: ReactNode;
  legend: ReactNode;
  column: (inner: ReactNode, extra?: string) => ReactNode;
  recorded: boolean;
  readError: ReactNode;
}) {
  const height = width >= 1024 ? 480 : 440;
  const reduced = useReducedMotion();
  const fonts = useFontsReady();
  const layout = useMemo(
    () => heroLayout({ width, height, providers, boardRows, text: [], legend: { x: 0, w: width, h: 10 }, legendBottom: 0, measure: textWidth }, 'tablet'),
    [width, height, providers, boardRows, fonts],
  );
  const glows: Glow[] = useMemo(() => (layout ? layout.symbols.map((s) => ({ x: s.x, y: s.y, r: 18 })) : []), [layout]);
  const insetBoxes = useMemo(() => (layout ? layout.insets.map((i) => i.box) : []), [layout]);
  const ticksAvoid = useMemo(() => (layout ? degreeLabelAvoid(layout) : []), [layout]);
  return (
    <div>
      <div className="relative mt-8" style={{ height }}>
        {layout ? (
          <svg width={width} height={height} role="img" aria-label={heroSummary(providers, layout.flows.length)} className="block">
            <Graticule view={layout.view} labels={false} avoid={insetBoxes} />
            <DotLayer view={layout.view} pitch={7} glows={glows} masks={insetBoxes} />
            {/* the degree labels on paper over the land, as on the desktop map, clear of the inset, the plates, the symbols and the flows */}
            <Graticule view={layout.view} lines={false} avoid={ticksAvoid} />
            {layout.insets.map((inset) => (
              <InsetFrame key={inset.hub} inset={inset} glows={glows} />
            ))}
            <Regions layout={layout} />
            <Knockouts layout={layout} />
            <Flows layout={layout} reduced={reduced} recorded={recorded} />
            {layout.symbols.map((s, i) => (
              <ProviderMark key={s.id} p={providers[i]!} x={s.x} y={s.y} reduced={reduced} recorded={recorded} />
            ))}
            <Labels layout={layout} providers={providers} />
          </svg>
        ) : null}
      </div>
      {column(
        <>
          {board}
          <div className="mt-4">
            {legend}
            <ProviderList providers={providers} listed={layout?.listed ?? []} visible recorded={recorded} />
            {readError ? <div className="mt-4">{readError}</div> : null}
          </div>
        </>,
      )}
    </div>
  );
}

// ── Phone: one inset map per hub, the numbered list, then the board ──────────────────────────────

function PhoneStatus({ p, recorded }: { p: MapProvider; recorded: boolean }) {
  if (p.status === 'at-risk') return <StatusDot tone="caution" label="at risk" />;
  if (p.delivering) return recorded ? <StatusDot tone="ink" label="delivering" title="delivering at the recorded time" /> : <StatusDot tone="live" label="delivering now" />;
  if (isLive(p) && !recorded) return <StatusDot tone="live" hollow label="printed this hour" title="a print in the current index period" />;
  return <StatusDot tone="muted" hollow label="idle" />;
}

/** One hub's inset: the land, the hub's name on a plate, numbered markers on plates (no names, no flows). */
function HubInset({ inset, providers, recorded }: { inset: PhoneInset; providers: ReadonlyMap<string, MapProvider>; recorded: boolean }) {
  const half = MARKER_PLATE / 2;
  const nameWidth = textWidth(inset.name, REGION_STYLE) + 8;
  return (
    <svg
      width={inset.width}
      height={inset.height}
      role="img"
      aria-label={`${inset.name}: ${inset.markers.length === 1 ? 'provider' : 'providers'} ${inset.markers.map((m) => m.n).join(', ')} of the list below.`}
      className="block"
    >
      <DotLayer view={inset.view} pitch={5} />
      <g aria-hidden="true">
        <rect x={0} y={4} width={nameWidth} height={18} rx={2} fill="var(--color-paper)" />
        <text x={4} y={17} className="font-sans" fontSize={11} fontWeight={600} letterSpacing="0.32em" fill="var(--color-ink-2)">
          {inset.name.toUpperCase()}
        </text>
        {inset.markers.map((m) => {
          const p = providers.get(m.id);
          if (!p) return null;
          const moved = Math.hypot(m.x - m.at[0], m.y - m.at[1]) > 4;
          return (
            <g key={m.id}>
              {moved ? (
                <>
                  <line x1={m.at[0]} y1={m.at[1]} x2={m.x} y2={m.y} stroke="var(--color-ink-3)" strokeWidth={1} />
                  <circle cx={m.at[0]} cy={m.at[1]} r={2} fill="var(--color-ink)" />
                </>
              ) : null}
              <circle cx={m.x} cy={m.y} r={half + 5} fill="var(--color-paper)" />
              {p.delivering ? <circle cx={m.x} cy={m.y} r={half + 3} fill="none" stroke={recorded ? 'var(--color-ink)' : 'var(--color-magenta-bright)'} strokeWidth={1.25} /> : null}
              {p.status === 'at-risk' ? <circle cx={m.x} cy={m.y} r={half + 3} fill="none" stroke="var(--color-ochre-mark)" strokeWidth={1.5} /> : null}
              {p.place.approximate && !p.delivering && p.status !== 'at-risk' ? <circle cx={m.x} cy={m.y} r={half + 3} fill="none" stroke="var(--color-ink-3)" strokeWidth={1.25} strokeDasharray="2 2" /> : null}
              {p.kind === 'dc' ? (
                <rect x={m.x - half} y={m.y - half} width={MARKER_PLATE} height={MARKER_PLATE} rx={2} fill="var(--color-ink)" />
              ) : (
                <circle cx={m.x} cy={m.y} r={half - 0.75} fill="var(--color-paper)" stroke="var(--color-ink)" strokeWidth={1.5} />
              )}
              <text x={m.x} y={m.y + 4} textAnchor="middle" className="font-mono" fontSize={11} fontWeight={600} fill={p.kind === 'dc' ? 'var(--color-paper)' : 'var(--color-ink)'}>
                {m.n}
              </text>
            </g>
          );
        })}
      </g>
    </svg>
  );
}

/** The hubs drawn on a phone before the providers are known (their land, no markers). */
const READING_HUBS: readonly HubCode[] = ['USE', 'EUW'];

/** The phone's strip of land where there is nothing to read (no contracts here, no RPC): the North Atlantic. */
const STRIP: GeoBounds = { west: -97, east: 35, north: 62, south: 28 };

function LandStrip({ width }: { width: number }) {
  const height = 150;
  const view = useMemo(() => fitBox(STRIP, width, height), [width]);
  return (
    <svg width={width} height={height} aria-hidden="true" className="block">
      <DotLayer view={view} pitch={5} />
    </svg>
  );
}

/** The phone's hero below the headline: the hub maps, the numbered list (or why there is none yet), the legend, the board. */
export function PhoneLayer({
  width,
  providers,
  board,
  legend,
  recorded,
  read,
}: {
  width: number;
  providers: readonly MapProvider[];
  board: ReactNode;
  legend: ReactNode;
  recorded: boolean;
  read: HeroMapProps['providersRead'];
}) {
  const mapW = Math.max(280, width - 40);
  const state = read?.state ?? 'ready';
  const insets = useMemo(() => (state === 'none' ? [] : phoneInsets(providers, mapW, state === 'ready' ? [] : READING_HUBS)), [providers, mapW, state]);
  const byId = useMemo(() => new Map(providers.map((p) => [p.id, p])), [providers]);
  return (
    <div className="px-5">
      {/* named by itself: its caption holds the list and the legend, too long for a name (the edition line is in the legend) */}
      <figure className="mt-8" aria-label="Map of the providers">
        {state === 'none' ? <LandStrip width={mapW} /> : null}
        {insets.length > 0 ? (
          <div className="grid gap-3" aria-label={state === 'ready' ? `${heroSummary(providers, 0)} The numbers match the list below.` : 'Map of the hubs; the providers are being read.'} role="group">
            {insets.map((inset) => (
              <HubInset key={inset.hub} inset={inset} providers={byId} recorded={recorded} />
            ))}
          </div>
        ) : null}
        <figcaption className="mt-3">
          {state === 'ready' ? null : read?.note ? <div className="border-y border-rule py-3 text-caption text-fg-3">{read.note}</div> : null}
          {state === 'ready' ? (
            <ProvidersOnPhone providers={providers} recorded={recorded} />
          ) : null}
          <div className="mt-4">{legend}</div>
        </figcaption>
      </figure>
      <div className="mt-8">{board}</div>
    </div>
  );
}

/** The phone's numbered list of providers (the numbers on the hub maps), or that there are none yet. */
function ProvidersOnPhone({ providers, recorded }: { providers: readonly MapProvider[]; recorded: boolean }) {
  if (providers.length === 0) return <p className="border-y border-rule py-3 text-caption text-fg-3">No providers registered yet.</p>;
  return (
    <ol aria-label="Providers on the map" className="divide-y divide-rule border-y border-rule">
      {providers.map((p, i) => (
        <li key={p.id} className="flex min-h-11 items-center gap-3 py-2">
          <span className={cx('grid size-6 shrink-0 place-items-center rounded-xs font-mono text-label font-semibold', p.kind === 'dc' ? 'bg-fg text-ground' : 'border border-fg text-fg')}>{i + 1}</span>
          <span className="min-w-0 flex-1">
            <span className="block text-ui font-semibold text-fg">{mapName(p.name, p.hardware)}</span>
            <span className="block text-caption text-pretty text-fg-3">
              {[`G${p.grade}`, p.kind === 'dc' ? 'Data center' : 'At home', placeText(p.place)].map((part, k) => (
                <Fragment key={k}>
                  <span className="whitespace-nowrap">
                    {part}
                    {k < 2 ? '\u00a0\u00b7' : ''}
                  </span>{' '}
                </Fragment>
              ))}
            </span>
          </span>
          <PhoneStatus p={p} recorded={recorded} />
        </li>
      ))}
    </ol>
  );
}

export { BOARD_HERO, boardRowCentre, REGION_STYLE };
