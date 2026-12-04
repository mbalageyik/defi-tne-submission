/**
 * The demo-activity disclosure: what it says per network, and that it is shown, always visible, where
 * trades and makers appear (Markets, a series page, the Overview market figures) and in the footer.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { WagmiProvider } from 'wagmi';
import { DEFAULT_EXCHANGE_PARAMS, listDeployments, seriesTicker } from '@tne/sdk';
import { ActivityNote } from '../src/components/ActivityNote.js';
import { Footer } from '../src/components/Footer.js';
import { ToastProvider } from '../src/components/Toast.js';
import { buildBook } from '../src/lib/book.js';
import { activityDisclosure } from '../src/lib/disclosure.js';
import type { MarketSnapshot, SeriesDetail } from '../src/lib/market.js';
import { resolveProtocol } from '../src/lib/protocol.js';
import { createQueryClient } from '../src/lib/queryClient.js';
import { wagmiConfig } from '../src/lib/wagmi.js';
import { MarketsPage } from '../src/pages/Markets.js';
import { OverviewPage } from '../src/pages/Overview.js';
import { SeriesPage } from '../src/pages/Series.js';
import { END, SERIES, START } from './fixtures.js';

const BUNDLED = resolveProtocol(31337, listDeployments());
if (BUNDLED.status !== 'deployed') throw new Error('the bundled local deployment is missing');

function page(path: string, pattern: string, element: ReactNode, seed?: (qc: QueryClient) => void): string {
  const qc = createQueryClient();
  seed?.(qc);
  return renderToStaticMarkup(
    <WagmiProvider config={wagmiConfig} reconnectOnMount={false}>
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[path]}>
          <ToastProvider>
            <Routes>
              <Route path={pattern} element={element} />
            </Routes>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </WagmiProvider>,
  );
}

const text = (markup: string): string =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

const LOCAL_NOTE = "Trades and orders on this devnet come from fictional demo accounts run by the seed script and the team's simulator.";

describe('demo activity disclosure', () => {
  it('names where the activity comes from on the local devnets and on Fuji, and says nothing elsewhere', () => {
    assert.equal(activityDisclosure(31337), LOCAL_NOTE);
    assert.equal(activityDisclosure(202612), LOCAL_NOTE);
    assert.equal(activityDisclosure(43113), "Trades on this network come from fictional demo accounts run by the team's simulator, and from anyone testing with a wallet.");
    assert.equal(activityDisclosure(43114), null);
    assert.equal(renderToStaticMarkup(<ActivityNote chainId={43114} />), '');
  });

  it('renders as one small labelled line', () => {
    const out = renderToStaticMarkup(<ActivityNote chainId={31337} />);
    // One paragraph: a hollow dot (status is never colour alone), the label, the sentence.
    assert.ok(out.startsWith('<p class="'), out);
    assert.equal(out.match(/<p /g)?.length, 1);
    assert.match(out, /<span class="type-label text-fg-3">Demo activity<\/span>/);
    assert.match(out, /border bg-transparent/, 'a hollow dot');
    assert.equal(text(out), `Demo activity ${LOCAL_NOTE}`);
  });

  it('shows on Markets above the series table', () => {
    const snapshot: MarketSnapshot = {
      head: { number: 10n, timestamp: START },
      now: START,
      params: DEFAULT_EXCHANGE_PARAMS,
      rows: [],
      totals: { series: 0, open: 0, openInterestLots: 0n, escrow: 0n, notionalTraded: 0n, volumeLots: 0n, trades: 0 },
    };
    const out = page('/markets', '/markets', <MarketsPage />, (qc) => qc.setQueryData([31337, 'market', BUNDLED.addresses.exchange], snapshot));
    const t = text(out);
    assert.ok(t.indexOf(`Demo activity ${LOCAL_NOTE}`) > 0, t);
    assert.ok(t.indexOf('Demo activity') < t.indexOf('No series listed'));
  });

  it('shows on a series page under its figures, before the book and the trades', () => {
    const detail: SeriesDetail = {
      reference: undefined,
      makers: new Map(),
      head: { number: 420n, timestamp: START - 600n },
      now: START - 600n,
      id: 7n,
      series: SERIES,
      ticker: seriesTicker(SERIES),
      book: { primaryLots: 0n, settledLots: 0n, redeemedLots: 0n, sellerCount: 0, settledSellers: 0, escrow: 0n, buyerPool: 0n, redeemedAmount: 0n, finalized: false },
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
    };
    const out = page('/series/7', '/series/:id', <SeriesPage />, (qc) => qc.setQueryData([31337, 'series', BUNDLED.addresses.exchange, 7n, undefined], detail));
    const t = text(out);
    assert.ok(t.includes(`Demo activity ${LOCAL_NOTE}`), t);
    assert.ok(t.indexOf('Demo activity') < t.indexOf('Order book') && t.indexOf('Order book') < t.indexOf('Recent trades'));
    assert.ok(END > START);
  });

  it('shows under the Overview market figures', () => {
    const t = text(page('/', '/', <OverviewPage />));
    assert.ok(t.indexOf('Demo activity') > t.indexOf('Assurance fund'), t);
  });

  it('closes the footer note on the selected network', () => {
    const t = text(
      renderToStaticMarkup(
        <WagmiProvider config={wagmiConfig} reconnectOnMount={false}>
          <QueryClientProvider client={createQueryClient()}>
            <MemoryRouter>
              <Footer />
            </MemoryRouter>
          </QueryClientProvider>
        </WagmiProvider>,
      ),
    );
    assert.ok(t.includes(`${LOCAL_NOTE} Demo account names are fictional.`), t);
    assert.match(t, /tUSDC and every balance here are test tokens with no value\./);
  });
});
