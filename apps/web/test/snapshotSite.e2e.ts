/**
 * The live-demo check: the production build, served as static files with no chain, gateway or keeper
 * anywhere, opens on the Demo snapshot and shows real recorded data on every route, anonymously and
 * viewed as demo accounts, with no request leaving the site, no console error and no error state.
 *
 *   pnpm --filter @tne/web test:snapshot        (builds the app into a temporary directory first)
 *   SNAPSHOT_SITE_DIST=apps/web/dist pnpm …    (checks an existing build instead)
 *
 * Needs the Playwright library with Chromium (TNE_PLAYWRIGHT, NODE_PATH or a global install, as for
 * pnpm e2e); without it the check is skipped and says so.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SNAPSHOT_CHAIN_ID, SNAPSHOT_READ_ONLY } from '../src/lib/snapshotReplay.js';

const WEB_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SNAPSHOT_DIR = join(WEB_DIR, 'public', 'snapshot');

interface PwPage {
  goto(url: string, options?: { waitUntil?: 'load' }): Promise<unknown>;
  evaluate<R, A>(fn: (arg: A) => R, arg: A): Promise<R>;
  waitForFunction(fn: () => boolean, arg?: unknown, options?: { timeout?: number; polling?: number }): Promise<unknown>;
  on(event: 'console', listener: (m: { type(): string; text(): string }) => void): void;
  on(event: 'pageerror', listener: (e: Error) => void): void;
  on(event: 'request', listener: (r: { url(): string }) => void): void;
}
interface PwContext {
  newPage(): Promise<PwPage>;
  addInitScript<A>(fn: (arg: A) => void, arg: A): Promise<void>;
  close(): Promise<void>;
}
interface PwBrowser {
  newContext(options?: { viewport?: { width: number; height: number } }): Promise<PwContext>;
  close(): Promise<void>;
}

function playwright(): { chromium: { launch(): Promise<PwBrowser> } } | undefined {
  try {
    return createRequire(import.meta.url)(process.env['TNE_PLAYWRIGHT'] ?? 'playwright') as { chromium: { launch(): Promise<PwBrowser> } };
  } catch {
    return undefined;
  }
}

const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

/** A plain static file server, like GitHub Pages: no rewrites, 404 for anything missing. */
async function serveStatic(dir: string): Promise<{ readonly server: Server; readonly url: string }> {
  const root = resolve(dir);
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    const file = normalize(join(root, path.endsWith('/') ? `${path}index.html` : decodeURIComponent(path)));
    if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

/** The production build with no network settings at all: what GitHub Pages publishes without a Fuji deployment. */
function build(outDir: string): void {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('VITE_') && k !== 'TNE_DEPLOYMENTS_FILE') env[k] = v;
  execFileSync(join(WEB_DIR, 'node_modules', '.bin', 'vite'), ['build', '--outDir', outDir, '--emptyOutDir', '--logLevel', 'error'], { cwd: WEB_DIR, env, stdio: 'pipe' });
}

const pw = playwright();
const haveSnapshot = existsSync(join(SNAPSHOT_DIR, 'manifest.json'));
const skip = !pw ? 'the Playwright library is not installed (see pnpm e2e)' : !haveSnapshot ? 'no recorded snapshot in public/snapshot' : false;

describe('the static site on the Demo snapshot', { skip }, () => {
  let tmp: string | undefined;
  let site: { readonly server: Server; readonly url: string };
  let browser: PwBrowser;
  const manifest = haveSnapshot ? (JSON.parse(readFileSync(join(SNAPSHOT_DIR, 'manifest.json'), 'utf8')) as { block: number; crawl: { series: number; slices: number } }) : undefined;
  const feeds = haveSnapshot ? Object.keys((JSON.parse(readFileSync(join(SNAPSHOT_DIR, 'deployment.json'), 'utf8')) as { feeds: Record<string, string> }).feeds) : [];

  before(async () => {
    let dist = process.env['SNAPSHOT_SITE_DIST'];
    if (!dist) {
      tmp = mkdtempSync(join(tmpdir(), 'tne-snapshot-site-'));
      dist = join(tmp, 'dist');
      build(dist);
    }
    site = await serveStatic(dist);
    browser = await pw!.chromium.launch();
  });

  after(async () => {
    await browser?.close();
    site?.server.close();
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  });

  /** A fresh visitor (or one viewing as `persona`) with every request, console error and page error collected. */
  async function visitor(persona?: number) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    if (persona !== undefined) {
      await context.addInitScript(
        ({ chainId, index }: { chainId: number; index: number }) => localStorage.setItem('tne.demoAccount', JSON.stringify({ index, chainId, connected: true })),
        { chainId: SNAPSHOT_CHAIN_ID, index: persona },
      );
    }
    const page = await context.newPage();
    const requests: string[] = [];
    const errors: string[] = [];
    page.on('request', (r) => requests.push(r.url()));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${site.url}/`, { waitUntil: 'load' });
    return { context, page, requests, errors };
  }

  /** Opens `route` and waits until nothing on the page is still loading; returns its text. */
  async function open(page: PwPage, route: string): Promise<string> {
    await page.evaluate((hash: string) => {
      window.location.hash = hash;
    }, `#${route}`);
    await page.waitForFunction(
      () => {
        const t = document.body.innerText;
        return !t.includes('Reading chain') && !t.includes('Loading the page') && document.querySelector('[aria-busy="true"]') === null;
      },
      undefined,
      { timeout: 30_000, polling: 100 },
    );
    await new Promise((r) => setTimeout(r, 150));
    return page.evaluate(() => `${document.body.innerText}\n${document.querySelectorAll('[role="alert"]').length} alerts`, null);
  }

  /** What the replay could not answer in this page (lib/snapshotReplay.ts keeps the list). */
  const misses = (page: PwPage): Promise<string[]> => page.evaluate(() => [...((globalThis as { __tneSnapshotMisses?: string[] }).__tneSnapshotMisses ?? [])], null);

  const clean = (text: string, route: string): void => {
    assert.doesNotMatch(text, /Not in the demo snapshot/, `${route} asked for something the recording does not hold`);
    assert.match(text, /\n0 alerts$/, `${route} shows an error state`);
    assert.match(text, new RegExp(`block ${manifest!.block.toLocaleString('en-US')}`), `${route} does not show the recorded head`);
  };

  /** Every page, series, slice and index key of the recording. */
  const allRoutes = (): string[] => [
    '/',
    '/markets',
    '/provide',
    '/use',
    '/wallet',
    '/desk',
    '/index',
    '/assurance',
    '/network',
    ...Array.from({ length: manifest!.crawl.series }, (_, i) => `/series/${i + 1}`),
    ...Array.from({ length: manifest!.crawl.slices }, (_, i) => `/desk/${i + 1}`),
    ...feeds.map((k) => `/index/${encodeURIComponent(k)}`),
  ];

  it('opens on the Demo snapshot by default, says it is a recording, and visits every route without leaving the site', async () => {
    const { context, page, requests, errors } = await visitor();
    try {
      const routes = allRoutes();
      const first = await open(page, '/');
      assert.match(first, /Demo snapshot/);
      assert.match(first, /Recorded from a local run of these contracts on \d{1,2} [A-Z][a-z]{2} \d{4}, block [\d,]+\. Read-only\./);
      for (const route of routes) {
        const text = await open(page, route);
        clean(text, route);
        if (route === '/markets' || route === '/' || route.startsWith('/series/')) assert.match(text, /DGT\.G\d\./, `${route} shows no series`);
        if (route === '/index') assert.match(text, /DGT\.G1\.USE\.D2/, `${route} shows no index key`);
        if (route.startsWith('/index/')) assert.ok(text.includes(decodeURIComponent(route.slice('/index/'.length))), `${route} shows another key`);
        if (route.startsWith('/desk/')) assert.match(text, /PTU\.AZURE-OPENAI/, `${route} shows no slice`);
      }
      const origin = new URL(site.url).origin;
      const elsewhere = requests.filter((u) => !u.startsWith(`${origin}/`) && !u.startsWith('data:'));
      assert.deepEqual(elsewhere, [], 'requests left the static site');
      assert.deepEqual(errors, [], 'console errors');
      assert.deepEqual(await misses(page), [], 'requests the recording does not hold');
    } finally {
      await context.close();
    }
  });

  it('views as a buyer and as a provider, read-only: their holdings and positions, and writes that say why they cannot run', async () => {
    for (const [persona, name, pagesToCheck] of [
      [13, 'Indie developer', ['/use', '/assurance', '/desk', '/markets']],
      [5, 'Brightwater DC', ['/provide', '/use']],
    ] as const) {
      const { context, page, requests, errors } = await visitor(persona);
      try {
        const home = await open(page, '/');
        assert.match(home, new RegExp(`VIEW ·\\s*${name}`), `the header views as ${name}`);
        for (const route of pagesToCheck) clean(await open(page, route), `${route} as ${name}`);
        if (persona === 13) assert.match(await open(page, '/use'), /DGT\.G\d\./, 'the buyer holds units');
        if (persona === 5) assert.match(await open(page, '/provide'), /Brightwater/, 'the provider record');
        // The newest series is still trading on a seeded run, so its ticket has a Buy button (a finalized
        // series' closed ticket offers no write to someone who holds none of it).
        const newest = `/series/${manifest!.crawl.series}`;
        const series = await open(page, newest);
        clean(series, `${newest} as ${name}`);
        assert.ok(series.includes(SNAPSHOT_READ_ONLY) || series.includes('Read-only recording'), 'a transaction button says the recording is read-only');
        const origin = new URL(site.url).origin;
        assert.deepEqual(
          requests.filter((u) => !u.startsWith(`${origin}/`) && !u.startsWith('data:')),
          [],
        );
        assert.deepEqual(errors, []);
        assert.deepEqual(await misses(page), [], `requests the recording does not hold, as ${name}`);
      } finally {
        await context.close();
      }
    }
  });

  it('answers every route as every demo account (SNAPSHOT_SITE_ALL=1)', { skip: process.env['SNAPSHOT_SITE_ALL'] === '1' ? false : 'set SNAPSHOT_SITE_ALL=1 to visit every route as every demo account' }, async () => {
    const personas = (JSON.parse(readFileSync(join(SNAPSHOT_DIR, 'manifest.json'), 'utf8')) as { crawl: { accounts: number } }).crawl.accounts;
    for (let persona = 0; persona < personas; persona++) {
      const { context, page, errors } = await visitor(persona);
      try {
        for (const route of allRoutes()) clean(await open(page, route), `${route} as #${persona}`);
        assert.deepEqual(await misses(page), [], `requests the recording does not hold, as #${persona}`);
        assert.deepEqual(errors, [], `console errors as #${persona}`);
      } finally {
        await context.close();
      }
    }
  });
});
