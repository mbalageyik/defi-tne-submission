/**
 * The Atlas additions to Provide and Use (docs/DESIGN.md §4.6, §4.7): the positions settled in full
 * folded under one row, the collateral bar's empty track and scale, the backend note as a sentence, and
 * the Demo snapshot's console that says why it cannot send.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { WagmiProvider } from 'wagmi';
import { zeroAddress, zeroHash } from 'viem';
import { DEFAULT_EXCHANGE_PARAMS, ProviderKind, ProviderStatus, providerEntityId, seriesTicker } from '@tne/sdk';
import { CollateralPanel } from '../src/components/provide/Collateral.js';
import { NodeSetup } from '../src/components/provide/NodeSetup.js';
import { PositionsTable, positionsFoldText } from '../src/components/provide/Positions.js';
import { EMPTY_REGISTRATION } from '../src/components/provide/Registry.js';
import { ToastProvider } from '../src/components/Toast.js';
import { RECORDED_CONSOLE, tryItBlocker } from '../src/components/use/TryIt.js';
import { registryDek } from '../src/pages/Provide.js';
import type { SeriesBookData } from '../src/lib/market.js';
import { foldPositions, NODE_BACKENDS, registrationMetadataURI, toRegistryRecord, type ProviderConsole, type ProviderPosition, type RegistryRecord } from '../src/lib/provide.js';
import { createQueryClient } from '../src/lib/queryClient.js';
import { wagmiConfig } from '../src/lib/wagmi.js';
import { ADDR, END, HOUR, protocol, SERIES, START } from './fixtures.js';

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
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

const LOCAL = protocol(31337);
const TICKER = seriesTicker(SERIES);
const BOOK: SeriesBookData = { primaryLots: 6n, settledLots: 0n, redeemedLots: 0n, sellerCount: 2, settledSellers: 0, escrow: 0n, buyerPool: 0n, redeemedAmount: 0n, finalized: false };

function record(): RegistryRecord {
  const r = toRegistryRecord({
    kind: ProviderKind.DataCenter,
    status: ProviderStatus.Qualified,
    track: 0,
    grade: 2,
    region: 1,
    dataClass: 2,
    registeredAt: START - 86_400n,
    updatedAt: START - 3_600n,
    entityId: providerEntityId(zeroAddress, 'Kestrel Compute'),
    modelDigest: `0x${'ab'.repeat(32)}`,
    teeQuoteHash: zeroHash,
    metadataURI: registrationMetadataURI({ name: 'Kestrel DC', model: 'llama3.1:8b', hardware: '8x H100, Frankfurt', backend: 'ollama', dataClass: 2 }),
  } as Parameters<typeof toRegistryRecord>[0]);
  assert.ok(r);
  return r;
}

function position(seriesId: bigint, over: Partial<ProviderPosition> = {}): ProviderPosition {
  return {
    seriesId,
    ticker: `${TICKER}#${seriesId}`,
    series: SERIES,
    book: BOOK,
    phase: 'awaiting-reports',
    lots: 2n,
    notional: 2_940_000n,
    settled: false,
    defaulted: false,
    deliveredBps: 0,
    sellerPayout: 0n,
    refund: 0n,
    imbalance: 0n,
    collateralSlashed: 0n,
    vaultCovered: 0n,
    report: undefined,
    settle: { can: false, reason: 'The delivery window has not ended', until: END },
    ...over,
  };
}

const settledInFull = (seriesId: bigint, lots = 2n, paid = 2_851_800n): ProviderPosition =>
  position(seriesId, { phase: 'finalized', settled: true, deliveredBps: 10_000, lots, sellerPayout: paid });

function consoleData(over: Partial<ProviderConsole> = {}): ProviderConsole {
  return {
    head: { number: 420n, timestamp: START },
    now: START - HOUR,
    account: ADDR.kestrel,
    params: DEFAULT_EXCHANGE_PARAMS,
    provider: record(),
    history: [],
    collateral: { deposited: 10_000_000_000n, required: 5_000_000_000n, openNotional: 2_940_000n, exposure: 0n, exposureKnown: false, free: 5_000_000_000n },
    balance: 2_000_000_000n,
    allowance: 0n,
    asks: [],
    positions: [],
    ...over,
  };
}

describe('positions settled in full fold under one row', () => {
  it('keeps what needs the provider in view and sums what the folded positions sold and paid', () => {
    const open = position(21n);
    const short = position(20n, { phase: 'finalized', settled: true, deliveredBps: 9_000, imbalance: 1_000_000n, collateralSlashed: 1_000_000n });
    const noReport = position(19n, { phase: 'finalized', settled: true, defaulted: true, deliveredBps: 10_000, sellerPayout: 1_000_000n });
    const f = foldPositions([open, settledInFull(18n, 3n, 4_000_000n), short, settledInFull(17n, 2n, 2_500_000n), noReport]);
    assert.deepEqual(
      f.active.map((p) => p.seriesId),
      [21n, 20n, 19n],
      'open, short and settled without a report stay in view, in their order',
    );
    assert.deepEqual(
      f.done.map((p) => p.seriesId),
      [18n, 17n],
    );
    assert.equal(f.doneLots, 5n);
    assert.equal(f.donePaid, 6_500_000n);
    assert.deepEqual(foldPositions([]), { active: [], done: [], doneLots: 0n, donePaid: 0n });
    assert.equal(positionsFoldText(2, 5n, 6_500_000n), '2 series settled, delivered in full · 5 lots · $6.50 paid');
    assert.equal(positionsFoldText(1, 1n, 1_000_000n), '1 series settled, delivered in full · 1 lot · $1.00 paid');
  });

  it('renders the summary row with Show them, the folded rows hidden in the table until it opens', () => {
    const out = inApp(<PositionsTable protocol={LOCAL} data={consoleData({ positions: [position(21n), settledInFull(18n), settledInFull(17n)] })} />);
    assert.match(out, /<button type="button"[^>]*aria-expanded="false"[^>]*aria-controls="([^"]+)"[^>]*>Show them<\/button>/);
    const id = /aria-controls="([^"]+)"/.exec(out)?.[1];
    assert.ok(id);
    // the folded rows are in the table (one DOM), hidden until the button opens them
    const folded = new RegExp(`<tbody id="${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" hidden="">(.*?)</tbody>`).exec(out)?.[1] ?? '';
    assert.ok(folded.includes('href="/series/18"') && folded.includes('href="/series/17"'), 'the folded rows render');
    assert.ok(!folded.includes('href="/series/21"'), 'the open position is not folded');
    assert.equal(folded.split('<tr').length - 1, 2);
    const t = text(out);
    assert.match(t, /2 series settled, delivered in full · 4 lots · \$5\.70 paid Show them/);
    assert.ok(t.indexOf('settled, delivered in full') > t.indexOf('The delivery window has not ended'), 'the open position comes first');
    // the caption still counts every position
    assert.match(t, /n = 3 series/);
  });

  it('says nothing is open when every position is settled in full, and keeps the fold', () => {
    const t = text(inApp(<PositionsTable protocol={LOCAL} data={consoleData({ positions: [settledInFull(18n)] })} />));
    assert.match(t, /Nothing open: every position is settled and delivered in full\. 1 series settled, delivered in full · 2 lots · \$2\.85 paid Show them/);
    assert.ok(!t.includes('No positions yet'));
  });
});

describe('the collateral bar', () => {
  it('draws a scale under the bar, from $0 to its full length', () => {
    const out = inApp(<CollateralPanel protocol={LOCAL} data={consoleData()} symbol="tUSDC" />);
    assert.match(out, /role="img" aria-label="Collateral: \$10,000\.00 deposited, \$5,000\.00 required, \$5,000\.00 free\."/);
    assert.match(text(out), /\$0 \$10,000\.00 backs open sales \$5,000\.00 free \$5,000\.00/);
  });

  it('is an empty track with a sentence, not two $0.00 swatches, before anything is deposited or required', () => {
    const empty = { deposited: 0n, required: 0n, openNotional: 0n, exposure: 0n, exposureKnown: false, free: 0n };
    const out = inApp(<CollateralPanel protocol={LOCAL} data={consoleData({ provider: null, collateral: empty })} symbol="tUSDC" />);
    assert.match(out, /role="img" aria-label="Collateral: nothing deposited and nothing required yet\."/);
    const t = text(out);
    assert.match(t, /Nothing deposited and nothing required yet: a deposit fills the bar\./);
    assert.ok(!t.includes('backs open sales'), t);
    assert.ok(!t.includes('$0 $0.00'), 'no scale on an empty bar');
  });
});

describe('the registry dek', () => {
  it('says what the sheet is about before a wallet, while reading, after a failed read, and for a record', () => {
    const intro = 'Self-registration on ProviderRegistry; an attestor probes the node, then qualifies its grade and data class.';
    assert.equal(registryDek(undefined, false), intro);
    assert.equal(registryDek(undefined, true), 'Reading your registry record.');
    assert.equal(registryDek(undefined, true, true), intro, 'never "Reading" beside an error');
    assert.match(registryDek(consoleData(), true, true), /^Kestrel DC is qualified: it may sell /);
    assert.match(registryDek(consoleData({ provider: null }), true), /^Not registered yet\./);
  });
});

describe('the node backend and the recorded console', () => {
  it('writes the backend note as a sentence', () => {
    const t = text(inApp(<NodeSetup protocol={LOCAL} account={undefined} form={EMPTY_REGISTRATION} backend="ollama" onBackend={() => undefined} registered={false} />));
    assert.match(t, /Ollama vLLM llama\.cpp Mock Open weights on a Mac or a GPU box; the weights digest comes from Ollama\. Run from the repository root/);
    // every note is a sentence (it is also the form's hint), and program names keep their case
    for (const b of NODE_BACKENDS) assert.match(b.note, /^[A-Z]/, b.id);
    assert.match(NODE_BACKENDS.find((b) => b.id === 'llamacpp')?.note ?? '', /llama-server/);
  });

  it('says the Demo snapshot cannot send, rather than asking for a key nobody can sign there', () => {
    const ok = { base: 'http://127.0.0.1:8787', apiKey: 'tne_key', drawable: 1, prompt: 'Hello' };
    assert.equal(tryItBlocker({ ...ok, recorded: true }), RECORDED_CONSOLE);
    assert.equal(tryItBlocker({ ...ok, apiKey: undefined, recorded: true }), RECORDED_CONSOLE);
    assert.equal(tryItBlocker({ ...ok, base: null, recorded: true }), 'No gateway is configured for this network');
    assert.equal(tryItBlocker({ ...ok, recorded: false }), undefined);
    assert.doesNotMatch(RECORDED_CONSOLE, /127\.0\.0\.1|localhost/);
  });
});
