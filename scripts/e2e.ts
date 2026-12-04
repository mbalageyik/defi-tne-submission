/**
 * `pnpm e2e`: the whole product, headless. Starts the local stack on free ports (scripts/lib/stack.ts:
 * chain, contracts and seed, gateway, keeper, provider nodes), builds the web app against that
 * deployment and serves the build with `vite preview`, then runs the browser journeys of
 * apps/web/e2e one after the other (node:test, the Playwright library, viem for chain assertions).
 * Logs, each journey's output and screenshots of failed steps go to .tne/e2e, which CI uploads (or to
 * TNE_E2E_DIR, so that two runs on one machine don't share a directory; TNE_E2E_LOCK makes such runs
 * take turns). Exits non-zero when a journey fails or the stack cannot start. Options: `pnpm e2e --help`.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { E2E_USAGE, E2eUsageError, JOURNEY_SUMMARY, e2eReport, findPlaywright, formatSeconds, parseE2eArgs, parseTestCounts, type E2eArgs, type Journey, type JourneyResult } from './lib/e2eCli.js';
import { Service } from './lib/proc.js';
import { REPO_ROOT, StackError, loadDotEnv, stackFilePath, start, type Stack } from './lib/stack.js';

loadDotEnv();

const OUT = process.env['TNE_E2E_DIR'] ? resolve(process.env['TNE_E2E_DIR']) : join(REPO_ROOT, '.tne', 'e2e');
const WEB_DIR = join(REPO_ROOT, 'apps', 'web');
/** A journey that takes longer than this is stopped and fails. */
const JOURNEY_TIMEOUT_MS: Readonly<Record<Journey, number>> = { smoke: 300_000, assurance: 120_000, desk: 120_000, provider: 180_000, buyer: 300_000 };

const say = (line: string): void => void process.stdout.write(`▸ ${line}\n`);

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/**
 * TNE_E2E_LOCK: one run at a time on a busy machine. Waits while another live run holds the lock file,
 * takes over a lock whose run has died, and frees it when this run exits.
 */
async function takeLock(path: string): Promise<void> {
  let waiting = false;
  for (;;) {
    try {
      writeFileSync(path, String(process.pid), { flag: 'wx' });
      process.on('exit', () => {
        try {
          if (readFileSync(path, 'utf8') === String(process.pid)) rmSync(path, { force: true });
        } catch {
          // already gone
        }
      });
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    let text = '';
    try {
      text = readFileSync(path, 'utf8').trim();
    } catch {
      continue; // freed in the meantime
    }
    const holder = Number(text);
    if (text !== '' && (!Number.isSafeInteger(holder) || !isAlive(holder))) {
      rmSync(path, { force: true });
      continue;
    }
    if (!waiting) {
      say(`waiting for another pnpm e2e run${text ? ` (pid ${text})` : ''} to finish: ${path}`);
      waiting = true;
    }
    await new Promise((done) => setTimeout(done, 3_000));
  }
}
const fail = (line: string): void => void process.stderr.write(`${line}\n`);

async function main(): Promise<number> {
  let args: E2eArgs;
  try {
    args = parseE2eArgs(process.argv.slice(2));
  } catch (error) {
    if (error instanceof E2eUsageError) {
      fail(`pnpm e2e: ${error.message}`);
      return 2;
    }
    throw error;
  }
  if (args.help) {
    process.stdout.write(`${E2E_USAGE}\n`);
    return 0;
  }

  const playwright = findPlaywright(REPO_ROOT);
  if (!playwright) {
    fail('pnpm e2e: the Playwright library is not installed. Install it and Chromium once:');
    fail('  npm install -g playwright@1.63.0 && npx playwright install --with-deps chromium');
    fail('then run again (with NODE_PATH="$(npm root -g)" if it is still not found).');
    return 2;
  }
  const chromiumPath = (createRequire(playwright)(playwright) as { chromium: { executablePath(): string } }).chromium.executablePath();
  if (!existsSync(chromiumPath)) {
    fail(`pnpm e2e: Playwright has no Chromium at ${chromiumPath}. Install it: npx playwright install --with-deps chromium`);
    return 2;
  }

  const lock = process.env['TNE_E2E_LOCK'];
  if (lock) await takeLock(resolve(lock));

  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  const started = Date.now();
  const interrupt = new AbortController();
  let stack: Stack | undefined;
  let running: Service | undefined;
  let interrupted = false;
  const onSignal = (signal: NodeJS.Signals): void => {
    if (interrupted) return;
    interrupted = true;
    say(`${signal}: stopping`);
    interrupt.abort();
    void running?.stop(2_000);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  say(`starting the local stack on free ports (logs in ${join(OUT, 'logs')})`);
  try {
    stack = await start({
      dir: OUT,
      ports: 'random',
      web: 'preview',
      sim: args.sim,
      keeperIntervalSeconds: 5,
      progress: say,
      signal: interrupt.signal,
    });
  } catch (error) {
    if (interrupted) return 130;
    fail(`pnpm e2e: ${error instanceof StackError ? error.report() : error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    return 1;
  }
  say(`stack up in ${formatSeconds((Date.now() - started) / 1000)}: web app ${stack.urls.web}/, gateway ${stack.urls.gateway}`);

  const results: JourneyResult[] = [];
  // set by the stack's failure callback while journeys run
  let stackError: StackError | undefined;
  const failed = (): StackError | undefined => stackError;
  void stack.failure.then((e) => {
    stackError = e;
    void running?.stop(2_000);
  });
  try {
    for (const journey of args.only) {
      if (interrupted || failed()) break;
      const file = join(WEB_DIR, 'e2e', `${journey}.e2e.ts`);
      say(`journey ${journey}: ${JOURNEY_SUMMARY[journey]}`);
      const t0 = Date.now();
      const service = new Service({
        name: journey,
        command: process.execPath,
        args: ['--import', 'tsx', '--test', '--test-reporter=spec', '--test-concurrency=1', file],
        cwd: WEB_DIR,
        env: {
          ...process.env,
          TNE_STACK_FILE: stackFilePath(stack.dir),
          TNE_E2E_OUT: OUT,
          TNE_PLAYWRIGHT: playwright,
          NODE_PATH: [dirname(dirname(playwright)), process.env['NODE_PATH']].filter(Boolean).join(':'),
          FORCE_COLOR: '0',
        },
        logDir: join(OUT, 'journeys'),
        echo: (name, line) => void process.stdout.write(`${name.padEnd(9)} │ ${line}\n`),
        tailLines: 200,
      });
      running = service;
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        void service.stop(2_000);
      }, JOURNEY_TIMEOUT_MS[journey]);
      const exit = await service.exited;
      clearTimeout(timer);
      running = undefined;
      const counts = parseTestCounts(readFileSync(service.logFile, 'utf8'));
      const down = failed();
      const note = down ? `the stack stopped: ${down.message}` : timedOut ? `timed out after ${formatSeconds(JOURNEY_TIMEOUT_MS[journey] / 1000)}` : interrupted ? 'interrupted' : undefined;
      results.push({
        journey,
        ok: exit.code === 0 && !timedOut && !down && (counts?.fail ?? 0) === 0,
        counts,
        seconds: (Date.now() - t0) / 1000,
        ...(note ? { note } : {}),
      });
    }
  } finally {
    await stack.stop();
  }

  for (const line of e2eReport(results, (Date.now() - started) / 1000, OUT)) process.stdout.write(`${line}\n`);
  const down = failed();
  if (down) fail(`\npnpm e2e: ${down.report()}`);
  if (interrupted) return 130;
  const complete = results.length === args.only.length;
  return complete && results.every((r) => r.ok) ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    fail(`pnpm e2e: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    process.exit(1);
  },
);
