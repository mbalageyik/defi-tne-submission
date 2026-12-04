/**
 * The Atlas shell's new parts (docs/DESIGN.md §3.2): the page frame and its header (one h1, the
 * breadcrumb, the lede, the terms, the aside) and the network status line in each of its states.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { WagmiProvider } from 'wagmi';
import { listDeployments } from '@tne/sdk';
import { AccountButton, MENU_ITEM } from '../src/components/AccountMenu.js';
import { Footer, FOOTER_COLUMNS, footerActivityText, testNetworkText } from '../src/components/Footer.js';
import { gluedLine, networkStatusText, type NetworkStatusInput } from '../src/components/NetworkStatus.js';
import { Page, PageHeader } from '../src/components/Page.js';
import { Command } from '../src/components/States.js';
import { ToastRegion } from '../src/components/Toast.js';
import { activityDisclosure } from '../src/lib/disclosure.js';
import { MODE_TEXT } from '../src/lib/networkInfo.js';
import { createQueryClient } from '../src/lib/queryClient.js';
import { SNAPSHOT_CHAIN_ID } from '../src/lib/snapshot.js';
import { wagmiConfig } from '../src/lib/wagmi.js';
import { deployment } from './fixtures.js';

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

  it('says a head missing from the Demo snapshot is not recorded, never "Reading chain" for ever nor a dead RPC', () => {
    const t = networkStatusText({ ...base, chainId: 313370, name: 'Demo snapshot', snapshot: true, head: undefined, headError: true });
    assert.equal(t.state, 'down');
    assert.equal(t.word, 'Head not recorded');
    assert.equal(t.full, 'Demo snapshot · the chain head is not in the recording');
    assert.doesNotMatch(t.sentence, /Reading chain|RPC/);
  });

  it('says the RPC is not answering, with its address', () => {
    const t = networkStatusText({ ...base, headError: true });
    assert.equal(t.state, 'down');
    assert.equal(t.word, 'RPC not answering');
    assert.equal(t.full, 'Local devnet · chain 31337 · http://127.0.0.1:8545');
    assert.doesNotMatch(t.sentence, /undefined|null|NaN/);
  });

  it('breaks its line only after a " · ", never inside the chain time, and lets a long address wrap', () => {
    const t = networkStatusText(base);
    assert.equal(t.parts.join(' · '), t.full);
    const line = gluedLine(t.parts);
    // every separator hangs on the part before it, so no line starts with the dot
    assert.doesNotMatch(line, / ·/);
    assert.equal(line.replace(/\u00a0/g, ' '), t.full);
    // the only breakable spaces are the ones after a separator
    assert.deepEqual(
      line.split(' '),
      ['Local\u00a0devnet\u00a0·', 'chain\u00a031337\u00a0·', 'block\u00a0969\u00a0·', 'chain\u00a0time\u00a05\u00a0Dec\u00a02026\u00a010:04\u00a0UTC\u00a0·', 'gateway\u00a0up\u00a0·', 'keeper\u00a0up'],
    );
    // an RPC address keeps its ordinary spaces (it has none) and may wrap anywhere in the footer
    const down = gluedLine(networkStatusText({ ...base, headError: true, rpcUrl: 'https://api.avax-test.network/ext/bc/C/rpc' }).parts);
    assert.ok(down.endsWith(' https://api.avax-test.network/ext/bc/C/rpc'));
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

  it('makes each breadcrumb link a 44 px tap target on phones and touch tablets, pulled back so the label line keeps its rhythm', () => {
    const out = render(<PageHeader kicker="Slice #1" title="PTU" crumbs={[{ to: '/desk', label: 'Desk' }]} />);
    const cls = out.match(/<a [^>]*class="([^"]+)"[^>]*href="\/desk"/)?.[1] ?? out.match(/<a [^>]*href="\/desk"[^>]*class="([^"]+)"/)?.[1] ?? '';
    for (const at of ['max-md', 'pointer-coarse']) {
      for (const c of ['min-h-11', '-my-3.5', 'px-2', '-mx-2']) assert.ok(cls.split(' ').includes(`${at}:${c}`), `${at}:${c} in ${cls}`);
    }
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

describe('footer', () => {
  const footer = (): string =>
    renderToStaticMarkup(
      <WagmiProvider config={wagmiConfig} reconnectOnMount={false}>
        <QueryClientProvider client={createQueryClient()}>
          <MemoryRouter>
            <Footer />
          </MemoryRouter>
        </QueryClientProvider>
      </WagmiProvider>,
    );

  it('is a night band with what we are building, the deployment line quoted from the record, and the chain line', () => {
    const out = footer();
    assert.match(out, /^<footer class="night /);
    const t = text(out);
    assert.ok(t.includes('Exchange of AI: a market for graded AI compute that we are building on Avalanche.'), t);
    const local = listDeployments().find((d) => d.chainId === 31337);
    assert.ok(local, 'the bundled local deployment');
    assert.ok(t.includes(MODE_TEXT[local.mode]), 'the deployment line quotes MODE_TEXT');
    // Until the head is read: exactly the words the recorder and the e2e helpers wait for.
    assert.ok(t.includes('Reading chain 31337…'), t);
  });

  it('links each route once, and shows no clocks and no giant wordmark', () => {
    const out = footer();
    const hrefs = [...out.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    const routes = hrefs.filter((h) => h !== '/');
    assert.deepEqual(new Set(routes).size, routes.length, `one link per route: ${routes.join(', ')}`);
    assert.deepEqual([...routes].sort(), ['/assurance', '/desk', '/index', '/markets', '/network', '/provide', '/use', '/wallet']);
    assert.ok(text(out).includes('Index and methodology') && text(out).includes('Network and contracts'));
    assert.doesNotMatch(text(out), /\b\d{1,2}:\d{2}\b/, 'no clock time before the chain head is read');
    assert.doesNotMatch(text(out), /Istanbul|US East \d|EU West \d/);
    assert.equal(out.match(/exchangeof/g)?.length, 1, 'the small lockup only');
  });

  it('says what the test network is, and on the Demo snapshot that it is a recording', () => {
    assert.equal(testNetworkText(31337), 'Local devnet is a test network on your machine; tUSDC and every balance here are test tokens with no value.');
    assert.match(testNetworkText(SNAPSHOT_CHAIN_ID), /^The Demo snapshot is a recording of a test network on a developer's machine; tUSDC and every balance here are test tokens with no value\.$/);
  });

  it('discloses demo activity only on a network where the market runs', () => {
    const local = [deployment(31337)];
    assert.equal(footerActivityText(31337, local), activityDisclosure(31337));
    assert.ok(footerActivityText(31337, local));
    // Fuji and the T&E L1 have activity disclosures, but without the market there are no trades to disclose.
    assert.equal(footerActivityText(43113, local), null);
    assert.equal(footerActivityText(202612, []), null);
    assert.equal(footerActivityText(43113, [...local, deployment(43113)]), activityDisclosure(43113));
  });

  it('keeps every footer link a 44 px row below 768 px and on touch screens', () => {
    const out = footer();
    const links = [...out.matchAll(/<a [^>]*class="([^"]+)"[^>]*href="\/(?:markets|desk|provide|use|assurance|index|network)"/g)].map((m) => m[1] ?? '');
    assert.equal(links.length, 7);
    for (const cls of links) {
      assert.ok(cls.split(' ').includes('min-h-11'), cls);
      assert.ok(cls.split(' ').includes('md:min-h-9') && !cls.includes('sm:min-h-9'), cls);
      // a touch tablet (an iPad at 820 or 1180 px) keeps the 44 px row
      assert.ok(cls.split(' ').includes('pointer-coarse:min-h-11'), cls);
    }
    const lockup = out.match(/<a [^>]*aria-label="Exchange of AI, overview"[^>]*class="([^"]+)"/)?.[1] ?? out.match(/<a [^>]*class="([^"]+)"[^>]*aria-label="Exchange of AI, overview"/)?.[1] ?? '';
    assert.ok(lockup.split(' ').includes('pointer-coarse:min-h-11'), lockup);
  });

  it('keeps the footer columns to the three groups of the design', () => {
    assert.deepEqual(
      FOOTER_COLUMNS.map((c) => c.title),
      ['Market', 'Take part', 'Reference'],
    );
  });
});

describe('account button', () => {
  const ref = { current: null };
  it('carries the test id, the "View ·" or "Demo ·" prefix in the label face, and the name as its own element', () => {
    const out = renderToStaticMarkup(<AccountButton buttonRef={ref} open={false} onToggle={() => undefined} name="Indie developer" prefix="View" connected />);
    assert.match(out, /data-testid="account-menu"/);
    // From 768 px it reads "View ·" (innerText "VIEW ·", which the snapshot recorder waits for at 1440); on phones "View" sits over the name.
    assert.match(out, /<span class="type-label [^"]*">View<span class="max-md:hidden"> ·<\/span><\/span>/);
    assert.match(out, /<span class="[^"]*truncate[^"]*">Indie developer<\/span>/);
    assert.match(out, /title="Indie developer"/, 'the full name as the title, for the ellipsis on phones');
    assert.match(out, /max-md:max-w-30/, 'at most 120 px on phones');
    assert.match(out, /aria-haspopup="menu" aria-expanded="false"/);
  });

  it('is the ink button while nothing is connected, the secondary one with a dot once an account is', () => {
    const idle = renderToStaticMarkup(<AccountButton buttonRef={ref} open={false} onToggle={() => undefined} name="Act as…" connected={false} />);
    assert.match(idle, /bg-fg text-ground/);
    assert.doesNotMatch(idle, /rounded-full bg-fg/);
    const on = renderToStaticMarkup(<AccountButton buttonRef={ref} open onToggle={() => undefined} name="0x1CBd…C9Ec" connected caution />);
    assert.match(on, /border-edge/);
    assert.match(on, /rotate-45 bg-caution-mark/, 'a wallet on another chain: the caution diamond');
  });
});

describe('menus on touch screens', () => {
  it('makes every account and View as menu item 44 px on phones and touch screens', () => {
    for (const c of ['min-h-10', 'max-md:min-h-11', 'pointer-coarse:min-h-11']) assert.ok(MENU_ITEM.split(' ').includes(c), c);
  });
});

describe('toasts on phones', () => {
  it('makes the explorer link and the Details summary 44 px tap targets below 768 px', () => {
    const hash = `0x${'cd'.repeat(32)}`;
    const out = renderToStaticMarkup(
      <ToastRegion
        onDismiss={() => undefined}
        toasts={[{ id: 1, kind: 'error', title: 'Buy failed', detail: 'execution reverted', hash, href: `https://testnet.snowtrace.io/tx/${hash}` }]}
      />,
    );
    const link = out.match(/<a [^>]*class="([^"]+)"/)?.[1] ?? '';
    const summary = out.match(/<summary class="([^"]+)"/)?.[1] ?? '';
    for (const c of ['max-md:min-h-11', 'pointer-coarse:min-h-11']) {
      assert.ok(link.split(' ').includes(c), link);
      assert.ok(summary.split(' ').includes(c), summary);
    }
    assert.match(out, new RegExp(`<a [^>]*title="${hash}"`), 'the full hash as the title of the short one');
  });
});

describe('shell commands in running text', () => {
  it('keeps a short command on one line', () => {
    assert.equal(renderToStaticMarkup(<Command>pnpm dev</Command>), '<code class="whitespace-nowrap">pnpm dev</code>');
  });

  it('breaks a long command only between its words, never at the hyphens of a flag, and copies as written', () => {
    const out = renderToStaticMarkup(<Command>pnpm --filter @tne/contracts run deploy</Command>);
    assert.equal(out.match(/<span class="whitespace-nowrap">/g)?.length, 5);
    assert.match(out, /<span class="whitespace-nowrap">--filter<\/span>/);
    assert.equal(out.replace(/<[^>]+>/g, ''), 'pnpm --filter @tne/contracts run deploy', 'the text nodes give the command as written');
  });
});
