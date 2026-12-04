/**
 * `pnpm demo:video`: records the demo video of docs/DEMO-SCRIPT.md. Starts the seeded local stack
 * (scripts/lib/stack.ts; no market simulator, so nothing moves on its own), builds and serves the web
 * app, reads the chain to plan the shots (scripts/lib/videoChain.ts), moves chain time to just before
 * the series the buyer will buy, then drives the app in headless Chromium through the shot list with a
 * cursor and lower-third captions (scripts/lib/videoShots.ts) while Playwright records it at 1920x1080.
 * What the recorder waits for (page loads, the attestor and keeper settling) is cut out; ffmpeg keeps
 * the rest and writes an H.264 MP4 at 30 fps of at most 2:30, a still per chapter, the captions as
 * SubRip and YouTube chapters. Options: `pnpm demo:video --help`.
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';
import { FUJI_CHAIN_ID, formatUsd, getDeployment } from '@tne/sdk';
import { findPlaywright } from './lib/e2eCli.js';
import { PortError, REPO_ROOT, StackError, loadDotEnv, planPorts, start, type Stack } from './lib/stack.js';
import { loadPlaywright, type Playwright } from './lib/videoBrowser.js';
import { advance, isFinalized, keeperNow, planDemo, unitsOf, waitForProbe, type DemoPlan } from './lib/videoChain.js';
import { VIDEO_USAGE, VideoUsageError, parseVideoArgs, videoPaths, type VideoArgs, type VideoPaths } from './lib/videoCli.js';
import { Director, type CaptionEvent, type ShotRecord } from './lib/videoDirector.js';
import { VIDEO_FPS, VIDEO_HEIGHT, VIDEO_WIDTH, encodeArgs, findMarkerFrame, markerProbeArgs, parseProbe, probeArgs, stillArgs, type ProbeInfo } from './lib/videoFfmpeg.js';
import { overlayScript } from './lib/videoOverlay.js';
import { STANDING_NOTE, playShots, timedShots } from './lib/videoShots.js';
import { MAX_VIDEO_SECONDS, clockText, toRawSeconds, toSrt, youtubeChapters, type Span } from './lib/videoTimeline.js';

loadDotEnv();
const run = promisify(execFile);
const say = (line: string): void => void process.stdout.write(`▸ ${line}\n`);
const fail = (line: string): void => void process.stderr.write(`${line}\n`);

/** Lots the buyer buys on camera. */
const LOTS = 2;
/** CSS zoom of the app in the 1920x1080 frame: laid out as a 1440 px desktop, recorded at full size. */
const ZOOM = 4 / 3;

async function tool(name: string): Promise<boolean> {
  try {
    await run(name, ['-version'], { timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

async function probe(file: string): Promise<ProbeInfo> {
  const { stdout } = await run('ffprobe', probeArgs(file), { maxBuffer: 16 * 1024 * 1024 });
  return parseProbe(stdout);
}

/** Whether the Fuji deployment is in this build and its RPC answers (then the Network shot shows Fuji). */
async function fujiReachable(): Promise<boolean> {
  const deployment = getDeployment(FUJI_CHAIN_ID);
  if (!deployment || !deployment.contracts['CapacityExchange']) return false;
  try {
    const res = await fetch('https://api.avax-test.network/ext/bc/C/rpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
      signal: AbortSignal.timeout(4_000),
    });
    const body = (await res.json()) as { result?: string };
    return body.result !== undefined && Number(body.result) === FUJI_CHAIN_ID;
  } catch {
    return false;
  }
}

interface Recording {
  readonly raw: string;
  /** When the browser recording started (wall clock, ms). */
  readonly startedAtMs: number;
  /** When the sync marker first showed (wall clock, ms). */
  readonly markerAtMs: number;
  readonly kept: readonly Span[];
  readonly captions: readonly CaptionEvent[];
  readonly shots: readonly ShotRecord[];
  readonly warnings: readonly string[];
}

/** Plans the shots, records them and gives back what the encode needs. */
async function record(stack: Stack, pw: Playwright, paths: VideoPaths, signal: AbortSignal): Promise<Recording> {
  const web = stack.urls.web;
  if (!web) throw new Error('the stack runs no web app');
  const now = await keeperNow(stack.urls.keeper);
  const plan: DemoPlan = await planDemo({
    rpcUrl: stack.urls.coreRpc,
    deployment: stack.deployment,
    accounts: stack.accounts,
    served: new Set(stack.nodes().map((n) => n.address.toLowerCase())),
    now,
  });
  say(`plan: buy ${LOTS} lots of ${plan.target.series.ticker} (#${plan.target.series.id}) from ${plan.target.seller}'s ask #${plan.target.askId}`);
  say(`plan: provider ${plan.provider.name}${plan.providerLive ? ` measured live in ${plan.providerLive.ticker}` : ' (no series of its in delivery)'}`);
  say(
    `plan: settled series ${plan.mixed ? `${plan.mixed.series.ticker} (${plan.mixed.positions.map((p) => `${p.deliveredBps / 100}%`).join(' · ')})` : 'none with mixed delivery'}; holder ${plan.holder ? `${plan.holder.account.name} (${plan.holder.units} units)` : 'none'}; Assurance Fund cover ${plan.covered ? `${formatUsd(plan.covered.position.cover)} on ${plan.covered.series.ticker}` : 'none'}`,
  );
  say(`plan: slice ${plan.slice === undefined ? 'none printed' : `#${plan.slice}`}; index key ${plan.indexKey}`);
  if (plan.moveTo !== undefined) {
    say(`moving chain time ${(Number(plan.moveTo - now) / 60).toFixed(0)} min forward, to ${new Date(Number(plan.moveTo) * 1000).toISOString().slice(0, 16)} UTC (55 min before the series opens)`);
    await advance(stack.urls.keeper, plan.moveTo - now);
  }
  if (plan.providerLive) {
    const probed = await waitForProbe(stack.urls.gateway, plan.providerLive.id, plan.provider.address, 40_000);
    say(probed ? `the gateway has probed ${plan.provider.name}'s node` : `no probe of ${plan.provider.name}'s node yet: the Provide shot shows the node without a measured speed`);
  }
  const fuji = await fujiReachable();
  say(fuji ? 'the Network shot shows the Fuji deployment' : 'the Network shot shows the local devnet (no Fuji deployment in this build, or its RPC does not answer)');

  const browser = await pw.chromium.launch();
  const abort = (): void => void browser.close().catch(() => undefined);
  signal.addEventListener('abort', abort, { once: true });
  try {
    const context = await browser.newContext({
      viewport: { width: VIDEO_WIDTH, height: VIDEO_HEIGHT },
      deviceScaleFactor: 1,
      colorScheme: 'light',
      recordVideo: { dir: paths.raw, size: { width: VIDEO_WIDTH, height: VIDEO_HEIGHT } },
    });
    await context.addInitScript(overlayScript({ zoom: ZOOM, note: STANDING_NOTE }));
    const startedAtMs = Date.now();
    const page = await context.newPage();
    page.on('pageerror', (e) => say(`page error: ${e.message}`));
    const d = new Director({ page, log: say, debugDir: paths.debug });

    await d.step('open the app', async () => {
      await page.goto(`${web}/#/`, { waitUntil: 'load' });
      await page.waitForFunction(() => window.__tneVideo !== undefined, undefined, { timeout: 15_000 });
      await d.settle(60_000);
    });
    // a layout wider than the zoomed frame would scroll sideways: fall back to less zoom
    for (const zoom of [ZOOM, 1.25, 1.125, 1]) {
      await page.evaluate((z) => window.__tneVideo!.setZoom(z), zoom);
      await page.waitForTimeout(300);
      if ((await d.metrics()).overflowX <= 1) {
        if (zoom !== ZOOM) say(`the app is wider than the frame at zoom ${ZOOM.toFixed(2)}: recording at ${zoom}`);
        break;
      }
    }
    await d.placeCursor(1_560, 640);
    // the sync marker, before anything is kept: it ties wall-clock time to the recording's frames
    const markerAtMs = await page.evaluate(() => window.__tneVideo!.marker(true));
    await page.waitForTimeout(500);
    await page.evaluate(() => window.__tneVideo!.marker(false));
    await page.waitForTimeout(300);

    await playShots(
      d,
      {
        plan,
        web,
        lots: LOTS,
        fuji,
        log: say,
        unitsOf: (owner, seriesId) => unitsOf(stack.urls.coreRpc, stack.deployment, owner, seriesId),
        isFinalized: (seriesId) => isFinalized(stack.urls.coreRpc, stack.deployment, seriesId),
      },
      timedShots(),
    );
    d.finish();
    const video = page.video();
    if (!video) throw new Error('Playwright recorded no video');
    await page.close();
    const raw = join(paths.raw, 'demo-raw.webm');
    await video.saveAs(raw);
    await video.delete().catch(() => undefined);
    await context.close();
    return { raw, startedAtMs, markerAtMs, kept: d.keptSpans(), captions: d.captions, shots: d.shots, warnings: d.warnings };
  } finally {
    signal.removeEventListener('abort', abort);
    await browser.close().catch(() => undefined);
  }
}

/**
 * The wall-clock time of the raw recording's first frame: from the sync marker (the first frame that
 * shows it), else from the file's creation time, else from when the page opened.
 */
async function recordingClock(rec: Recording, raw: ProbeInfo): Promise<number> {
  const created = raw.createdAtMs ?? rec.startedAtMs;
  const fps = raw.fps ?? 25;
  const lookSeconds = Math.max(5, (rec.markerAtMs - created) / 1_000 + 5);
  const { stdout } = await run('ffmpeg', markerProbeArgs(rec.raw, lookSeconds), { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 });
  const frame = findMarkerFrame(new Uint8Array(stdout));
  if (frame === undefined) {
    say(`no sync marker in the recording: cutting by its ${raw.createdAtMs === undefined ? 'opening time' : 'creation time'}`);
    return created;
  }
  const start = rec.markerAtMs - (frame / fps) * 1_000;
  say(`sync: the browser's frames run ${Math.round(start - created)} ms off the recording's creation time`);
  return start;
}

/** Cuts and encodes the recording, extracts the stills, writes the captions, chapters and timeline. */
async function finishVideo(rec: Recording, paths: VideoPaths): Promise<ProbeInfo> {
  const raw = await probe(rec.raw);
  const startedAt = await recordingClock(rec, raw);
  const spans = toRawSeconds(rec.kept, startedAt);
  say(`encoding ${spans.length} kept spans of the ${raw.durationSeconds.toFixed(1)} s recording to H.264, ${VIDEO_FPS} fps`);
  const tmp = `${paths.mp4}.part.mp4`;
  await run('ffmpeg', encodeArgs({ input: rec.raw, output: tmp, spans, maxSeconds: MAX_VIDEO_SECONDS }), { maxBuffer: 64 * 1024 * 1024, timeout: 30 * 60_000 });
  renameSync(tmp, paths.mp4);
  const out = await probe(paths.mp4);

  mkdirSync(paths.stills, { recursive: true });
  const stills: string[] = [];
  for (const [i, s] of rec.shots.entries()) {
    const file = join(paths.stills, `${String(i + 1).padStart(2, '0')}-${s.id}.png`);
    const at = Math.min(Math.max(0, s.stillAt / 1_000), Math.max(0, out.durationSeconds - 0.1));
    await run('ffmpeg', stillArgs({ input: paths.mp4, output: file, at }));
    stills.push(file);
  }
  const cues = rec.captions
    .map((c) => ({ start: c.start / 1_000, end: Math.min(c.end / 1_000, out.durationSeconds), text: c.text }))
    .sort((a, b) => a.start - b.start);
  writeFileSync(paths.srt, toSrt(cues));
  writeFileSync(paths.chapters, youtubeChapters(rec.shots.map((s) => ({ title: s.title, start: s.start / 1_000 }))));
  writeFileSync(
    paths.timeline,
    `${JSON.stringify(
      {
        video: relative(paths.dir, paths.mp4),
        durationSeconds: out.durationSeconds,
        shots: rec.shots.map((s) => ({ id: s.id, title: s.title, start: s.start / 1_000, end: s.end / 1_000, slotSeconds: s.targetMs / 1_000, still: s.stillAt / 1_000 })),
        captions: cues,
        rawSpans: spans,
        warnings: rec.warnings,
      },
      null,
      2,
    )}\n`,
  );
  return out;
}

async function main(): Promise<number> {
  let args: VideoArgs;
  try {
    args = parseVideoArgs(process.argv.slice(2));
  } catch (error) {
    if (error instanceof VideoUsageError) {
      fail(`pnpm demo:video: ${error.message}`);
      return 2;
    }
    throw error;
  }
  if (args.help) {
    process.stdout.write(`${VIDEO_USAGE}\n`);
    return 0;
  }
  const paths = videoPaths(args.out, process.cwd(), REPO_ROOT);

  for (const name of ['ffmpeg', 'ffprobe']) {
    if (!(await tool(name))) {
      fail(`pnpm demo:video: ${name} is not on the PATH. Install ffmpeg (it brings ffprobe): brew install ffmpeg, or apt-get install ffmpeg.`);
      return 2;
    }
  }
  const playwrightEntry = findPlaywright(REPO_ROOT);
  if (!playwrightEntry) {
    fail('pnpm demo:video: the Playwright library is not installed. Install it and Chromium once (as for pnpm e2e):');
    fail('  npm install -g playwright@1.63.0 && npx playwright install --with-deps chromium');
    return 2;
  }
  const pw = loadPlaywright(playwrightEntry);
  if (!existsSync(pw.chromium.executablePath())) {
    fail(`pnpm demo:video: Playwright has no Chromium at ${pw.chromium.executablePath()}. Install it: npx playwright install --with-deps chromium`);
    return 2;
  }

  let ports: ReturnType<typeof planPorts> | 'random' = 'random';
  if (args.portBase !== undefined) {
    try {
      ports = planPorts({ base: args.portBase });
    } catch (error) {
      if (error instanceof PortError) {
        fail(`pnpm demo:video: ${error.message}`);
        return 2;
      }
      throw error;
    }
  }

  for (const dir of [paths.raw, paths.stills, paths.debug]) rmSync(dir, { recursive: true, force: true });
  mkdirSync(paths.raw, { recursive: true });

  const interrupt = new AbortController();
  let stack: Stack | undefined;
  let interrupted = false;
  let keeping = false;
  const onSignal = (signal: NodeJS.Signals): void => {
    if (interrupted) return;
    interrupted = true;
    say(`${signal}: stopping`);
    interrupt.abort();
    // while --keep-stack holds the stack, main stops it and exits normally
    if (!keeping) void stack?.stop().then(() => process.exit(130));
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  const started = Date.now();
  say(`starting the local stack (seeded, no simulator, ${args.backend} nodes) on ${ports === 'random' ? 'free ports' : `ports ${ports.rpc}–${ports.web}`}; logs in ${join(paths.stack, 'logs')}`);
  try {
    stack = await start({
      dir: paths.stack,
      ports,
      portHint: 'Stop whatever holds it, or choose another --port-base.',
      web: 'preview',
      sim: false,
      seed: true,
      backend: args.backend,
      keeperIntervalSeconds: 5,
      progress: say,
      signal: interrupt.signal,
    });
  } catch (error) {
    if (interrupted) return 130;
    fail(`pnpm demo:video: ${error instanceof StackError ? error.report() : error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    return 1;
  }
  say(`stack up in ${Math.round((Date.now() - started) / 1000)} s: web app ${stack.urls.web}/`);
  let stackError: StackError | undefined;
  void stack.failure.then((e) => {
    stackError = e;
    interrupt.abort();
  });

  let code = 0;
  try {
    const rec = await record(stack, pw, paths, interrupt.signal);
    if (stackError) throw stackError;
    const out = await finishVideo(rec, paths);
    const size = statSync(paths.mp4).size;
    say(`video: ${paths.mp4}`);
    say(`  ${clockText(out.durationSeconds)} (${out.durationSeconds.toFixed(2)} s), ${out.width}x${out.height}, ${out.fps ?? VIDEO_FPS} fps ${out.codec ?? ''}, ${(size / 1024 / 1024).toFixed(1)} MB`);
    say(`  chapters: ${paths.stills}/ · captions: ${paths.srt} · YouTube chapters: ${paths.chapters}`);
    for (const s of rec.shots) say(`  ${clockText(s.start / 1_000)}–${clockText(s.end / 1_000)}  ${s.title}`);
    for (const w of rec.warnings) say(`  note: ${w}`);
    if (out.durationSeconds > MAX_VIDEO_SECONDS + 0.05) {
      fail(`pnpm demo:video: the video lasts ${out.durationSeconds.toFixed(2)} s, more than ${MAX_VIDEO_SECONDS} s`);
      code = 1;
    }
  } catch (error) {
    if (interrupted && !stackError) return 130;
    fail(`pnpm demo:video: ${stackError ? stackError.report() : error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    fail(`logs: ${join(paths.stack, 'logs')} · screenshots of a failed step: ${paths.debug}`);
    code = 1;
  }

  if (args.keepStack && !interrupted && !stackError) {
    keeping = true;
    say(`the stack keeps running (--keep-stack): web app ${stack.urls.web}/, RPC ${stack.urls.rpc}, gateway ${stack.urls.gateway}; Ctrl-C stops it`);
    await new Promise<void>((resolve) => {
      interrupt.signal.addEventListener('abort', () => resolve(), { once: true });
    });
    if (stackError) code = 1;
  }
  await stack.stop();
  return code;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    fail(`pnpm demo:video: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    process.exit(1);
  },
);
