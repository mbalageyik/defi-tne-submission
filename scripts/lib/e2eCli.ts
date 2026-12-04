/**
 * The pieces of `pnpm e2e` (scripts/e2e.ts) that need no stack: its command line, where the Playwright
 * library is, the node:test summary of a journey's output and the final report.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

/** The browser journeys, in the order they run (the buyer moves chain time, so it runs last). */
export const JOURNEYS = ['smoke', 'assurance', 'desk', 'provider', 'buyer'] as const;
export type Journey = (typeof JOURNEYS)[number];

/** What each journey checks, for the usage text and the report. */
export const JOURNEY_SUMMARY: Readonly<Record<Journey, string>> = {
  smoke: 'every route for the relevant demo personas at 1440 and 390 px: no console errors, uncaught exceptions or horizontal overflow',
  assurance: 'the Assurance LP deposits into the fund, then withdraws',
  desk: 'a seeded slice through consent and execution with the simulated consent authority until it prints',
  provider: 'a new local provider registers, posts collateral, is qualified by the attestor and places an ask',
  buyer: 'buy a lot, sign an API key, Try it streams from a provider node, fast-forward past the window, settle, redeem',
};

export interface E2eArgs {
  readonly only: readonly Journey[];
  readonly sim: boolean;
  readonly help: boolean;
}

export class E2eUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'E2eUsageError';
  }
}

export const E2E_USAGE = `Usage: pnpm e2e [--only <journeys>] [--sim]

Starts the local stack on free ports, builds the web app against it, serves the build and runs the
browser journeys (headless Chromium through the Playwright library), in this order:
${JOURNEYS.map((j) => `  ${j.padEnd(10)} ${JOURNEY_SUMMARY[j]}`).join('\n')}

Options:
  --only <list>   comma-separated journeys to run (default: all)
  --sim           also run the market simulator (off by default: the journeys assert exact balances)
  -h, --help      show this help

Needs the Playwright library and Chromium: npm install -g playwright@<version in .github/workflows/ci.yml>
and npx playwright install chromium (NODE_PATH=$(npm root -g) if it is not found). Output, logs and
screenshots of failed steps: .tne/e2e, or TNE_E2E_DIR when set (one directory per concurrent run).`;

export function parseE2eArgs(argv: readonly string[]): E2eArgs {
  let only: Journey[] = [...JOURNEYS];
  let sim = false;
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--') continue;
    if (arg === '--sim') sim = true;
    else if (arg === '-h' || arg === '--help') help = true;
    else if (arg === '--only' || arg.startsWith('--only=')) {
      const value = arg === '--only' ? argv[++i] : arg.slice('--only='.length);
      if (!value) throw new E2eUsageError('--only needs a comma-separated list of journeys');
      const names = value.split(',').map((s) => s.trim()).filter(Boolean);
      for (const n of names) if (!(JOURNEYS as readonly string[]).includes(n)) throw new E2eUsageError(`unknown journey ${JSON.stringify(n)}: choose from ${JOURNEYS.join(', ')}`);
      only = JOURNEYS.filter((j) => names.includes(j));
    } else throw new E2eUsageError(`unknown option ${JSON.stringify(arg)} (see pnpm e2e --help)`);
  }
  return { only, sim, help };
}

/** How findPlaywright looks (injected in tests). */
export interface PlaywrightLookup {
  /** Resolves `playwright` as Node does from the file `from` (NODE_PATH included); undefined when it cannot. */
  readonly resolveFrom?: (from: string) => string | undefined;
  /** The global npm package directory. */
  readonly globalRoot?: () => string | undefined;
}

const resolveWithNode = (from: string): string | undefined => {
  try {
    return createRequire(from).resolve('playwright');
  } catch {
    return undefined;
  }
};

/**
 * The entry file of the Playwright library: from the workspace (or NODE_PATH), else from the global
 * npm installation; undefined when it is nowhere.
 */
export function findPlaywright(repoRoot: string, lookup: PlaywrightLookup = {}): string | undefined {
  const resolveFrom = lookup.resolveFrom ?? resolveWithNode;
  for (const from of [join(repoRoot, 'apps', 'web', 'package.json'), join(repoRoot, 'package.json')]) {
    const found = resolveFrom(from);
    if (found) return found;
  }
  const root = (lookup.globalRoot ?? npmGlobalRoot)();
  if (!root || !existsSync(join(root, 'playwright', 'package.json'))) return undefined;
  return resolveFrom(join(root, 'noop.js'));
}

function npmGlobalRoot(): string | undefined {
  try {
    return execFileSync('npm', ['root', '-g'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || undefined;
  } catch {
    return undefined;
  }
}

export interface TestCounts {
  readonly tests: number;
  readonly pass: number;
  readonly fail: number;
  readonly cancelled: number;
  readonly skipped: number;
}

/** The totals node:test prints at the end of its spec (ℹ) or TAP (#) output; undefined without them. */
export function parseTestCounts(output: string): TestCounts | undefined {
  const read = (name: string): number | undefined => {
    const all = [...output.matchAll(new RegExp(`^(?:ℹ|#) ${name} (\\d+)$`, 'gm'))];
    const last = all[all.length - 1];
    return last ? Number(last[1]) : undefined;
  };
  const tests = read('tests');
  if (tests === undefined) return undefined;
  return { tests, pass: read('pass') ?? 0, fail: read('fail') ?? 0, cancelled: read('cancelled') ?? 0, skipped: read('skipped') ?? 0 };
}

export interface JourneyResult {
  readonly journey: Journey;
  readonly ok: boolean;
  readonly counts: TestCounts | undefined;
  readonly seconds: number;
  /** Why it failed beyond its tests (timed out, the stack stopped). */
  readonly note?: string;
}

/** The closing report of a run. */
export function e2eReport(results: readonly JourneyResult[], totalSeconds: number, outDir: string): string[] {
  const failed = results.filter((r) => !r.ok);
  const lines = [
    '',
    `e2e: ${results.length} journey${results.length === 1 ? '' : 's'}, ${results.length - failed.length} passed, ${failed.length} failed${failed.length ? ` (${failed.map((r) => r.journey).join(', ')})` : ''} in ${formatSeconds(totalSeconds)}`,
  ];
  for (const r of results) {
    const c = r.counts;
    const tests = c ? `${c.pass}/${c.tests} tests passed${c.fail ? `, ${c.fail} failed` : ''}${c.cancelled ? `, ${c.cancelled} cancelled` : ''}` : 'no test summary';
    lines.push(`  ${r.journey.padEnd(10)} ${r.ok ? 'pass' : 'FAIL'}  ${tests.padEnd(28)} ${formatSeconds(r.seconds)}${r.note ? `  ${r.note}` : ''}`);
  }
  lines.push(`output: ${outDir} (logs/, journeys/, screenshots/)`);
  return lines;
}

export function formatSeconds(seconds: number): string {
  const s = Math.round(seconds);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}
