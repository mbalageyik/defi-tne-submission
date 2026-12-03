/**
 * The Atlas shell's new parts (docs/DESIGN.md §3.2): the page frame and its header (one h1, the
 * breadcrumb, the lede, the terms, the aside) and the network status line in each of its states.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { networkStatusText, type NetworkStatusInput } from '../src/components/NetworkStatus.js';
import { Page, PageHeader } from '../src/components/Page.js';

const text = (markup: string): string =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

const AT = BigInt(Date.UTC(2026, 11, 5, 10, 4) / 1000);

const base: NetworkStatusInput = {
  chainId: 31337,
  name: 'Local devnet',
  snapshot: false,
  head: { number: 969n, now: AT },
  headError: false,
  rpcUrl: 'http://127.0.0.1:8545',
  gateway: 'up',
  keeper: 'up',
  deployed: true,
};

describe('network status', () => {
  it('says "Reading chain {id}…" until the first head arrives, and nothing else', () => {
    const t = networkStatusText({ ...base, head: undefined });
    assert.equal(t.state, 'reading');
    assert.equal(t.word, 'Reading chain 31337…');
    assert.equal(t.sentence, 'Reading chain 31337…');
  });

  it('is live with the block and the chain time, and the services that answer', () => {
    const t = networkStatusText(base);
    assert.equal(t.state, 'live');
    assert.equal(t.word, 'Live');
    assert.equal(t.full, 'Local devnet · chain 31337 · block 969 · chain time 5 Dec 2026 10:04 UTC · gateway up · keeper up');
    assert.equal(t.strip, 'chain 31337 · block 969 · chain time 5 Dec 2026 10:04 UTC · gateway up · keeper up');
    assert.equal(t.short, 'block 969 · 10:04 UTC');
    assert.equal(t.sentence, `Live · ${t.full}`);
  });

  it('leaves out services this build has none of, and says when the network has no market', () => {
    const t = networkStatusText({ ...base, chainId: 43113, name: 'Avalanche Fuji', gateway: 'none', keeper: 'none', deployed: false });
    assert.equal(t.full, 'Avalanche Fuji · chain 43113 · block 969 · chain time 5 Dec 2026 10:04 UTC · no market deployed');
    const down = networkStatusText({ ...base, gateway: 'down', keeper: 'checking' });
    assert.match(down.full, /gateway not answering$/);
  });

  it('is recorded on the Demo snapshot: its block and chain time, no services, nothing live', () => {
    const t = networkStatusText({ ...base, chainId: 313370, name: 'Demo snapshot', snapshot: true });
    assert.equal(t.state, 'recorded');
    assert.equal(t.word, 'Recorded');
    assert.equal(t.full, 'Demo snapshot · block 969 · chain time 5 Dec 2026 10:04 UTC');
    assert.doesNotMatch(t.sentence, /gateway|keeper|Live/);
  });

  it('says the RPC is not answering, with its address', () => {
    const t = networkStatusText({ ...base, headError: true });
    assert.equal(t.state, 'down');
    assert.equal(t.word, 'RPC not answering');
    assert.equal(t.full, 'Local devnet · chain 31337 · http://127.0.0.1:8545');
    assert.doesNotMatch(t.sentence, /undefined|null|NaN/);
  });
});

describe('page frame', () => {
  const render = (node: React.ReactNode): string => renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);

  it('has one h1, the kicker, the lede, the terms and the aside', () => {
    const out = render(
      <Page>
        <PageHeader kicker="Markets" title="Series" lede="One series per index key and delivery window." glossary={['dgt', 'lot']} aside="chain 31337 · block 969" />
      </Page>,
    );
    assert.equal(out.match(/<h1/g)?.length, 1);
    assert.match(out, /<h1[^>]*>Series<\/h1>/);
    assert.equal(text(out).indexOf('Markets'), 0);
    assert.ok(text(out).includes('One series per index key and delivery window.'));
    assert.match(out, /aria-label="Terms on this page"/);
    assert.ok(text(out).includes('chain 31337 · block 969'));
    assert.match(out, /max-w-page/);
  });

  it('keeps the breadcrumb a "Breadcrumb" navigation, the kicker as the current page', () => {
    const out = render(<PageHeader kicker="Series #18" title="DGT.G1.USE.D2" crumbs={[{ to: '/markets', label: 'Markets' }]} />);
    assert.match(out, /<nav aria-label="Breadcrumb">/);
    assert.match(out, /<a [^>]*href="\/markets"[^>]*>Markets<\/a>/);
    assert.match(out, /<li aria-current="page">Series #18<\/li>/);
    assert.equal(out.match(/<h1/g)?.length, 1);
  });

  it('places a title that brings its own h1 as it is', () => {
    const out = render(<PageHeader kicker="Series #18" title={<h1 className="type-key">DGT.G1</h1>} ownHeading />);
    assert.equal(out.match(/<h1/g)?.length, 1);
    assert.match(out, /<h1 class="type-key">DGT.G1<\/h1>/);
  });

  it('runs full-bleed when wide, the text parts placing themselves in the column', () => {
    const out = render(<Page wide>x</Page>);
    assert.doesNotMatch(out, /max-w-page/);
  });
});
