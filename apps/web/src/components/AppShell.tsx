/**
 * The page frame (docs/DESIGN.md §3.2, §2.4): a skip link, the sticky header (the lockup, the main
 * navigation from 1024 px, the account control and, below 1024 px, the Menu button and its sheet), the
 * chain strip under it from 768 px (network, status, wallet switch, faucet, fast-forward; it scrolls
 * away with the page), the Demo snapshot banner, the page, and the footer.
 *
 * Only the header sticks: 64 px, 56 px below 768 (`--a-header` in atlas.css), with a hairline and a
 * light blur once the page has scrolled. One "Main" navigation is visible at a time: the header's from
 * 1024 px, the menu's below. Its links are named exactly by NAV (the demo video clicks them by name).
 */
import { lazy, Suspense, useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { isLocalChain } from '@tne/sdk';
import { useSelectedChainId } from '../lib/network.js';
import { useProtocol } from '../lib/protocol.js';
import { useKeeperService } from '../lib/services.js';
import { isSnapshotChain } from '../lib/snapshot.js';
import { useDisclosure } from '../lib/useDisclosure.js';
import { AccountControl } from './AccountControl.js';
import { buttonClass, cx } from './atlas/classes.js';
import { MenuBars } from './atlas/icons.js';
import { useMediaQuery, useMinWidth } from './atlas/useMediaQuery.js';
import { Footer } from './Footer.js';
import { Logo } from './Logo.js';
import { NetworkSelector } from './NetworkSelector.js';
import { NetworkStatus } from './NetworkStatus.js';
import { PAGE_COLUMN } from './Page.js';
import { SnapshotBanner } from './SnapshotBanner.js';
import { ViewAsControl } from './ViewAs.js';
import { SwitchNetworkButton } from './Wallet.js';

/** The pages of the main navigation, in the header's order (Overview is also the lockup). */
export const NAV: readonly { readonly to: string; readonly label: string }[] = [
  { to: '/', label: 'Overview' },
  { to: '/markets', label: 'Markets' },
  { to: '/index', label: 'Index' },
  { to: '/provide', label: 'Provide' },
  { to: '/use', label: 'Use' },
  { to: '/wallet', label: 'Wallet' },
  { to: '/desk', label: 'Desk' },
  { to: '/assurance', label: 'Assurance' },
  { to: '/network', label: 'Network' },
];

/** The faucet and the transaction runner it brings load once a wallet is connected. */
const FaucetButton = lazy(async () => ({ default: (await import('./Faucet.js')).FaucetButton }));

/** Fast-forward and the devtools it brings (keeper time travel) load on the local devnet only, once its keeper answers. */
const FastForwardGroup = lazy(async () => ({ default: (await import('./HeaderActions.js')).FastForward }));

function FastForward({ chainId }: { readonly chainId: number }) {
  const keeper = useKeeperService(chainId);
  if (!isLocalChain(chainId) || keeper.state !== 'up') return null;
  return (
    <Suspense fallback={null}>
      <FastForwardGroup chainId={chainId} />
    </Suspense>
  );
}

function Faucet() {
  const protocol = useProtocol();
  const { isConnected } = useAccount();
  if (protocol.status !== 'deployed' || !isConnected || isSnapshotChain(protocol.chainId)) return null;
  return (
    <Suspense fallback={null}>
      <FaucetButton protocol={protocol} />
    </Suspense>
  );
}

/** True once the page has scrolled (the header then gains its hairline and blur). */
function useScrolled(): boolean {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = (): void => setScrolled(window.scrollY > 2);
    on();
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, []);
  return scrolled;
}

/**
 * "Skip to content": the first focusable element, visible on focus. Under the HashRouter `href="#main"`
 * would route to a page called "main", so the link moves focus itself and never touches the hash.
 */
function SkipLink() {
  const skip = (e: MouseEvent<HTMLAnchorElement>): void => {
    e.preventDefault();
    const main = document.getElementById('main');
    if (!main) return;
    main.focus({ preventScroll: true });
    main.scrollIntoView({ block: 'start' });
  };
  return (
    <a
      href="#main"
      onClick={skip}
      className={cx(
        buttonClass('ink', 'md'),
        'absolute left-4 top-2 z-50 -translate-y-24 no-underline focus-visible:translate-y-0 hover:no-underline',
      )}
    >
      Skip to content
    </a>
  );
}

/** The header's navigation, from 1024 px: Markets … Network, Overview too from 1440 (else the lockup is the way home). */
function HeaderNav() {
  return (
    <nav aria-label="Main" className="hidden min-w-0 lg:block">
      <ul className="flex items-center gap-5 2xl:gap-7">
        {NAV.map((item) => (
          <li key={item.to} className={item.to === '/' ? 'hidden 2xl:block' : undefined}>
            <NavLink
              to={item.to}
              end={item.to === '/'}
              className={({ isActive }) =>
                cx(
                  'inline-flex h-10 items-center whitespace-nowrap text-ui font-medium transition-colors duration-150 ease-atlas pointer-coarse:h-11',
                  isActive
                    ? 'text-fg underline decoration-fg decoration-2 underline-offset-10 hover:underline'
                    : 'text-fg-2 no-underline hover:text-fg hover:no-underline',
                )
              }
            >
              {item.label}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** The chain tools: in the strip from 768 px, in the menu below. */
function ChainTools({ chainId, inMenu = false }: { readonly chainId: number; readonly inMenu?: boolean }) {
  return (
    <>
      <div className={cx('flex min-w-0 flex-wrap items-center', inMenu ? 'flex-col items-stretch gap-3' : 'gap-x-4 gap-y-1')}>
        <NetworkSelector block={inMenu} />
        <NetworkStatus chainId={chainId} variant={inMenu ? 'menu' : 'strip'} />
      </div>
      <div className={cx('flex min-w-0 flex-wrap items-center gap-2', inMenu ? 'mt-4' : 'ml-auto justify-end')}>
        <SwitchNetworkButton />
        <Faucet />
        <FastForward chainId={chainId} />
      </div>
    </>
  );
}

function MenuSheet({ id, chainId, phone }: { readonly id: string; readonly chainId: number; readonly phone: boolean }) {
  return (
    <div id={id} className="absolute inset-x-0 top-full border-y border-rule bg-paper shadow-pop lg:hidden">
      <div className={cx(PAGE_COLUMN, 'max-h-[calc(100dvh-var(--a-header))] overflow-y-auto pb-6 pt-2')}>
        <nav aria-label="Main">
          <ul className="flex flex-col">
            {NAV.map((item) => (
              <li key={item.to} className="border-b border-rule">
                <NavLink
                  to={item.to}
                  end={item.to === '/'}
                  className={({ isActive }) =>
                    cx(
                      'flex min-h-12 items-center justify-between gap-3 text-lede font-medium no-underline hover:no-underline',
                      isActive ? 'text-fg' : 'text-fg-2 hover:text-fg',
                    )
                  }
                >
                  {({ isActive }) => (
                    <>
                      <span>{item.label}</span>
                      {/* aria-current says it to assistive technology; the link's name stays exactly the NAV label */}
                      {isActive ? (
                        <span aria-hidden="true" className="type-label text-fg-3">
                          This page
                        </span>
                      ) : null}
                    </>
                  )}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        {phone ? (
          <div className="mt-5">
            <ChainTools chainId={chainId} inMenu />
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function AppShell({ children }: { readonly children: ReactNode }) {
  const chainId = useSelectedChainId();
  const menu = useDisclosure<HTMLDivElement>();
  const location = useLocation();
  const scrolled = useScrolled();
  const wide = useMinWidth('lg');
  const tablet = useMinWidth('md');
  const tiny = useMediaQuery('(max-width: 359.98px)');
  const sheetId = useId();
  const menuButton = useRef<HTMLButtonElement>(null);
  const { close, open } = menu;
  useEffect(() => close(), [location.pathname, close]);
  // The sheet belongs to the narrow header: it closes when the window grows past 1024 px.
  useEffect(() => {
    if (wide) close();
  }, [wide, close]);
  // Escape closes the sheet (useDisclosure) and focus goes back to its button. In the capture phase: the
  // close re-renders between listeners and removes a later one before it runs.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') menuButton.current?.focus();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [open]);

  return (
    <div className="flex min-h-dvh flex-col">
      <SkipLink />
      <header
        className={cx(
          'sticky top-0 z-40 h-(--a-header) border-b transition-colors duration-200 ease-atlas',
          scrolled || open ? 'border-rule bg-paper/90 backdrop-blur-sm' : 'border-transparent bg-paper',
        )}
      >
        <div
          ref={menu.ref}
          className="h-full"
          // Tabbing out of the open sheet closes it, so focus never lands on the page hidden under it.
          onBlur={(e) => {
            if (open && e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) close();
          }}
        >
          <div className={cx(PAGE_COLUMN, 'flex h-full items-center gap-4 lg:gap-8 2xl:gap-12')}>
            {/* below 360 px the mark alone: the link keeps a 44 px square around it (docs/DESIGN.md §6.9) */}
            <NavLink to="/" end aria-label="Exchange of AI, overview" className={cx('inline-flex h-11 shrink-0 items-center no-underline hover:no-underline', tiny && 'min-w-11')}>
              <Logo markOnly={tiny} />
            </NavLink>
            <HeaderNav />
            <div className="ml-auto flex min-w-0 items-center gap-2">
              {/* One popover at a time: the account (or View as) menu closes the phone menu as it opens. */}
              {isSnapshotChain(chainId) ? <ViewAsControl onOpen={close} /> : <AccountControl onOpen={close} />}
              <button
                ref={menuButton}
                type="button"
                className={cx(buttonClass('secondary', 'sm'), 'lg:hidden max-md:w-11 max-md:px-0')}
                aria-label="Menu"
                aria-expanded={open}
                aria-controls={open ? sheetId : undefined}
                onClick={menu.toggle}
              >
                <MenuBars open={open} />
                <span aria-hidden="true" className="max-md:hidden">
                  Menu
                </span>
              </button>
            </div>
          </div>
          {open && !wide ? <MenuSheet id={sheetId} chainId={chainId} phone={!tablet} /> : null}
        </div>
      </header>
      <div className="hidden border-b border-rule md:block">
        {/* 40 px: the 32 px controls and 4 px above and below, so a focus ring never slips under the sticky header */}
        <div className={cx(PAGE_COLUMN, 'flex min-h-8 flex-wrap items-center gap-x-6 gap-y-1 py-1')}>
          {tablet ? <ChainTools chainId={chainId} /> : null}
        </div>
      </div>
      <SnapshotBanner />
      <main id="main" tabIndex={-1} className="min-w-0 flex-1 outline-none">
        {children}
      </main>
      <Footer />
    </div>
  );
}
