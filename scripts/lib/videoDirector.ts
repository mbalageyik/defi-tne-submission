/**
 * The demo recorder's camera operator. The browser records all the time; the director decides which
 * stretches of that recording the video keeps ("rolling") and which it cuts (page loads, the chain and
 * services catching up), and keeps the clock of the final video: kept time is video time. It moves the
 * overlay's cursor to what it clicks, scrolls smoothly, shows each caption long enough to read it,
 * holds each shot until the end of its slot in the shot list and notes where its still is.
 *
 * Elements are found by data-testid and accessible role and name only (as the e2e journeys do), so the
 * recorder follows a redesign of the app that keeps them.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from './videoBrowser.js';
import { escapeRegExp } from './videoBrowser.js';
import type { EndCard, OverlayApi, OverlayMetrics, OverlayRect } from './videoOverlay.js';
import { readingMs, spansDuration, type Span } from './videoTimeline.js';

declare global {
  interface Window {
    __tneVideo?: OverlayApi;
  }
}

/** A shot of the shot list as the director runs it. */
export interface ShotSpec {
  readonly id: string;
  readonly title: string;
  /** Its slot in the video, seconds from the start (docs/DEMO-SCRIPT.md's time codes). */
  readonly start: number;
  readonly end: number;
  /** The chapter line of its captions, e.g. "02 · Provide". */
  readonly kicker: string;
}

/** A caption with its times in the video (ms). */
export interface CaptionEvent {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

/** A shot as recorded: its times in the video (ms) and where its still is. */
export interface ShotRecord {
  readonly id: string;
  readonly title: string;
  readonly start: number;
  readonly end: number;
  readonly targetMs: number;
  readonly stillAt: number;
}

export interface DirectorOptions {
  readonly page: Page;
  readonly log: (line: string) => void;
  /** Where a failed step leaves a screenshot. */
  readonly debugDir: string;
}

/** Room the lower-third caption takes at the bottom left of the frame, in viewport pixels. */
const CAPTION_BAND = 250;
/** Right edge of the caption box (things right of it are never covered). */
const CAPTION_RIGHT = 1330;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export class Director {
  readonly page: Page;
  private readonly log: (line: string) => void;
  private readonly debugDir: string;
  private readonly spans: Span[] = [];
  private openedAt: number | undefined;
  private current: { text: string; shownAt: number; readMs: number } | undefined;
  private pendingChapter: string | undefined;
  private cursor = { x: 1560, y: 640 };
  private stillAt: number | undefined;
  private slotEnd: number | undefined;
  readonly captions: CaptionEvent[] = [];
  readonly shots: ShotRecord[] = [];
  readonly warnings: string[] = [];

  constructor(options: DirectorOptions) {
    this.page = options.page;
    this.log = options.log;
    this.debugDir = options.debugDir;
  }

  // ── the clock ────────────────────────────────────────────────────────────────────────

  /** Video time so far (ms): everything kept, the stretch rolling now included. */
  now(): number {
    return spansDuration(this.spans) + (this.openedAt === undefined ? 0 : Date.now() - this.openedAt);
  }

  get rolling(): boolean {
    return this.openedAt !== undefined;
  }

  /** Starts keeping what the browser records. */
  roll(): void {
    this.openedAt ??= Date.now();
  }

  /** Stops keeping it (a cut). */
  cut(): void {
    if (this.openedAt === undefined) return;
    this.spans.push({ start: this.openedAt, end: Date.now() });
    this.openedAt = undefined;
  }

  /** Runs `fn` with the camera off: none of it is in the video. */
  async offCamera<T>(fn: () => Promise<T>): Promise<T> {
    const was = this.rolling;
    this.cut();
    try {
      return await fn();
    } finally {
      if (was) this.roll();
    }
  }

  /** The kept stretches of the recording (wall-clock ms). */
  keptSpans(): Span[] {
    return this.openedAt === undefined ? [...this.spans] : [...this.spans, { start: this.openedAt, end: Date.now() }];
  }

  /** Stops rolling and closes the caption track. */
  finish(): void {
    this.closeCaption();
    this.cut();
  }

  async hold(ms: number): Promise<void> {
    if (ms > 0) await this.page.waitForTimeout(Math.round(ms));
  }

  // ── captions and shots ───────────────────────────────────────────────────────────────

  private async api<A, R>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R> {
    return this.page.evaluate(fn, arg);
  }

  private closeCaption(): void {
    if (!this.current) return;
    this.captions.push({ text: this.current.text, start: this.current.shownAt, end: this.now() });
    this.current = undefined;
  }

  /** Waits until the caption on screen has been up long enough to read. */
  async readOut(): Promise<void> {
    if (!this.current) return;
    const left = this.current.shownAt + this.current.readMs - this.now();
    if (left > 0) await this.hold(left);
  }

  /** Shows a caption once the one before has been read; it then stays up at least as long as it takes to read. */
  async say(text: string, options: { readonly minMs?: number } = {}): Promise<void> {
    await this.readOut();
    const chapter = this.pendingChapter;
    this.pendingChapter = undefined;
    await this.api(({ chapter, text }) => {
      if (chapter !== undefined) window.__tneVideo!.setChapter(chapter);
      window.__tneVideo!.caption(text);
    }, { chapter, text });
    this.closeCaption();
    this.current = { text, shownAt: this.now(), readMs: Math.max(options.minMs ?? 0, readingMs(text)) };
  }

  /** Takes the caption down (the next say() brings the lower third back). */
  async hideCaption(): Promise<void> {
    await this.api(() => window.__tneVideo!.caption(null), undefined);
    this.closeCaption();
  }

  /** Marks the current shot's still: this moment plus `afterMs`, once a caption that just changed has faded in. */
  still(afterMs = 700): void {
    this.stillAt = this.now() + afterMs;
  }

  /**
   * Whether the current shot still has room for `text`: the caption on screen read out, then `text`
   * for its reading time, plus `extraMs`.
   */
  fits(text: string, extraMs = 0): boolean {
    if (this.slotEnd === undefined) return true;
    const now = this.now();
    const free = this.current ? Math.max(now, this.current.shownAt + this.current.readMs) : now;
    return free + readingMs(text) + extraMs <= this.slotEnd;
  }

  /**
   * Runs a shot and holds its last frame until the end of its slot, so every shot starts on its time
   * code; a shot that runs past its slot is reported (the next one then catches up from its own slack).
   */
  async shot(spec: ShotSpec, body: () => Promise<void>): Promise<void> {
    this.pendingChapter = spec.kicker;
    this.stillAt = undefined;
    this.slotEnd = spec.end * 1_000;
    const start = this.now();
    this.log(`shot ${spec.id} (${spec.title}) at ${(start / 1_000).toFixed(1)} s, slot ${spec.start}–${spec.end} s`);
    await body();
    await this.readOut();
    const over = this.now() - this.slotEnd;
    if (over < 0) await this.hold(-over);
    else if (over > 250) {
      const note = `shot ${spec.id} ended ${(over / 1_000).toFixed(1)} s after its slot (${spec.start}–${spec.end} s)`;
      this.warnings.push(note);
      this.log(note);
    }
    const end = this.now();
    this.slotEnd = undefined;
    const stillAt = Math.min(this.stillAt ?? (start + end) / 2, end - 100);
    this.shots.push({ id: spec.id, title: spec.title, start, end, targetMs: (spec.end - spec.start) * 1_000, stillAt });
  }

  /** Runs a step; when it fails, leaves a screenshot in the debug directory and names the step. */
  async step<T>(name: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      mkdirSync(this.debugDir, { recursive: true });
      const file = join(this.debugDir, `${name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'step'}.png`);
      await this.page.screenshot({ path: file, fullPage: false }).catch(() => undefined);
      writeFileSync(`${file}.txt`, `url: ${this.page.url()}\n${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
      throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}\n  screenshot: ${file}`, { cause: error });
    }
  }

  // ── the page ─────────────────────────────────────────────────────────────────────────

  /** Waits until the app has read the chain: no "Reading chain…" left, nothing busy. */
  async settle(timeoutMs = 45_000): Promise<void> {
    await this.page.waitForFunction(
      () => !document.body.innerText.includes('Reading chain') && document.querySelectorAll('[aria-busy="true"]').length === 0 && document.querySelector('main, #root') !== null,
      undefined,
      { timeout: timeoutMs, polling: 100 },
    );
    await this.page.waitForTimeout(250);
  }

  /** Waits until the page stops growing or shrinking (late sections, tables filling in), at most `timeoutMs`. */
  async stable(timeoutMs = 5_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let last = -1;
    let since = Date.now();
    while (Date.now() < deadline) {
      const h = await this.page.evaluate(() => document.documentElement.scrollHeight);
      if (h !== last) {
        last = h;
        since = Date.now();
      } else if (Date.now() - since >= 500) return;
      await this.page.waitForTimeout(100);
    }
  }

  async metrics(): Promise<OverlayMetrics> {
    return this.api(() => window.__tneVideo!.metrics(), undefined);
  }

  private async scrollWindow(y: number, ms?: number): Promise<void> {
    const m = await this.metrics();
    const to = clamp(Math.round(y), 0, m.maxScroll);
    const distance = Math.abs(to - m.scrollY);
    if (distance < 2) return;
    const duration = ms ?? clamp(380 + distance * 0.4, 480, 1_300);
    // a highlight is drawn where its element was: it goes before the page moves
    await this.api(({ to, duration }) => {
      window.__tneVideo!.highlight(null);
      return window.__tneVideo!.scrollTo(to, duration);
    }, { to, duration });
    await this.hold(60);
  }

  /**
   * Scrolls smoothly so the top of `target` sits just below the header (plus `offset`). New content
   * comes with a new caption, so this first lets the caption on screen be read, unless `during` (the
   * scroll belongs to the caption on screen).
   */
  async scrollTo(target: Locator, options: { readonly offset?: number; readonly ms?: number; readonly during?: boolean } = {}): Promise<void> {
    if (!options.during) await this.readOut();
    await target.waitFor({ state: 'visible', timeout: 30_000 });
    const box = await target.boundingBox();
    if (!box) throw new Error('nothing to scroll to: the element has no box');
    const m = await this.metrics();
    await this.scrollWindow(m.scrollY + box.y - (m.headerBottom + 28 + (options.offset ?? 0)), options.ms);
  }

  /** Scrolls smoothly by `dy` pixels (part of the caption on screen). */
  async scrollBy(dy: number, ms?: number): Promise<void> {
    const m = await this.metrics();
    await this.scrollWindow(m.scrollY + dy, ms);
  }

  /** Scrolls only when `target` is not comfortably in view (under the header, clear of the caption). */
  async reveal(target: Locator): Promise<OverlayRect> {
    await target.waitFor({ state: 'visible', timeout: 30_000 });
    let box = await target.boundingBox();
    if (!box) throw new Error('the element has no box');
    const m = await this.metrics();
    // the header stays put when the page scrolls: what is in it is always in view
    if (box.y + box.height <= m.headerBottom + 2) return box;
    const top = m.headerBottom + 16;
    const bottom = box.x < CAPTION_RIGHT ? m.height - CAPTION_BAND : m.height - 40;
    if (box.y < top || box.y + box.height > bottom) {
      const room = bottom - top;
      const want = box.height < room ? top + (room - box.height) * 0.4 : top;
      await this.scrollWindow(m.scrollY + box.y - want);
      box = await target.boundingBox();
      if (!box) throw new Error('the element has no box');
    }
    return box;
  }

  /**
   * Draws the highlight around `target` for `ms` (0: until the next one), the cursor pointing at it from
   * its right (or from below, when it is as wide as the page).
   */
  async highlight(target: Locator, ms = 1_600, options: { readonly point?: boolean } = {}): Promise<void> {
    const box = await this.reveal(target);
    if (options.point !== false) {
      const m = await this.metrics();
      const right = box.x + box.width + 22;
      if (right + 60 < m.width) await this.cursorTo(Math.round(right), Math.round(box.y + Math.min(box.height / 2, 24)));
      else await this.cursorTo(Math.round(box.x + Math.min(box.width * 0.3, 260)), Math.round(box.y + box.height + 16));
    }
    const again = await target.boundingBox();
    await this.api(({ box, ms }) => window.__tneVideo!.highlight(box, ms), { box: again ?? box, ms });
  }

  async clearHighlight(): Promise<void> {
    await this.api(() => window.__tneVideo!.highlight(null), undefined);
  }

  /** Glides the cursor to a point. */
  async cursorTo(x: number, y: number): Promise<void> {
    const distance = Math.hypot(x - this.cursor.x, y - this.cursor.y);
    const ms = Math.round(clamp(260 + distance * 0.42, 340, 900));
    this.cursor = { x, y };
    await this.api(({ x, y, ms }) => window.__tneVideo!.cursorTo(x, y, ms), { x, y, ms });
  }

  /** Puts the cursor somewhere without moving it on camera (before rolling). */
  async placeCursor(x: number, y: number): Promise<void> {
    this.cursor = { x, y };
    await this.api(({ x, y }) => window.__tneVideo!.cursorTo(x, y, 0), { x, y });
  }

  /** Moves the cursor onto `target` (scrolling it into view first) and gives back the point. */
  async pointAt(target: Locator, options: { readonly reveal?: boolean } = {}): Promise<{ x: number; y: number; box: OverlayRect }> {
    let box: OverlayRect | null;
    if (options.reveal === false) {
      await target.waitFor({ state: 'visible', timeout: 30_000 });
      box = await target.boundingBox();
    } else box = await this.reveal(target);
    if (!box) throw new Error('the element has no box');
    const x = Math.round(box.x + Math.min(box.width / 2, 160));
    const y = Math.round(box.y + box.height / 2);
    await this.cursorTo(x, y);
    return { x, y, box };
  }

  /** Clicks `target` the way a person would: the cursor glides there, a ripple marks the click. */
  async click(target: Locator, options: { readonly reveal?: boolean; readonly highlight?: boolean; readonly after?: number } = {}): Promise<void> {
    const { x, y, box } = await this.pointAt(target, options.reveal === undefined ? {} : { reveal: options.reveal });
    await this.api(({ x, y, box, hl }) => {
      window.__tneVideo!.press(x, y);
      if (hl) window.__tneVideo!.highlight(box, 450);
    }, { x, y, box, hl: options.highlight ?? false });
    await target.click({ timeout: 15_000 });
    await this.hold(options.after ?? 200);
  }

  /** Types into a field: clicks it, clears it and types `text` key by key. */
  async type(target: Locator, text: string): Promise<void> {
    await this.click(target, { after: 120 });
    await target.fill('');
    await target.pressSequentially(text, { delay: 120 });
    await this.hold(250);
  }

  /** Picks an option of a <select> (the cursor points at it; native pickers are not drawn). */
  async select(target: Locator, value: string): Promise<void> {
    const { x, y } = await this.pointAt(target);
    await this.api(({ x, y }) => window.__tneVideo!.press(x, y), { x, y });
    await target.selectOption(value, { timeout: 15_000 });
    await this.hold(300);
  }

  /**
   * A cut behind a curtain: the page fades to the background colour (with `label`, if any, held long
   * enough to read), `fn` runs off camera, and the curtain lifts on the result.
   */
  async dip<T>(fn: () => Promise<T>, label?: string, options: { readonly during?: boolean } = {}): Promise<T> {
    if (!options.during) await this.readOut();
    if (label) await this.hideCaption();
    await this.api(({ label }) => {
      window.__tneVideo!.highlight(null);
      return window.__tneVideo!.curtain(1, 180, label);
    }, { label: label ?? '' });
    const labelAt = this.now();
    if (label) await this.hold(readingMs(label, { minMs: 1_100, cps: 22 }));
    const result = await this.offCamera(fn);
    await this.hold(60);
    // the label is on-screen text too: it goes into the caption track
    if (label) this.captions.push({ text: label, start: labelAt, end: this.now() });
    await this.api(() => window.__tneVideo!.curtain(0, 240), undefined);
    return result;
  }

  /**
   * Follows a link of the app: click, then the new page appears once it has read the chain and its
   * layout has settled. A new page comes with a new caption, so the caption on screen is read first,
   * unless `during` (the click belongs to it).
   */
  async follow(link: Locator, ready?: () => Promise<void>, options: { readonly during?: boolean } = {}): Promise<void> {
    if (!options.during) await this.readOut();
    // a page under the header's "More" panel: open the panel first, as a visitor does
    if (!(await link.isVisible())) {
      const more = this.page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'More', exact: true }).first();
      if (await more.isVisible()) {
        await more.click();
        await link.waitFor({ state: 'visible', timeout: 5_000 });
        await this.hold(300);
      }
    }
    const { x, y } = await this.pointAt(link);
    // the curtain starts with the click, so the new route's loading state is never seen
    await this.api(({ x, y }) => {
      window.__tneVideo!.press(x, y);
      window.__tneVideo!.highlight(null);
      void window.__tneVideo!.curtain(1, 200);
    }, { x, y });
    await this.hold(120);
    await link.click({ timeout: 15_000 });
    await this.hold(120);
    await this.offCamera(async () => {
      await this.settle();
      if (ready) await ready();
      await this.stable();
    });
    await this.hold(60);
    await this.api(() => window.__tneVideo!.curtain(0, 240), undefined);
  }

  /** The main navigation's link to a page. */
  nav(label: string): Locator {
    return this.page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: label, exact: true }).first();
  }

  /** Acts as a demo account through the account menu ("Act as…"), as a visitor of the local devnet does. */
  async actAs(name: string): Promise<void> {
    const menu = this.page.getByTestId('account-menu').first();
    await this.click(menu, { after: 380 });
    const item = this.page.getByRole('menuitemradio', { name: new RegExp(`^${escapeRegExp(name)}(?:\\s|$)`) }).first();
    await item.scrollIntoViewIfNeeded({ timeout: 10_000 });
    await this.hold(200);
    await this.click(item, { reveal: false, after: 150 });
    await menu.getByText(name, { exact: true }).waitFor({ timeout: 15_000 });
    await this.offCamera(() => this.settle());
  }

  /** The header's fast-forward: +1 h of chain time (the keeper's time travel on the local devnet). */
  fastForward(label = /1 h/): Locator {
    return this.page.getByRole('group', { name: /Fast-forward/ }).first().getByRole('button', { name: label }).first();
  }

  /** The closing card, over everything; the cursor leaves. */
  async endCard(card: EndCard): Promise<void> {
    await this.api(({ card }) => {
      window.__tneVideo!.cursorShow(false);
      window.__tneVideo!.caption(null);
      return window.__tneVideo!.endCard(card);
    }, { card });
    this.closeCaption();
  }
}
