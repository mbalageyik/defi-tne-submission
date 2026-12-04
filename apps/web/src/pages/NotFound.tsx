/**
 * The page for an address the router does not know (docs/DESIGN.md §4.10): "Off the map", the address
 * that was asked for, the two places to go from here, and a crop of the North Atlantic map with a
 * dashed ring in open water as the illustration.
 */
import { Link, useLocation } from 'react-router-dom';
import { cx, LABEL } from '../components/atlas/classes.js';
import { LinkArrow } from '../components/atlas/icons.js';
import { Locator } from '../components/atlas/Locator.js';
import { Page, PageHeader } from '../components/Page.js';
import type { Place } from '../lib/geo.js';

/** Where this address is on the map: nowhere near a hub. */
const OFF_THE_MAP: Place = { lat: 45, lon: -25, city: null, hub: null, label: 'mid-Atlantic', approximate: true };

const PLACES = [
  { to: '/', label: 'Overview', what: 'the market now, one series from listing to settlement, and where to start' },
  { to: '/markets', label: 'Markets', what: 'every series of graded throughput, open and finalized, with its book' },
] as const;

export function NotFoundPage() {
  const { pathname } = useLocation();
  return (
    <Page>
      <PageHeader
        kicker="Off the map"
        title="No page at this address"
        lede={
          <>
            Nothing of Exchange of AI lives at{' '}
            {/* a short address stays on one line; a long one may break anywhere rather than run off the page */}
            <span className={cx(pathname.length <= 24 ? 'whitespace-nowrap' : 'break-code', 'type-key text-[0.92em] text-fg')}>{pathname}</span>; the two pages below
            are good places to pick up the route.
          </>
        }
      />
      <div className="grid min-w-0 grid-cols-1 gap-x-6 gap-y-10 lg:grid-cols-12">
        <nav aria-label="Where to go" className="min-w-0 lg:col-span-5">
          <p className={LABEL}>Where to go</p>
          <ul className="mt-3 border-t border-fg">
            {PLACES.map((p) => (
              <li key={p.to} className="border-b border-rule pt-2 pb-4">
                <Link to={p.to} className="inline-flex min-h-11 items-center type-display text-h3 text-fg underline decoration-rule-2 underline-offset-[6px] hover:decoration-fg">
                  <LinkArrow>{p.label}</LinkArrow>
                </Link>
                <p className="mt-1 max-w-prose text-caption text-fg-2">{p.what}</p>
              </li>
            ))}
          </ul>
        </nav>
        <figure className="m-0 min-w-0 lg:col-span-7">
          <Locator place={OFF_THE_MAP} label="No page here" sub="45° N, 25° W · mid-Atlantic" kind="local" height={300} className="rounded-sm border border-rule" />
          <figcaption className="mt-3 text-caption text-fg-3">The North Atlantic, between the hubs of the market · Mercator · the ring marks this address: open water</figcaption>
        </figure>
      </div>
    </Page>
  );
}
