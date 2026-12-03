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
import { nextMenuIndex } from '../src/components/AccountControl.js';
import { ToastProvider } from '../src/components/Toast.js';
import { AddNetworkButton, browserWallets, FUJI_AVAX_FAUCET, shortNetworkName, SwitchNetworkButton, TestFunds, WalletButtons } from '../src/components/Wallet.js';
import { createQueryClient } from '../src/lib/queryClient.js';
import { wagmiConfig } from '../src/lib/wagmi.js';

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
  });

  it('points to the Fuji faucet for gas and to the app faucet for tUSDC, on Fuji only', () => {
    const out = inApp(<TestFunds chainId={43113} />);
    assert.equal(text(out), 'Gas: test AVAX from the Fuji faucet . Test tUSDC: the Faucet button in the header, once connected.');
    assert.ok(out.includes(`href="${FUJI_AVAX_FAUCET}"`));
    assert.equal(inApp(<TestFunds chainId={31337} />), inApp(null));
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
});
