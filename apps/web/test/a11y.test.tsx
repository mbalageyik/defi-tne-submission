/**
 * Accessibility details of shared components: the em dash reads its reason, the order book's action
 * column has a header and each take button names the order, copy buttons name what they copy, a failed
 * transaction is an alert, and a sideways-scrolling table takes focus only while it overflows.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { WagmiProvider } from 'wagmi';
import { Side, Source } from '@tne/sdk';
import { CopyButton } from '../src/components/CopyButton.js';
import { syncScrollFocus } from '../src/components/DataTable.js';
import { OrderBook } from '../src/components/series/OrderBook.js';
import { Stat } from '../src/components/Stat.js';
import { ToastRegion } from '../src/components/Toast.js';
import { buildBook, type BookOrder } from '../src/lib/book.js';
import { createQueryClient } from '../src/lib/queryClient.js';
import { wagmiConfig } from '../src/lib/wagmi.js';
import { ADDR, protocol, START } from './fixtures.js';

const order = (id: bigint, side: number, price: bigint): BookOrder => ({
  id,
  seriesId: 7n,
  maker: ADDR.brightwater,
  side,
  source: Source.Primary,
  price,
  lots: 2n,
  remaining: 2n,
  createdAt: START,
  active: true,
});

describe('accessible names', () => {
  it('reads a missing value as its reason, not as a dash', () => {
    const out = renderToStaticMarkup(<Stat label="Best bid" value={null} missing="no resting bid" />);
    assert.ok(out.includes('<span aria-hidden="true">—</span><span class="sr-only">no resting bid</span>'), out);
  });

  it('heads the order book action column and names each take button after its order', () => {
    const out = renderToStaticMarkup(
      <WagmiProvider config={wagmiConfig} reconnectOnMount={false}>
        <QueryClientProvider client={createQueryClient()}>
          <MemoryRouter>
            <OrderBook
              protocol={protocol(31337)}
              book={buildBook([order(41n, Side.Ask, 2_455_000n), order(42n, Side.Bid, 2_430_000n)])}
              names={new Map()}
              account={undefined}
              takeable
              selectedId={undefined}
              onTake={() => undefined}
            />
          </MemoryRouter>
        </QueryClientProvider>
      </WagmiProvider>,
    );
    assert.equal(out.split('<span class="sr-only">Action</span>').length - 1, 2, 'asks and bids');
    assert.ok(out.includes('aria-label="Buy into ask #41 at $2.455"'));
    assert.ok(out.includes('aria-label="Sell into bid #42 at $2.430"'));
  });

  it('names what a copy button copies, keeping its visible label first', () => {
    assert.ok(renderToStaticMarkup(<CopyButton text="0x1" what="CapacityExchange address" />).includes('aria-label="Copy CapacityExchange address"'));
    assert.ok(!renderToStaticMarkup(<CopyButton text="0x1" />).includes('aria-label'));
  });
});

describe('announcements', () => {
  it('makes a failed transaction an alert inside the polite region', () => {
    const out = renderToStaticMarkup(
      <ToastRegion
        toasts={[
          { id: 1, kind: 'pending', title: 'Buy 2 lots' },
          { id: 2, kind: 'error', title: 'Trading in this series has closed (TradingClosed)' },
        ]}
        onDismiss={() => undefined}
      />,
    );
    assert.match(out, /^<div class="[^"]*" role="status" aria-live="polite">/);
    // Both toasts sit inside the one polite region; only the failure is an alert.
    assert.equal(out.match(/role="alert"/g)?.length, 1);
    assert.ok(out.indexOf('role="alert"') > out.indexOf('Buy 2 lots'), 'the pending toast is not an alert');
    assert.match(out, /role="alert">.*Trading in this series has closed/);
  });
});

describe('keyboard scrolling', () => {
  const fake = (scrollWidth: number, clientWidth: number) => {
    const attrs = new Map<string, string>();
    return {
      attrs,
      el: {
        scrollWidth,
        clientWidth,
        setAttribute: (k: string, v: string) => void attrs.set(k, v),
        removeAttribute: (k: string) => void attrs.delete(k),
      },
    };
  };

  it('puts a table container in the tab order only while it overflows', () => {
    const wide = fake(900, 390);
    syncScrollFocus(wide.el);
    assert.equal(wide.attrs.get('tabindex'), '0');
    const fits = fake(390, 390);
    fits.attrs.set('tabindex', '0');
    syncScrollFocus(fits.el);
    assert.equal(fits.attrs.has('tabindex'), false);
  });

  it('names a focusable scroll container as a region only while it is focusable', () => {
    const wide = fake(900, 390);
    syncScrollFocus(wide.el, 'Holdings');
    assert.deepEqual(Object.fromEntries(wide.attrs), { tabindex: '0', role: 'region', 'aria-label': 'Holdings' });
    wide.el.scrollWidth = 390;
    syncScrollFocus(wide.el, 'Holdings');
    assert.equal(wide.attrs.size, 0, 'no tab stop and no landmark once the content fits');
    // Without a label a container keeps whatever role it has.
    const bare = fake(900, 390);
    bare.attrs.set('role', 'log');
    syncScrollFocus(bare.el);
    assert.equal(bare.attrs.get('role'), 'log');
  });
});

describe('order book takes', () => {
  it('stops primary asks at delivery start and keeps resale asks and bids takeable until the window ends', async () => {
    const { takeBlocker } = await import('../src/components/series/OrderBook.js');
    assert.equal(takeBlocker({ side: Side.Ask, source: Source.Primary }, true, true), undefined);
    assert.equal(takeBlocker({ side: Side.Ask, source: Source.Primary }, true, false), 'Primary trading closed at delivery start; resale asks stay open');
    assert.equal(takeBlocker({ side: Side.Ask, source: Source.Resale }, true, false), undefined);
    assert.equal(takeBlocker({ side: Side.Bid, source: Source.Primary }, true, false), undefined);
    assert.equal(takeBlocker({ side: Side.Bid, source: Source.Primary }, false, true), 'This series no longer trades');
  });
});
