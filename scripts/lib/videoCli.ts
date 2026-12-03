/**
 * Command line of `pnpm demo:video` (scripts/demo-video.ts) and where a recording goes: the MP4, a
 * chapter still per shot, the captions as SubRip, YouTube chapters, the timeline, the raw browser
 * recording and the run directory of the local stack it records.
 */
import { basename, dirname, extname, join, resolve } from 'node:path';
import type { NodeBackend } from './stack.js';

export interface VideoArgs {
  /** Fixed ports n..n+4 (as `pnpm dev --port-base`); free random ports when unset. */
  readonly portBase: string | undefined;
  /** Output directory, or the MP4's path (the other files go next to it). */
  readonly out: string | undefined;
  /** Leave the stack running after the recording, until Ctrl-C. */
  readonly keepStack: boolean;
  readonly backend: NodeBackend;
  readonly help: boolean;
}

export class VideoUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoUsageError';
  }
}

/** The MP4's name when `--out` names a directory. */
export const VIDEO_FILE = 'exchange-of-ai-demo.mp4';

/** Where the recording goes by default, relative to the repository. */
export const DEFAULT_VIDEO_DIR = join('.tne', 'video');

export const VIDEO_USAGE = `Usage: pnpm demo:video [options]

Records the demo video. Starts the seeded local stack (no market simulator), builds and serves the
web app, drives it with Playwright through the shot list of docs/DEMO-SCRIPT.md with a cursor and
captions (local devnet, demo data, test tokens), and writes an H.264 MP4 (1920x1080, 30 fps, at most
2:30) with one still per chapter. Everything it waits for (page loads, settlement) is cut out.

Options:
  --port-base <n>        ports n (RPC), n+2 (gateway), n+3 (keeper), n+4 (web) instead of free
                         random ones
  --out <dir|file.mp4>   where to write (default ${DEFAULT_VIDEO_DIR}/${VIDEO_FILE})
  --keep-stack           leave the stack running after the recording; Ctrl-C stops it
  --backend <name>       model backend of the provider nodes: mock (default), ollama, openai
  -h, --help             show this help

Needs the Playwright library and Chromium (as pnpm e2e: npm install -g playwright@<version in
.github/workflows/ci.yml> && npx playwright install chromium) and ffmpeg with ffprobe on the PATH.
Output: the MP4, <name>.srt (captions), <name>.chapters.txt (YouTube chapters), <name>.timeline.json,
chapters/NN-<shot>.png, raw/ (the browser recording) and stack/ (logs, deployments) next to it.`;

const BACKENDS: readonly NodeBackend[] = ['mock', 'ollama', 'openai'];

/** Parses the flags of `pnpm demo:video` (a leading `--` from pnpm is ignored). */
export function parseVideoArgs(argv: readonly string[]): VideoArgs {
  let portBase: string | undefined;
  let out: string | undefined;
  let keepStack = false;
  let backend: NodeBackend = 'mock';
  let help = false;
  const value = (arg: string, name: string, next: () => string | undefined): string => {
    const v = arg === name ? next() : arg.slice(name.length + 1);
    if (v === undefined || v === '' || v.startsWith('--')) throw new VideoUsageError(`${name} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const next = (): string | undefined => argv[++i];
    if (arg === '--') continue;
    if (arg === '-h' || arg === '--help') help = true;
    else if (arg === '--keep-stack') keepStack = true;
    else if (arg === '--port-base' || arg.startsWith('--port-base=')) {
      portBase = value(arg, '--port-base', next);
      if (!/^\d+$/.test(portBase)) throw new VideoUsageError(`--port-base must be a port number, got ${JSON.stringify(portBase)}`);
    } else if (arg === '--out' || arg.startsWith('--out=')) out = value(arg, '--out', next);
    else if (arg === '--backend' || arg.startsWith('--backend=')) {
      const b = value(arg, '--backend', next);
      if (!(BACKENDS as readonly string[]).includes(b)) throw new VideoUsageError(`--backend must be one of ${BACKENDS.join(', ')}, got ${JSON.stringify(b)}`);
      backend = b as NodeBackend;
    } else throw new VideoUsageError(`unknown option ${JSON.stringify(arg)} (see pnpm demo:video --help)`);
  }
  return { portBase, out, keepStack, backend, help };
}

export interface VideoPaths {
  /** Directory of every output file. */
  readonly dir: string;
  readonly mp4: string;
  /** Captions with their times in the MP4 (SubRip). */
  readonly srt: string;
  /** YouTube chapters ("0:00 Overview" lines). */
  readonly chapters: string;
  /** Shots, captions and the spans kept from the raw recording. */
  readonly timeline: string;
  /** One PNG per shot. */
  readonly stills: string;
  /** The browser's own recording (VP8 WebM), cut points included. */
  readonly raw: string;
  /** Run directory of the local stack: deployments, service data and logs, the web build. */
  readonly stack: string;
  /** Screenshots and notes of a failed step. */
  readonly debug: string;
}

/**
 * The output files for `--out` (resolved from `cwd`): a path ending in .mp4 names the video and the
 * rest goes next to it; anything else is the directory (default .tne/video in the repository).
 */
export function videoPaths(out: string | undefined, cwd: string, repoRoot: string): VideoPaths {
  const target = out === undefined ? join(repoRoot, DEFAULT_VIDEO_DIR) : resolve(cwd, out);
  const isFile = extname(target).toLowerCase() === '.mp4';
  const dir = isFile ? dirname(target) : target;
  const mp4 = isFile ? target : join(dir, VIDEO_FILE);
  const stem = basename(mp4, extname(mp4));
  return {
    dir,
    mp4,
    srt: join(dir, `${stem}.srt`),
    chapters: join(dir, `${stem}.chapters.txt`),
    timeline: join(dir, `${stem}.timeline.json`),
    stills: join(dir, 'chapters'),
    raw: join(dir, 'raw'),
    stack: join(dir, 'stack'),
    debug: join(dir, 'debug'),
  };
}
