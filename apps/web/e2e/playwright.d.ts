/**
 * Types for the part of the Playwright library the browser journeys use. The library is not a
 * dependency of the workspace: `pnpm e2e` loads the copy installed globally (npm install -g
 * playwright@<version in .github/workflows/ci.yml>), so its own type definitions are not on the
 * compiler's path. These declarations follow the Playwright API for exactly the calls the journeys make.
 */
declare module 'playwright' {
  export interface LaunchOptions {
    readonly headless?: boolean;
    readonly args?: readonly string[];
  }

  export interface ViewportSize {
    readonly width: number;
    readonly height: number;
  }

  export interface BrowserContextOptions {
    readonly viewport?: ViewportSize;
    readonly deviceScaleFactor?: number;
    readonly isMobile?: boolean;
    readonly hasTouch?: boolean;
  }

  export interface Browser {
    newContext(options?: BrowserContextOptions): Promise<BrowserContext>;
    close(): Promise<void>;
  }

  export interface BrowserType {
    launch(options?: LaunchOptions): Promise<Browser>;
    executablePath(): string;
  }

  export const chromium: BrowserType;

  export interface BrowserContext {
    newPage(): Promise<Page>;
    addInitScript(script: string): Promise<void>;
    close(): Promise<void>;
  }

  export interface ConsoleMessage {
    type(): string;
    text(): string;
    location(): { readonly url: string; readonly lineNumber: number; readonly columnNumber: number };
  }

  export interface Request {
    url(): string;
    method(): string;
    failure(): { readonly errorText: string } | null;
  }

  export interface Response {
    url(): string;
    status(): number;
    request(): Request;
  }

  export interface Keyboard {
    press(key: string): Promise<void>;
  }

  export type AriaRole =
    | 'alert'
    | 'banner'
    | 'button'
    | 'cell'
    | 'checkbox'
    | 'columnheader'
    | 'combobox'
    | 'dialog'
    | 'group'
    | 'heading'
    | 'link'
    | 'main'
    | 'menu'
    | 'menuitem'
    | 'menuitemradio'
    | 'navigation'
    | 'option'
    | 'radio'
    | 'region'
    | 'row'
    | 'status'
    | 'tab'
    | 'table'
    | 'tablist'
    | 'textbox';

  export interface RoleOptions {
    readonly name?: string | RegExp;
    readonly exact?: boolean;
    readonly checked?: boolean;
    readonly disabled?: boolean;
    readonly level?: number;
  }

  export interface TextOptions {
    readonly exact?: boolean;
  }

  export interface WaitForOptions {
    readonly state?: 'attached' | 'detached' | 'visible' | 'hidden';
    readonly timeout?: number;
  }

  export interface ActionOptions {
    readonly timeout?: number;
    readonly force?: boolean;
  }

  export interface FilterOptions {
    readonly hasText?: string | RegExp;
    readonly has?: Locator;
  }

  export interface Locator {
    click(options?: ActionOptions): Promise<void>;
    fill(value: string, options?: ActionOptions): Promise<void>;
    check(options?: ActionOptions): Promise<void>;
    selectOption(value: string | { readonly value?: string; readonly label?: string }, options?: ActionOptions): Promise<string[]>;
    isVisible(): Promise<boolean>;
    isEnabled(): Promise<boolean>;
    isDisabled(): Promise<boolean>;
    innerText(options?: ActionOptions): Promise<string>;
    textContent(options?: ActionOptions): Promise<string | null>;
    inputValue(options?: ActionOptions): Promise<string>;
    getAttribute(name: string, options?: ActionOptions): Promise<string | null>;
    count(): Promise<number>;
    first(): Locator;
    last(): Locator;
    nth(index: number): Locator;
    all(): Promise<Locator[]>;
    filter(options: FilterOptions): Locator;
    locator(selector: string): Locator;
    getByRole(role: AriaRole, options?: RoleOptions): Locator;
    getByText(text: string | RegExp, options?: TextOptions): Locator;
    getByLabel(text: string | RegExp, options?: TextOptions): Locator;
    getByTestId(testId: string | RegExp): Locator;
    waitFor(options?: WaitForOptions): Promise<void>;
    scrollIntoViewIfNeeded(options?: ActionOptions): Promise<void>;
  }

  export interface GotoOptions {
    readonly waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' | 'commit';
    readonly timeout?: number;
  }

  export interface ScreenshotOptions {
    readonly path: string;
    readonly fullPage?: boolean;
  }

  export interface Page {
    goto(url: string, options?: GotoOptions): Promise<Response | null>;
    reload(options?: GotoOptions): Promise<Response | null>;
    url(): string;
    waitForLoadState(state?: 'load' | 'domcontentloaded' | 'networkidle', options?: { readonly timeout?: number }): Promise<void>;
    waitForFunction<A>(fn: (arg: A) => boolean, arg: A, options?: { readonly timeout?: number; readonly polling?: number | 'raf' }): Promise<unknown>;
    waitForTimeout(ms: number): Promise<void>;
    evaluate<R>(fn: () => R): Promise<R>;
    evaluate<R, A>(fn: (arg: A) => R, arg: A): Promise<R>;
    locator(selector: string): Locator;
    getByRole(role: AriaRole, options?: RoleOptions): Locator;
    getByText(text: string | RegExp, options?: TextOptions): Locator;
    getByLabel(text: string | RegExp, options?: TextOptions): Locator;
    getByTestId(testId: string | RegExp): Locator;
    screenshot(options: ScreenshotOptions): Promise<Buffer>;
    content(): Promise<string>;
    setViewportSize(size: ViewportSize): Promise<void>;
    viewportSize(): ViewportSize | null;
    on(event: 'console', listener: (message: ConsoleMessage) => void): Page;
    on(event: 'pageerror', listener: (error: Error) => void): Page;
    on(event: 'requestfailed', listener: (request: Request) => void): Page;
    on(event: 'response', listener: (response: Response) => void): Page;
    readonly keyboard: Keyboard;
    close(): Promise<void>;
  }
}
