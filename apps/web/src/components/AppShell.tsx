/**
 * The page frame (docs/DESIGN.md §3.2, §2.4): a skip link, the sticky header (the lockup, the main
 * navigation from 1024 px, the account control and, below 1024 px, the Menu button and its sheet), the
 * chain strip under it from 768 px (network, status, wallet switch, faucet, fast-forward; it scrolls
 * away with the page), the Demo snapshot banner, the page, and the footer.
 *
 * Only the header sticks: 64 px, 56 px below 768 (`--a-header` in atlas.css), with a hairline and a
 * light blur once the page has scrolled. One "Main" navigation is visible at a time: the header's from
 * 1024 px, the menu's below. Its links are named exactly by NAV (the demo video clicks them by name).
 * The header shows the everyday pages (Overview, Markets, Index, Wallet) as links and the rest under
 * "More", a panel of the pages in two groups, each with a symbol and a line on what it is for.
 */
import { lazy, Suspense, useEffect, useId, useRef, useState, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { isLocalChain } from '@tne/sdk';
import { useSelectedChainId } from '../lib/network.js';
import { useProtocol } from '../lib/protocol.js';
import { useKeeperService } from '../lib/services.js';
import { isSnapshotChain } from '../lib/snapshot.js';
import { useDisclosure } from '../lib/useDisclosure.js';
import { AccountControl } from './AccountControl.js';
import { buttonClass, cx, LABEL, PANEL } from './atlas/classes.js';
import { Chevron, MenuBars, Symbol, type SymbolKind } from './atlas/icons.js';
import { useMediaQuery, useMinWidth } from './atlas/useMediaQuery.js';
import { Footer } from './Footer.js';
import { Logo } from './Logo.js';
import { NetworkSelector } from './NetworkSelector.js';
import { NetworkStatus } from './NetworkStatus.js';
import { PAGE_COLUMN } from './Page.js';
import { SnapshotBanner } from './SnapshotBanner.js';
import { ViewAsControl } from './ViewAs.js';
import { SwitchNetworkButton } from './Wallet.js';

export interface NavItem {
  readonly to: string;
  readonly label: string;
  /** In the header's "More" panel: its group, its symbol and one line on what the page is for. */
  readonly more?: { readonly group: MoreGroup; readonly symbol: SymbolKind; readonly what: string };
}

/** The groups of the "More" panel, in its column order. */
const MORE_GROUPS = ['Buy and sell capacity', 'The protocol'] as const;
type MoreGroup = (typeof MORE_GROUPS)[number];

/** The pages of the main navigation, in the header's order (Overview is also the lockup); the ones with `more` sit under "More". */
export const NAV: readonly NavItem[] = [
  { to: '/', label: 'Overview' },
  { to: '/markets', label: 'Markets' },
  { to: '/index', label: 'Index' },
  { to: '/wallet', label: 'Wallet' },
  { to: '/use', label: 'Use', more: { group: 'Buy and sell capacity', symbol: 'buyer', what: 'Call the capacity you hold through an OpenAI-compatible API' } },
  { to: '/provide', label: 'Provide', more: { group: 'Buy and sell capacity', symbol: 'local', what: 'Register a node, post collateral and sell graded capacity' } },
  { to: '/desk', label: 'Desk', more: { group: 'Buy and sell capacity', symbol: 'desk', what: 'Slices of unused corporate AI commitments, sold with consent' } },
  { to: '/assurance', label: 'Assurance', more: { group: 'The protocol', symbol: 'lp', what: 'The fund that pays buyers when a seller delivers short' } },
  { to: '/network', label: 'Network', more: { group: 'The protocol', symbol: 'dc', what: 'Contracts, chain status and the planned T&E L1' } },
];

const MORE = NAV.filter((n) => n.more !== undefined);

/** True when `pathname` is the page `to` or one under it. */
const isAt = (pathname: string, to: string): boolean => (to === '/' ? pathname === '/' : pathname === to || pathname.startsWith(`${to}/`));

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

const HEADER_LINK = 'inline-flex h-10 items-center whitespace-nowrap text-ui font-medium transition-colors duration-150 ease-atlas pointer-coarse:h-11';
const HEADER_ACTIVE = 'text-fg underline decoration-fg decoration-2 underline-offset-10 hover:underline';
const HEADER_IDLE = 'text-fg-2 no-underline hover:text-fg hover:no-underline';

/** One page in the "More" panel: a symbol tile, the page's name and what it is for (the link is named by the label alone). */
function MoreLink({ item }: { readonly item: NavItem }) {
  const whatId = useId();
  return (
    <li>
      <NavLink
        to={item.to}
        aria-label={item.label}
        aria-describedby={whatId}
        className={({ isActive }) =>
          cx(
            'group flex items-start gap-3 rounded-sm p-3 no-underline transition-colors duration-150 ease-atlas hover:bg-inset hover:no-underline focus-visible:outline-offset-[-2px]',
            isActive && 'bg-inset',
          )
        }
      >
        <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-sm border border-rule bg-paper text-fg group-hover:border-fg-3">
          <Symbol kind={item.more!.symbol} size={16} />
        </span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="text-ui font-medium text-fg">{item.label}</span>
          <span id={whatId} className="text-caption text-fg-3">
            {item.more!.what}
          </span>
        </span>
      </NavLink>
    </li>
  );
}

/** "More": opens on hover with a mouse, on click or Enter otherwise; Escape and a route change close it. */
function MoreMenu() {
  const menu = useDisclosure<HTMLLIElement>();
  const { open, show, close, toggle } = menu;
  const { pathname } = useLocation();
  const panelId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const leave = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const here = MORE.some((item) => isAt(pathname, item.to));
  useEffect(() => close(), [pathname, close]);
  useEffect(() => () => clearTimeout(leave.current), []);
  // Escape closes the panel (useDisclosure) and focus goes back to its button.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && menu.ref.current?.contains(document.activeElement)) button.current?.focus();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [open, menu.ref]);
  // A mouse opens the panel on hover; the click that usually follows must not close it again.
  const hovered = useRef(false);
  const enter = (e: ReactPointerEvent): void => {
    if (e.pointerType !== 'mouse') return;
    clearTimeout(leave.current);
    if (!open) hovered.current = true;
    show();
  };
  const exit = (e: ReactPointerEvent): void => {
    if (e.pointerType !== 'mouse') return;
    clearTimeout(leave.current);
    hovered.current = false;
    leave.current = setTimeout(close, 160);
  };
  const click = (): void => {
    if (hovered.current) {
      // the first click after a hover opened it: keep it open (a second click closes it)
      hovered.current = false;
      show();
      return;
    }
    toggle();
  };
  return (
    <li
      ref={menu.ref}
      className="relative"
      onPointerEnter={enter}
      onPointerLeave={exit}
      onBlur={(e) => {
        if (open && e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) close();
      }}
    >
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={click}
        className={cx(HEADER_LINK, 'cursor-pointer gap-1', here ? HEADER_ACTIVE : HEADER_IDLE, open && 'text-fg')}
      >
        More
        <Chevron className={cx('transition-transform duration-150 ease-atlas', open && 'rotate-180')} />
      </button>
      {open ? (
        // the pt bridges the gap to the button, so the pointer can cross it without closing the panel
        <div id={panelId} className="absolute left-1/2 top-full z-50 -translate-x-1/2 pt-2">
          <div className={cx(PANEL, 'grid w-[40rem] grid-cols-2 gap-x-2 p-3 shadow-pop')}>
            {MORE_GROUPS.map((group) => (
              <div key={group} className="min-w-0">
                <p className={cx(LABEL, 'px-3 pb-1 pt-1')}>{group}</p>
                <ul className="flex flex-col">
                  {MORE.filter((item) => item.more!.group === group).map((item) => (
                    <MoreLink key={item.to} item={item} />
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </li>
  );
}

/** The header's navigation, from 1024 px: Markets, Index, Wallet and "More", Overview too from 1440 (else the lockup is the way home). */
function HeaderNav() {
  return (
    <nav aria-label="Main" className="hidden min-w-0 lg:block">
      <ul className="flex items-center gap-5 2xl:gap-7">
        {NAV.filter((n) => n.more === undefined).map((item) => (
          <li key={item.to} className={item.to === '/' ? 'hidden 2xl:block' : undefined}>
            <NavLink
              to={item.to}
              end={item.to === '/'}
              className={({ isActive }) => cx(HEADER_LINK, isActive ? HEADER_ACTIVE : HEADER_IDLE)}
            >
              {item.label}
            </NavLink>
          </li>
        ))}
        <MoreMenu />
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
            {NAV.map((item, i) => (
              <li key={item.to} className={cx('border-b border-rule', item.more && NAV[i - 1]?.more?.group !== item.more.group && 'mt-5 border-t border-t-fg')}>
                {item.more && NAV[i - 1]?.more?.group !== item.more.group ? (
                  <p aria-hidden="true" className={cx(LABEL, 'pb-1 pt-2')}>
                    {item.more.group}
                  </p>
                ) : null}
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
