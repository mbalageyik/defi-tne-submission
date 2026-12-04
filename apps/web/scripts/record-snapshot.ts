/**
 * Records the Demo snapshot of the web app (apps/web/public/snapshot/): `pnpm --filter @tne/web snapshot`.
 *
 *  1. Starts a seeded local stack (scripts/lib/stack.ts: chain, contracts, seed, gateway, provider
 *     nodes, keeper) and runs a few index periods: fast-forward one period, the keeper lists, publishes
 *     and settles, then one pass of the market simulator trades until every key is SUFFICIENT.
 *  2. Freezes the chain (no more blocks: automine off), so every read has one answer from then on.
 *  3. Builds the app in recording mode and serves it behind a recording proxy on 127.0.0.1: the Demo
 *     snapshot network reads JSON-RPC (batches included) and the gateway and keeper GETs through it.
 *  4. Crawls every route, every series and slice page and every index key with headless Chromium (the
 *     page clock fixed at the frozen chain time, as the replay fixes it), anonymously and as every demo
 *     account ("View as"), until no page asks anything new.
 *  5. Writes deployment.json, rpc.json.gz, http.json and manifest.json, and stops everything it started.
 *
 * Options:
 *   --periods <n>      index periods to run before freezing (default 3)
 *   --personas <list>  demo account indexes to view as, "all" (default) or "none"
 *   --contexts <n>     browser contexts crawling in parallel (default 2)
 *   --out <dir>        where to write the snapshot (default apps/web/public/snapshot)
 *   --dir <dir>        run directory: stack, logs, recording build (default .tne/snapshot)
 *   --no-compile       use the compiled contracts as they are
 * Needs the Playwright library with Chromium (TNE_PLAYWRIGHT, NODE_PATH or a global install), like pnpm e2e.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { gzipSync } from 'node:zlib';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeFunctionData } from 'viem';
import { capacityTokenAbi, commitmentDeskAbi, DEV_ACCOUNTS } from '@tne/sdk';
import { childEnv, REPO_ROOT, start, type Stack } from '../../../scripts/lib/stack.js';
import { findPlaywright } from '../../../scripts/lib/e2eCli.js';
import {
  isWriteMethod,
  requestKey,
  SNAPSHOT_CHAIN_ID,
  SNAPSHOT_READ_ONLY,
  type HttpRecording,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type RecordedRpc,
  type RpcRecording,
  type SnapshotManifest,
} from '../src/lib/snapshotReplay.js';

const WEB_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SNAPSHOT_RPC_PATH = '/__snapshot/rpc';
const SNAPSHOT_HTTP_PATH = '/__snapshot/http';

// ── options ──────────────────────────────────────────────────────────────────────────────

interface Options {
  readonly periods: number;
  readonly personas: readonly number[];
  readonly contexts: number;
  readonly out: string;
  readonly dir: string;
  readonly compile: boolean;
}

function parseArgs(argv: readonly string[]): Options {
  let periods = 3;
  let personas: readonly number[] = DEV_ACCOUNTS.map((a) => a.index);
  let contexts = 2;
  let out = join(WEB_DIR, 'public', 'snapshot');
  let dir = join(REPO_ROOT, '.tne', 'snapshot');
  let compile = true;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const value = (): string => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${arg} needs a value`);
      return v;
    };
    if (arg === '--periods') periods = Number(value());
    else if (arg === '--personas') {
      const v = value();
      personas = v === 'all' ? DEV_ACCOUNTS.map((a) => a.index) : v === 'none' ? [] : v.split(',').map((x) => Number(x.trim()));
    } else if (arg === '--contexts') contexts = Number(value());
    else if (arg === '--out') out = resolve(value());
    else if (arg === '--dir') dir = resolve(value());
    else if (arg === '--no-compile') compile = false;
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write(`${readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]}*/\n`);
      process.exit(0);
    } else throw new Error(`unknown option ${arg} (see --help)`);
  }
  if (!Number.isSafeInteger(periods) || periods < 0 || periods > 48) throw new Error('--periods must be 0–48');
  if (!Number.isSafeInteger(contexts) || contexts < 1 || contexts > 8) throw new Error('--contexts must be 1–8');
  for (const p of personas) if (!DEV_ACCOUNTS.some((a) => a.index === p)) throw new Error(`--personas: ${p} is not a demo account`);
  return { periods, personas, contexts, out, dir, compile };
}

const log = (line: string): void => void process.stdout.write(`snapshot · ${line}\n`);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// ── chain helpers ────────────────────────────────────────────────────────────────────────

async function rpc<T>(url: string, method: string, params: unknown[] = []): Promise<T> {
  const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const body = (await response.json()) as { result?: T; error?: { message: string } };
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result as T;
}

async function ethCall(url: string, to: string, data: string): Promise<bigint> {
  return BigInt(await rpc<string>(url, 'eth_call', [{ to, data }, 'latest']));
}

/** Runs a command to completion, its output into `logFile`; rejects on a non-zero exit. */
function run(command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, logFile: string, timeoutMs: number): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    child.stdout.on('data', (c: Buffer) => chunks.push(c));
    child.stderr.on('data', (c: Buffer) => chunks.push(c));
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    child.on('error', reject);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      writeFileSync(logFile, Buffer.concat(chunks));
      if (code === 0) resolvePromise();
      else reject(new Error(`${command} ${args.join(' ')} exited with ${code ?? signal}; see ${logFile}`));
    });
  });
}

/** Fast-forwards `periods` index periods; after each one the simulator trades every key to SUFFICIENT. */
async function runPeriods(stack: Stack, periods: number, logDir: string): Promise<void> {
  const period = Number(stack.deployment.params.indexPeriod ?? 3600);
  const simEnv = childEnv(process.env, {
    RPC_URL: stack.urls.coreRpc,
    CHAIN_ID: String(stack.chainId),
    DEPLOYMENTS_FILE: stack.deploymentFiles[0]!,
    TNE_DATA_DIR: join(stack.dir, 'data'),
  });
  const keeperDir = join(REPO_ROOT, 'services', 'keeper');
  const pass = async (label: string): Promise<void> => {
    const file = join(logDir, `snapshot-sim-${label}.log`);
    await run(process.execPath, ['--import', 'tsx', 'src/sim.ts', '--once'], keeperDir, simEnv, file, 300_000).catch((error: unknown) => {
      // a pass that leaves one action undone still traded the rest; the next period tries again
      log(`simulator pass ${label} reported a problem (${(error as Error).message})`);
    });
    const summary = readFileSync(file, 'utf8').trim().split('\n').filter((l) => !l.startsWith('{')).slice(-1)[0];
    if (summary) log(`simulator ${label}: ${summary.slice(0, 160)}`);
  };
  await pass('0');
  for (let i = 1; i <= periods; i++) {
    const response = await fetch(`${stack.urls.keeper}/dev/advance`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ seconds: period, wait: true }),
    });
    if (!response.ok) throw new Error(`keeper fast-forward answered HTTP ${response.status}: ${await response.text()}`);
    log(`period ${i}/${periods}: chain time moved ${period} s forward, the keeper ran its tick`);
    await pass(String(i));
  }
}

// ── the recording ────────────────────────────────────────────────────────────────────────

interface RpcEntry {
  readonly method: string;
  readonly params: unknown;
  readonly answer: RecordedRpc;
}

class Recording {
  readonly rpc = new Map<string, RpcEntry>();
  readonly http = new Map<string, readonly [string, string, string, number, unknown]>();
  conflicts: string[] = [];
  refusedWrites: string[] = [];

  addRpc(method: string, params: unknown, answer: RecordedRpc): boolean {
    const key = requestKey(method, params);
    const previous = this.rpc.get(key);
    if (previous) {
      if (JSON.stringify(previous.answer) !== JSON.stringify(answer) && this.conflicts.length < 50) this.conflicts.push(key.slice(0, 200));
      return false;
    }
    this.rpc.set(key, { method, params, answer });
    return true;
  }

  addHttp(service: string, path: string, status: number, body: unknown): boolean {
    const key = `${service} GET ${path}`;
    if (this.http.has(key)) return false;
    this.http.set(key, [service, 'GET', path, status, body]);
    return true;
  }
}

/** What one recording server saw lately (one server per browser context, so each crawler waits on its own). */
interface Activity {
  inflight: number;
  /** When a request this server had not recorded before last arrived or was answered. */
  lastNewAt: number;
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const json = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

/**
 * One recording server: the recording build's files, the JSON-RPC proxy (eth_chainId and net_version
 * answered as the snapshot's chain, writes refused, everything else forwarded and recorded), and GET
 * proxies to the gateway and the keeper's dev server.
 */
async function recordingServer(o: {
  readonly webDir: string;
  readonly rpcUrl: string;
  readonly services: Readonly<Record<string, string>>;
  readonly recording: Recording;
}): Promise<{ readonly server: Server; readonly url: string; readonly activity: Activity }> {
  const activity: Activity = { inflight: 0, lastNewAt: Date.now() };
  const root = resolve(o.webDir);

  const proxyRpc = async (body: string): Promise<unknown> => {
    const parsed = JSON.parse(body) as JsonRpcRequest | JsonRpcRequest[];
    const batch = Array.isArray(parsed);
    const requests = batch ? parsed : [parsed];
    const answers = new Map<number, JsonRpcResponse>();
    const forward: { readonly at: number; readonly request: JsonRpcRequest }[] = [];
    requests.forEach((r, at) => {
      const id = r.id ?? null;
      if (r.method === 'eth_chainId') answers.set(at, { jsonrpc: '2.0', id, result: `0x${SNAPSHOT_CHAIN_ID.toString(16)}` });
      else if (r.method === 'net_version') answers.set(at, { jsonrpc: '2.0', id, result: String(SNAPSHOT_CHAIN_ID) });
      else if (isWriteMethod(r.method)) {
        o.recording.refusedWrites.push(r.method);
        answers.set(at, { jsonrpc: '2.0', id, error: { code: -32098, message: SNAPSHOT_READ_ONLY } });
      } else forward.push({ at, request: r });
    });
    if (forward.length > 0) {
      const upstream = forward.map((f, i) => ({ jsonrpc: '2.0', id: i, method: f.request.method, ...(f.request.params !== undefined ? { params: f.request.params } : {}) }));
      const response = await fetch(o.rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(upstream) });
      const results = (await response.json()) as JsonRpcResponse[];
      const byId = new Map(results.map((r) => [Number(r.id), r] as const));
      forward.forEach((f, i) => {
        const r = byId.get(i);
        const id = f.request.id ?? null;
        if (!r) {
          answers.set(f.at, { jsonrpc: '2.0', id, error: { code: -32603, message: 'no answer from the chain' } });
          return;
        }
        const answer: RecordedRpc = r.error ? { error: r.error } : { result: r.result ?? null };
        if (o.recording.addRpc(f.request.method, f.request.params, answer)) activity.lastNewAt = Date.now();
        answers.set(f.at, { ...(r.error ? { error: r.error } : { result: r.result ?? null }), jsonrpc: '2.0', id });
      });
    }
    const ordered = requests.map((_, at) => answers.get(at)!);
    return batch ? ordered : ordered[0];
  };

  const proxyHttp = async (path: string, method: string, res: ServerResponse): Promise<void> => {
    const m = /^\/([a-z][a-z0-9-]*)(\/.*)?$/.exec(path);
    const base = m ? o.services[m[1]!] : undefined;
    if (!m || !base) return json(res, 404, { error: { message: `no recorded service at ${path}` } });
    if (method !== 'GET') return json(res, 405, { error: { message: SNAPSHOT_READ_ONLY } });
    const rest = m[2] ?? '/';
    const upstream = await fetch(`${base}${rest}`).catch((error: unknown) => error as Error);
    if (upstream instanceof Error) return json(res, 502, { error: { message: upstream.message } });
    const text = await upstream.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // not JSON: kept as text
    }
    if (o.recording.addHttp(m[1]!, rest, upstream.status, body)) activity.lastNewAt = Date.now();
    res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/json', 'cache-control': 'no-store' });
    res.end(text);
  };

  const serveFile = (path: string, res: ServerResponse): void => {
    const file = normalize(join(root, path === '/' ? 'index.html' : decodeURIComponent(path)));
    if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) return json(res, 404, { error: { message: 'not found' } });
    res.writeHead(200, { 'content-type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(readFileSync(file));
  };

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const method = req.method ?? 'GET';
    const handle = async (): Promise<void> => {
      if (url.pathname === SNAPSHOT_RPC_PATH) {
        if (method !== 'POST') return json(res, 405, { error: { message: 'POST JSON-RPC here' } });
        activity.inflight++;
        try {
          json(res, 200, await proxyRpc(await readBody(req)));
        } finally {
          activity.inflight--;
        }
        return;
      }
      if (url.pathname.startsWith(`${SNAPSHOT_HTTP_PATH}/`)) {
        activity.inflight++;
        try {
          await proxyHttp(`${url.pathname.slice(SNAPSHOT_HTTP_PATH.length)}${url.search}`, method, res);
        } finally {
          activity.inflight--;
        }
        return;
      }
      serveFile(url.pathname, res);
    };
    handle().catch((error: unknown) => {
      if (!res.headersSent) json(res, 500, { error: { message: (error as Error).message } });
      else res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}`, activity };
}

// ── the crawl ────────────────────────────────────────────────────────────────────────────

/** The part of the Playwright API the crawl uses (the library is not a workspace dependency). */
interface PwPage {
  goto(url: string, options?: { waitUntil?: 'load' }): Promise<unknown>;
  evaluate<R, A>(fn: (arg: A) => R, arg: A): Promise<R>;
  waitForFunction(fn: () => boolean, arg?: unknown, options?: { timeout?: number; polling?: number }): Promise<unknown>;
  on(event: 'console', listener: (m: { type(): string; text(): string }) => void): void;
  on(event: 'pageerror', listener: (e: Error) => void): void;
}
interface PwContext {
  newPage(): Promise<PwPage>;
  addInitScript<A>(fn: (arg: A) => void, arg: A): Promise<void>;
  clock: { setFixedTime(time: number): Promise<void> };
  close(): Promise<void>;
}
interface PwBrowser {
  newContext(options?: { viewport?: { width: number; height: number } }): Promise<PwContext>;
  close(): Promise<void>;
}
interface Playwright {
  chromium: { launch(): Promise<PwBrowser> };
}

function loadPlaywright(): Playwright {
  const entry = process.env['TNE_PLAYWRIGHT'] ?? findPlaywright(REPO_ROOT);
  if (!entry) throw new Error('the Playwright library was not found: npm install -g playwright@1.63.0 && npx playwright install chromium (or set TNE_PLAYWRIGHT)');
  return createRequire(import.meta.url)(entry) as Playwright;
}

interface CrawlJob {
  /** Demo account index to view as, or null for a visitor without one. */
  readonly persona: number | null;
  readonly routes: readonly string[];
}

/** Waits until the page shows no loading state and its server has seen nothing new for `quietMs`. */
async function settle(page: PwPage, activity: Activity, since: number, quietMs = 700, timeoutMs = 45_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  await page
    .waitForFunction(
      () => {
        const text = document.body.innerText;
        return !text.includes('Reading chain') && !text.includes('Loading the page') && document.querySelector('[aria-busy="true"]') === null;
      },
      undefined,
      { timeout: timeoutMs, polling: 100 },
    )
    .catch(() => undefined);
  while (Date.now() < deadline) {
    const now = Date.now();
    if (activity.inflight === 0 && now - Math.max(activity.lastNewAt, since) >= quietMs) return true;
    await sleep(100);
  }
  return false;
}

async function crawl(browser: PwBrowser, server: { readonly url: string; readonly activity: Activity }, job: CrawlJob, chainTimeMs: number, problems: string[]): Promise<number> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.clock.setFixedTime(chainTimeMs);
  await context.addInitScript(
    ({ chainId, persona }: { chainId: number; persona: number | null }) => {
      localStorage.setItem('tne.chainId', String(chainId));
      if (persona === null) localStorage.removeItem('tne.demoAccount');
      else localStorage.setItem('tne.demoAccount', JSON.stringify({ index: persona, chainId, connected: true }));
    },
    { chainId: SNAPSHOT_CHAIN_ID, persona: job.persona },
  );
  const page = await context.newPage();
  const who = job.persona === null ? 'visitor' : `#${job.persona}`;
  page.on('console', (m) => {
    if (m.type() === 'error' && problems.length < 200) problems.push(`${who}: console error: ${m.text().slice(0, 300)}`);
  });
  page.on('pageerror', (e) => {
    if (problems.length < 200) problems.push(`${who}: page error: ${e.message.slice(0, 300)}`);
  });
  let slow = 0;
  try {
    await page.goto(`${server.url}/#/`, { waitUntil: 'load' });
    if (job.persona !== null) {
      await page
        .waitForFunction(() => document.body.innerText.includes('VIEW ·'), undefined, { timeout: 20_000, polling: 100 })
        .catch(() => problems.push(`${who}: the page did not show the account it views as`));
    }
    for (const route of job.routes) {
      const since = Date.now();
      await page.evaluate((hash: string) => {
        window.location.hash = hash;
      }, `#${route}`);
      if (!(await settle(page, server.activity, since))) slow++;
    }
    // once more around the main pages: background refetches settle on what they ask
    for (const route of ['/', '/markets', '/index']) {
      const since = Date.now();
      await page.evaluate((hash: string) => {
        window.location.hash = hash;
      }, `#${route}`);
      await settle(page, server.activity, since);
    }
  } finally {
    await context.close();
  }
  if (slow > 0) problems.push(`${who}: ${slow} page(s) did not go quiet within 45 s`);
  return job.routes.length;
}

// ── output ───────────────────────────────────────────────────────────────────────────────

/** Contract code is only checked for presence: its first 32 bytes are kept, enough to say there is code. */
const trimCode = (result: unknown): unknown => (typeof result === 'string' && result.length > 66 ? result.slice(0, 66) : result);

/** Block answers keep what the app reads (number, hash, parent, time, gas); the bloom, transactions and roots go. */
function trimBlock(result: unknown): unknown {
  if (typeof result !== 'object' || result === null) return result;
  const b = result as Record<string, unknown>;
  const keep = ['number', 'hash', 'parentHash', 'timestamp', 'gasLimit', 'gasUsed', 'baseFeePerGas', 'miner'];
  return Object.fromEntries(keep.filter((k) => b[k] !== undefined).map((k) => [k, b[k]]));
}

function gitCommit(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

function writeAtomically(dir: string, files: Readonly<Record<string, string | Uint8Array>>): void {
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, `${name}.tmp`), content);
  for (const name of Object.keys(files)) renameSync(join(dir, `${name}.tmp`), join(dir, name));
}

const kb = (bytes: number): string => `${(bytes / 1024).toFixed(1)} KB`;

// ── main ─────────────────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const playwright = loadPlaywright();
  rmSync(options.dir, { recursive: true, force: true });
  mkdirSync(options.dir, { recursive: true });
  const logDir = join(options.dir, 'logs');
  mkdirSync(logDir, { recursive: true });

  const servers: Server[] = [];
  let browser: PwBrowser | undefined;
  let stack: Stack | undefined;
  const controller = new AbortController();
  const onSignal = (): void => controller.abort();
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    log(`starting a seeded local stack in ${options.dir}`);
    stack = await start({ dir: options.dir, logDir, web: 'none', sim: false, compile: options.compile, progress: log, signal: controller.signal });
    if (stack.mode !== 'single') throw new Error('the snapshot records a single-chain stack');

    await runPeriods(stack, options.periods, logDir);
    log('letting the gateway probe the series in delivery (30 s)');
    await sleep(30_000);

    // Freeze: no block is mined from here on (the keeper's later transactions stay pending).
    await rpc(stack.urls.rpc, 'evm_setAutomine', [false]);
    await rpc(stack.urls.rpc, 'evm_setIntervalMining', [0]);
    const head = await rpc<{ number: string; hash: string; timestamp: string }>(stack.urls.rpc, 'eth_getBlockByNumber', ['latest', false]);
    const block = Number(BigInt(head.number));
    const chainTime = Number(BigInt(head.timestamp));
    log(`chain frozen at block ${block}, chain time ${new Date(chainTime * 1000).toISOString()}`);

    // The deployment, as the snapshot's chain.
    const deployment: Record<string, unknown> = { ...(JSON.parse(readFileSync(stack.deploymentFiles[0]!, 'utf8')) as Record<string, unknown>), chainId: SNAPSHOT_CHAIN_ID, network: 'demo-snapshot' };
    const deploymentFile = join(options.dir, 'snapshot-deployment.json');
    writeFileSync(deploymentFile, `${JSON.stringify(deployment, null, 2)}\n`);

    // What to visit: every page, every series, slice and key.
    const c = deployment['contracts'] as Record<string, string>;
    const seriesCount = Number(await ethCall(stack.urls.rpc, c['CapacityToken']!, encodeFunctionData({ abi: capacityTokenAbi, functionName: 'seriesCount' })));
    const sliceCount = c['CommitmentDesk'] ? Number(await ethCall(stack.urls.rpc, c['CommitmentDesk'], encodeFunctionData({ abi: commitmentDeskAbi, functionName: 'sliceCount' }))) : 0;
    const keys = Object.keys(deployment['feeds'] as Record<string, string>).sort();
    const pages = ['/', '/markets', '/provide', '/use', '/wallet', '/desk', '/index', '/assurance', '/network'];
    const routes = [
      ...pages,
      ...Array.from({ length: seriesCount }, (_, i) => `/series/${i + 1}`),
      ...Array.from({ length: sliceCount }, (_, i) => `/desk/${i + 1}`),
      ...keys.map((k) => `/index/${encodeURIComponent(k)}`),
    ];
    log(`${seriesCount} series, ${sliceCount} slices, ${keys.length} index keys: ${routes.length} routes per account`);

    // The recording build of the app.
    const buildDir = join(options.dir, 'record-web');
    log('building the app in recording mode');
    await run(
      join(WEB_DIR, 'node_modules', '.bin', 'vite'),
      ['build', '--outDir', buildDir, '--emptyOutDir', '--logLevel', 'warn'],
      WEB_DIR,
      childEnv(process.env, {
        VITE_DEFAULT_CHAIN_ID: String(SNAPSHOT_CHAIN_ID),
        VITE_SNAPSHOT_RECORD_RPC: SNAPSHOT_RPC_PATH,
        VITE_SNAPSHOT_RECORD_HTTP: SNAPSHOT_HTTP_PATH,
        TNE_DEPLOYMENTS_FILE: deploymentFile,
      }),
      join(logDir, 'snapshot-build.log'),
      600_000,
    );

    // One recording server per browser context, one shared recording.
    const recording = new Recording();
    const contexts = Math.min(options.contexts, 1 + options.personas.length);
    const proxies = await Promise.all(
      Array.from({ length: contexts }, () =>
        recordingServer({ webDir: buildDir, rpcUrl: stack!.urls.rpc, services: { gateway: stack!.urls.gateway, keeper: stack!.urls.keeper }, recording }),
      ),
    );
    servers.push(...proxies.map((p) => p.server));

    browser = await playwright.chromium.launch();
    const jobs: CrawlJob[] = [{ persona: null, routes }, ...options.personas.map((persona) => ({ persona, routes }))];
    const problems: string[] = [];
    const started = Date.now();
    let next = 0;
    let done = 0;
    await Promise.all(
      proxies.map(async (proxy) => {
        while (next < jobs.length) {
          if (controller.signal.aborted) throw new Error('interrupted');
          const job = jobs[next++]!;
          const t = Date.now();
          await crawl(browser!, proxy, job, chainTime * 1000, problems);
          done++;
          log(
            `crawled ${job.routes.length} routes as ${job.persona === null ? 'a visitor' : `demo account #${job.persona}`} in ${((Date.now() - t) / 1000).toFixed(0)} s (${done}/${jobs.length}; ${recording.rpc.size} calls, ${recording.http.size} service answers recorded)`,
          );
        }
      }),
    );
    log(`crawl done in ${((Date.now() - started) / 1000).toFixed(0)} s`);
    for (const p of problems.slice(0, 40)) log(`  note: ${p}`);
    if (recording.conflicts.length > 0) log(`  ${recording.conflicts.length} call(s) answered differently while recording (first answer kept): ${recording.conflicts.slice(0, 3).join(' | ')}`);
    if (recording.refusedWrites.length > 0) log(`  refused ${recording.refusedWrites.length} write(s): ${[...new Set(recording.refusedWrites)].join(', ')}`);

    // Still frozen? (a block mined during the crawl would make the recording inconsistent)
    const after = await rpc<string>(stack.urls.rpc, 'eth_blockNumber');
    if (Number(BigInt(after)) !== block) throw new Error(`the chain moved from block ${block} to ${Number(BigInt(after))} while recording`);

    // Output.
    const entries = [...recording.rpc.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, e]) => {
        const answer =
          'result' in e.answer && (e.method === 'eth_getBlockByNumber' || e.method === 'eth_getBlockByHash')
            ? { result: trimBlock(e.answer.result) }
            : 'result' in e.answer && e.method === 'eth_getCode'
              ? { result: trimCode(e.answer.result) }
              : e.answer;
        return [e.method, e.params ?? [], answer] as const;
      });
    const rpcFile: RpcRecording = { version: 1, chainId: SNAPSHOT_CHAIN_ID, entries };
    const httpFile: HttpRecording = { version: 1, entries: [...recording.http.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, e]) => e) };
    const rpcJson = `${JSON.stringify(rpcFile)}\n`;
    const rpcGz = gzipSync(rpcJson, { level: 9 });
    const httpJson = `${JSON.stringify(httpFile)}\n`;
    const deploymentJson = `${JSON.stringify(deployment, null, 2)}\n`;
    const manifest: SnapshotManifest = {
      version: 1,
      chainId: SNAPSHOT_CHAIN_ID,
      sourceChainId: stack.chainId,
      block,
      blockHash: head.hash,
      chainTime,
      recordedAt: new Date().toISOString(),
      gitCommit: gitCommit(),
      note: 'A recording of a seeded local run of the contracts, replayed read-only. Accounts are the seed\'s fictional demo accounts; their activity is simulated. Re-record with pnpm --filter @tne/web snapshot.',
      crawl: { routesPerAccount: routes.length, accounts: options.personas.length, series: seriesCount, slices: sliceCount, keys: keys.length, periods: options.periods },
      files: {
        'rpc.json.gz': { calls: entries.length, bytes: rpcGz.length, jsonBytes: Buffer.byteLength(rpcJson) },
        'http.json': { answers: httpFile.entries.length, bytes: Buffer.byteLength(httpJson) },
        'deployment.json': { bytes: Buffer.byteLength(deploymentJson) },
      },
    };
    writeAtomically(options.out, {
      'deployment.json': deploymentJson,
      'rpc.json.gz': rpcGz,
      'http.json': httpJson,
      'manifest.json': `${JSON.stringify(manifest, null, 2)}\n`,
    });
    rmSync(join(options.out, 'rpc.json'), { force: true });
    const total = ['deployment.json', 'rpc.json.gz', 'http.json', 'manifest.json'].reduce((n, f) => n + statSync(join(options.out, f)).size, 0);
    log(
      `wrote ${options.out}: ${entries.length} calls (${kb(rpcGz.length)} gzip, ${kb(Buffer.byteLength(rpcJson))} as JSON), ${httpFile.entries.length} service answers (${kb(Buffer.byteLength(httpJson))}), ${kb(total)} in all`,
    );
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await browser?.close().catch(() => undefined);
    for (const server of servers) server.close();
    if (stack) {
      log('stopping the stack');
      await stack.stop();
    }
  }
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(`record-snapshot: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    process.exit(1);
  },
);
