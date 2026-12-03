/**
 * Routes (SPEC §6): Overview, Markets and Series are live; the other pages of the navigation say what
 * they will hold while we build them. Each route sets the document title and starts at the top.
 */
import { useEffect } from 'react';
import { Route, Routes, useLocation } from 'react-router-dom';
import { AppShell, NAV } from './components/AppShell.js';
import { MarketsPage } from './pages/Markets.js';
import { OverviewPage } from './pages/Overview.js';
import { NotFoundPage, PENDING_PAGES, PendingPage } from './pages/Pending.js';
import { SeriesPage } from './pages/Series.js';

const SITE = 'Exchange of AI';

/** Document title for a route path: "Markets · Exchange of AI". */
export function titleFor(pathname: string): string {
  if (pathname === '/' || pathname === '') return `${SITE} — the market for AI compute on Avalanche`;
  const series = /^\/series\/(\d+)$/.exec(pathname);
  if (series) return `Series #${series[1]} · ${SITE}`;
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
        {PENDING_PAGES.map((p) => (
          <Route key={p.path} path={p.path} element={<PendingPage spec={p} />} />
        ))}
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </AppShell>
  );
}
