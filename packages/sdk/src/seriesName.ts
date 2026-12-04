/**
 * Names for series, so people read "Pulsar Flare · EU West" where the contract says
 * `DGT.G2.EUW.D2.H.2026-12-06T14`. The theme is the night sky: the grade is a body, brightest first (Nova
 * G1 Frontier, Pulsar G2 Workhorse, Comet G3 Efficient, Spark G4 Utility), and the window an event of its
 * length (Flare an hour, Orbit a day, Transit a week, Eclipse a month, Epoch a quarter). A name is built only
 * from the series' own terms, so it says what the ticker says and is unique wherever the ticker is: the full
 * form carries every term, and the rulebook names (`grade`, `length`) travel with it. No model or vendor
 * name is ever used.
 */
import { GRADE_INFO, parseTicker, REGION_INFO, WINDOW_INFO, type DataClass, type DeliveryWindow, type Grade, type Region } from './dgt.js';

export interface SeriesNameTerms {
  readonly grade: number;
  readonly region: number;
  readonly dataClass: number;
  readonly window: number;
  readonly start: bigint | number;
  readonly end: bigint | number;
}

export interface SeriesName {
  /** Grade and window as a sky name: "Pulsar Flare", "Nova Orbit". */
  readonly title: string;
  /** The grade by its rulebook name: "G2 Workhorse". */
  readonly grade: string;
  /** The window's length: "1 hour", "1 day", "1 week", "1 month", "1 quarter". */
  readonly length: string;
  /** The hub: "EU West". */
  readonly place: string;
  /** The delivery window in UTC: "6 Dec, 14:00–15:00 UTC", "6 Dec 2026", "7–13 Dec 2026", "December 2026", "Q1 2027". */
  readonly when: string;
  /** The data terms in two words or so: "Zero retention". */
  readonly privacy: string;
  /** Title and place: "Pulsar Flare · EU West". */
  readonly short: string;
  /** Every term, unique per series: "Pulsar Flare · EU West · 6 Dec, 14:00–15:00 UTC · Zero retention". */
  readonly full: string;
}

/** The data class in plain words. */
export const DATA_CLASS_WORDS: Readonly<Record<DataClass, string>> = {
  0: 'Open data',
  1: 'No training',
  2: 'Zero retention',
  3: 'Resident, zero retention',
};

/** The grade as a body of the night sky, brightest first. */
export const GRADE_SKY_NAMES: Readonly<Record<Grade, string>> = { 1: 'Nova', 2: 'Pulsar', 3: 'Comet', 4: 'Spark' };

/** The window as a sky event of its length. */
export const WINDOW_SKY_NAMES: Readonly<Record<DeliveryWindow, string>> = { 0: 'Flare', 1: 'Orbit', 2: 'Transit', 3: 'Eclipse', 4: 'Epoch' };

const WINDOW_LENGTH: Readonly<Record<DeliveryWindow, string>> = { 0: '1 hour', 1: '1 day', 2: '1 week', 3: '1 month', 4: '1 quarter' };

/** What each grade is for, one line (tooltips and the series page). */
export const GRADE_PURPOSE: Readonly<Record<Grade, string>> = {
  1: 'the most capable open-weight models, for the hardest work',
  2: 'strong all-round models for everyday production work',
  3: 'smaller, fast models for high-volume tasks',
  4: 'the lightest models for simple, bulk jobs',
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const;
const two = (n: number): string => String(n).padStart(2, '0');

/** The delivery window in words (UTC). */
export function windowWhen(window: number, start: bigint | number, end: bigint | number): string {
  const s = new Date(Number(start) * 1000);
  const last = new Date((Number(end) - 1) * 1000);
  const e = new Date(Number(end) * 1000);
  const day = (d: Date): string => `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  switch (window as DeliveryWindow) {
    case 0:
      return `${day(s)}, ${two(s.getUTCHours())}:00–${two(e.getUTCHours())}:00 UTC`;
    case 1:
      return `${day(s)} ${s.getUTCFullYear()}`;
    case 2:
      return s.getUTCMonth() === last.getUTCMonth()
        ? `${s.getUTCDate()}–${last.getUTCDate()} ${MONTHS[s.getUTCMonth()]} ${last.getUTCFullYear()}`
        : `${day(s)} – ${day(last)} ${last.getUTCFullYear()}`;
    case 3:
      return `${MONTH_NAMES[s.getUTCMonth()]} ${s.getUTCFullYear()}`;
    case 4:
      return `Q${Math.floor(s.getUTCMonth() / 3) + 1} ${s.getUTCFullYear()}`;
    default:
      return `${day(s)} ${s.getUTCFullYear()}`;
  }
}

/** The plain name of a series from its terms. */
export function seriesName(t: SeriesNameTerms): SeriesName {
  const g = t.grade as Grade;
  const w = t.window as DeliveryWindow;
  const sky = GRADE_SKY_NAMES[g] ?? `G${t.grade}`;
  const event = WINDOW_SKY_NAMES[w] ?? WINDOW_INFO[w]?.name ?? 'Window';
  const grade = GRADE_INFO[g] ? `${GRADE_INFO[g].code} ${GRADE_INFO[g].name}` : `G${t.grade}`;
  const length = WINDOW_LENGTH[w] ?? WINDOW_INFO[w]?.length ?? '';
  const place = REGION_INFO[t.region as Region]?.name ?? `Hub ${t.region}`;
  const privacy = DATA_CLASS_WORDS[t.dataClass as DataClass] ?? `D${t.dataClass}`;
  const title = `${sky} ${event}`;
  const when = windowWhen(t.window, t.start, t.end);
  const short = `${title} · ${place}`;
  return { title, grade, length, place, when, privacy, short, full: `${short} · ${when} · ${privacy}` };
}

/** The plain name of a series from its ticker; undefined for text that is not a ticker. */
export function seriesNameOfTicker(ticker: string): SeriesName | undefined {
  try {
    const t = parseTicker(ticker);
    return seriesName({ grade: t.grade, region: t.region, dataClass: t.dataClass, window: t.window, start: t.start, end: t.end });
  } catch {
    return undefined;
  }
}

// ── Index keys ──────────────────────────────────────────────────────────────────────────────

export interface KeyName {
  /** The grade's sky name: "Nova". */
  readonly sky: string;
  /** The rulebook grade: "G1 Frontier". */
  readonly grade: string;
  /** The hub: "US East". */
  readonly place: string;
  /** The data terms in words: "Zero retention". */
  readonly privacy: string;
  /** Sky name and hub, the key's name: "Nova · US East". */
  readonly title: string;
  /** Every term: "Nova · US East · Zero retention". */
  readonly full: string;
}

/**
 * The name of a DGT index key (`DGT.G1.USE.D2`), in the words its series use: a key is every series of one
 * grade, hub and data class, so "Nova · US East" is the key of "Nova Flare · US East", "Nova Orbit · US East" …
 * Undefined for any other label (a desk slice key, a malformed one).
 */
export function keyLabelName(label: string): KeyName | undefined {
  const m = /^DGT\.G([1-4])\.(USE|EUW|TRC)\.D([0-3])$/.exec(label);
  if (!m) return undefined;
  const g = Number(m[1]) as Grade;
  const region = (m[2] === 'USE' ? 0 : m[2] === 'EUW' ? 1 : 2) as Region;
  const dc = Number(m[3]) as DataClass;
  const sky = GRADE_SKY_NAMES[g];
  const place = REGION_INFO[region].name;
  const privacy = DATA_CLASS_WORDS[dc];
  const title = `${sky} · ${place}`;
  return { sky, grade: `${GRADE_INFO[g].code} ${GRADE_INFO[g].name}`, place, privacy, title, full: `${title} · ${privacy}` };
}
