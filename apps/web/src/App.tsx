/**
 * Routes (SPEC §6): Overview, Markets, Series, Provide, Use, Desk (and one slice), Index (and one key),
 * Assurance and Network. Each route sets the document title and starts at the top.
 */
import { useEffect } from 'react';
import { Route, Routes, useLocation } from 'react-router-dom';
import { AppShell, NAV } from './components/AppShell.js';
import { AssurancePage } from './pages/Assurance.js';
import { DeskPage, SlicePage } from './pages/Desk.js';
import { IndexKeyPage, IndexPage } from './pages/IndexPage.js';
import { safeDecode } from './lib/routes.js';
import { MarketsPage } from './pages/Markets.js';
import { NetworkPage } from './pages/Network.js';
import { NotFoundPage } from './pages/NotFound.js';
import { OverviewPage } from './pages/Overview.js';
import { ProvidePage } from './pages/Provide.js';
import { SeriesPage } from './pages/Series.js';
import { UsePage } from './pages/Use.js';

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

export function App() {
  return (
    <AppShell>
      <RouteEffects />
      <Routes>
        <Route path="/" element={<OverviewPage />} />
        <Route path="/markets" element={<MarketsPage />} />
        <Route path="/series/:id" element={<SeriesPage />} />
        <Route path="/provide" element={<ProvidePage />} />
        <Route path="/use" element={<UsePage />} />
        <Route path="/desk" element={<DeskPage />} />
        <Route path="/desk/:id" element={<SlicePage />} />
        <Route path="/index" element={<IndexPage />} />
        <Route path="/index/:label" element={<IndexKeyPage />} />
        <Route path="/assurance" element={<AssurancePage />} />
        <Route path="/network" element={<NetworkPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </AppShell>
  );
}
