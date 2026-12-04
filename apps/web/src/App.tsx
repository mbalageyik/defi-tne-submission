/**
 * Routes (SPEC §6): Overview, Markets, Series, Provide, Use, Wallet, Desk (and one slice), Index (and one key),
 * Assurance and Network. Each page is its own chunk, loaded when its route is first visited, so the
 * first load carries the shell and one page; the shell stays up while a page loads. Each route sets the
 * document title and starts at the top.
 */
import { lazy, Suspense, useEffect, type ComponentType } from 'react';
import { Route, Routes, useLocation } from 'react-router-dom';
import { AppShell, NAV } from './components/AppShell.js';
import { safeDecode } from './lib/routes.js';
import { AtlasGalleryPage } from './components/atlas/devRoute.js';
import { cx } from './components/atlas/classes.js';
import { PAGE_COLUMN } from './components/Page.js';

/** A page component loaded on first use: `load` imports its module, `name` picks the export. */
function page<M extends Record<string, unknown>>(load: () => Promise<M>, name: keyof M & string) {
  return lazy(async () => ({ default: (await load())[name] as ComponentType }));
}

const OverviewPage = page(() => import('./pages/Overview.js'), 'OverviewPage');
const MarketsPage = page(() => import('./pages/Markets.js'), 'MarketsPage');
const SeriesPage = page(() => import('./pages/Series.js'), 'SeriesPage');
const ProvidePage = page(() => import('./pages/Provide.js'), 'ProvidePage');
const UsePage = page(() => import('./pages/Use.js'), 'UsePage');
const WalletPage = page(() => import('./pages/Wallet.js'), 'WalletPage');
const DeskPage = page(() => import('./pages/Desk.js'), 'DeskPage');
const SlicePage = page(() => import('./pages/Desk.js'), 'SlicePage');
const IndexPage = page(() => import('./pages/IndexPage.js'), 'IndexPage');
const IndexKeyPage = page(() => import('./pages/IndexPage.js'), 'IndexKeyPage');
const AssurancePage = page(() => import('./pages/Assurance.js'), 'AssurancePage');
const NetworkPage = page(() => import('./pages/Network.js'), 'NetworkPage');
const NotFoundPage = page(() => import('./pages/NotFound.js'), 'NotFoundPage');

const SITE = 'Exchange of AI';

/** Document title for a route path: "Markets · Exchange of AI". */
export function titleFor(pathname: string): string {
  if (pathname === '/' || pathname === '') return `${SITE} — the market for AI compute on Avalanche`;
  const series = /^\/series\/(\d+)$/.exec(pathname);
  if (series) return `Series #${series[1]} · ${SITE}`;
  const slice = /^\/desk\/(\d+)$/.exec(pathname);
  if (slice) return `Slice #${slice[1]} · Desk · ${SITE}`;
  const key = /^\/index\/([^/]+)$/.exec(pathname);
  if (key?.[1]) return `${safeDecode(key[1]) ?? key[1]} · Index · ${SITE}`;
  const item = NAV.find((n) => n.to !== '/' && n.to === pathname);
  return item ? `${item.label} · ${SITE}` : `Not found · ${SITE}`;
}

function RouteEffects() {
  const { pathname } = useLocation();
  useEffect(() => {
    document.title = titleFor(pathname);
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

/**
 * While a page's code loads: the frame stays, one caption where the page will be (no spinner). The
 * snapshot recorder and its site test wait for these words and the busy box to go.
 */
export function PageLoading() {
  return (
    <div className={cx(PAGE_COLUMN, 'pb-24 pt-10')} aria-busy="true">
      <p className="text-caption text-fg-3">Loading the page…</p>
    </div>
  );
}

export function App() {
  return (
    <AppShell>
      <RouteEffects />
      <Suspense fallback={<PageLoading />}>
        <Routes>
          <Route path="/" element={<OverviewPage />} />
          <Route path="/markets" element={<MarketsPage />} />
          <Route path="/series/:id" element={<SeriesPage />} />
          <Route path="/provide" element={<ProvidePage />} />
          <Route path="/use" element={<UsePage />} />
          <Route path="/wallet" element={<WalletPage />} />
          <Route path="/desk" element={<DeskPage />} />
          <Route path="/desk/:id" element={<SlicePage />} />
          <Route path="/index" element={<IndexPage />} />
          <Route path="/index/:label" element={<IndexKeyPage />} />
          <Route path="/assurance" element={<AssurancePage />} />
          <Route path="/network" element={<NetworkPage />} />
          {AtlasGalleryPage ? <Route path="/__atlas" element={<AtlasGalleryPage />} /> : null}
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </Suspense>
    </AppShell>
  );
}
