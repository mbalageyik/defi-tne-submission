/**
 * First-reader hints: the glossary of the market's words under page titles, the Overview's first
 * screen (where to go, what network this is), short demo names on buttons, and plural-correct counts.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { WagmiProvider } from 'wagmi';
import { Glossary } from '../src/components/Glossary.js';
import { ToastProvider } from '../src/components/Toast.js';
import { noun } from '../src/lib/format.js';
import { GLOSSARY, type GlossaryKey } from '../src/lib/glossary.js';
import { createQueryClient } from '../src/lib/queryClient.js';
import { wagmiConfig } from '../src/lib/wagmi.js';
import { OverviewPage, shortDemoName } from '../src/pages/Overview.js';

const text = (markup: string): string =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

describe('glossary', () => {
  it('explains the words a first reader stops at: DGT, dTok, lot, imbalance', () => {
    assert.match(GLOSSARY.dgt.text, /capacity contract for graded AI throughput/);
    assert.match(GLOSSARY.dtok.text, /normalized tokens/);
    assert.match(GLOSSARY.lot.text, /10,000 dTok per minute/);
    assert.match(GLOSSARY.imbalance.text, /delivers short pays holders/);
  });

  it('renders the chosen terms as a labelled definition list', () => {
    const out = renderToStaticMarkup(<Glossary terms={['dtok', 'lot']} />);
    assert.match(out, /^<dl aria-label="Terms on this page"/);
    assert.equal(text(out), `dTok ${GLOSSARY.dtok.text} Lot ${GLOSSARY.lot.text}`);
  });

  it('keeps every meaning to one short line', () => {
    for (const k of Object.keys(GLOSSARY) as GlossaryKey[]) assert.ok(GLOSSARY[k].text.length <= 140, k);
  });
});

describe('Overview first screen', () => {
  const overview = (): string =>
    renderToStaticMarkup(
      <WagmiProvider config={wagmiConfig} reconnectOnMount={false}>
        <QueryClientProvider client={createQueryClient()}>
          <MemoryRouter>
            <ToastProvider>
              <OverviewPage />
            </ToastProvider>
          </MemoryRouter>
        </QueryClientProvider>
      </WagmiProvider>,
    );

  it('says where to go first and how the local devnet works, then explains its words', () => {
    const out = overview();
    // the one primary (magenta) action of the view is Buy compute: a tile with what buying costs under its name
    assert.match(out, /<a(?=[^>]*href="\/markets")(?=[^>]*\bbg-primary\b)[^>]*><span[^>]*>Buy compute<svg/);
    assert.equal((out.match(/[" ]bg-primary[" ]/g) ?? []).length, 1);
    assert.match(out, /<a(?=[^>]*href="\/provide")[^>]*><span[^>]*>Sell capacity<svg/);
    assert.match(out, /role="group" aria-label="Ways in"/);
    // the index link ends in an arrow glued to its last word
    assert.match(out, /href="\/index"[^>]*><span>Read the <span class="whitespace-nowrap">index<svg[^>]*aria-hidden="true"/);
    const t = text(out);
    assert.match(t, /Local devnet: no wallet needed, act as a demo account from the header or the table at the end of this page\. DGT /);
    // the ways in come before the index board (the region "Index · official values")
    assert.match(out, /<section aria-label="Index · official values"/);
    assert.ok(t.indexOf('Buy compute') < t.indexOf('Compute Price Index'));
    assert.ok(out.indexOf('>Buy compute') < out.indexOf('aria-label="Index · official values"'));
  });
});

describe('words on buttons and in captions', () => {
  it('shortens demo names for buttons', () => {
    assert.equal(shortDemoName('Lisbon Homelab (RTX 4090)'), 'Lisbon Homelab');
    assert.equal(shortDemoName('Corporate holder of an unused commitment'), 'Corporate holder');
    assert.equal(shortDemoName('Indie developer'), 'Indie developer');
    // The consent authority keeps its "simulated" label.
    assert.equal(shortDemoName('Provider consent desk (simulated)'), 'Provider consent desk (simulated)');
  });

  it('counts in the singular for one', () => {
    assert.equal(noun(1, 'claim'), 'claim');
    assert.equal(noun(0, 'claim'), 'claims');
    assert.equal(noun(2n, 'levy', 'levies'), 'levies');
    assert.equal(noun(1n, 'levy', 'levies'), 'levy');
  });
});
