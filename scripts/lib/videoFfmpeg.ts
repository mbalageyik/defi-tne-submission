/**
 * ffmpeg and ffprobe for the demo video, as argument lists (run without a shell): the final encode
 * keeps the chosen spans of the raw browser recording and joins them into an H.264 MP4 at a constant
 * frame rate, a still is one frame of the MP4, and ffprobe's JSON gives a file's length, size and
 * creation time (the browser recording carries the wall-clock time it started at, to the millisecond).
 */
import type { Span } from './videoTimeline.js';

export const VIDEO_WIDTH = 1920;
export const VIDEO_HEIGHT = 1080;
export const VIDEO_FPS = 30;

const seconds = (s: number): string => {
  if (!Number.isFinite(s) || s < 0) throw new RangeError(`not a time: ${s}`);
  return s.toFixed(3);
};

/**
 * An ffmpeg `select` expression that keeps the frames of `spans` (seconds of the input):
 * between(t,a,b)+between(t,c,d)…
 */
export function selectExpression(spans: readonly Span[]): string {
  if (spans.length === 0) throw new RangeError('nothing to keep: no span');
  return spans
    .map((s) => {
      if (!(s.end > s.start)) throw new RangeError(`empty span ${s.start}–${s.end}`);
      return `between(t,${seconds(s.start)},${seconds(s.end)})`;
    })
    .join('+');
}

export interface EncodeOptions {
  /** The raw recording (any frame rate). */
  readonly input: string;
  readonly output: string;
  /** Spans of the input to keep, in seconds, in order and not overlapping. */
  readonly spans: readonly Span[];
  readonly fps?: number;
  /** x264 constant rate factor: lower is sharper (18 is visually lossless for UI captures). */
  readonly crf?: number;
  readonly preset?: string;
  /** Hard cap on the output length, in seconds. */
  readonly maxSeconds?: number;
}

/**
 * The final encode: the input converted to a constant `fps` (frames keep their wall-clock times), the
 * frames inside `spans` kept and retimed back to back, H.264 High profile in yuv420p (plays
 * everywhere), no audio, the index at the front for streaming, at most `maxSeconds` long.
 */
export function encodeArgs(o: EncodeOptions): string[] {
  const fps = o.fps ?? VIDEO_FPS;
  const filter = [
    `fps=${fps}`,
    `select='${selectExpression(o.spans)}'`,
    `setpts=N/(${fps}*TB)`,
    `scale=${VIDEO_WIDTH}:${VIDEO_HEIGHT}:flags=lanczos`,
    'format=yuv420p',
  ].join(',');
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-i',
    o.input,
    '-vf',
    filter,
    '-an',
    '-c:v',
    'libx264',
    '-preset',
    o.preset ?? 'medium',
    '-crf',
    String(o.crf ?? 18),
    '-profile:v',
    'high',
    '-pix_fmt',
    'yuv420p',
    '-r',
    String(fps),
    ...(o.maxSeconds !== undefined ? ['-t', seconds(o.maxSeconds)] : []),
    '-movflags',
    '+faststart',
    o.output,
  ];
}

/**
 * The sync marker: before the camera rolls, the overlay shows a magenta square in the frame's top-left
 * corner at a wall-clock time it notes; finding the first raw frame that shows it maps wall-clock time to
 * the recording's own clock exactly (the browser stamps frames on its own schedule, a few hundred ms off
 * the moment they were asked for).
 */
export const MARKER = { size: 64, rgb: [255, 0, 255] as const };

/** The colour at the middle of the marker's square, one pixel per frame (rgb24), for the first `seconds`. */
export function markerProbeArgs(input: string, seconds: number): string[] {
  const inner = 16;
  const at = (MARKER.size - inner) / 2;
  return ['-hide_banner', '-loglevel', 'error', '-i', input, '-t', seconds.toFixed(3), '-vf', `crop=${inner}:${inner}:${at}:${at},scale=1:1:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'];
}

/** Index of the first frame (3 bytes each, from markerProbeArgs) that shows the marker, if any. */
export function findMarkerFrame(rgb: Uint8Array): number | undefined {
  for (let i = 0; i + 2 < rgb.length; i += 3) {
    const r = rgb[i]!;
    const g = rgb[i + 1]!;
    const b = rgb[i + 2]!;
    if (r > 190 && b > 190 && g < 90) return i / 3;
  }
  return undefined;
}

/** One frame of `input` at `at` seconds as an image (PNG by the output's extension). */
export function stillArgs(o: { readonly input: string; readonly output: string; readonly at: number }): string[] {
  return ['-hide_banner', '-loglevel', 'error', '-y', '-ss', seconds(o.at), '-i', o.input, '-frames:v', '1', o.output];
}

export function probeArgs(file: string): string[] {
  return ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file];
}

export interface ProbeInfo {
  readonly durationSeconds: number;
  /** The file's creation_time tag in ms since the epoch, if it has one. */
  readonly createdAtMs: number | undefined;
  readonly width: number | undefined;
  readonly height: number | undefined;
  readonly codec: string | undefined;
  /** Frames per second of the video stream (its average rate). */
  readonly fps: number | undefined;
  readonly sizeBytes: number | undefined;
}

const rate = (text: unknown): number | undefined => {
  if (typeof text !== 'string') return undefined;
  const m = /^(\d+)\/(\d+)$/.exec(text);
  if (!m || Number(m[2]) === 0) return undefined;
  return Number(m[1]) / Number(m[2]);
};

/** ffprobe's JSON (probeArgs) as the figures the recorder needs. */
export function parseProbe(json: string): ProbeInfo {
  const doc = JSON.parse(json) as {
    format?: { duration?: string; size?: string; tags?: Record<string, string | undefined> };
    streams?: { codec_type?: string; codec_name?: string; width?: number; height?: number; avg_frame_rate?: string; r_frame_rate?: string; duration?: string }[];
  };
  const video = (doc.streams ?? []).find((s) => s.codec_type === 'video');
  const tags = doc.format?.tags ?? {};
  const created = tags['creation_time'] ?? tags['CREATION_TIME'];
  const createdAtMs = created ? Date.parse(created) : Number.NaN;
  const duration = Number(doc.format?.duration ?? video?.duration ?? Number.NaN);
  if (!Number.isFinite(duration)) throw new Error('ffprobe reported no duration');
  const size = Number(doc.format?.size ?? Number.NaN);
  return {
    durationSeconds: duration,
    createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : undefined,
    width: video?.width,
    height: video?.height,
    codec: video?.codec_name,
    fps: rate(video?.avg_frame_rate) ?? rate(video?.r_frame_rate),
    sizeBytes: Number.isFinite(size) ? size : undefined,
  };
}

/**
 * Muxes a recorded voice-over into the video (docs/VOICEOVER.md): the picture copied as is, the voice
 * high-passed, loudness-normalised for the web (-16 LUFS) and padded with silence to the picture's end,
 * AAC at 192 kbit/s.
 */
export function muxVoiceArgs(o: { readonly video: string; readonly voice: string; readonly output: string }): string[] {
  return [
    '-hide_banner',
    '-y',
    '-i',
    o.video,
    '-i',
    o.voice,
    '-filter_complex',
    '[1:a]highpass=f=80,loudnorm=I=-16:TP=-1.5:LRA=11,apad[voice]',
    '-map',
    '0:v:0',
    '-map',
    '[voice]',
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-ar',
    '48000',
    '-shortest',
    '-movflags',
    '+faststart',
    o.output,
  ];
}
