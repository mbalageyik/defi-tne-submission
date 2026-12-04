/**
 * Browser-wallet pieces for public networks (src/components/Wallet.tsx) and the account menu's keys:
 * which wallets are offered, short network names, the add-network button without a wallet, where test
 * funds come from on Fuji, and arrow-key movement through the menu.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { WagmiProvider } from 'wagmi';
import { avalancheFuji } from '@tne/sdk';
import type { FocusEvent, KeyboardEvent } from 'react';
import { nextMenuIndex } from '../src/components/AccountControl.js';
import { closeOnFocusOut, menuKeyDown, ROLE_WORD, roleWord } from '../src/components/AccountMenu.js';
import { ToastProvider } from '../src/components/Toast.js';
import { AddNetworkButton, browserWallets, faucetText, FUJI_AVAX_FAUCET, shortNetworkName, SwitchNetworkButton, TestFunds, WalletButtons, walletName } from '../src/components/Wallet.js';
import { createQueryClient } from '../src/lib/queryClient.js';
import { wagmiConfig } from '../src/lib/wagmi.js';
import { deployment } from './fixtures.js';

const inApp = (node: ReactNode): string =>
  renderToStaticMarkup(
    <WagmiProvider config={wagmiConfig} reconnectOnMount={false}>
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <ToastProvider>{node}</ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </WagmiProvider>,
  );

const text = (markup: string): string =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

const c = (id: string, name: string) => ({ id, name, uid: `${id}-uid` });

describe('browser wallets on offer', () => {
  const demo = c('tneDemo', 'Demo accounts');
  const isDemo = (x: { id: string }) => x.id === 'tneDemo';

  it('lists wallets that announce themselves by name, never the demo connector', () => {
    const list = browserWallets([c('injected', 'Injected'), c('app.core', 'Core'), c('io.metamask', 'MetaMask'), demo], isDemo, true);
    assert.deepEqual(
      list.map((w) => [w.connector.id, w.label]),
      [
        ['app.core', 'Core'],
        ['io.metamask', 'MetaMask'],
      ],
    );
  });

  it('falls back to the plain injected provider as "Browser wallet", and offers nothing without one', () => {
    assert.deepEqual(
      browserWallets([c('injected', 'Injected'), demo], isDemo, true).map((w) => w.label),
      ['Browser wallet'],
    );
    assert.deepEqual(browserWallets([c('injected', 'Injected'), demo], isDemo, false), []);
  });

  it('says where to get a wallet when the page has none', () => {
    const out = inApp(<WalletButtons />);
    assert.equal(text(out), 'No browser wallet found: install Core or MetaMask , then reload.');
    assert.ok(out.includes('href="https://core.app/"') && out.includes('href="https://metamask.io/"'));
    // Each link that leaves the app carries the drawn external mark (the fonts have no arrow glyphs).
    assert.equal(out.match(/<svg/g)?.length, 2);
  });
});

describe('network helpers', () => {
  it('names networks briefly for buttons', () => {
    assert.equal(shortNetworkName(43113), 'Fuji');
    assert.equal(shortNetworkName(31337), 'Local devnet');
    assert.equal(shortNetworkName(202612), 'T&E L1');
  });

  it('disables "Add network" with a reason when there is no browser wallet', () => {
    const out = inApp(<AddNetworkButton chain={avalancheFuji} />);
    assert.match(out, /<button type="button" class="[^"]*" disabled="">Add Avalanche Fuji to wallet<\/button><span class="text-caption text-fg-3">No browser wallet found<\/span>/);
    // In the account menu, whose Browser wallet group says so already, the item comes alone.
    const item = inApp(<AddNetworkButton chain={avalancheFuji} className="item" role="menuitem" tabIndex={-1} hint={false} />);
    assert.ok(item.startsWith('<button type="button" class="item" role="menuitem" tabindex="-1" disabled="">Add Avalanche Fuji to wallet</button>'), item);
    assert.doesNotMatch(item, /No browser wallet found/);
  });

  it('points to the Fuji faucet for gas, and to the app faucet for tUSDC only where the market runs', () => {
    const out = inApp(<TestFunds chainId={43113} />);
    // this build has the market on Fuji, so the tUSDC line points to its Faucet button
    assert.equal(text(out), 'Gas: test AVAX from the Fuji faucet . Test tUSDC: once a wallet is connected, the Faucet button by the Network selector mints it.');
    assert.ok(out.includes(`href="${FUJI_AVAX_FAUCET}"`));
    assert.equal(inApp(<TestFunds chainId={31337} />), inApp(null));
  });

  it('says where the Faucet button is, and only on a network where this build has the market', () => {
    const fuji = deployment(43113);
    assert.equal(faucetText(43113, [fuji]), 'Test tUSDC: once a wallet is connected, the Faucet button by the Network selector mints it.');
    assert.equal(faucetText(43113, []), null);
    // a record without the market contracts does not count
    assert.equal(faucetText(43113, [{ ...fuji, contracts: {} }]), null);
    assert.doesNotMatch(faucetText(43113, [fuji]) ?? '', /header/);
  });

  it('shows no switch button without a connected browser wallet', () => {
    assert.equal(inApp(<SwitchNetworkButton />), inApp(null));
  });
});

describe('account menu keys', () => {
  it('moves down and up with wrap-around, and jumps with Home and End', () => {
    assert.equal(nextMenuIndex('ArrowDown', -1, 4), 0);
    assert.equal(nextMenuIndex('ArrowDown', 3, 4), 0);
    assert.equal(nextMenuIndex('ArrowUp', 0, 4), 3);
    assert.equal(nextMenuIndex('ArrowUp', -1, 4), 3);
    assert.equal(nextMenuIndex('Home', 2, 4), 0);
    assert.equal(nextMenuIndex('End', 0, 4), 3);
    assert.equal(nextMenuIndex('Tab', 0, 4), undefined);
    assert.equal(nextMenuIndex('ArrowDown', 0, 0), undefined);
  });

  it('closes on Escape and Shift+Tab and gives focus back to the button; Tab is left to the browser', () => {
    const run = (key: string, shiftKey = false) => {
      const calls: string[] = [];
      const e = { key, shiftKey, preventDefault: () => calls.push('prevent'), currentTarget: { querySelectorAll: () => [] } } as unknown as KeyboardEvent<HTMLElement>;
      menuKeyDown(e, () => calls.push('close'), { current: { focus: () => calls.push('focus button') } as unknown as HTMLButtonElement });
      return calls;
    };
    assert.deepEqual(run('Escape'), ['prevent', 'close', 'focus button']);
    assert.deepEqual(run('Tab', true), ['prevent', 'close', 'focus button']);
    // Tab moves on to the next control (the items are out of the tab order); the focus-out closes the menu.
    assert.deepEqual(run('Tab'), []);
  });

  it('closes the open menu once focus moves outside it, never for a move inside or away from the page', () => {
    const inside = { id: 'item' };
    const outside = { id: 'next control' };
    const wrapper = { contains: (n: unknown) => n === inside };
    const blur = (open: boolean, relatedTarget: object | null): number => {
      let closed = 0;
      closeOnFocusOut(open, () => closed++)({ currentTarget: wrapper, relatedTarget } as unknown as FocusEvent<HTMLElement>);
      return closed;
    };
    assert.equal(blur(true, outside), 1);
    assert.equal(blur(true, inside), 0, 'moving between its own parts keeps it open');
    assert.equal(blur(false, outside), 0, 'a closed menu stays closed');
    assert.equal(blur(true, null), 0, 'focus leaving the page keeps it open');
  });

  it('names each role of the seed accounts one way, in the menus and in the prompts', () => {
    assert.equal(roleWord('buyer'), 'buyer');
    assert.equal(roleWord('consentAuthority'), 'consent authority');
    assert.equal(roleWord('corporateSeller'), 'commitment seller');
    assert.equal(roleWord('liquidityProvider'), 'liquidity provider');
    assert.equal(roleWord('somethingNew'), 'somethingNew');
    for (const word of Object.values(ROLE_WORD)) assert.doesNotMatch(word, /simulated|oracle|admin|fees|desk seller|fund LP/);
  });
});

describe('wallet names', () => {
  it('calls the plain injected provider "Browser wallet" everywhere, and an announced wallet by its name', () => {
    assert.equal(walletName({ id: 'injected', name: 'Injected' }), 'Browser wallet');
    assert.equal(walletName({ id: 'io.metamask', name: 'MetaMask' }), 'MetaMask');
  });
});
