/**
 * App-shell behaviour: toast list rules and rendering, the persisted theme choice, and the protocol
 * gate (the "not deployed" notice on a network without a deployment, the page on one with it).
 */
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { WagmiProvider } from 'wagmi';
import { listDeployments } from '@tne/sdk';
import { networkWithId, ProtocolGate } from '../src/components/ProtocolGate.js';
import { autoDismisses, placeToast, ToastProvider, ToastRegion, type ToastData } from '../src/components/Toast.js';
import { CHAINS } from '../src/lib/chains.js';
import { getSelectedChainId, setSelectedChainId } from '../src/lib/network.js';
import { createQueryClient } from '../src/lib/queryClient.js';
import { isSnapshotChain } from '../src/lib/snapshot.js';
import { applyTheme, readTheme } from '../src/lib/theme.js';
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

describe('toasts', () => {
  const t = (id: number, title: string): ToastData => ({ id, kind: 'pending', title });

  it('replaces a toast in place and adds new ones last, keeping the five newest', () => {
    const list = [t(1, 'a'), t(2, 'b')];
    assert.deepEqual(placeToast(list, 2, { kind: 'ok', title: 'b done' }), [t(1, 'a'), { id: 2, kind: 'ok', title: 'b done' }]);
    assert.deepEqual(
      placeToast(list, 3, { kind: 'info', title: 'c' }).map((x) => x.id),
      [1, 2, 3],
    );
    const full = [1, 2, 3, 4, 5].map((i) => t(i, String(i)));
    assert.deepEqual(
      placeToast(full, 6, { kind: 'error', title: 'f' }).map((x) => x.id),
      [2, 3, 4, 5, 6],
    );
  });

  it('lets confirmed and info toasts leave on their own, never pending or failed ones', () => {
    assert.deepEqual(
      (['pending', 'ok', 'error', 'info'] as const).map(autoDismisses),
      [false, true, false, true],
    );
  });

  it('shows the hash with an explorer link when there is one, and details only when they add something', () => {
    const hash = `0x${'ab'.repeat(32)}`;
    const out = renderToStaticMarkup(
      <ToastRegion
        onDismiss={() => undefined}
        toasts={[
          { id: 1, kind: 'ok', title: 'Buy 2 lots · confirmed in block 1,207', hash, href: `https://testnet.snowtrace.io/tx/${hash}` },
          { id: 2, kind: 'error', title: 'Buy 2 lots: Trading in this series has closed (TradingClosed)', detail: 'execution reverted: TradingClosed()', hash },
          { id: 3, kind: 'error', title: 'Same', detail: 'Same' },
        ]}
      />,
    );
    assert.match(out, /role="status" aria-live="polite"/);
    // The explorer link carries the drawn external mark (the fonts have no arrow glyphs).
    assert.match(out, new RegExp(`<a href="https://testnet.snowtrace.io/tx/${hash}" target="_blank" rel="noreferrer"[^>]*><span class="font-mono">0xabab…abab</span><svg`));
    assert.match(out, new RegExp(`<span title="${hash}">tx <span class="font-mono">0xabab…abab</span></span>`));
    assert.equal((out.match(/<details/g) ?? []).length, 1);
    assert.match(text(out), /^Confirmed Close Buy 2 lots · confirmed in block 1,207 .* Failed Close Buy 2 lots: Trading in this series has closed/);
  });
});

describe('theme', () => {
  const g = globalThis as unknown as { localStorage?: Storage; document?: unknown };
  afterEach(() => {
    delete g.localStorage;
    delete g.document;
  });

  function fakeBrowser(stored: string | null) {
    const store = new Map<string, string>(stored === null ? [] : [['tne.theme', stored]]);
    const attrs = new Map<string, string>();
    g.localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    } as Storage;
    g.document = {
      documentElement: { setAttribute: (k: string, v: string) => void attrs.set(k, v), removeAttribute: (k: string) => void attrs.delete(k) },
    };
    return { store, attrs };
  }

  it('reads the stored choice, defaulting to the system scheme', () => {
    assert.equal(readTheme(), 'system', 'no storage at all');
    fakeBrowser('dark');
    assert.equal(readTheme(), 'dark');
    fakeBrowser('sepia');
    assert.equal(readTheme(), 'system');
  });

  it('stamps data-theme for light and dark, and clears it for the system scheme', () => {
    const { store, attrs } = fakeBrowser(null);
    applyTheme('light');
    assert.equal(attrs.get('data-theme'), 'light');
    assert.equal(store.get('tne.theme'), 'light');
    applyTheme('system');
    assert.equal(attrs.has('data-theme'), false);
    assert.equal(store.has('tne.theme'), false);
  });
});

describe('ProtocolGate', () => {
  const initial = getSelectedChainId();
  afterEach(() => setSelectedChainId(initial));

  it('explains a network without a deployment and offers the networks that have one', (ctx) => {
    // Fuji until the Deploy to Fuji action records a deployment, then the local L1 stand-in (202612)
    const bare = CHAINS.find((c) => !isSnapshotChain(c.id) && !listDeployments().some((d) => d.chainId === c.id));
    if (!bare) {
      ctx.skip('every network of this build has a deployment');
      return;
    }
    setSelectedChainId(bare.id);
    const t = text(inApp(<ProtocolGate>{<p>market page</p>}</ProtocolGate>));
    const head = `Network Not deployed on ${networkWithId(bare.name, bare.id)} This build carries no deployment for chain ${bare.id}.`;
    assert.ok(t.startsWith(head), `${JSON.stringify(t.slice(0, 160))} starts with ${JSON.stringify(head)}`);
    assert.doesNotMatch(t, /market page/);
    const elsewhere = listDeployments().filter((d) => d.chainId !== bare.id && d.contracts['CapacityExchange']);
    if (elsewhere.some((d) => d.chainId === 31337)) assert.match(t, /Switch to Local devnet/);
    else assert.match(t, /No network in this build has a deployment yet\./);
  });

  it('names the network with its chain id, never with two pairs of brackets', () => {
    assert.equal(networkWithId('Avalanche Fuji', 43113), 'Avalanche Fuji (43113)');
    assert.equal(networkWithId('T&E Compute L1 (local)', 202612), 'T&E Compute L1 (local) \u00b7 chain 202612');
  });

  it('renders the page on a network with a deployment while its liveness is being read', (ctx) => {
    if (!listDeployments().some((d) => d.chainId === 31337 && d.contracts['CapacityExchange'])) {
      ctx.skip('this build bundles no local deployment');
      return;
    }
    setSelectedChainId(31337);
    assert.match(text(inApp(<ProtocolGate>{<p>market page</p>}</ProtocolGate>)), /market page/);
  });
});
