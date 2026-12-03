/**
 * Keys and tickers (docs/DESIGN.md §3.3, §6.5). `KeyText` sets a key inline: mono, each segment kept
 * whole, a line break allowed only after a dot. `KeyDecoder` sets a series ticker or an index key like a
 * route code on a drawing: a bracket under each segment and its meaning on two alternating rows,
 * measured so that no two meanings touch (else the meanings move into a list under the key). The text
 * of the element is the plain ticker, so a heading's accessible name is the ticker; the annotations are
 * hidden from screen readers, which hear one decoded sentence instead. Below 640 px there are no
 * brackets: the ticker wraps at its dots and a two-column list of segment and meaning follows.
 */
import { Fragment, useMemo, useRef, useState, type ReactNode } from 'react';
import { GRADE_INFO, parseKeyLabel, parseTicker, REGION_INFO, type DataClass, type DeliveryWindow, type Grade, type Region } from '@tne/sdk';
import { cx } from './classes.js';
import { textWidth, type TextStyle } from './text.js';
import { useFontsReady, useIsoLayoutEffect } from './useMeasure.js';

// ── Decoding (pure) ───────────────────────────────────────────────────────────────────────────────

export interface KeySegment {
  /** The segment as written, without its dot. */
  readonly text: string;
  /** What it means ("US East hub"), or null when the segment is not decoded. */
  readonly meaning: string | null;
}

export interface DecodedKey {
  readonly kind: 'series' | 'key' | 'slice' | 'unknown';
  readonly segments: readonly KeySegment[];
  /** The decoded terms as one sentence, for screen readers. */
  readonly sentence: string;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const;
const two = (n: number): string => String(n).padStart(2, '0');

const DATA_CLASS_MEANING: Readonly<Record<DataClass, string>> = {
  0: 'Open data terms',
  1: 'No training on prompts',
  2: 'Zero data retention',
  3: 'Zero retention, resident',
};

const WINDOW_MEANING: Readonly<Record<DeliveryWindow, string>> = {
  0: 'One-hour window',
  1: 'One-day window',
  2: 'One-week window',
  3: 'One-month window',
  4: 'One-quarter window',
};

const gradeMeaning = (g: Grade): string => `${GRADE_INFO[g].code} ${GRADE_INFO[g].name}`;
const regionMeaning = (r: Region): string => `${REGION_INFO[r].name} hub`;

/** The calendar window a ticker label denotes, in words (UTC). */
export function windowWords(window: DeliveryWindow, start: number, end: number): string {
  const s = new Date(start * 1000);
  const e = new Date((end - 1) * 1000);
  const day = (d: Date): string => `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  switch (window) {
    case 0:
      return `${day(s)}, ${two(s.getUTCHours())}:00–${two(new Date(end * 1000).getUTCHours())}:00 UTC`;
    case 1:
      return `${day(s)} ${s.getUTCFullYear()}, all day UTC`;
    case 2:
      return `${day(s)} to ${day(e)} ${e.getUTCFullYear()}`;
    case 3:
      return `${MONTH_NAMES[s.getUTCMonth()]} ${s.getUTCFullYear()}`;
    case 4:
      return `Q${Math.floor(s.getUTCMonth() / 3) + 1} ${s.getUTCFullYear()}, ${MONTHS[s.getUTCMonth()]} to ${MONTHS[e.getUTCMonth()]}`;
  }
}

const lowerFirst = (s: string): string => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);

/** Segments and meanings of a series ticker, a DGT key label or a slice key label. */
export function decodeKey(text: string): DecodedKey {
  const parts = text.split('.');
  try {
    if (/^DGT\.G[1-4]\.(USE|EUW|TRC)\.D[0-3]\.[HDWMQ]\./.test(text)) {
      const t = parseTicker(text);
      const meanings = [
        'Graded throughput',
        gradeMeaning(t.grade),
        regionMeaning(t.region),
        DATA_CLASS_MEANING[t.dataClass],
        WINDOW_MEANING[t.window],
        windowWords(t.window, Number(t.start), Number(t.end)),
      ];
      const segments = ['DGT', parts[1]!, parts[2]!, parts[3]!, parts[4]!, t.label].map((s, i) => ({ text: s, meaning: meanings[i] ?? null }));
      return { kind: 'series', segments, sentence: meanings.map((m, i) => (i === 0 ? m : lowerFirst(m))).join(', ') };
    }
    if (/^DGT\./.test(text)) {
      const k = parseKeyLabel(text);
      const meanings = ['Graded throughput', gradeMeaning(k.grade), regionMeaning(k.region), DATA_CLASS_MEANING[k.dataClass]];
      return {
        kind: 'key',
        segments: parts.map((s, i) => ({ text: s, meaning: meanings[i] ?? null })),
        sentence: `${meanings.map((m, i) => (i === 0 ? m : lowerFirst(m))).join(', ')}, index key`,
      };
    }
  } catch {
    // not a valid DGT ticker or key: shown as written
  }
  if (parts[0] === 'SLICE' && parts.length > 1) {
    const instrument = parts.slice(1).join('.');
    return {
      kind: 'slice',
      segments: [{ text: 'SLICE', meaning: 'Commitment slices' }, { text: instrument, meaning: 'Instrument' }],
      sentence: `Commitment slices of the instrument ${instrument}, index key`,
    };
  }
  return { kind: 'unknown', segments: parts.map((s) => ({ text: s, meaning: null })), sentence: text };
}

// ── Annotation layout (pure) ──────────────────────────────────────────────────────────────────────

/** A segment's measured box, relative to the decoder (px). */
export interface SegmentBox {
  readonly left: number;
  readonly right: number;
  readonly top: number;
}

export interface Annotation {
  readonly segment: number;
  /** Bracket ends and centre (px). */
  readonly x0: number;
  readonly x1: number;
  readonly cx: number;
  /** Left edge and width of the meaning (px). */
  readonly x: number;
  readonly width: number;
  /** 0: the first row under the brackets, 1: the second. */
  readonly row: 0 | 1;
}

/**
 * Places the meanings on two rows under their brackets: alternating rows first, then any other split of
 * the meanings between the two rows. Null when the key wraps to more than one line, or when no split
 * lets every meaning sit under its own bracket without touching a neighbour, crossing a tick of the
 * second row or leaving the box: the caller then lists the meanings instead.
 */
export function layoutAnnotations(boxes: readonly SegmentBox[], widths: readonly (number | null)[], boxWidth: number, gap = 14): Annotation[] | null {
  if (boxes.length === 0) return [];
  const top = boxes[0]!.top;
  if (boxes.some((b) => Math.abs(b.top - top) > 2)) return null;
  const base: Omit<Annotation, 'row' | 'x'>[] = [];
  boxes.forEach((b, i) => {
    const w = widths[i];
    if (w === null || w === undefined) return;
    const x0 = b.left + 1;
    const x1 = Math.max(x0 + 2, b.right - 1);
    base.push({ segment: i, x0, x1, cx: (x0 + x1) / 2, width: w });
  });
  const n = base.length;
  if (n === 0) return [];
  // row splits, the alternating ones first, then by how many neighbours share a row
  const masks = Array.from({ length: 1 << n }, (_, m) => m);
  const sameNeighbours = (m: number): number => {
    let c = 0;
    for (let i = 1; i < n; i++) if (((m >> i) & 1) === ((m >> (i - 1)) & 1)) c += 1;
    return c;
  };
  masks.sort((p, q) => sameNeighbours(p) - sameNeighbours(q) || p - q);
  for (const mask of masks) {
    const placed = tryRows(base, mask, boxWidth, gap);
    if (placed) return placed;
  }
  return null;
}

/**
 * The meanings a one-row decoder drops first when they do not fit, by segment: the product (DGT), then
 * the window letter, then the data class. They stay in the visually hidden sentence.
 */
export function dropOrderOf(decoded: Pick<DecodedKey, 'kind'>): number[] {
  switch (decoded.kind) {
    case 'series':
      return [0, 4, 3];
    case 'key':
      return [0, 3];
    case 'slice':
      return [0];
    case 'unknown':
      return [];
  }
}

/**
 * Places the meanings on one row under their brackets (the series header's budget, `rows={1}`): all of
 * them if they fit, else without the meanings of `drop` taken away one by one in its order. Null when the
 * key wraps to more than one line or the meanings left still do not fit.
 */
export function layoutOneRow(boxes: readonly SegmentBox[], widths: readonly (number | null)[], boxWidth: number, drop: readonly number[], gap = 14): Annotation[] | null {
  if (boxes.length === 0) return [];
  const top = boxes[0]!.top;
  if (boxes.some((b) => Math.abs(b.top - top) > 2)) return null;
  const left = [...widths];
  for (let k = 0; k <= drop.length; k++) {
    if (k > 0) left[drop[k - 1]!] = null;
    const base: Omit<Annotation, 'row' | 'x'>[] = [];
    boxes.forEach((b, i) => {
      const w = left[i];
      if (w === null || w === undefined) return;
      const x0 = b.left + 1;
      const x1 = Math.max(x0 + 2, b.right - 1);
      base.push({ segment: i, x0, x1, cx: (x0 + x1) / 2, width: w });
    });
    if (base.length === 0) return [];
    const placed = tryRows(base, 0, boxWidth, gap);
    if (placed) return placed;
  }
  return null;
}

function tryRows(base: readonly Omit<Annotation, 'row' | 'x'>[], mask: number, boxWidth: number, gap: number): Annotation[] | null {
  const items: Annotation[] = base.map((a, i) => ({ ...a, row: ((mask >> i) & 1) as 0 | 1, x: a.cx - a.width / 2 }));
  const placed: Annotation[] = [];
  for (const r of [0, 1] as const) {
    const inRow = items.filter((a) => a.row === r).map((a) => ({ ...a }));
    // keep inside the box
    for (const a of inRow) a.x = Math.min(Math.max(a.x, 0), Math.max(0, boxWidth - a.width));
    // push right to clear the left neighbour, then back left from the right edge
    for (let i = 1; i < inRow.length; i++) {
      const prev = inRow[i - 1]!;
      const a = inRow[i]!;
      if (a.x < prev.x + prev.width + gap) a.x = prev.x + prev.width + gap;
    }
    for (let i = inRow.length - 1; i >= 0; i--) {
      const a = inRow[i]!;
      const limit = i === inRow.length - 1 ? boxWidth - a.width : inRow[i + 1]!.x - gap - a.width;
      if (a.x > limit) a.x = limit;
    }
    for (let i = 0; i < inRow.length; i++) {
      const a = inRow[i]!;
      if (a.x < -0.5 || a.x + a.width > boxWidth + 0.5) return null;
      if (i > 0 && a.x < inRow[i - 1]!.x + inRow[i - 1]!.width + gap - 0.5) return null;
      // the meaning must sit under its own bracket's centre tick
      if (a.cx < a.x + 2 || a.cx > a.x + a.width - 2) return null;
    }
    placed.push(...inRow);
  }
  // a second-row tick runs down past the first row: it must not cross a first-row meaning
  const first = placed.filter((a) => a.row === 0);
  for (const a of placed) {
    if (a.row === 1 && first.some((f) => a.cx > f.x - 4 && a.cx < f.x + f.width + 4)) return null;
  }
  return placed.sort((a, b) => a.segment - b.segment);
}

// ── Components ────────────────────────────────────────────────────────────────────────────────────

/**
 * A key or ticker inline (tables, prose): mono, segments kept whole, breaks only after a dot. The text
 * content is the key as written.
 */
export function KeyText({ text, className, dots = 'inherit' }: { readonly text: string; readonly className?: string; readonly dots?: 'inherit' | 'muted' }) {
  const parts = text.split('.');
  return (
    <span className={cx('type-key', className)}>
      {parts.map((part, i) => (
        <Fragment key={i}>
          <span className="whitespace-nowrap">
            {part}
            {i < parts.length - 1 ? <span className={dots === 'muted' ? 'text-fg-3' : undefined}>.</span> : null}
          </span>
          {i < parts.length - 1 ? <wbr /> : null}
        </Fragment>
      ))}
    </span>
  );
}

const MEANING_STYLE: TextStyle = { face: 'sans', size: 12, weight: 400 };

/** Geometry of the annotation band under the key, by size (px): two rows, or one (`rows={1}`). */
const BAND = {
  xl: { tick: 6, row0: 30, row1: 48, height: 56, oneRow: 36 },
  md: { tick: 5, row0: 26, row1: 42, height: 48, oneRow: 32 },
} as const;

/**
 * The decoded segments of a key as a two-column list (segment, meaning), hidden from screen readers (the
 * decoder's sentence says it). The series page shows it on phones where the brackets are left out, after
 * its figures (`KeyDecoder list={false}` there).
 */
export function KeyMeanings({ ticker, className }: { readonly ticker: string; readonly className?: string | undefined }) {
  const decoded = useMemo(() => decodeKey(ticker), [ticker]);
  const items = decoded.segments.filter((s) => s.meaning);
  if (items.length === 0) return null;
  return (
    <dl aria-hidden="true" className={cx('grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-caption', className)}>
      {items.map((s, i) => (
        <Fragment key={i}>
          <dt className="type-key text-fg">{s.text}</dt>
          <dd className="text-fg-2">{s.meaning}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

export interface KeyDecoderProps {
  /** A series ticker ("DGT.G1.USE.D2.H.2026-12-05T01"), an index key label ("DGT.G2.EUW.D2") or a slice key label. */
  readonly ticker: string;
  /** The element the key is set in: an h1 on the series and key pages. */
  readonly as?: 'h1' | 'p' | 'span' | undefined;
  readonly size?: 'xl' | 'md' | undefined;
  /** Brackets and meanings under the key (default true). */
  readonly annotate?: boolean | undefined;
  /** Content after the key on the same line (a phase StatusDot, a countdown). */
  readonly aside?: ReactNode | undefined;
  /**
   * Annotation rows under the key (default 2). With 1 (the series header), meanings that do not fit are
   * dropped, the product first, then the window letter, then the data class (`dropOrderOf`); they stay in
   * the visually hidden sentence.
   */
  readonly rows?: 1 | 2 | undefined;
  /**
   * The list of segments and meanings: on phones, and wherever the brackets do not fit (default true).
   * False leaves it out; the caller places a `KeyMeanings` where its layout wants it.
   */
  readonly list?: boolean | undefined;
  readonly className?: string | undefined;
}

export function KeyDecoder({ ticker, as = 'p', size = 'xl', annotate = true, aside, rows = 2, list: withList = true, className }: KeyDecoderProps) {
  const decoded = useMemo(() => decodeKey(ticker), [ticker]);
  const showMeanings = annotate && decoded.segments.some((s) => s.meaning !== null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const segRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const [layout, setLayout] = useState<{ readonly width: number; readonly items: Annotation[] | null } | undefined>(undefined);
  const fonts = useFontsReady();
  const band = BAND[size];
  const oneRow = rows === 1;

  useIsoLayoutEffect(() => {
    if (!showMeanings) return;
    const box = boxRef.current;
    if (!box) return;
    const measure = (): void => {
      const base = box.getBoundingClientRect();
      const boxes = decoded.segments.map((_, i) => {
        const r = segRefs.current[i]?.getBoundingClientRect();
        return r ? { left: r.left - base.left, right: r.right - base.left, top: r.top - base.top } : { left: 0, right: 0, top: 0 };
      });
      const widths = decoded.segments.map((s) => (s.meaning ? textWidth(s.meaning, MEANING_STYLE) : null));
      setLayout({
        width: base.width,
        items: oneRow ? layoutOneRow(boxes, widths, base.width, dropOrderOf(decoded)) : layoutAnnotations(boxes, widths, base.width),
      });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    return () => ro.disconnect();
  }, [decoded, showMeanings, fonts, oneRow]);

  const Tag = as;
  const sizeClass = size === 'xl' ? 'text-key-xl' : 'text-key-md';
  const listOnly = layout !== undefined && layout.items === null;
  const list = withList ? <KeyMeanings ticker={ticker} className={cx('mt-3', !listOnly && 'sm:hidden')} /> : null;

  return (
    <div className={cx('min-w-0', className)}>
      <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2">
        <div className="min-w-0 max-w-full">
          <div ref={boxRef} className="min-w-0 max-w-full">
            <Tag className={cx('type-key m-0 font-medium tracking-tight text-fg', sizeClass)}>
              {decoded.segments.map((s, i) => (
                <Fragment key={i}>
                  <span className="whitespace-nowrap">
                    <span
                      ref={(el) => {
                        segRefs.current[i] = el;
                      }}
                    >
                      {s.text}
                    </span>
                    {i < decoded.segments.length - 1 ? <span className="text-fg-3">.</span> : null}
                  </span>
                  {i < decoded.segments.length - 1 ? <wbr /> : null}
                </Fragment>
              ))}
            </Tag>
          </div>
          {/* the brackets stay under the key whether the aside fits beside it or wraps below */}
          {showMeanings && !listOnly ? (
            <svg aria-hidden="true" focusable="false" className="block max-sm:hidden" width={layout?.width ?? '100%'} height={oneRow ? band.oneRow : band.height} overflow="visible">
              {layout?.items?.map((a) => {
                const y = a.row === 0 || oneRow ? band.row0 : band.row1;
                return (
                  <g key={a.segment}>
                    <path d={`M${a.x0} 1v${band.tick}H${a.x1}V1M${a.cx} ${band.tick + 1}V${y - 13}`} fill="none" stroke="var(--a-fg-3)" strokeWidth={1} shapeRendering="crispEdges" />
                    <text x={a.x} y={y} className="font-sans" fontSize={12} fill="var(--a-fg-2)">
                      {decoded.segments[a.segment]?.meaning}
                    </text>
                  </g>
                );
              })}
            </svg>
          ) : null}
        </div>
        {aside ? <div className="min-w-0">{aside}</div> : null}
      </div>
      <p className="sr-only">{decoded.sentence}</p>
      {showMeanings ? list : null}
    </div>
  );
}
