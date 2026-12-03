/**
 * The price corridor of a slice (docs/DESIGN.md §4.8), drawn like a dimension on a drawing: a scale
 * from $0 to the face value, the corridor (floor to ceiling) as a band with ink ticks at its ends, the
 * stolen-inventory minimum as a dashed tick, and the ask as a pointer under the scale with its value on
 * a plate (caution, with the words, when it falls outside). The corridor is what both sides do at least
 * as well as their alternative: the seller's floor (best alternative grossed up by the seller fee) and
 * the buyer's ceiling (face less what the provider still bills, net of the buyer fee). The legend under
 * the drawing gives every value in words, so nothing depends on the picture.
 */
import { SALE_MODE_LABELS } from '@tne/sdk';
import type { CorridorView } from '../../lib/desk.js';
import { moneyText } from '../../lib/format.js';
import { cx } from '../atlas/classes.js';
import { textWidth, type TextStyle } from '../atlas/text.js';
import { useElementWidth, useFontsReady } from '../atlas/useMeasure.js';

/** The drawing's height and rows (px). */
export const CORRIDOR = { height: 66, scale: 11, barTop: 18, barHeight: 14, tickTop: 14, tickBottom: 36, pointer: 37, plate: 60 } as const;

const PLATE_STYLE: TextStyle = { face: 'sans', size: 12, weight: 600 };

export interface CorridorGeometry {
  readonly floorX: number;
  readonly ceilingX: number;
  readonly askX: number | null;
  readonly minX: number | null;
  /** The ask's plate: left edge and width. */
  readonly plate: { readonly x: number; readonly width: number; readonly text: string } | null;
  /** The end labels of the scale, unless the ask's plate row would crowd them (they sit on the row above). */
  readonly zeroLabel: string;
  readonly faceLabel: string;
}

/** Where each mark of the corridor sits on a scale `width` px wide (pure; the drawing and the tests use it). */
export function corridorGeometry(view: CorridorView, width: number, measure: (text: string, style: TextStyle) => number = textWidth): CorridorGeometry {
  const w = Math.max(0, width - 1);
  const at = (pct: number): number => 0.5 + (Math.min(100, Math.max(0, pct)) / 100) * w;
  const askX = view.askPct === null ? null : at(view.askPct);
  let plate: CorridorGeometry['plate'] = null;
  if (askX !== null && view.ask !== null) {
    const text = `Ask ${moneyText(view.ask)}${view.askOk === false ? ' · outside' : ''}`;
    const tw = measure(text, PLATE_STYLE) + 8;
    plate = { x: Math.min(Math.max(0, askX - tw / 2), Math.max(0, width - tw)), width: tw, text };
  }
  return {
    floorX: at(view.floorPct),
    ceilingX: at(view.ceilingPct),
    askX,
    minX: view.minAskPct === null ? null : at(view.minAskPct),
    plate,
    zeroLabel: '$0',
    faceLabel: `Face ${moneyText(view.face)}`,
  };
}

/** A legend symbol drawn like its mark in the drawing. */
function Mark({ kind }: { readonly kind: 'tick' | 'dashed' | 'band' }) {
  return (
    <svg aria-hidden="true" focusable="false" width={14} height={14} viewBox="0 0 14 14" className="inline-block shrink-0 align-[-0.15em]">
      {kind === 'tick' ? <line x1={7} x2={7} y1={1} y2={13} stroke="var(--a-fg)" strokeWidth={2} /> : null}
      {kind === 'dashed' ? <line x1={7} x2={7} y1={1} y2={13} stroke="var(--a-fg-2)" strokeWidth={1.5} strokeDasharray="3 2" /> : null}
      {kind === 'band' ? <rect x={1} y={3.5} width={12} height={7} fill="var(--a-rule-2)" stroke="var(--a-edge)" strokeWidth={1} /> : null}
    </svg>
  );
}

function Pointer({ caution }: { readonly caution: boolean }) {
  return (
    <svg aria-hidden="true" focusable="false" width={14} height={14} viewBox="0 0 14 14" className="inline-block shrink-0 align-[-0.15em]">
      <path d="M7 2 12.5 11.5H1.5Z" fill={caution ? 'var(--a-caution-mark)' : 'var(--a-fg)'} />
    </svg>
  );
}

function Drawing({ view, width }: { readonly view: CorridorView; readonly width: number }) {
  const g = corridorGeometry(view, width);
  const c = CORRIDOR;
  const out = view.askOk === false;
  const barBottom = c.barTop + c.barHeight;
  return (
    <svg aria-hidden="true" focusable="false" width={width} height={c.height} className="block overflow-visible">
      <text x={0} y={c.scale} className="font-mono" fontSize={11} fill="var(--a-fg-3)">
        {g.zeroLabel}
      </text>
      <text x={width} y={c.scale} textAnchor="end" className="font-mono" fontSize={11} fill="var(--a-fg-3)">
        {g.faceLabel}
      </text>
      <rect x={0.5} y={c.barTop + 0.5} width={Math.max(0, width - 1)} height={c.barHeight - 1} rx={2} fill="var(--a-inset)" stroke="var(--a-edge)" strokeWidth={1} />
      {view.empty ? null : <rect x={g.floorX} y={c.barTop + 1} width={Math.max(0, g.ceilingX - g.floorX)} height={c.barHeight - 2} fill="var(--a-rule-2)" />}
      {g.minX !== null ? <line x1={g.minX} x2={g.minX} y1={c.tickTop} y2={c.tickBottom} stroke="var(--a-fg-2)" strokeWidth={1.5} strokeDasharray="3 2" /> : null}
      <line x1={g.floorX} x2={g.floorX} y1={c.tickTop} y2={c.tickBottom} stroke="var(--a-fg)" strokeWidth={2} />
      <line x1={g.ceilingX} x2={g.ceilingX} y1={c.tickTop} y2={c.tickBottom} stroke="var(--a-fg)" strokeWidth={2} />
      {g.askX !== null && g.plate ? (
        <g>
          <line x1={g.askX} x2={g.askX} y1={c.barTop} y2={barBottom} stroke={out ? 'var(--a-caution-mark)' : 'var(--a-fg)'} strokeWidth={2} />
          <path d={`M${g.askX} ${c.pointer}l5.5 8.5h-11Z`} fill={out ? 'var(--a-caution-mark)' : 'var(--a-fg)'} />
          <rect x={g.plate.x} y={c.plate - 13} width={g.plate.width} height={17} rx={2} fill="var(--a-ground)" />
          <text x={g.plate.x + 4} y={c.plate} className="font-sans" fontSize={12} fontWeight={600} fill={out ? 'var(--a-caution)' : 'var(--a-fg)'}>
            {g.plate.text}
          </text>
        </g>
      ) : null}
    </svg>
  );
}

export function CorridorBar({
  view,
  symbol,
  askKind = 'posted',
  width: fixedWidth,
}: {
  readonly view: CorridorView;
  readonly symbol: string;
  readonly askKind?: 'posted' | 'transacted';
  /** Draw at this width (px) instead of the container's (the tests). */
  readonly width?: number | undefined;
}) {
  const [ref, measured] = useElementWidth<HTMLDivElement>();
  useFontsReady();
  const width = fixedWidth ?? measured;
  const mode = SALE_MODE_LABELS[view.mode as keyof typeof SALE_MODE_LABELS] ?? `mode ${view.mode}`;
  const out = view.askOk === false;
  const item = 'inline-flex items-baseline gap-1.5 whitespace-nowrap';
  const figure = 'font-medium tabular-nums text-fg';
  return (
    <figure aria-label={`Price corridor in ${mode} mode`} className="m-0 min-w-0">
      <div ref={fixedWidth === undefined ? ref : undefined} className="min-w-0" style={{ height: CORRIDOR.height }}>
        {width > 0 ? <Drawing view={view} width={width} /> : null}
      </div>
      <figcaption className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-caption text-fg-2">
        <span className={item}>
          <Mark kind="tick" />
          Floor <span className={figure}>{moneyText(view.floor)}</span>
        </span>
        <span className={item}>
          <Mark kind="tick" />
          Ceiling <span className={figure}>{moneyText(view.ceiling)}</span>
        </span>
        {view.ask !== null ? (
          <span className={cx(item, out && 'text-caution')}>
            <Pointer caution={out} />
            Ask <span className={cx('font-medium tabular-nums', out ? 'text-caution' : 'text-fg')}>{moneyText(view.ask)}</span>
            <span className="text-fg-3">{askKind === 'transacted' ? 'printed' : 'posted'}</span>
            {out ? <span>· outside the corridor</span> : null}
          </span>
        ) : null}
        {view.minAsk !== null ? (
          <span className={item} title="40% of the official slice index value, per $1 of face">
            <Mark kind="dashed" />
            Stolen-inventory min <span className={figure}>{moneyText(view.minAsk)}</span>
          </span>
        ) : null}
        <span className={cx('whitespace-nowrap', view.empty ? 'text-caution' : 'text-fg-3')}>
          {view.empty ? null : <Mark kind="band" />} {mode} mode · {symbol}
          {view.empty ? ' · empty: the floor is above the ceiling' : ''}
        </span>
      </figcaption>
    </figure>
  );
}
