/**
 * Browser sessions for the journeys, on the Playwright library (`pnpm e2e` passes its location in
 * TNE_PLAYWRIGHT; otherwise `playwright` must resolve, e.g. through NODE_PATH). Each session records
 * every console error, uncaught exception and failed request of its page, so a journey can assert the
 * app stayed clean, and saves a screenshot and the page's problems to TNE_E2E_OUT when a step fails.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Browser, BrowserContext, Locator, Page } from 'playwright';
import { stack } from './stack.js';

type Playwright = typeof import('playwright');

let library: Playwright | undefined;
/** One browser per journey process, shared by its sessions (the promise, so concurrent callers share one launch). */
let browser: Promise<Browser> | undefined;

function playwright(): Playwright {
  library ??= createRequire(import.meta.url)(process.env['TNE_PLAYWRIGHT'] ?? 'playwright') as Playwright;
  return library;
}

/** The shared headless Chromium (launched on first use). */
export function launch(): Promise<Browser> {
  browser ??= playwright().chromium.launch();
  return browser;
}

export async function closeBrowser(): Promise<void> {
  const b = browser;
  browser = undefined;
  if (b) await (await b).close();
}

export const DESKTOP = { width: 1440, height: 900 } as const;
export const PHONE = { width: 390, height: 844 } as const;

/** Where journeys write screenshots and notes (`.tne/e2e` under `pnpm e2e`). */
export function outDir(): string {
  const dir = join(process.env['TNE_E2E_OUT'] ?? join(process.cwd(), '.tne', 'e2e'), 'screenshots');
  mkdirSync(dir, { recursive: true });
  return dir;
}

const safeName = (label: string): string => label.replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 120);

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface SessionOptions {
  /** Names screenshots and messages, e.g. "smoke-phone". */
  readonly label: string;
  readonly viewport?: { readonly width: number; readonly height: number };
  /** Installs a browser wallet (EIP-1193 provider) before the app loads. */
  readonly wallet?: { readonly address: string; readonly chainId: number };
}

export class Session {
  readonly label: string;
  readonly context: BrowserContext;
  readonly page: Page;
  /** Console errors, uncaught exceptions and failed requests, in order. */
  readonly problems: string[] = [];

  private constructor(label: string, context: BrowserContext, page: Page) {
    this.label = label;
    this.context = context;
    this.page = page;
    page.on('console', (m) => {
      if (m.type() === 'error') this.problems.push(`console error: ${m.text().slice(0, 500)}${m.location().url ? ` (${m.location().url})` : ''}`);
    });
    page.on('pageerror', (e) => this.problems.push(`uncaught exception: ${e.message}`));
    page.on('requestfailed', (r) => {
      const why = r.failure()?.errorText ?? 'failed';
      // a navigation cancels the requests of the page it leaves: not an app failure
      if (!/ERR_ABORTED|NS_BINDING_ABORTED/.test(why)) this.problems.push(`request failed: ${r.method()} ${r.url()} (${why})`);
    });
  }

  static async open(options: SessionOptions): Promise<Session> {
    const context = await (await launch()).newContext({ viewport: options.viewport ?? DESKTOP, deviceScaleFactor: 1 });
    if (options.wallet) await context.addInitScript(testWalletScript({ rpcUrl: stack().rpc, address: options.wallet.address, chainId: options.wallet.chainId }));
    const page = await context.newPage();
    return new Session(options.label, context, page);
  }

  /** Opens `route` (the part after #) on the web app and waits until it has read the chain. */
  async go(route: string): Promise<void> {
    await this.page.goto(`${stack().web}/#${route}`, { waitUntil: 'load' });
    await this.settle();
  }

  /** Waits until no "Reading chain…" placeholder is left and no transaction button is busy. */
  async settle(timeoutMs = 30_000): Promise<void> {
    await this.page.waitForFunction(
      () => !document.body.innerText.includes('Reading chain') && document.querySelectorAll('[aria-busy="true"]').length === 0 && document.querySelector('main, #root') !== null,
      undefined,
      { timeout: timeoutMs, polling: 100 },
    );
    await this.page.waitForTimeout(250);
  }

  /** Picks a demo account in the account menu ("Act as…"), on the local devnet. */
  async actAs(name: string): Promise<void> {
    await this.page.locator('button[aria-haspopup="menu"]').first().click();
    // the item's name is the account's name, then its index and role
    await this.page.getByRole('menuitemradio', { name: new RegExp(`^${escapeRegExp(name)}(?:\\s|$)`) }).first().click();
    await this.page.locator('button[aria-haspopup="menu"]').first().getByText(name, { exact: true }).waitFor({ timeout: 15_000 });
    await this.settle();
  }

  /** Connects the browser wallet installed with `wallet` through the account menu. */
  async connectBrowserWallet(): Promise<void> {
    await this.page.locator('button[aria-haspopup="menu"]').first().click();
    await this.page.getByRole('menuitem', { name: /Browser wallet/ }).first().click();
    await this.settle();
  }

  /** Pixels the page is wider than its viewport (0 when nothing overflows horizontally). */
  async horizontalOverflow(): Promise<number> {
    return this.page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
  }

  /** Problems recorded since `from` (an index into `problems`). */
  problemsSince(from: number): string[] {
    return this.problems.slice(from);
  }

  /** Saves a full-page screenshot and the problems so far; resolves to the screenshot path. */
  async capture(step: string): Promise<string> {
    const base = join(outDir(), safeName(`${this.label}-${step}`));
    await this.page.screenshot({ path: `${base}.png`, fullPage: true }).catch(() => undefined);
    writeFileSync(`${base}.txt`, [`url: ${this.page.url()}`, ...this.problems].join('\n') + '\n');
    return `${base}.png`;
  }

  /** Runs `fn`; on failure saves a screenshot named after `step` and rethrows with its path. */
  async step<T>(step: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      const shot = await this.capture(step);
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${this.label}: ${step}: ${message}\n  screenshot: ${shot}`, { cause: error });
    }
  }

  async close(): Promise<void> {
    await this.context.close();
  }
}

/** A button by its accessible name, inside `scope` (the page by default). */
export function button(scope: Page | Locator, name: string | RegExp): Locator {
  return scope.getByRole('button', { name }).first();
}

/**
 * An EIP-1193 browser wallet for one account of the local Hardhat node, as a script for
 * addInitScript (plain JavaScript text: a transpiled function would carry helpers the page lacks).
 * Account requests answer with that account, a switch to the node's chain succeeds, and everything else
 * (transactions, reads) goes to the node, which sends for the account (unlocked or impersonated). It
 * stands in for the wallet extension a person would use.
 */
export function testWalletScript(arg: { readonly rpcUrl: string; readonly address: string; readonly chainId: number }): string {
  return `(() => {
  const arg = ${JSON.stringify(arg)};
  const chainHex = '0x' + arg.chainId.toString(16);
  const listeners = new Map();
  let id = 0;
  async function forward(method, params) {
    const res = await fetch(arg.rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params: params === undefined ? [] : params }),
    });
    const body = await res.json();
    if (body.error) throw Object.assign(new Error(body.error.message), { code: body.error.code, data: body.error.data });
    return body.result;
  }
  const provider = {
    isTneTestWallet: true,
    async request({ method, params }) {
      switch (method) {
        case 'eth_requestAccounts':
        case 'eth_accounts':
          return [arg.address];
        case 'eth_chainId':
          return chainHex;
        case 'net_version':
          return String(arg.chainId);
        case 'wallet_requestPermissions':
        case 'wallet_getPermissions':
          return [{ parentCapability: 'eth_accounts' }];
        case 'wallet_switchEthereumChain': {
          const wanted = params && params[0] && params[0].chainId;
          if (wanted && String(wanted).toLowerCase() !== chainHex) throw Object.assign(new Error('Unrecognized chain'), { code: 4902 });
          return null;
        }
        case 'wallet_addEthereumChain':
          return null;
        default:
          return forward(method, params);
      }
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return provider;
    },
    removeListener(event, fn) {
      const set = listeners.get(event);
      if (set) set.delete(fn);
      return provider;
    },
  };
  window.ethereum = provider;
})();`;
}
