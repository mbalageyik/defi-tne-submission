/**
 * The footer (docs/DESIGN.md §3.2): a night band, the last thing on every page. The lockup and what we
 * are building; the deployment line, quoted from the network's deployment record (MODE_TEXT), so it never
 * claims more chains than the network has; one link per route in three columns; the chain line
 * (NetworkStatus: block and chain time, never the browser's clock); and the test-network and
 * demo-activity disclosures. No world clocks, no giant wordmark.
 */
import { NavLink } from 'react-router-dom';
import type { Deployment } from '@tne/sdk';
import { networkInfo } from '../lib/chains.js';
import { activityDisclosure } from '../lib/disclosure.js';
import { MODE_TEXT } from '../lib/modeText.js';
import { useSelectedChainId } from '../lib/network.js';
import { appDeployments, isSnapshotChain } from '../lib/snapshot.js';
import { cx } from './atlas/classes.js';
import { Provenance } from './atlas/Figure.js';
import { Logo } from './Logo.js';
import { hasMarket } from './NetworkSelector.js';
import { NetworkStatus } from './NetworkStatus.js';
import { PAGE_COLUMN } from './Page.js';

/** One link per route (RouteEffects scrolls to the top on every navigation, so two links to a route would land in the same place). */
export const FOOTER_COLUMNS: readonly { readonly title: string; readonly links: readonly { readonly to: string; readonly label: string }[] }[] = [
  {
    title: 'Market',
    links: [
      { to: '/markets', label: 'Markets' },
      { to: '/desk', label: 'Desk' },
    ],
  },
  {
    title: 'Take part',
    links: [
      { to: '/provide', label: 'Provide' },
      { to: '/use', label: 'Use' },
      { to: '/wallet', label: 'Wallet' },
      { to: '/assurance', label: 'Assurance' },
    ],
  },
  {
    title: 'Reference',
    links: [
      { to: '/index', label: 'Index and methodology' },
      { to: '/network', label: 'Network and contracts' },
    ],
  },
];

/**
 * The demo-activity disclosure for the footer: only on a network where the market runs (a network
 * without its contracts has no trades to disclose), from lib/disclosure.ts (exported for tests).
 */
export function footerActivityText(chainId: number, deployments: readonly Deployment[] = appDeployments()): string | null {
  return hasMarket(chainId, deployments) ? activityDisclosure(chainId) : null;
}

/** The test-network sentence for the selected network (exported for tests). */
export function testNetworkText(chainId: number): string {
  const info = networkInfo(chainId);
  if (isSnapshotChain(chainId)) {
    return `The Demo snapshot is a recording of a test network on a developer's machine; ${info.tokenSymbol} and every balance here are test tokens with no value.`;
  }
  return `${info.name} is a test network${info.local ? ' on your machine' : ''}; ${info.tokenSymbol} and every balance here are test tokens with no value.`;
}

export function Footer() {
  const chainId = useSelectedChainId();
  const deployment = appDeployments().find((d) => d.chainId === chainId);
  const activity = footerActivityText(chainId);
  return (
    <footer className="night bg-night text-fg">
      <div className={cx(PAGE_COLUMN, 'pb-10 pt-12 lg:pt-16')}>
        <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:gap-6">
          <div className="min-w-0 lg:col-span-5">
            <NavLink to="/" end aria-label="Exchange of AI, overview" className="inline-flex min-h-11 items-center no-underline hover:no-underline lg:min-h-0 pointer-coarse:min-h-11">
              <Logo />
            </NavLink>
            <p className="mt-3 max-w-prose text-ui text-fg-2">Exchange of AI: a market for graded AI compute that we are building on Avalanche.</p>
            <p className="mt-4 flex max-w-prose flex-col gap-1 text-caption text-fg-2">
              <span className="type-label text-fg-3">Deployment on {networkInfo(chainId).name}</span>
              <span>{deployment ? MODE_TEXT[deployment.mode] : 'None in this build: the market contracts are not deployed on this network.'}</span>
            </p>
          </div>
          <nav aria-label="Footer" className="grid min-w-0 grid-cols-1 gap-8 sm:grid-cols-3 sm:gap-6 lg:col-span-7">
            {FOOTER_COLUMNS.map((col) => (
              <div key={col.title} className="min-w-0">
                <p className="type-label text-fg-3">{col.title}</p>
                <ul className="mt-2 flex flex-col max-sm:divide-y max-sm:divide-rule max-sm:border-y max-sm:border-rule">
                  {col.links.map((link) => (
                    <li key={link.to}>
                      <NavLink
                        to={link.to}
                        className="flex min-h-11 items-center text-ui text-fg-2 no-underline transition-colors duration-150 ease-atlas hover:text-fg hover:no-underline aria-[current=page]:text-fg md:min-h-9 pointer-coarse:min-h-11"
                      >
                        {link.label}
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>
        {/* The imprint: the chain line in corner brackets, like a map's edition line, then the disclosures. */}
        <div className="mt-12 flex flex-col items-start gap-2 border-t border-rule pt-5">
          <Provenance className="-ml-3 mb-1">
            <NetworkStatus chainId={chainId} variant="footer" className="font-sans tracking-normal" />
          </Provenance>
          <p className="max-w-none text-caption text-fg-3">{testNetworkText(chainId)}</p>
          {activity ? <p className="max-w-none text-caption text-fg-3">{activity} Demo account names are fictional.</p> : null}
        </div>
      </div>
    </footer>
  );
}
