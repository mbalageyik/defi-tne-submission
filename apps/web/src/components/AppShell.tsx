/**
 * Page frame (docs/DESIGN.md §3, §5): header with the lockup, the network selector, the wallet's
 * switch-network button, faucet, fast-forward and account control, the main navigation (a MENU
 * disclosure below 900 px, where the account control stays visible), and the footer.
 */
import { useEffect, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { useProtocol } from '../lib/protocol.js';
import { useDisclosure } from '../lib/useDisclosure.js';
import { AccountControl } from './AccountControl.js';
import { Footer } from './Footer.js';
import { FastForward, FaucetButton } from './HeaderActions.js';
import { Logo } from './Logo.js';
import { NetworkSelector } from './NetworkSelector.js';
import { SwitchNetworkButton } from './Wallet.js';

export const NAV: readonly { readonly to: string; readonly label: string }[] = [
  { to: '/', label: 'Overview' },
  { to: '/markets', label: 'Markets' },
  { to: '/provide', label: 'Provide' },
  { to: '/use', label: 'Use' },
  { to: '/desk', label: 'Desk' },
  { to: '/index', label: 'Index' },
  { to: '/assurance', label: 'Assurance' },
  { to: '/network', label: 'Network' },
];

function NavLinks() {
  return (
    <>
      {NAV.map((item) => (
        <NavLink key={item.to} to={item.to} end={item.to === '/'}>
          {item.label}
        </NavLink>
      ))}
    </>
  );
}

function Tools() {
  const protocol = useProtocol();
  return (
    <>
      <NetworkSelector />
      <SwitchNetworkButton />
      {protocol.status === 'deployed' ? <FaucetButton protocol={protocol} /> : null}
      <FastForward chainId={protocol.chainId} />
    </>
  );
}

export function AppShell({ children }: { readonly children: ReactNode }) {
  const menu = useDisclosure<HTMLDivElement>();
  const location = useLocation();
  const { close } = menu;
  useEffect(() => close(), [location.pathname, close]);

  return (
    <div className="shell">
      <header className="shell-header">
        <div className="wrap shell-bar">
          <NavLink to="/" className="brand" aria-label="Exchange of AI, overview">
            <Logo />
          </NavLink>
          <div className="shell-tools">
            <span className="only-wide row">
              <Tools />
            </span>
            <AccountControl />
            <div className="menu only-narrow" ref={menu.ref}>
              <button type="button" className="btn" aria-haspopup="true" aria-expanded={menu.open} onClick={menu.toggle}>
                Menu
              </button>
              {menu.open ? (
                <div className="menu__panel mobile-menu">
                  <nav className="mobile-menu__nav" aria-label="Main">
                    <NavLinks />
                  </nav>
                  <div className="menu__rule" />
                  <div className="menu__actions">
                    <Tools />
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </div>
        <nav className="wrap shell-nav" aria-label="Main">
          <NavLinks />
        </nav>
      </header>
      <main id="main" tabIndex={-1}>
        {children}
      </main>
      <Footer />
    </div>
  );
}
