/**
 * The demo video's clock, without a browser: how long a caption stays up, the spans of the raw
 * recording that are kept (everything the recorder waited for is cut), how a moment of the recording
 * maps to the final video, the shot schedule of docs/DEMO-SCRIPT.md, and the captions and chapters as
 * text files (SubRip, YouTube chapters).
 */

/** A stretch of time: wall-clock milliseconds while recording, seconds in a video. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

/** The longest video the hackathon accepts, in seconds. */
export const MAX_VIDEO_SECONDS = 150;

export interface ReadingOptions {
  /** Characters a viewer reads per second (subtitle guidance is 15 to 20). */
  readonly cps?: number;
  /** Time to notice that the caption changed, in ms. */
  readonly leadMs?: number;
  /** No caption is up for less than this, in ms. */
  readonly minMs?: number;
}

/** How long a caption has to stay up to be read: lead + characters / cps (20 by default), at least minMs. */
export function readingMs(text: string, options: ReadingOptions = {}): number {
  const cps = options.cps ?? 20;
  const chars = text.replace(/\s+/g, ' ').trim().length;
  return Math.max(options.minMs ?? 2_000, Math.round((options.leadMs ?? 300) + (chars / cps) * 1_000));
}

/** Spans in order with overlapping or touching ones (gap ≤ `joinGap`) joined; empty spans dropped. */
export function mergeSpans(spans: readonly Span[], joinGap = 0): Span[] {
  const sorted = spans.filter((s) => s.end > s.start).sort((a, b) => a.start - b.start || a.end - b.end);
  const out: Span[] = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && s.start - last.end <= joinGap) out[out.length - 1] = { start: last.start, end: Math.max(last.end, s.end) };
    else out.push({ start: s.start, end: s.end });
  }
  return out;
}

export function spansDuration(spans: readonly Span[]): number {
  return spans.reduce((sum, s) => sum + Math.max(0, s.end - s.start), 0);
}

/**
 * Wall-clock spans (ms) as seconds of the raw recording that started at `startedAtMs` (the browser
 * recording's creation time), rounded to the millisecond; what lies before the start is dropped.
 */
export function toRawSeconds(spans: readonly Span[], startedAtMs: number): Span[] {
  return mergeSpans(spans)
    .map((s) => ({ start: Math.max(0, s.start - startedAtMs), end: Math.max(0, s.end - startedAtMs) }))
    .filter((s) => s.end > s.start)
    .map((s) => ({ start: Math.round(s.start) / 1_000, end: Math.round(s.end) / 1_000 }));
}

/**
 * Where a wall-clock moment lands in the final video (seconds): the kept time before it. A moment
 * inside a cut lands where the cut is.
 */
export function finalTime(wallMs: number, kept: readonly Span[]): number {
  let ms = 0;
  for (const s of mergeSpans(kept)) {
    if (wallMs <= s.start) break;
    ms += Math.min(wallMs, s.end) - s.start;
  }
  return ms / 1_000;
}

/** A caption with its times in the final video (seconds). */
export interface Cue {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

const pad = (n: number, width = 2): string => String(n).padStart(width, '0');

/** SubRip time: 75.25 → "00:01:15,250". */
export function srtTime(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1_000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1_000);
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms % 1_000, 3)}`;
}

/** The cues as a SubRip file; empty and zero-length cues are left out. */
export function toSrt(cues: readonly Cue[]): string {
  const kept = cues.filter((c) => c.text.trim() !== '' && c.end > c.start);
  return kept.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text.trim()}\n`).join('\n');
}

/** "m:ss" (rounded down to the second): 75.9 → "1:15". */
export function clockText(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${pad(s % 60)}`;
}

export interface Chapter {
  readonly title: string;
  /** Start in the final video, seconds. */
  readonly start: number;
}

/** YouTube chapters for a video description: "0:00 Overview" per line; the first one starts at 0:00. */
export function youtubeChapters(chapters: readonly Chapter[]): string {
  return chapters.map((c, i) => `${clockText(i === 0 ? 0 : c.start)} ${c.title}`).join('\n') + '\n';
}

/** A shot of the schedule: its length in seconds. */
export interface ShotLength {
  readonly id: string;
  readonly title: string;
  readonly seconds: number;
}

export interface ScheduledShot extends ShotLength {
  readonly start: number;
  readonly end: number;
}

/** The shots back to back from 0:00; throws when they need more than `maxSeconds` in all. */
export function scheduleShots(shots: readonly ShotLength[], maxSeconds = MAX_VIDEO_SECONDS): ScheduledShot[] {
  let t = 0;
  const out = shots.map((s) => {
    if (!(s.seconds > 0)) throw new RangeError(`shot ${s.id} needs a positive length`);
    const shot = { ...s, start: t, end: t + s.seconds };
    t += s.seconds;
    return shot;
  });
  if (t > maxSeconds + 1e-9) throw new RangeError(`the shots need ${t} s, more than the ${maxSeconds} s a video may last`);
  return out;
}

/**
 * The time codes of a shot-list table ("| 0:12–0:32 | …"), in seconds, in order. Either dash works
 * (en dash or hyphen).
 */
export function parseShotTimes(markdown: string): Span[] {
  const out: Span[] = [];
  for (const m of markdown.matchAll(/^\|\s*(\d+):(\d{2})\s*[–-]\s*(\d+):(\d{2})\s*\|/gm)) {
    out.push({ start: Number(m[1]) * 60 + Number(m[2]), end: Number(m[3]) * 60 + Number(m[4]) });
  }
  return out;
}
