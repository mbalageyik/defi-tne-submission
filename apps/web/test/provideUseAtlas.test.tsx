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
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { WagmiProvider } from 'wagmi';
import { zeroAddress, zeroHash } from 'viem';
import { DEFAULT_EXCHANGE_PARAMS, ProviderKind, ProviderStatus, providerEntityId, seriesName, seriesTicker, Source } from '@tne/sdk';
import { CollateralPanel } from '../src/components/provide/Collateral.js';
import { Eligibility } from '../src/components/provide/Registry.js';
import { namedPlace, nodePlaceText } from '../src/components/provide/NodeMap.js';
import { GatewayMeasurement, NodeSetup } from '../src/components/provide/NodeSetup.js';
import { AsksTable, PositionsTable, positionsFoldText, settleNote } from '../src/components/provide/Positions.js';
import { EMPTY_REGISTRATION } from '../src/components/provide/Registry.js';
import { ToastProvider } from '../src/components/Toast.js';
import { ActionNote, holdingColumns, HoldingsStrip, HoldingsTable } from '../src/components/use/Holdings.js';
import {
  CaptionLine,
  followsGateway,
  GATEWAY_MAX_LEAD,
  glueDek,
  glueLast,
  gluedUtc,
  KeepTail,
  PlaceholderNote,
  windowCellParts,
} from '../src/components/use/parts.js';
import { RECORDED_CONSOLE, TryIt, tryItBlocker } from '../src/components/use/TryIt.js';
import { Quickstart, SnippetNote, UsagePanel } from '../src/components/use/Usage.js';
import { holdingsDek } from '../src/pages/Use.js';
import { measureSheet, registerVia, registryDek } from '../src/pages/Provide.js';
import { explainError } from '../src/lib/errors.js';
import { timeCell, timeText } from '../src/lib/format.js';
import { parseProviders, parseUsage } from '../src/lib/gateway.js';
import { parsePlace } from '../src/lib/geo.js';
import type { SeriesBookData } from '../src/lib/market.js';
import {
  eligibilityParts,
  eligibilityText,
  foldPositions,
  NODE_BACKENDS,
  nodeCommands,
  REGISTER_NOTES,
  registrationMetadataURI,
  toRegistryRecord,
  type ProviderConsole,
  type ProviderPosition,
  type RegistryRecord,
} from '../src/lib/provide.js';
import { createQueryClient } from '../src/lib/queryClient.js';
import type { Holding, HoldingsView } from '../src/lib/use.js';
import { wagmiConfig } from '../src/lib/wagmi.js';
import { ADDR, END, HOUR, protocol, SERIES, START } from './fixtures.js';

const inApp = (node: ReactNode, seed?: (qc: QueryClient) => void): string => {
  const qc = createQueryClient();
  seed?.(qc);
  return renderToStaticMarkup(
    <WagmiProvider config={wagmiConfig} reconnectOnMount={false}>
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ToastProvider>{node}</ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </WagmiProvider>,
  );
};

const NBSP = '\u00a0';
const GATEWAY = 'http://127.0.0.1:8787';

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
    const openAt = t.indexOf('Settles from');
    assert.ok(openAt >= 0 && t.indexOf('settled, delivered in full') > openAt, 'the open position comes first');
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

// ── Review fixes (fix round 1) ────────────────────────────────────────────────────────────────────

/** The local devnet answering with its gateway up (and whatever else `more` seeds). */
const gatewayUp =
  (more: (qc: QueryClient) => void = () => undefined) =>
  (qc: QueryClient): void => {
    qc.setQueryData([31337, 'head'], { number: 420n, timestamp: START, now: START });
    qc.setQueryData([31337, 'gateway-health', GATEWAY], true);
    more(qc);
  };

describe('gateway times are chain times, on the page clock', () => {
  // The gateway's wall clock (2 Dec) is days away from the chain's (4 Dec): only chain time may show.
  const WALL = '2026-12-02T09:07:00.000Z';
  const providers = parseProviders({
    chainTime: String(START + 30n * 86_400n),
    probeIntervalSeconds: 10,
    nodes: [{ connectionId: 'node_abcdef0123456789', provider: ADDR.kestrel, backend: 'mock', version: 'tne-node/0.1.0', models: [{ id: 'mock-1' }], connectedAt: WALL, inflight: 0, jobsCompleted: 4, jobsFailed: 0, tokPerSec: 480 }],
    series: [
      {
        seriesId: '7',
        ticker: TICKER,
        start: String(START),
        end: String(END),
        sellers: [
          {
            seller: ADDR.kestrel,
            lots: '3',
            connected: true,
            probes: 4,
            probesPassed: 4,
            availabilityBps: 10_000,
            lastProbe: { at: WALL, chainTime: String(START + 600n), passed: true, tokPerSec: 480, floorTokPerSec: 60, error: null },
          },
        ],
      },
    ],
  });

  it('shows the probe at its chain time, glued to the speed, and no wall-clock column', () => {
    const out = inApp(<GatewayMeasurement protocol={LOCAL} account={ADDR.kestrel} />, gatewayUp((qc) => qc.setQueryData([31337, 'gateway-providers', GATEWAY], providers)));
    const t = text(out);
    assert.match(t, /Pass 480\.0 tok\/s vs floor 60\.0 tok\/s · 4 Dec 11:10 UTC/);
    // the separator and the time are glued to the speed before them: a line never starts with "·"
    assert.ok(out.includes(`60.0${NBSP}tok/s<span class="text-fg-3">${NBSP}· 4${NBSP}Dec${NBSP}11:10${NBSP}UTC</span>`), out);
    assert.ok(!t.includes('2 Dec'), 'never the gateway wall clock');
    assert.doesNotMatch(out, /<th[^>]*>Connected/, 'no column of wall times');
    // the captions' time is the page's chain clock, never the gateway's own estimate
    assert.ok(!t.includes(timeText(providers.chainTime)), t);
  });

  it('dates each receipt by the chain time the gateway routed it at', () => {
    const usage = parseUsage({
      buyer: ADDR.indie,
      keyExpiresAt: '2026-12-10T00:00:00.000Z',
      chainTime: String(START + 30n * 86_400n),
      entitlements: [],
      buckets: [],
      series: [],
      recent: [
        { id: 'rcpt_1', at: WALL, chainTime: String(START + 900n), seriesId: '7', seller: ADDR.kestrel, model: 'mock-1', status: 'ok', dTok: '62.9', durationMs: 540, tokPerSec: 118.5, error: null },
        { id: 'rcpt_2', at: WALL, seriesId: '7', seller: ADDR.kestrel, model: 'mock-1', status: 'ok', dTok: '1', durationMs: 40, error: null },
      ],
    });
    const out = inApp(
      <UsagePanel protocol={LOCAL} apiKey="tne_key" names={new Map()} tickers={new Map([[7n, TICKER]])} />,
      gatewayUp((qc) => qc.setQueryData([31337, 'gateway-usage', GATEWAY, 'tne_key'], usage)),
    );
    const t = text(out);
    assert.ok(t.includes(timeCell(START + 900n)), t);
    assert.ok(out.includes('title="the gateway sent no chain time for this request"'), 'a receipt without a chain time says so');
    assert.ok(!t.includes('2 Dec'), 'never the gateway wall clock');
    assert.ok(!t.includes(timeText(usage.chainTime)), 'captions use the page clock');
  });
});

describe('times, separators and windows never break badly', () => {
  it('glues a time and its zone, and cuts the year and zone from window cells', () => {
    assert.equal(gluedUtc(START), `4${NBSP}Dec${NBSP}11:00${NBSP}UTC`);
    assert.deepEqual(windowCellParts(START, END), ['4 Dec', '11:00–12:00']);
    assert.deepEqual(windowCellParts(START, START + 86_400n), ['4 Dec 11:00 –', '5 Dec 11:00']);
  });

  const holding = (seriesId: bigint, over: Partial<Holding> = {}): Holding => ({
    seriesId,
    ticker: `${TICKER}#${seriesId}`,
    series: SERIES,
    book: BOOK,
    phase: 'delivering',
    units: 3n,
    ratePerMinute: 30_000n,
    payout: null,
    ...over,
  });
  const VIEW: HoldingsView = { head: { number: 420n, timestamp: START }, now: START + 600n, seriesCount: 5, holdings: [holding(7n), holding(8n, { phase: 'finalized', payout: 2_940_000n }), holding(12n, { phase: 'trading' })] };

  it('keeps the upcoming time whole and the redemption label glued to its unit', () => {
    const strip = inApp(<HoldingsStrip view={VIEW} symbol="tUSDC" />);
    assert.ok(strip.includes(`the next starts ${gluedUtc(SERIES.start)}`), strip);
    const table = inApp(<HoldingsTable protocol={LOCAL} view={VIEW} symbol="tUSDC" />);
    assert.ok(table.includes(`data-label="Redemption${NBSP}· tUSDC"`), 'the stacked label never starts a line with "·"');
    assert.ok(table.includes('data-label="Window (UTC)"'), 'the stacked label keeps the zone');
    assert.match(table, /<span class="whitespace-nowrap">4 Dec<\/span> <span class="whitespace-nowrap">11:00–12:00<\/span>/);
  });

  it('names the object of each repeated button: Redeem is described by its ticker, Cancel and Settle name theirs', () => {
    const table = inApp(<HoldingsTable protocol={LOCAL} view={VIEW} symbol="tUSDC" />);
    const describedBy = /<button type="button"[^>]*aria-describedby="([^"]+)"[^>]*>Redeem<\/button>/.exec(table)?.[1];
    assert.ok(describedBy, 'Redeem keeps its name and points at a description');
    const anchor = new RegExp(`<a[^>]*id="${describedBy.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>`).exec(table)?.[0] ?? '';
    assert.match(anchor, /href="\/series\/8"/, 'the description is the series name of its row');
    const ask = { id: 160n, seriesId: 7n, ticker: TICKER, source: Source.Primary, price: 2_450_000n, lots: 4n, remaining: 2n, createdAt: START - 2n * HOUR, start: START, lotDTok: 600_000n, reference: undefined };
    const asks = inApp(<AsksTable protocol={LOCAL} data={consoleData({ asks: [ask] })} />);
    assert.ok(asks.includes(`aria-label="Cancel ask #160 on ${seriesName(SERIES).full}"`), asks);
    const settleable = position(12n, { report: { deliveredBps: 9_500, spotPrice: 2_400_000n }, settle: { can: true, basis: 'report' } });
    const positions = inApp(<PositionsTable protocol={LOCAL} data={consoleData({ positions: [settleable] })} />);
    assert.ok(positions.includes(`aria-label="Settle ${TICKER}#12"`), positions);
    assert.match(positions, />Settle<\/button>/, 'the visible label stays "Settle"');
  });

  it('says when an open position settles, in a few words', () => {
    assert.deepEqual(settleNote({ settle: { can: false, reason: 'The delivery window has not ended', until: END }, series: { end: END } }), {
      text: `Settles from ${gluedUtc(END)}`,
      title: `The delivery window ends ${timeText(END)}; the position settles from then, from the attested delivery report.`,
    });
    const grace = END + 1_800n;
    assert.equal(settleNote({ settle: { can: false, reason: 'Waiting for the delivery report', until: grace }, series: { end: END } }).text, `Settles once reported, or from${NBSP}${gluedUtc(grace)}`);
    assert.match(settleNote({ settle: { can: false, reason: 'Waiting for the delivery report', until: grace }, series: { end: END } }).title, /as delivered in full from .* when the grace period ends\.$/);
    assert.equal(settleNote({ settle: { can: false, reason: 'No primary position' }, series: { end: END } }).text, 'No primary position');
  });
});

describe('the gateway sheet on the Demo snapshot, and the node map caption', () => {
  it('reads as recorded on the snapshot and live on a running stack', () => {
    assert.deepEqual(measureSheet(false).label, 'Live');
    assert.match(measureSheet(false).dek, /right now/);
    assert.deepEqual(measureSheet(true).label, 'Recorded');
    assert.match(measureSheet(true).dek, /at the recorded time/);
    assert.doesNotMatch(measureSheet(true).dek, /right now/);
  });

  it('says a city the map does not know by its name, instead of asking for one', () => {
    assert.equal(namedPlace('RTX 4090, Smallville'), 'Smallville');
    assert.equal(namedPlace('RTX 4090, 24 GB'), null, 'a size is not a place');
    assert.equal(namedPlace('RTX 4090'), null);
    assert.equal(
      nodePlaceText(parsePlace('RTX 4090, Smallville', 'My node', 1), 1, 'form', 'RTX 4090, Smallville'),
      "Smallville is not on the map's list of cities for the EU West hub: the node is drawn at the hub's centre (EU West, approx.).",
    );
    assert.match(nodePlaceText(parsePlace('RTX 4090', 'My node', 1), 1, 'form', 'RTX 4090'), /^EU West, approx\.: no city in the name or the hardware yet/);
    assert.equal(nodePlaceText(parsePlace('RTX 4090, Lisbon', 'My node', 1), 1, 'form', 'RTX 4090, Lisbon'), 'Lisbon · EU West hub');
  });

  it('gives the snapshot generic node commands and the snapshot placeholder note, no seed key', () => {
    const snapshot = protocol(313370);
    const t = text(inApp(<NodeSetup protocol={snapshot} account={ADDR.kestrel} form={EMPTY_REGISTRATION} backend="mock" onBackend={() => undefined} registered />));
    assert.match(t, /The Demo snapshot replays a gateway it recorded; there is none to call\./);
    assert.doesNotMatch(t, /--dev-account|Hardhat test key|local devnet only|127\.0\.0\.1/);
    assert.match(t, /The node signs with its own key file; it never sees a wallet\./);
  });
});

describe('captions, deks and code words wrap only where they may (round 2)', () => {
  const html = (node: ReactNode): string => renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);

  it('glues the last two words of a note, and a count to its noun in a dek', () => {
    assert.equal(glueLast('of filled positions, until they settle'), `of filled positions, until they${NBSP}settle`);
    assert.equal(glueLast('alone'), 'alone');
    assert.equal(glueDek('18 series, 81 lots sold: 2 open, 16 settled, none short.'), `18${NBSP}series, 81${NBSP}lots sold: 2${NBSP}open, 16${NBSP}settled, none${NBSP}short.`);
  });

  it('keeps each caption part whole, glues each dot to the part before it, and a short last word to the part before that', () => {
    const out = html(<CaptionLine text="chain 31337 · block 1,119 · n = 4 asks · prices $/M dTok" />);
    assert.equal(
      out,
      `<span class="whitespace-nowrap">chain 31337</span>${NBSP}· <span class="whitespace-nowrap">block 1,119</span>${NBSP}· <span class="whitespace-nowrap">n = 4 asks</span>${NBSP}· <span class="whitespace-nowrap">prices $/M dTok</span>`,
    );
    // never a line that starts with "·": no plain space before any dot
    assert.ok(!/ ·/.test(out));
    assert.ok(html(<CaptionLine text="from your registry metadata · Mercator" />).endsWith(`${NBSP}·${NBSP}<span class="whitespace-nowrap">Mercator</span>`), 'a one-word last part travels with the part before it');
    assert.ok(html(<CaptionLine text="D3 ZDR + resident + certified" sep=" + " />).includes(`resident</span>${NBSP}+${NBSP}<span class="whitespace-nowrap">certified</span>`), 'a plus sign is a separator too');
  });

  it('keeps the tail of a rule whole with plain spaces, for the video recorder\'s "at least $"', () => {
    const out = html(<KeepTail text="Collateral: 10% of open notional, at least $5,000.00" words={3} />);
    assert.equal(out, 'Collateral: 10% of open notional, <span class="whitespace-nowrap">at least $5,000.00</span>');
  });

  it('sets the placeholder address, the command and the header name as code words that never break at their hyphens', () => {
    const note = html(<PlaceholderNote snapshot />);
    assert.ok(note.includes('<span class="whitespace-nowrap font-mono">https://&lt;your-gateway&gt;</span>'), note);
    assert.ok(note.includes(`with${NBSP}<span class="whitespace-nowrap font-mono">pnpm dev</span>.`), 'the command ends the note with the word before it');
    const snippet = html(<SnippetNote seriesId={36n} />);
    assert.ok(snippet.includes(`<span class="whitespace-nowrap font-mono">X-TNE-Series</span> pins series${NBSP}#36`), snippet);
    assert.ok(!/ ·/.test(snippet), 'every dot is glued to the words before it');
    assert.ok(!html(<SnippetNote seriesId={undefined} />).includes('X-TNE-Series'));
    // the note sits under the code card, in the card's own words
    assert.match(text(inApp(<Quickstart chainId={31337} seriesId={7n} />)), /Set TNE_API_KEY to the key you signed · model auto serves/);
  });

  it('sets what a provider may sell so a line breaks only after the grades, never inside a range', () => {
    const r = record();
    assert.deepEqual(eligibilityParts(r), ['G2–G4', 'EU West (EUW)', 'D0–D2']);
    assert.equal(eligibilityText(r), 'G2–G4 · EU West (EUW) · D0–D2', 'the words are unchanged');
    assert.equal(html(<Eligibility record={r} />), `<span class="whitespace-nowrap">G2–G4</span>${NBSP}· <span class="whitespace-nowrap">EU West (EUW)${NBSP}· D0–D2</span>`);
    assert.equal(html(<Eligibility record={{ ...r, status: ProviderStatus.Provisional }} />), 'None yet');
  });

  it('points the register step at the form only where there is one', () => {
    assert.equal(registerVia(true, false, false), 'form');
    assert.equal(registerVia(false, false, false), 'connect');
    assert.equal(registerVia(true, true, false), 'none', 'no form after a failed read');
    assert.equal(registerVia(true, false, true), 'none', 'nothing is signed on the Demo snapshot');
    const input = { backend: 'mock' as const, kind: ProviderKind.Local, region: 1, name: 'n', entity: '', model: '', digest: '', gatewaySocket: 'ws://x', rpcUrl: 'http://127.0.0.1:8545', devAccount: 9, registered: false };
    const note = (via: 'form' | 'connect' | 'none') => nodeCommands({ ...input, registerVia: via }).find((b) => b.title === 'Register')?.note;
    assert.equal(note('form'), REGISTER_NOTES.form);
    assert.match(note('connect') ?? '', /^Or connect a wallet and register with the form on this page/);
    assert.equal(note('none'), '');
    const visitor = text(inApp(<NodeSetup protocol={LOCAL} account={undefined} form={EMPTY_REGISTRATION} backend="mock" onBackend={() => undefined} registered={false} registerVia="connect" />));
    assert.ok(!visitor.includes('the form above'), visitor);
    const snapshot = text(inApp(<NodeSetup protocol={protocol(313370)} account={ADDR.kestrel} form={EMPTY_REGISTRATION} backend="mock" onBackend={() => undefined} registered={false} registerVia="none" />));
    assert.ok(!/Or (use|connect)/.test(snapshot), snapshot);
  });

  it('pairs units with the state in the phone blocks and leaves the rate to the strip', () => {
    assert.deepEqual(holdingColumns(true, false), ['series', 'units', 'state', 'window', 'payout', 'action']);
    assert.deepEqual(holdingColumns(false, true), ['series', 'units', 'window', 'state', 'payout', 'action']);
    assert.deepEqual(holdingColumns(false, false), ['series', 'units', 'window', 'state', 'rate', 'payout', 'action']);
  });

  it('balances an action note over its lines, and keeps "nothing to redeem" whole with plain spaces', () => {
    assert.equal(html(<ActionNote text="drawing: use the API key" />), `<span class="block text-balance text-caption text-fg-2">drawing: use the API${NBSP}key</span>`);
    assert.equal(html(<ActionNote text="nothing to redeem" />), '<span class="whitespace-nowrap text-caption text-fg-2">nothing to redeem</span>');
  });

  it('writes money in prose as "$4.22 in tUSDC"', () => {
    const view: HoldingsView = {
      head: { number: 420n, timestamp: START },
      now: START + 600n,
      seriesCount: 5,
      holdings: [
        { seriesId: 8n, ticker: TICKER, series: SERIES, book: BOOK, phase: 'finalized', units: 3n, ratePerMinute: 30_000n, payout: 4_220_000n },
        { seriesId: 7n, ticker: TICKER, series: SERIES, book: BOOK, phase: 'delivering', units: 3n, ratePerMinute: 30_000n, payout: null },
      ],
    };
    const dek = holdingsDek(view, 'tUSDC').replace(/\u00a0/g, ' ');
    assert.equal(dek, 'Drawing 30,000 dTok a minute from 1 series now; $4.22 in tUSDC to redeem from 1 series.');
  });

  it('writes the exposure formula with the minus sign', () => {
    const exposed = { deposited: 10_000_000_000n, required: 5_000_000_000n, openNotional: 2_940_000n, exposure: 750_000n, exposureKnown: true, free: 5_000_000_000n };
    const t = text(inApp(<CollateralPanel protocol={LOCAL} data={consoleData({ collateral: exposed })} symbol="tUSDC" />));
    assert.ok(t.includes('max(0, R \u2212 P)'), t);
    assert.ok(!t.includes('R - P'));
  });
});

describe('the page clock follows the gateway, the answer is announced once (round 2)', () => {
  it('follows a gateway chain time a little ahead of the page, never one far ahead, behind, or on the Demo snapshot', () => {
    const now = 1_000_000n;
    assert.equal(followsGateway(now, now + 600n, false), true, 'an idle devnet: the gateway saw the head minutes earlier');
    assert.equal(followsGateway(now, now + GATEWAY_MAX_LEAD, false), true);
    assert.equal(followsGateway(now, now + GATEWAY_MAX_LEAD + 1n, false), false, 'a gateway far ahead is not following this chain');
    assert.equal(followsGateway(now, now - 5n, false), false, 'the clock only moves forward');
    assert.equal(followsGateway(now, now + 600n, true), false, 'the Demo snapshot stands still');
    assert.equal(followsGateway(now, undefined, false), false);
  });

  it('dates the captions by the gateway when it is ahead, so a probe is never later than the caption', () => {
    const ahead = BigInt(Math.floor(Date.now() / 1000)) + 3_600n;
    const providers = parseProviders({
      chainTime: String(ahead),
      probeIntervalSeconds: 10,
      nodes: [],
      series: [
        {
          seriesId: '7',
          ticker: TICKER,
          start: String(START),
          end: String(END),
          sellers: [{ seller: ADDR.kestrel, lots: '3', connected: true, probes: 1, probesPassed: 1, availabilityBps: 10_000, lastProbe: { at: '2026-12-02T09:07:00.000Z', chainTime: String(ahead - 5n), passed: true, tokPerSec: 480, floorTokPerSec: 60, error: null } }],
        },
      ],
    });
    const out = inApp(<GatewayMeasurement protocol={LOCAL} account={ADDR.kestrel} />, gatewayUp((qc) => qc.setQueryData([31337, 'gateway-providers', GATEWAY], providers)));
    const t = text(out);
    assert.ok(t.includes(`chain 31337 · ${timeText(ahead)} · n = 1 seat`), t);
    // the gateway's address is a line of its own under the counts, and the table captions leave it out
    assert.ok(out.includes(`<span class="block"><span class="whitespace-nowrap font-mono">${GATEWAY}</span></span>`), out);
    assert.ok(!t.includes(`gateway ${GATEWAY}`), 'no caption repeats the address');
  });

  it('ends a revert without its reason as a sentence, never on a colon (the Holdings error line)', () => {
    const error = Object.assign(new Error('The contract function "balanceOfBatch" reverted with the following reason:\nsomething'), {
      shortMessage: 'The contract function "balanceOfBatch" reverted with the following reason:\nsomething',
    });
    assert.equal(explainError(error).title, 'The contract function "balanceOfBatch" reverted.');
  });

  it('streams the answer into a box that is not a live region, and announces what was served once', () => {
    const holding = { seriesId: 7n, ticker: TICKER, series: SERIES, book: BOOK, phase: 'delivering' as const, units: 3n, ratePerMinute: 30_000n, payout: null };
    const out = inApp(<TryIt protocol={LOCAL} apiKey="tne_key" holdings={[holding]} names={new Map()} />, gatewayUp());
    const answer = /<div[^>]*role="region"[^>]*aria-label="Answer"[^>]*>/.exec(out)?.[0];
    assert.ok(answer, out);
    assert.ok(!answer.includes('aria-live'), answer);
    assert.match(out, /<div role="status" class="min-w-0">/);
  });
});
