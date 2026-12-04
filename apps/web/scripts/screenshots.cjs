/**
 * Screenshots of the built app with Playwright (CommonJS so it runs with a globally installed
 * `playwright` too). Serve a build first (`pnpm --filter @tne/web build && pnpm --filter @tne/web preview
 * --port <port>`), then:
 *
 *   BASE_URL=http://127.0.0.1:<port> OUT_DIR=<dir> node scripts/screenshots.cjs [route | name=route ...]
 *
 * Routes default to every page; `/series/auto` opens the first series listed on Markets. Each route is
 * captured full-page at 1440×900 and 390×844 as <name>-desktop.png / <name>-phone.png, where the name
 * is the route's (`/index/DGT.G2.EUW.D2` -> index-DGT-G2-EUW-D2) unless given as `name=route`.
 * Options (env): ACT_AS = demo account name to pick in the account menu first (local devnet),
 * THEME = light | dark, PREFIX = file name prefix, CHAIN = chain id for the ?chain= parameter,
 * VIEWPORTS = desktop,phone (default both), SCALE = device scale factor (default 1; 2 for the images in
 * docs/screenshots), PLAIN = 1 to write <name>.png for desktop and <name>-phone.png for phone.
 * Exits 1 on a page error or a page wider than its viewport.
 */
'use strict';
const { chromium } = require('playwright');
const { mkdirSync } = require('node:fs');
const { join } = require('node:path');

const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:4173').replace(/\/+$/, '');
const OUT_DIR = process.env.OUT_DIR || join(__dirname, '..', 'screenshots');
const PREFIX = process.env.PREFIX ? `${process.env.PREFIX}-` : '';
const THEME = process.env.THEME;
const ACT_AS = process.env.ACT_AS;
const CHAIN = process.env.CHAIN;
const SCALE = Number(process.env.SCALE || 1);
const PLAIN = process.env.PLAIN === '1';
const ALL_VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'phone', width: 390, height: 844 },
];
const wanted = (process.env.VIEWPORTS || 'desktop,phone').split(',');
const VIEWPORTS = ALL_VIEWPORTS.filter((v) => wanted.includes(v.name));
const DEFAULT_ROUTES = ['/', '/markets', '/series/auto', '/provide', '/use', '/desk', '/index', '/assurance', '/network', '/does-not-exist'];

const routeName = (route) => (route === '/' ? 'overview' : route.replace(/^\//, '').replace(/[^a-z0-9]+/gi, '-'));

/** `name=/route` or `/route` -> { name, route }. */
function parseTarget(arg) {
  const eq = arg.indexOf('=');
  if (eq > 0 && !arg.startsWith('/')) return { name: arg.slice(0, eq), route: arg.slice(eq + 1) };
  return { name: routeName(arg === '/series/auto' ? '/series' : arg), route: arg };
}

/** Waits until no "Reading chain…" or page-loading placeholder is left (or the timeout passes) and the page is idle. */
async function settle(page, timeoutMs = 20000) {
  await page.waitForLoadState('networkidle', { timeout: timeoutMs }).catch(() => undefined);
  await page
    .waitForFunction(
      () => !/Reading chain|Reading the chain|reading the|Loading the page/.test(document.body.innerText),
      null,
      { timeout: timeoutMs },
    )
    .catch(() => undefined);
  await page.waitForTimeout(400);
}

function url(route) {
  const q = CHAIN ? `?chain=${CHAIN}` : '';
  return `${BASE_URL}/${q}#${route}`;
}

async function resolveRoute(page, route) {
  if (route !== '/series/auto') return route;
  await page.goto(url('/markets'));
  await settle(page);
  const href = await page
    .locator('a[href*="#/series/"]')
    .first()
    .getAttribute('href', { timeout: 5000 })
    .catch(() => null);
  return href ? href.slice(href.indexOf('#') + 1) : '/series/1';
}

async function actAs(page, name) {
  const button = page.getByTestId('account-menu').first();
  await button.click();
  await page.getByRole('menuitemradio', { name: new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).first().click();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
}

async function main() {
  const targets = (process.argv.slice(2).length > 0 ? process.argv.slice(2) : DEFAULT_ROUTES).map(parseTarget);
  mkdirSync(OUT_DIR, { recursive: true });
  const browser = await chromium.launch();
  const problems = [];
  try {
    for (const vp of VIEWPORTS) {
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        deviceScaleFactor: SCALE,
        ...(THEME ? { colorScheme: THEME === 'dark' ? 'dark' : 'light' } : {}),
      });
      if (THEME) await context.addInitScript((t) => localStorage.setItem('tne.theme', t), THEME);
      const page = await context.newPage();
      page.on('pageerror', (e) => problems.push(`${vp.name}: page error: ${e.message}`));
      page.on('console', (m) => {
        if (m.type() === 'error') console.warn(`  console (${vp.name}): ${m.text().slice(0, 300)}`);
      });
      let acted = false;
      for (const { name, route: raw } of targets) {
        const route = await resolveRoute(page, raw);
        await page.goto(url(route));
        await settle(page);
        if (ACT_AS && !acted) {
          await actAs(page, ACT_AS);
          acted = true;
          await page.goto(url(route));
          await settle(page);
        }
        const fileName = PLAIN ? `${PREFIX}${name}${vp.name === 'desktop' ? '' : `-${vp.name}`}.png` : `${PREFIX}${name}-${vp.name}.png`;
        const file = join(OUT_DIR, fileName);
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: file, fullPage: true });
        const size = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }));
        const overflow = size.w > vp.width ? ` HORIZONTAL OVERFLOW ${size.w}px` : '';
        console.log(`${file} (${route}, ${size.w}×${size.h})${overflow}`);
        if (overflow) problems.push(`${vp.name} ${route}:${overflow}`);
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }
  if (problems.length > 0) {
    for (const p of problems) console.error(p);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
