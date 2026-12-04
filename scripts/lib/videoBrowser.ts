/**
 * The part of the Playwright library the demo recorder uses, typed here because the library is not a
 * dependency of the workspace: `pnpm demo:video` loads the copy `pnpm e2e` uses (scripts/lib/e2eCli.ts
 * findPlaywright), installed globally. These follow the Playwright API for exactly the calls made.
 */
import { createRequire } from 'node:module';

export type Role =
  | 'button'
  | 'cell'
  | 'combobox'
  | 'group'
  | 'heading'
  | 'link'
  | 'menu'
  | 'menuitem'
  | 'menuitemradio'
  | 'navigation'
  | 'region'
  | 'row'
  | 'tab'
  | 'table'
  | 'textbox';

export interface RoleOptions {
  readonly name?: string | RegExp;
  readonly exact?: boolean;
  readonly level?: number;
}

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Locator {
  click(options?: { readonly timeout?: number; readonly force?: boolean }): Promise<void>;
  fill(value: string, options?: { readonly timeout?: number }): Promise<void>;
  pressSequentially(text: string, options?: { readonly delay?: number; readonly timeout?: number }): Promise<void>;
  selectOption(value: string, options?: { readonly timeout?: number }): Promise<string[]>;
  boundingBox(options?: { readonly timeout?: number }): Promise<Box | null>;
  scrollIntoViewIfNeeded(options?: { readonly timeout?: number }): Promise<void>;
  waitFor(options?: { readonly state?: 'attached' | 'detached' | 'visible' | 'hidden'; readonly timeout?: number }): Promise<void>;
  isVisible(): Promise<boolean>;
  isEnabled(): Promise<boolean>;
  count(): Promise<number>;
  innerText(options?: { readonly timeout?: number }): Promise<string>;
  inputValue(options?: { readonly timeout?: number }): Promise<string>;
  first(): Locator;
  last(): Locator;
  nth(index: number): Locator;
  filter(options: { readonly hasText?: string | RegExp; readonly has?: Locator }): Locator;
  locator(selector: string): Locator;
  getByRole(role: Role, options?: RoleOptions): Locator;
  getByText(text: string | RegExp, options?: { readonly exact?: boolean }): Locator;
  getByLabel(text: string | RegExp, options?: { readonly exact?: boolean }): Locator;
  getByTestId(testId: string): Locator;
}

export interface Video {
  path(): Promise<string>;
  saveAs(path: string): Promise<void>;
  delete(): Promise<void>;
}

export interface Page {
  goto(url: string, options?: { readonly waitUntil?: 'load' | 'domcontentloaded' | 'commit'; readonly timeout?: number }): Promise<unknown>;
  url(): string;
  waitForFunction<A>(fn: (arg: A) => boolean, arg: A, options?: { readonly timeout?: number; readonly polling?: number | 'raf' }): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  evaluate<R>(fn: () => R | Promise<R>): Promise<R>;
  evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R>;
  locator(selector: string): Locator;
  getByRole(role: Role, options?: RoleOptions): Locator;
  getByText(text: string | RegExp, options?: { readonly exact?: boolean }): Locator;
  getByLabel(text: string | RegExp, options?: { readonly exact?: boolean }): Locator;
  getByTestId(testId: string): Locator;
  screenshot(options: { readonly path: string; readonly fullPage?: boolean }): Promise<unknown>;
  video(): Video | null;
  on(event: 'console', listener: (message: { type(): string; text(): string }) => void): unknown;
  on(event: 'pageerror', listener: (error: Error) => void): unknown;
  close(): Promise<void>;
}

export interface BrowserContext {
  newPage(): Promise<Page>;
  addInitScript(script: string): Promise<void>;
  close(): Promise<void>;
}

export interface Browser {
  newContext(options: {
    readonly viewport: { readonly width: number; readonly height: number };
    readonly deviceScaleFactor?: number;
    readonly colorScheme?: 'light' | 'dark';
    readonly reducedMotion?: 'reduce' | 'no-preference';
    readonly recordVideo?: { readonly dir: string; readonly size: { readonly width: number; readonly height: number } };
  }): Promise<BrowserContext>;
  close(): Promise<void>;
}

export interface Playwright {
  readonly chromium: {
    launch(options?: { readonly headless?: boolean; readonly args?: readonly string[] }): Promise<Browser>;
    executablePath(): string;
  };
}

/** The library at `entry` (findPlaywright's result). */
export function loadPlaywright(entry: string): Playwright {
  return createRequire(entry)(entry) as Playwright;
}

/** A regular expression that matches `text` literally. */
export const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
