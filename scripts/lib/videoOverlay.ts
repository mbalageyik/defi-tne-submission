/**
 * What the demo recorder draws over the web app: a cursor that glides to what is clicked and a ripple
 * where it clicks, a highlight around what a caption talks about, the lower-third captions (chapter,
 * a standing "demo data" note, the caption), a curtain for cuts and the closing card. It is plain
 * JavaScript text for Playwright's addInitScript (like the e2e test wallet), installed in a shadow root
 * on <html>, outside the app's DOM and styles, so the app is not touched and nothing can click it.
 *
 * It also scales the app with CSS zoom on <body>: a 1920x1080 viewport at zoom 4/3 lays the app out as
 * a 1440 px wide desktop and records it at full resolution with larger text. The overlay itself is not
 * zoomed: its coordinates are viewport pixels, the same ones Playwright's bounding boxes use.
 *
 * The recorder drives it through `window.__tneVideo` (see OverlayApi).
 */

export interface OverlayOptions {
  /** CSS zoom of the app (1 = none). */
  readonly zoom: number;
  /** Shown on the right of every caption's chapter line. */
  readonly note: string;
}

export interface OverlayRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface OverlayMetrics {
  readonly scrollY: number;
  readonly maxScroll: number;
  readonly width: number;
  readonly height: number;
  /** Bottom edge of the app's header (it stays on screen when the page scrolls). */
  readonly headerBottom: number;
  /** Widest content minus the viewport: > 0 when the zoomed app overflows sideways. */
  readonly overflowX: number;
}

export interface EndCard {
  readonly title: string;
  readonly lines: readonly string[];
  /** Image shown above the title (resolved from the page's address). */
  readonly logo?: string;
}

/** `window.__tneVideo`, as the recorder calls it through page.evaluate. */
export interface OverlayApi {
  install(): void;
  setChapter(text: string): void;
  caption(text: string | null): void;
  cursorTo(x: number, y: number, ms: number): Promise<void>;
  cursorShow(on: boolean): void;
  press(x: number, y: number): void;
  highlight(rect: OverlayRect | null, ms?: number): void;
  curtain(opacity: number, ms: number, label?: string): Promise<void>;
  /** Shows (or hides) the sync marker; resolves with the wall-clock time of the first frame that shows it. */
  marker(on: boolean): Promise<number>;
  endCard(card: EndCard | null): Promise<void>;
  scrollTo(y: number, ms: number): Promise<void>;
  setZoom(zoom: number): void;
  metrics(): OverlayMetrics;
}

/** The overlay as a script for addInitScript (plain JavaScript: nothing transpiled reaches the page). */
export function overlayScript(options: OverlayOptions): string {
  return `(() => {
  if (window.__tneVideo) return;
  const opts = ${JSON.stringify(options)};
  const zoomStyle = document.createElement('style');
  zoomStyle.setAttribute('data-tne-video', 'zoom');
  const setZoom = (z) => { zoomStyle.textContent = z && z !== 1 ? 'body { zoom: ' + z + ' !important; }' : ''; };
  setZoom(opts.zoom);
  const addZoom = () => { if (!zoomStyle.isConnected && document.documentElement) document.documentElement.appendChild(zoomStyle); };
  addZoom();

  const CSS = \`
    :host { all: initial; }
    * { box-sizing: border-box; }
    .layer { position: fixed; inset: 0; pointer-events: none; }
    .curtain { background: var(--tv-paper); opacity: 0; display: flex; align-items: center; justify-content: center; }
    .curtain__label { font: 500 30px/1.3 var(--tv-mono); letter-spacing: .06em; text-transform: uppercase; color: var(--tv-ink); text-align: center; padding: 0 160px; }
    .hl { position: fixed; border: 3px solid var(--tv-signal); border-radius: 10px; box-shadow: 0 0 0 6px var(--tv-signal-wash), 0 10px 30px rgba(0,0,0,.12); opacity: 0; transition: opacity 180ms ease; }
    .hl.is-on { opacity: 1; }
    .ripple { position: fixed; width: 64px; height: 64px; margin: -32px 0 0 -32px; border-radius: 50%; border: 4px solid var(--tv-signal); opacity: 0; }
    .lower { position: fixed; left: 80px; bottom: 40px; max-width: 1240px; display: flex; opacity: 0; transform: translateY(14px); transition: opacity 260ms ease, transform 260ms ease; background: var(--tv-night); border-radius: 6px; box-shadow: 0 18px 50px rgba(3,10,12,.35); overflow: hidden; }
    .lower.is-on { opacity: .96; transform: none; }
    .lower__bar { width: 8px; flex: none; background: var(--tv-signal); }
    .lower__body { padding: 16px 30px 20px 24px; min-width: 520px; }
    .lower__kicker { display: flex; gap: 28px; justify-content: space-between; font: 500 17px/1.2 var(--tv-mono); letter-spacing: .1em; text-transform: uppercase; color: var(--tv-night-ink-2); margin-bottom: 8px; }
    .lower__chapter { color: var(--tv-signal-night); }
    .lower__text { font: 500 35px/1.28 var(--tv-sans); color: var(--tv-night-ink); transition: opacity 160ms ease; }
    .lower__text.is-swapping { opacity: 0; }
    .cursor { position: fixed; left: 0; top: 0; width: 34px; height: 34px; transform: translate(-200px, -200px); will-change: transform; filter: drop-shadow(0 3px 6px rgba(0,0,0,.35)); opacity: 1; transition-property: transform; }
    .cursor.is-hidden { opacity: 0; }
    .cursor svg { display: block; width: 34px; height: 34px; transform-origin: 3px 3px; transition: transform 120ms ease; }
    .cursor.is-down svg { transform: scale(.86); }
    .marker { position: fixed; left: 0; top: 0; width: 64px; height: 64px; background: #ff00ff; display: none; }
    .marker.is-on { display: block; }
    .end { background: var(--tv-paper); opacity: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 26px; text-align: center; transition: opacity 420ms ease; }
    .end.is-on { opacity: 1; }
    .end img { height: 72px; }
    .end__title { font: 600 64px/1.1 var(--tv-display); color: var(--tv-ink); letter-spacing: -.01em; max-width: 1500px; }
    .end__line { font: 500 26px/1.4 var(--tv-mono); color: var(--tv-ink-2); letter-spacing: .04em; }
  \`;

  let host = null;
  let root = null;
  const el = {};
  const state = { chapter: '', caption: null, cursor: { x: -200, y: -200 }, swap: 0 };
  const cssVar = (name, fallback) => {
    try {
      const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
      return v || fallback;
    } catch (e) {
      return fallback;
    }
  };
  const theme = () => {
    if (!host) return;
    const bodyFont = document.body ? getComputedStyle(document.body).fontFamily : '';
    const sans = cssVar('--font-sans', bodyFont || 'system-ui, sans-serif');
    const vars = {
      '--tv-sans': sans,
      '--tv-display': cssVar('--font-display', sans),
      '--tv-mono': cssVar('--font-mono', 'ui-monospace, Menlo, Consolas, monospace'),
      '--tv-paper': cssVar('--color-paper', '#f3f5f5'),
      '--tv-ink': cssVar('--color-ink', '#0b1519'),
      '--tv-ink-2': cssVar('--color-ink-2', '#3f5058'),
      '--tv-night': cssVar('--color-night', '#0a1316'),
      '--tv-night-ink': cssVar('--color-night-ink', '#eef3f4'),
      '--tv-night-ink-2': cssVar('--color-night-ink-2', '#a7b6bb'),
      '--tv-signal': cssVar('--color-magenta', '#c8106f'),
      '--tv-signal-night': cssVar('--color-magenta-night', '#ff4fa3'),
      '--tv-signal-wash': 'rgba(200, 16, 111, .14)',
    };
    for (const [k, v] of Object.entries(vars)) host.style.setProperty(k, v);
  };
  const CURSOR_SVG = '<svg viewBox="0 0 34 34" xmlns="http://www.w3.org/2000/svg"><path d="M3 2.5 L3 27 L9.6 20.6 L14.2 31 L18.6 29 L14.1 18.9 L23.4 18.9 Z" fill="#ffffff" stroke="#0b1519" stroke-width="2.2" stroke-linejoin="round"/></svg>';

  const install = () => {
    if (host && host.isConnected) return;
    host = document.createElement('div');
    host.id = 'tne-video-overlay';
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;zoom:1;contain:strict;';
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML =
      '<style>' + CSS + '</style>' +
      '<div class="hl"></div>' +
      '<div class="ripple"></div>' +
      '<div class="layer curtain"><div class="curtain__label"></div></div>' +
      '<div class="lower"><div class="lower__bar"></div><div class="lower__body"><div class="lower__kicker"><span class="lower__chapter"></span><span class="lower__note"></span></div><div class="lower__text"></div></div></div>' +
      '<div class="layer end"></div>' +
      '<div class="cursor">' + CURSOR_SVG + '</div>' +
      '<div class="marker"></div>';
    document.documentElement.appendChild(host);
    for (const k of ['curtain', 'hl', 'ripple', 'lower', 'end', 'cursor', 'marker']) el[k] = root.querySelector('.' + k);
    el.curtainLabel = root.querySelector('.curtain__label');
    el.chapter = root.querySelector('.lower__chapter');
    el.note = root.querySelector('.lower__note');
    el.text = root.querySelector('.lower__text');
    el.note.textContent = opts.note;
    el.chapter.textContent = state.chapter;
    if (state.caption !== null) {
      el.text.textContent = state.caption;
      el.lower.classList.add('is-on');
    }
    el.cursor.style.transform = tip(state.cursor.x, state.cursor.y);
    theme();
  };
  const ready = () => { addZoom(); install(); theme(); };
  // the arrow's tip sits 3 px in from the corner of its box
  const tip = (x, y) => 'translate(' + (x - 3) + 'px, ' + (y - 2) + 'px)';
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  const api = {
    install: ready,
    setZoom,
    setChapter(text) {
      ready();
      state.chapter = text;
      el.chapter.textContent = text;
    },
    caption(text) {
      ready();
      const swap = ++state.swap;
      if (text === null) {
        state.caption = null;
        el.lower.classList.remove('is-on');
        return;
      }
      const was = state.caption;
      state.caption = text;
      if (was === null || !el.lower.classList.contains('is-on')) {
        el.text.classList.remove('is-swapping');
        el.text.textContent = text;
        el.lower.classList.add('is-on');
        return;
      }
      if (was === text) return;
      el.text.classList.add('is-swapping');
      setTimeout(() => {
        if (swap !== state.swap) return;
        el.text.textContent = text;
        el.text.classList.remove('is-swapping');
      }, 170);
    },
    async cursorTo(x, y, ms) {
      ready();
      el.cursor.classList.remove('is-hidden');
      el.cursor.style.transitionDuration = Math.max(0, ms) + 'ms';
      el.cursor.style.transitionTimingFunction = 'cubic-bezier(.42, 0, .2, 1)';
      el.cursor.style.transform = tip(x, y);
      state.cursor = { x, y };
      await wait(ms + 30);
    },
    cursorShow(on) {
      ready();
      el.cursor.classList.toggle('is-hidden', !on);
    },
    press(x, y) {
      ready();
      el.cursor.classList.add('is-down');
      setTimeout(() => el.cursor.classList.remove('is-down'), 170);
      el.ripple.style.left = x + 'px';
      el.ripple.style.top = y + 'px';
      el.ripple.animate(
        [
          { transform: 'scale(.25)', opacity: 0.95 },
          { transform: 'scale(1.35)', opacity: 0 },
        ],
        { duration: 560, easing: 'cubic-bezier(.2, .7, .3, 1)' },
      );
    },
    highlight(rect, ms) {
      ready();
      if (!rect) {
        el.hl.classList.remove('is-on');
        return;
      }
      const pad = 8;
      el.hl.style.left = rect.x - pad + 'px';
      el.hl.style.top = rect.y - pad + 'px';
      el.hl.style.width = rect.width + pad * 2 + 'px';
      el.hl.style.height = rect.height + pad * 2 + 'px';
      el.hl.classList.add('is-on');
      const token = (el.hl.dataset.token = String(Math.random()));
      if (ms) setTimeout(() => { if (el.hl.dataset.token === token) el.hl.classList.remove('is-on'); }, ms);
    },
    async curtain(opacity, ms, label) {
      ready();
      el.curtainLabel.textContent = label || '';
      el.curtain.style.transition = 'opacity ' + Math.max(0, ms) + 'ms ease';
      el.curtain.style.opacity = String(opacity);
      await wait(ms + 30);
    },
    marker(on) {
      ready();
      el.marker.classList.toggle('is-on', on);
      // the time of the frame that first shows it: after the next paint
      return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(Date.now()))));
    },
    async endCard(card) {
      ready();
      if (!card) {
        el.end.classList.remove('is-on');
        await wait(450);
        return;
      }
      el.end.textContent = '';
      if (card.logo) {
        const img = document.createElement('img');
        img.alt = '';
        img.src = new URL(card.logo, location.href).href;
        img.onerror = () => img.remove();
        el.end.appendChild(img);
      }
      const title = document.createElement('div');
      title.className = 'end__title';
      title.textContent = card.title;
      el.end.appendChild(title);
      for (const line of card.lines) {
        const d = document.createElement('div');
        d.className = 'end__line';
        d.textContent = line;
        el.end.appendChild(d);
      }
      el.end.classList.add('is-on');
      await wait(450);
    },
    scrollTo(y, ms) {
      const se = document.scrollingElement || document.documentElement;
      const from = se.scrollTop;
      const to = Math.max(0, Math.min(y, se.scrollHeight - innerHeight));
      if (Math.abs(to - from) < 1 || ms <= 0) {
        se.scrollTop = to;
        return Promise.resolve();
      }
      const ease = (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
      return new Promise((resolve) => {
        const t0 = performance.now();
        const step = (now) => {
          const k = Math.min(1, (now - t0) / ms);
          se.scrollTop = from + (to - from) * ease(k);
          if (k < 1) requestAnimationFrame(step);
          else resolve();
        };
        requestAnimationFrame(step);
      });
    },
    metrics() {
      const se = document.scrollingElement || document.documentElement;
      const header = document.querySelector('header');
      const hb = header ? header.getBoundingClientRect() : null;
      const sticky = hb && hb.top <= 1 && hb.bottom > 0 ? hb.bottom : 0;
      return {
        scrollY: se.scrollTop,
        maxScroll: Math.max(0, se.scrollHeight - innerHeight),
        width: innerWidth,
        height: innerHeight,
        headerBottom: sticky,
        overflowX: Math.max(0, se.scrollWidth - innerWidth),
      };
    },
  };
  Object.defineProperty(window, '__tneVideo', { value: api, configurable: false, enumerable: false, writable: false });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready, { once: true });
  else ready();
})();`;
}
