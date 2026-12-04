/**
 * The trading pages' second review fixes: the sticky ticket column moves with the page (no scroller of
 * its own), captions and names never leave one word alone on a line, the compact rail keeps its 56 px
 * with the now plate over the now dot, the book says what can be taken during delivery, the Markets
 * filters fold on phones behind a summary, and the ticket stops offering primary prices and fills once
 * primary trading has closed.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { WagmiProvider } from 'wagmi';
import { DEFAULT_EXCHANGE_PARAMS, listDeployments, seriesTicker, Source } from '@tne/sdk';
import { placeCompactNowPlate, railGeometry, type RailStation } from '../src/components/atlas/TimeRail.js';
import { estimateTextWidth, LABEL_STYLE, TICK_STYLE } from '../src/components/atlas/text.js';
import { filterSummary } from '../src/components/markets/FilterBar.js';
import { captionText, keepLastWords, nameText } from '../src/components/series/caption.js';
import { bookCaption } from '../src/components/series/OrderBook.js';
import { nextStickyTop, stickyBounds, STICKY_FOOT, STICKY_GAP } from '../src/components/series/stickyColumn.js';
import { ToastProvider } from '../src/components/Toast.js';
import { buildBook } from '../src/lib/book.js';
import type { SeriesDetail } from '../src/lib/market.js';
import { resolveProtocol } from '../src/lib/protocol.js';
import { createQueryClient } from '../src/lib/queryClient.js';
import { wagmiConfig } from '../src/lib/wagmi.js';
import { SeriesPage } from '../src/pages/Series.js';
import { ADDR, ask, bid, SERIES, START } from './fixtures.js';

const NBSP = ' ';

describe('the sticky ticket column', () => {
  it('holds under the header when it fits the window', () => {
    const { maxTop, minTop } = stickyBounds(700, 900, 64);
    assert.equal(maxTop, 64 + STICKY_GAP);
    assert.equal(minTop, maxTop, 'a column that fits never moves');
    assert.equal(nextStickyTop(maxTop, 300, maxTop, minTop), maxTop);
    assert.equal(nextStickyTop(maxTop, -300, maxTop, minTop), maxTop);
  });

  it('moves a taller column with the page until its bottom shows, and back until its top shows', () => {
    const { maxTop, minTop } = stickyBounds(800, 768, 64); // 1024 × 768, a ticket 800 px tall
    assert.equal(minTop, 768 - 800 - STICKY_FOOT);
    let top = maxTop;
    top = nextStickyTop(top, 50, maxTop, minTop);
    assert.equal(top, maxTop - 50, 'scrolling down moves it with the page');
    top = nextStickyTop(top, 500, maxTop, minTop);
    assert.equal(top, minTop, 'until its far edge is in view');
    top = nextStickyTop(top, -20, maxTop, minTop);
    assert.equal(top, minTop + 20, 'scrolling up brings it back with the page');
    top = nextStickyTop(top, -500, maxTop, minTop);
    assert.equal(top, maxTop, 'until its top is under the header again');
  });

  it('has no scroller of its own on the page (the wheel always scrolls the page)', () => {
    const out = seriesPage(detailOf({}));
    const column = /<div class="lg:sticky[^"]*"/.exec(out)?.[0] ?? '';
    assert.ok(column, 'the sticky column renders');
    assert.doesNotMatch(column, /overflow|overscroll|max-h/);
  });
});

describe('captions and names that wrap cleanly', () => {
  it('keeps a short part whole, a unit with its label and the last two words of a long part together', () => {
    const c = captionText('chain 31337 · block 1,134 · 6 Dec 2026 14:33 UTC · amounts tUSDC · report grace 60 min after the window ends');
    assert.ok(c.includes(`block${NBSP}1,134`));
    assert.ok(c.includes(`6${NBSP}Dec${NBSP}2026${NBSP}14:33${NBSP}UTC`));
    assert.ok(c.includes(`amounts${NBSP}tUSDC`));
    assert.ok(c.endsWith(`window${NBSP}ends`), 'no single word on the last line');
    assert.ok(captionText('n = 57 prints · 10 hours · prices $/M dTok').endsWith(`prices${NBSP}$/M${NBSP}dTok`));
    assert.ok(captionText('1 lot offered · 2 lots bid · $/M dTok').includes(`bid${NBSP}· `), 'the separator stays on the line before');
  });

  it('keeps a reason with a time whole', () => {
    const r = captionText('Primary trading closed at delivery start (6 Dec 2026 14:00 UTC)');
    assert.ok(r.includes(`(6${NBSP}Dec${NBSP}2026${NBSP}14:00${NBSP}UTC)`));
    assert.equal(keepLastWords('The minimum order in this series is 10 lots'), `The minimum order in this series is 10${NBSP}lots`);
  });

  it('never breaks a model name in parentheses, nor leaves the last word of a longer name alone', () => {
    assert.equal(nameText('Lisbon Homelab (RTX 4090)'), `Lisbon Homelab (RTX${NBSP}4090)`);
    assert.equal(nameText('Meridian Bank AI team'), `Meridian Bank AI${NBSP}team`);
    assert.equal(nameText('Ashgrove Compute'), 'Ashgrove Compute', 'a two-word name keeps a dense table narrow');
    assert.equal(nameText(undefined), undefined);
  });
});

describe('the compact rail while a series delivers', () => {
  const HOUR = 3_600;
  const start = Date.UTC(2026, 11, 6, 14) / 1000;
  const stations: RailStation[] = [
    { key: 'trading', label: 'Trading', at: start - HOUR, when: 'until 14:00' },
    { key: 'delivery', label: 'Delivery', at: start, until: start + HOUR, when: '14:00–15:00' },
    { key: 'reports', label: 'Reports', at: start + HOUR, until: start + 2 * HOUR, when: 'by 16:00' },
    { key: 'settlement', label: 'Settlement', at: start + 2 * HOUR, when: 'from 16:00' },
  ];
  const plate = { face: 'sans', size: 12, weight: 600 } as const;

  for (const width of [520, 560, 620, 700]) {
    it(`stays in its 56 px at every minute of delivery (${width} px)`, () => {
      for (let minute = 1; minute < 60; minute += 2) {
        const now = start + minute * 60;
        const textWidths = stations.map((s) => Math.max(estimateTextWidth(s.label, LABEL_STYLE), estimateTextWidth(s.when ?? '', TICK_STYLE)) + 8);
        const g = railGeometry(stations, now, width, { textWidths, gap: 18 });
        assert.ok(g, 'the rail fits');
        const above = stations.map((s, i) => ({ x0: g.xs[i]! - 7, x1: g.xs[i]! - 7 + estimateTextWidth(s.label, LABEL_STYLE) }));
        const below = stations.map((s, i) => ({ x0: g.xs[i]! - 7, x1: g.xs[i]! - 7 + estimateTextWidth(s.when ?? '', TICK_STYLE) }));
        const rings = [...g.xs.map((x) => ({ x0: x - 9, x1: x + 9 })), ...g.breaks.map((b) => ({ x0: b.x - 9, x1: b.x + 9 }))];
        const clock = `14:${String(minute).padStart(2, '0')}`;
        const full = estimateTextWidth(`Now · ${clock} UTC`, plate) + 8;
        const short = estimateTextWidth(`${clock} UTC`, plate) + 8;
        const spot = placeCompactNowPlate(g.nowX, { full, short }, above, below, rings, width);
        assert.notEqual(spot.row, 'top', `no row of its own at ${clock}`);
        const w = spot.short ? short : full;
        const box = { x0: spot.x, x1: spot.x + w };
        assert.ok(box.x0 >= 0 && box.x1 <= width, 'inside the rail');
        if (spot.row === 'line' || spot.row === 'mark') assert.ok(rings.every((r) => box.x1 <= r.x0 || box.x0 >= r.x1), `clear of the rings at ${clock}`);
        if (spot.row === 'mark') assert.ok(box.x0 < g.nowX && box.x1 > g.nowX, 'the mark covers the now line');
      }
    });
  }
});

describe('the book and the filters say what is open', () => {
  it('says what can be taken during delivery, and nothing to take once the book is empty', () => {
    assert.equal(bookCaption(true, true, 3), 'take any order by id');
    assert.equal(bookCaption(true, false, 3), 'primary asks closed at delivery start · resale asks and bids can be taken');
    assert.equal(bookCaption(false, false, 2), 'resting orders can still be cancelled');
    assert.equal(bookCaption(false, false, 0), 'no resting orders');
  });

  it('sums up the Markets filters in one line for the folded bar on phones', () => {
    assert.equal(filterSummary('all', 'all', true), 'All keys · all windows · open series');
    assert.equal(filterSummary('DGT.G1.USE.D2', 1, false), 'Nova (G1 Frontier) · US East · Zero retention · day windows · all series');
  });
});

// ── The ticket while the series delivers, rendered ──────────────────────────────────────────────

const BUNDLED = resolveProtocol(31337, listDeployments());
if (BUNDLED.status !== 'deployed') throw new Error('the bundled local deployment is missing');
const EXCHANGE = BUNDLED.addresses.exchange;
const BOOK = { primaryLots: 0n, settledLots: 0n, redeemedLots: 0n, sellerCount: 0, settledSellers: 0, escrow: 0n, buyerPool: 0n, redeemedAmount: 0n, finalized: false };
const REFERENCE = { price: 2_500_000n, source: 'index' as const, floorBps: 7_000n };

const text = (markup: string): string =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/ /g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

function detailOf(over: Partial<SeriesDetail>): SeriesDetail {
  return {
    reference: REFERENCE,
    makers: new Map(),
    head: { number: 420n, timestamp: START - 600n },
    now: START - 600n,
    id: 7n,
    series: SERIES,
    ticker: seriesTicker(SERIES),
    book: BOOK,
    params: DEFAULT_EXCHANGE_PARAMS,
    paused: false,
    phase: 'trading',
    orders: buildBook([]),
    sellers: [],
    trades: [],
    tradeCount: 0,
    volumeLots: 0n,
    volumeNotional: 0n,
    reportTimes: new Map(),
    account: undefined,
    ...over,
  };
}

function seriesPage(detail: SeriesDetail): string {
  const qc = createQueryClient();
  qc.setQueryData([31337, 'series', EXCHANGE, 7n, undefined], detail);
  const node: ReactNode = (
    <WagmiProvider config={wagmiConfig} reconnectOnMount={false}>
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/series/7']}>
          <ToastProvider>
            <Routes>
              <Route path="/series/:id" element={<SeriesPage />} />
            </Routes>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </WagmiProvider>
  );
  return renderToStaticMarkup(node);
}

describe('the ticket once primary trading has closed', () => {
  const orders = buildBook([ask(2_480_000n, { id: 41n }), ask(2_495_000n, { id: 42n, source: Source.Resale }), bid(2_430_000n, { id: 43n })]);
  // the maker's collateral covers every lot of its primary ask
  const makers = new Map([[ADDR.brightwater.toLowerCase(), { deposited: 10_000_000_000n, required: 0n, openNotional: 0n, exposure: 0n }]]);

  it('offers primary prices and fills while the series trades', () => {
    const t = text(seriesPage(detailOf({ orders, makers })));
    assert.match(t, /Primary prices: at least \$1\.750, 70% of the reference price \$2\.500/);
    assert.match(t, /Fillable now/);
    assert.match(t, /take any order by id/);
  });

  it('picks the best resale ask during delivery, and drops the primary price band and the fillable lots', () => {
    const now = START + 600n;
    const out = seriesPage(detailOf({ orders, makers, phase: 'delivering', now, head: { number: 430n, timestamp: now } }));
    const t = text(out);
    assert.match(out, /<option value="42" selected="">/, 'the resale ask is picked');
    assert.match(t, /#41 · \$2\.480 · 6 lots · closed/, 'a primary ask says it is closed');
    assert.doesNotMatch(t, /Primary prices|Fillable now/);
    assert.match(t, /primary asks closed at delivery start · resale asks and bids can be taken/);
  });
});
