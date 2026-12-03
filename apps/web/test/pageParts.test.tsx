/**
 * The components of the Provide, Use, Desk, Index, Assurance and Network pages rendered to static
 * markup inside the app's providers with no wallet connected: what each shows for representative
 * data (values with their unit and tone, the honest em dash with its reason, chips with their
 * descriptions, captions with provenance), the role-gated desk actions with the simulated consent
 * authority, and the empty and no-gateway states.
 */
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { WagmiProvider } from 'wagmi';
import { maxUint256, zeroAddress, zeroHash, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  DEFAULT_EXCHANGE_PARAMS,
  IndexFlag,
  INDEX_FLAG_INFO,
  instrumentId,
  ProviderKind,
  ProviderStatus,
  providerEntityId,
  SaleMode,
  seriesTicker,
  SliceState,
  Source,
  TNE_L1_CHAIN_ID,
} from '@tne/sdk';
import { CoverLog, LevyTable, YourShare } from '../src/components/assurance/Fund.js';
import { CodeBlock } from '../src/components/CodeBlock.js';
import { ConnectPrompt } from '../src/components/ConnectPrompt.js';
import { KeysTable, ProvisionalTable } from '../src/components/cpi/KeysTable.js';
import { FeedSnippet, FeedsTable, Methodology } from '../src/components/cpi/Methodology.js';
import { SliceActions } from '../src/components/desk/Actions.js';
import { CorridorBar } from '../src/components/desk/Corridor.js';
import { DeskParams, IntakePanel, KybPanel } from '../src/components/desk/Intake.js';
import { SliceTable } from '../src/components/desk/SliceTable.js';
import { SliceTimelineView } from '../src/components/desk/Timeline.js';
import { ContractsTable, DevnetPanel, IcmPanel, L1Panel } from '../src/components/network/Panels.js';
import { CollateralPanel } from '../src/components/provide/Collateral.js';
import { GatewayMeasurement, NodeSetup } from '../src/components/provide/NodeSetup.js';
import { AsksTable, PositionsTable } from '../src/components/provide/Positions.js';
import { EMPTY_REGISTRATION, RegisterForm, RegistryRecordView } from '../src/components/provide/Registry.js';
import { ToastProvider } from '../src/components/Toast.js';
import { ApiKeyPanel } from '../src/components/use/ApiKeyPanel.js';
import { HoldingsTable } from '../src/components/use/Holdings.js';
import { TryIt } from '../src/components/use/TryIt.js';
import { Quickstart, UsagePanel } from '../src/components/use/Usage.js';
import type { CoverEntry, VaultView } from '../src/lib/assurance.js';
import { CHAINS } from '../src/lib/chains.js';
import { demoAccountAt, demoAccountOf, shortDemoName } from '../src/lib/demoAccounts.js';
import { consentDeadline, corridorView, sliceTimeline, toSliceRecord, type DeskAccount, type DeskSnapshot, type SliceDetail, type SliceRecord, type SliceTransitionEvent } from '../src/lib/desk.js';
import { durationText, lotsText, timeCell, timeText, windowText } from '../src/lib/format.js';
import { keyOfLabel, SDK_THRESHOLDS, type IndexKeyRow, type IndexKeysView } from '../src/lib/indexData.js';
import type { IndexPointData, SeriesBookData } from '../src/lib/market.js';
import { L1_FACTS, PRECOMPILES, type IcmView, type NetworkLive } from '../src/lib/networkInfo.js';
import { resolveProtocol } from '../src/lib/protocol.js';
import { registrationMetadataURI, toRegistryRecord, type ProviderConsole, type ProviderPosition, type RegistrationForm, type RegistryEvent, type RegistryRecord } from '../src/lib/provide.js';
import { createQueryClient } from '../src/lib/queryClient.js';
import { keyBinding, keyStore, maskKey, signApiKey, type Holding, type HoldingsView } from '../src/lib/use.js';
import { wagmiConfig } from '../src/lib/wagmi.js';
import { ADDR, CONTRACTS, deployment, END, HOUR, protocol, SERIES, START } from './fixtures.js';

/** The app's providers (main.tsx) around `node`, with no wallet connected; `seed` fills the query cache first. */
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

/** The local devnet answering, with its gateway (and keeper) answering their health checks or not. */
const localStack =
  ({ gateway = true, keeper = true }: { readonly gateway?: boolean; readonly keeper?: boolean } = {}) =>
  (qc: QueryClient): void => {
    qc.setQueryData([31337, 'head'], { number: 420n, timestamp: START, now: START });
    qc.setQueryData([31337, 'gateway-health', 'http://127.0.0.1:8787'], gateway);
    qc.setQueryData([31337, 'keeper-health', 'http://127.0.0.1:8788'], keeper);
  };

/** Visible text of markup, tags removed, entities decoded and whitespace collapsed. */
const text = (markup: string): string =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

/** An attribute value as React escapes it in markup. */
const attr = (s: string): string => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');

/** The em dash with its reason as the title. */
const dash = (why: string): string => `<span class="ghost" title="${attr(why)}"><span aria-hidden="true">—</span><span class="visually-hidden">${attr(why)}</span></span>`;

const count = (markup: string, needle: string): number => markup.split(needle).length - 1;

const DAY = 86_400n;
const SYM = 'tUSDC';
const LOCAL = protocol(31337);
const FUJI = protocol(43113);
const HEAD = { number: 420n, timestamp: START + 1_800n };
const NAMES: ReadonlyMap<string, string> = new Map([[ADDR.kestrel.toLowerCase(), 'Kestrel DC']]);
const NO_NAMES: ReadonlyMap<string, string> = new Map();
const TICKER = seriesTicker(SERIES);
const tx = (n: number): Hex => `0x${n.toString(16).padStart(64, '0')}`;
const BOOK: SeriesBookData = { primaryLots: 6n, settledLots: 0n, redeemedLots: 0n, sellerCount: 2, settledSellers: 0, escrow: 0n, buyerPool: 0n, redeemedAmount: 0n, finalized: false };

// ── Index ───────────────────────────────────────────────────────────────────────────────────────

describe('Index keys and the provisional period', () => {
  const PERIOD = START / HOUR;
  const FEED: Address = '0x4A679253410272dd5232B3Ff7cF5dbB88f295319';
  const point = (over: Partial<IndexPointData> = {}): IndexPointData => ({
    period: PERIOD - 1n,
    value: 2_460_000n,
    vwap: 2_460_000n,
    publishedAt: START,
    n: 12,
    pairs: 4,
    flags: IndexFlag.SUFFICIENT,
    volume: 600_000n,
    ...over,
  });
  const row = (label: string, kind: IndexKeyRow['kind'], over: Partial<IndexKeyRow> = {}): IndexKeyRow => ({
    key: keyOfLabel(label) ?? zeroHash,
    label,
    kind,
    latest: null,
    periodEnd: null,
    official: null,
    publishedCount: 0,
    provisional: { period: PERIOD, n: 0, pairs: 0, volume: 0n, vwap: 0n, flags: IndexFlag.NO_TRADES },
    lastPrint: null,
    feed: undefined,
    ...over,
  });
  const VIEW: IndexKeysView = {
    head: HEAD,
    index: CONTRACTS.ComputePriceIndex,
    periodLength: HOUR,
    currentPeriod: PERIOD,
    thresholds: SDK_THRESHOLDS,
    rows: [
      row('DGT.G2.EUW.D2', 'dgt', {
        latest: point(),
        periodEnd: START,
        official: { value: 2_460_000n, period: PERIOD - 1n, point: point() },
        publishedCount: 5,
        provisional: { period: PERIOD, n: 2, pairs: 2, volume: 1_200_000n, vwap: 2_455_000n, flags: IndexFlag.LOW_N | IndexFlag.LOW_PAIRS },
        lastPrint: { price: 2_455_000n, timestamp: START + 600n },
        feed: FEED,
      }),
      row('DGT.G3.EUW.D1', 'dgt', { latest: point({ value: 0n, vwap: 0n, n: 1, pairs: 1, flags: IndexFlag.LOW_N | IndexFlag.LOW_PAIRS }), periodEnd: START, publishedCount: 1 }),
      row('SLICE.PTU.AZURE-OPENAI', 'slice'),
      // The latest period had no trades: it carried the value of a sufficient period two days earlier.
      row('DGT.G4.EUW.D0', 'dgt', {
        latest: point({ value: 620_000n, vwap: 0n, n: 0, pairs: 0, volume: 0n, flags: IndexFlag.CARRIED | IndexFlag.NO_TRADES }),
        periodEnd: START,
        official: { value: 620_000n, period: PERIOD - 49n, point: point({ period: PERIOD - 49n, value: 620_000n, vwap: 620_000n, n: 9, pairs: 5, volume: 5_400_000n }) },
        publishedCount: 49,
      }),
    ],
  };
  const span = (period: bigint): string => `${timeCell(period * HOUR)}–${timeCell((period + 1n) * HOUR).split(' ').pop()}`;

  it('headlines the official value in the transacted tone with its period, age, n, pairs and volume, then the latest flags', () => {
    const out = inApp(<KeysTable protocol={LOCAL} view={VIEW} />);
    assert.match(out, /href="\/index\/DGT\.G2\.EUW\.D2"[^>]*>DGT\.G2\.EUW\.D2</);
    assert.match(out, /<span class="tone-transacted">\$2\.460<\/span> <span class="faint">\/M dTok<\/span>/);
    const t = text(out);
    // The official period is the latest one here: the latest column says so and shows its flags.
    assert.ok(t.includes(`DGT.G2.EUW.D2 $2.460 /M dTok ${span(PERIOD - 1n)} 30 min ago 12 4 600k dTok official Sufficient 5`), t);
    // The flag chip carries its description as the tooltip.
    assert.ok(out.includes('<span class="chip chip--ok" title="Every sufficiency test passed; value = period VWAP">Sufficient</span>'));
    assert.match(t, /n = 4 keys · official value: the last period that passed every sufficiency test, carried until the next one · period 3,600 s/);
  });

  it('keeps the official value, its period and its sample when the latest period had no trades', () => {
    const t = text(inApp(<KeysTable protocol={LOCAL} view={VIEW} />));
    // n and pairs are the official period's (9 and 5), never the empty period's zeros.
    assert.ok(t.includes(`DGT.G4.EUW.D0 $0.620 /M dTok ${span(PERIOD - 49n)} 2 d ago 9 5 5.4M dTok ${span(PERIOD - 1n)} Carried No trades 49`), t);
  });

  it('says in words when a key has no official value, and why', () => {
    const out = inApp(<KeysTable protocol={LOCAL} view={VIEW} />);
    const t = text(out);
    assert.match(t, /DGT\.G3\.EUW\.D1 none yet/);
    assert.ok(out.includes('title="none of 1 published period passed the sufficiency tests">none yet</span>'));
    assert.ok(out.includes('title="no period published yet">none yet</span>'));
    assert.ok(out.includes(dash('no published point yet')));
    assert.ok(out.includes('title="Fewer than 3 distinct unrelated buyer–seller pairs">Few pairs</span>'));
    assert.match(text(inApp(<KeysTable protocol={LOCAL} view={{ ...VIEW, rows: [] }} />)), /No keys yet A key appears with its first print/);
  });

  it('gives the running period its bounds, the VWAP so far and the flags it would carry, marked provisional', () => {
    const out = inApp(<ProvisionalTable protocol={LOCAL} view={VIEW} />);
    const t = text(out);
    assert.ok(t.includes(`period ${PERIOD}: ${timeText(START)} to ${timeText(START + HOUR)} · provisional: not published`), t);
    assert.match(out, /<span class="num tone-transacted">\$2\.455<\/span>/);
    assert.ok(out.includes(dash("no arm's-length print this period")));
    assert.ok(out.includes(dash("no arm's-length print yet")));
    assert.match(t, /Low n Few pairs/);
    assert.match(t, /No trades/);
    assert.ok(t.includes(timeCell(START + 600n)));
  });

  it('states every rule with the thresholds and lists every flag with plain apostrophes', () => {
    const out = inApp(<Methodology thresholds={SDK_THRESHOLDS} periodLength={HOUR} />);
    for (const title of ['Prints', 'Related entities', 'Sufficiency', 'Carry-forward', 'Outlier hold', 'Publication', 'Disclosure']) {
      assert.ok(out.includes(`<dt class="label">${title}</dt>`), title);
    }
    const t = text(out);
    for (const f of INDEX_FLAG_INFO) assert.ok(t.includes(f.label), f.label);
    assert.ok(t.includes("No arm's-length prints in the period"));
    // Body text uses plain apostrophes (the SDK prose has typographic ones).
    assert.ok(!t.includes('\u2019'));
  });

  it('lists the feeds with what they answer, explorer links on Fuji and plain addresses on a local chain', () => {
    const feeds = { 'SLICE.PTU.AZURE-OPENAI': CONTRACTS.SettlementKeeper, 'DGT.G2.EUW.D2': FEED } as const;
    const fuji = resolveProtocol(43113, [{ ...deployment(43113), feeds }]);
    const local = resolveProtocol(31337, [{ ...deployment(31337), feeds }]);
    assert.ok(fuji.status === 'deployed' && local.status === 'deployed');
    const out = inApp(<FeedsTable protocol={fuji} />);
    const t = text(out);
    assert.ok(t.indexOf('DGT.G2.EUW.D2') < t.indexOf('SLICE.PTU.AZURE-OPENAI'));
    assert.match(t, /DGT\.G2\.EUW\.D2 \$\/M dTok, 6 decimals/);
    assert.match(t, /SLICE\.PTU\.AZURE-OPENAI per \$1 face, 6 decimals/);
    assert.ok(out.includes(`href="https://testnet.snowtrace.io/address/${FEED}"`));
    assert.match(t, /chain 43113 · n = 2 feeds · roundId = index period · latestRoundData reverts NoData\(\) until a key has an official value/);
    const plain = inApp(<FeedsTable protocol={local} />);
    assert.ok(!plain.includes('href="http'));
    assert.ok(plain.includes(`title="${FEED} (no block explorer on this network)"`));
    assert.match(text(inApp(<FeedsTable protocol={LOCAL} />)), /No feeds in this deployment The deployment file lists no IndexFeed adapter/);
  });

  it('gives a copyable Solidity reader for a feed with a two-period staleness bound', () => {
    const out = inApp(<FeedSnippet feed={FEED} label="DGT.G2.EUW.D2" periodLength={HOUR} />);
    const t = text(out);
    assert.match(t, /Solidity · DGT\.G2\.EUW\.D2 Copy/);
    assert.ok(t.includes(`AggregatorV3Interface(${FEED})`));
    assert.ok(t.includes('MAX_AGE = 7200;'));
    assert.ok(t.includes('MAX_AGE is two index periods'));
  });
});

// ── Desk ────────────────────────────────────────────────────────────────────────────────────────

const AUTHORITY: Address = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const TRANSFER_BY = START + 30n * DAY;
const TERMS_URI = `data:application/json,${encodeURIComponent(JSON.stringify({ instrument: 'PTU.AZURE-OPENAI', units: 50, unit: 'PTU', termMonthsRemaining: 4, billing: 'prepaid' }))}`;

/** A $100,000 face slice listed at $60,000 in Desk mode (corridor $50,000 – $100,000). */
function slice(id: bigint, patch: Record<string, unknown> = {}): SliceRecord {
  return toSliceRecord(id, {
    seller: ADDR.fjord,
    buyer: zeroAddress,
    state: SliceState.Listed,
    mode: SaleMode.Desk,
    region: 0,
    transferBy: TRANSFER_BY,
    matchedAt: 0n,
    consentedAt: 0n,
    updatedAt: START,
    instrument: instrumentId('PTU.AZURE-OPENAI'),
    faceValue: 100_000_000_000n,
    providerBilling: 0n,
    bestAlternative: 45_000_000_000n,
    askPrice: 60_000_000_000n,
    escrowed: 0n,
    bond: 250_000_000n,
    docsHash: zeroHash,
    consentLetterHash: zeroHash,
    executionHash: zeroHash,
    termsURI: TERMS_URI,
    ...patch,
  } as Parameters<typeof toSliceRecord>[1]);
}

function sliceDetail(s: SliceRecord, over: Partial<SliceDetail> = {}): SliceDetail {
  return {
    head: HEAD,
    now: START + DAY,
    slice: s,
    transitions: [],
    executionDeadline: 0n,
    consentAuthority: AUTHORITY,
    sliceAuthority: s.state >= SliceState.Listed ? AUTHORITY : null,
    sellerKybCleared: true,
    indexValue: 0n,
    floor: { bps: 4_000n, maxReferenceAge: 90n * DAY, reference: 0n, why: 'no-value' },
    maxTransferWindow: 180n * DAY,
    listingBond: 250_000_000n,
    executionWindow: 7n * DAY,
    paused: false,
    account: undefined,
    ...over,
  };
}

const snapshot = (slices: readonly SliceRecord[], over: Partial<DeskSnapshot> = {}): DeskSnapshot => ({
  head: HEAD,
  now: START + DAY,
  slices,
  total: slices.length,
  read: slices.length,
  hiddenIntake: 0,
  floorParams: { bps: 4_000n, maxReferenceAge: 90n * DAY },
  maxTransferWindow: 180n * DAY,
  listingBond: 250_000_000n,
  executionWindow: 7n * DAY,
  paused: false,
  account: undefined,
  ...over,
});

const deskAccount = (over: Partial<DeskAccount> = {}): DeskAccount => ({
  claimable: 0n,
  address: ADDR.indie,
  roles: { attestor: false, kyb: false, operator: false },
  kybCleared: false,
  balance: 0n,
  allowance: 0n,
  ...over,
});

describe('slice list', () => {
  const LISTED = slice(3n);
  const PRINTED = slice(2n, { state: SliceState.Printed, buyer: ADDR.indie, escrowed: 0n });
  const INTAKE = slice(1n, { state: SliceState.Intake, faceValue: 0n, bestAlternative: 0n, askPrice: 0n, bond: 0n });
  const SNAP = snapshot([LISTED, PRINTED, INTAKE]);

  it('links each slice and shows instrument, terms, hub, face, ask in its tone, mode, state and seller', () => {
    const out = inApp(<SliceTable protocol={LOCAL} snapshot={SNAP} rows={SNAP.slices} names={NO_NAMES} symbol={SYM} />);
    assert.match(out, /href="\/desk\/3"[^>]*>#3</);
    assert.match(out, /<span class="num tone-posted">\$60,000\.00<\/span>/);
    assert.match(out, /<span class="num tone-transacted">\$60,000\.00<\/span>/);
    const t = text(out);
    assert.ok(t.includes(`#3 PTU.AZURE-OPENAI 50 PTU · 4 months left · prepaid USE $100,000.00 $60,000.00 Desk Listed ${demoAccountOf(ADDR.fjord)?.name}`), t);
    assert.match(t, /Printed/);
    assert.match(t, /n = 3 of 3 slices · ask posted until printed/);
  });

  it('leaves face, ask and mode as the em dash until attestation and listing set them', () => {
    const out = inApp(<SliceTable protocol={LOCAL} snapshot={SNAP} rows={[INTAKE]} names={NO_NAMES} symbol={SYM} />);
    assert.ok(out.includes(dash('set at attestation')));
    assert.ok(out.includes(dash('set when the seller lists')));
    assert.ok(out.includes(dash('chosen when the seller lists')));
    assert.match(text(out), /Intake/);
  });

  it('explains an empty list: nothing open, or nothing offered yet', () => {
    assert.match(text(inApp(<SliceTable protocol={LOCAL} snapshot={SNAP} rows={[]} names={NO_NAMES} symbol={SYM} />)), /No open slice: show all to see settled and closed ones\./);
    assert.match(text(inApp(<SliceTable protocol={LOCAL} snapshot={snapshot([])} rows={[]} names={NO_NAMES} symbol={SYM} />)), /No commitment has been offered on the desk yet\./);
  });
});

describe('slice lifecycle timeline', () => {
  const ev = (to: number, i: number, actor: Address): SliceTransitionEvent => ({
    from: to - 1,
    to,
    actor,
    note: zeroHash,
    blockNumber: BigInt(10 + i),
    timestamp: START + BigInt(i) * HOUR,
    transactionHash: tx(i + 1),
  });
  const TRANSITIONS = [1, 2, 3, 4, 5, 6, 7].map((s, i) => ev(s, i, s === 6 ? ADDR.indie : ADDR.ops));

  it('shows the main path with the current state highlighted, entry times and actors, and the exits still open', () => {
    const timeline = sliceTimeline(SliceState.ConsentRequested, TRANSITIONS);
    const out = inApp(<SliceTimelineView timeline={timeline} chainId={31337} names={NO_NAMES} />);
    assert.match(out, /<ol class="timeline" aria-label="Lifecycle">/);
    assert.equal(count(out, '<li class="timeline__step'), 11);
    assert.equal(count(out, 'aria-current="step"'), 1);
    assert.match(out, /<li class="timeline__step is-current" aria-current="step"><span class="timeline__index mono">07<\/span><span class="timeline__label">Consent requested<\/span>/);
    assert.equal(count(out, 'is-done'), 6);
    assert.equal(count(out, 'is-upcoming'), 4);
    const t = text(out);
    assert.ok(t.includes(`01 Intake ${timeCell(START)} T&E Ops`), t);
    assert.ok(t.includes(`06 Matched ${timeCell(START + 5n * HOUR)} Indie developer`), t);
    assert.match(t, /08 Consented not yet/);
    // The transaction of each entry is its time's tooltip.
    assert.ok(out.includes(`title="${tx(7)}">${timeCell(START + 6n * HOUR)}</span>`));
    assert.match(t, /Exits from here: Expired Refused/);
    assert.ok(!out.includes('aria-label="Exits taken"'));
  });

  it('marks the states an exit skipped as not reached and lists the exit taken', () => {
    const timeline = sliceTimeline(SliceState.Refused, [...TRANSITIONS, { ...ev(15, 8, ADDR.ops), from: 7 }]);
    const out = inApp(<SliceTimelineView timeline={timeline} chainId={31337} names={NO_NAMES} />);
    assert.equal(count(out, 'is-skipped'), 4);
    assert.match(out, /aria-label="Exits taken"/);
    assert.match(out, /<li class="timeline__step is-exit is-current" aria-current="step"><span class="timeline__index mono">exit<\/span><span class="timeline__label">Refused<\/span>/);
    assert.match(text(out), /11 Printed not reached/);
    assert.ok(!out.includes('Exits from here'));
  });
});

describe('price corridor', () => {
  const S = slice(3n);

  it('places floor, ceiling and ask on one scale from 0 to the face value', () => {
    const out = inApp(<CorridorBar view={corridorView(S, SaleMode.Desk, 60_000_000_000n, 0n)} symbol={SYM} />);
    assert.match(out, /<figure class="corridor" aria-label="Price corridor in Desk mode">/);
    assert.match(out, /class="corridor__band" style="left:50%;width:50%"/);
    assert.match(out, /class="corridor__mark corridor__mark--floor" style="left:50%" title="floor \$50,000\.00"/);
    assert.match(out, /class="corridor__mark corridor__mark--ceiling" style="left:100%" title="ceiling \$100,000\.00"/);
    assert.match(out, /class="corridor__ask corridor__ask--posted" style="left:60%" title="ask \$60,000\.00"/);
    assert.ok(!out.includes('corridor__mark--min'));
    const t = text(out);
    assert.match(t, /0 face \$100,000\.00 Floor \$50,000\.00 Ceiling \$100,000\.00 Ask \$60,000\.00 Desk mode · tUSDC/);
    assert.ok(!t.includes('outside'));
  });

  it('flags an ask outside the corridor and shows the stolen-inventory minimum from the slice index', () => {
    const out = inApp(<CorridorBar view={corridorView(S, SaleMode.Desk, 40_000_000_000n, 650_000n)} symbol={SYM} askKind="transacted" />);
    assert.match(out, /class="corridor__ask corridor__ask--transacted is-out" style="left:40%"/);
    assert.match(out, /class="corridor__mark corridor__mark--min" style="left:26%" title="stolen-inventory minimum \$26,000\.00"/);
    assert.match(out, /<span class="num tone-transacted">\$40,000\.00<\/span><span class="tone-critical"> · outside<\/span>/);
    assert.match(text(out), /Stolen-inventory min \$26,000\.00/);
  });

  it('draws no band when the floor is above the ceiling, and says so', () => {
    const out = inApp(<CorridorBar view={corridorView({ ...S, bestAlternative: 95_000_000_000n }, SaleMode.Desk, null, 0n)} symbol={SYM} />);
    assert.ok(!out.includes('corridor__band'));
    assert.ok(!out.includes('corridor__ask'));
    assert.match(text(out), /Desk mode · tUSDC · empty: the floor is above the ceiling/);
    assert.match(inApp(<CorridorBar view={corridorView(S, SaleMode.RFQ, null, 0n)} symbol={SYM} />), /aria-label="Price corridor in RFQ mode"/);
  });
});

describe('slice actions by role', () => {
  const MATCHED = { buyer: ADDR.indie, matchedAt: START, escrowed: 60_000_000_000n };

  it('lets the simulated consent authority sign on the local devnet, labelled simulated, and anyone expire after transfer-by', () => {
    const d = sliceDetail(slice(3n, { ...MATCHED, state: SliceState.ConsentRequested }));
    const out = inApp(<SliceActions protocol={LOCAL} detail={d} symbol={SYM} account={undefined} />);
    assert.ok(out.includes('<span class="chip chip--accent chip--dashed">Consent authority · simulated</span>'));
    assert.match(out, /<button type="button" class="btn" disabled="">Sign as the authority \(simulated\)<\/button><span class="reason">Connect a wallet<\/span>/);
    const t = text(out);
    assert.ok(
      t.includes("Simulated: Provider consent desk (simulated) is a demo key held by the local node, standing in for the provider's consent desk. Any connected wallet relays its signature."),
      t,
    );
    assert.ok(t.includes(`Signature valid until ${timeText(consentDeadline(d.now, TRANSFER_BY))} (7 days, never past transfer-by).`));
    assert.match(t, /Approve · the assignment may execute Refuse · full refund to the buyer, bond back to the seller/);
    assert.ok(t.includes(`Anyone Expire After transfer-by (${timeText(TRANSFER_BY)}): full refund to the buyer, bond back to the seller. Expire Opens after the transfer deadline, ${timeText(TRANSFER_BY)}`), t);
  });

  it('asks for the real authority off the local devnet, where nothing signs for it', () => {
    const d = sliceDetail(slice(3n, { ...MATCHED, state: SliceState.ConsentRequested }));
    const out = inApp(<SliceActions protocol={FUJI} detail={d} symbol={SYM} account={undefined} />);
    assert.ok(!out.includes('simulated'));
    assert.match(out, /<span class="chip">Consent authority<\/span>/);
    assert.ok(text(out).includes(`Sign with your wallet Only the consent authority ${AUTHORITY} signs; anyone can relay its signature`));
    assert.match(text(out), /The authority signs Consent\(sliceId, seller, buyer, approve, deadline\); anyone relays it\./);
  });

  it('offers the buyer the match with its escrow, the seller the withdrawal and anyone the expiry on a listed slice', () => {
    const t = text(inApp(<SliceActions protocol={LOCAL} detail={sliceDetail(slice(3n))} symbol={SYM} account={undefined} />));
    assert.match(t, /Buyer Match Escrows \$60,000\.00 tUSDC \(ask \$60,000\.00 \+ buyer fee \$0\.00\); refunded in full if consent is refused, execution fails or the slice expires\. Approve and match Connect a wallet/);
    assert.match(t, /Seller Delist Delists before a match: the listing bond comes back\. If a buyer matches first, the delisting fails and nothing moves; you can then back out of the match instead\. Delist Connect a wallet/);
    assert.match(t, /Anyone Expire/);
  });

  it('lets the seller back out of a match, says when the authority changed since listing, and offers held payments to claim', () => {
    const matched = text(inApp(<SliceActions protocol={LOCAL} detail={sliceDetail(slice(3n, { ...MATCHED, state: SliceState.Matched }))} symbol={SYM} account={undefined} />));
    assert.match(matched, /Seller Back out of the match \(bond to buyer\) The buyer's escrow is refunded in full and the listing bond, \$250\.00 tUSDC, goes to the buyer as documented costs\./);
    const rotated = sliceDetail(slice(3n, { ...MATCHED, state: SliceState.ConsentRequested }), { sliceAuthority: ADDR.ops });
    const r = text(inApp(<SliceActions protocol={LOCAL} detail={rotated} symbol={SYM} account={undefined} />));
    assert.match(r, /Anyone Expire The consent authority changed since listing, so the slice can expire now: full refund to the buyer, bond back to the seller\./);
    const held = text(inApp(<SliceActions protocol={LOCAL} detail={sliceDetail(slice(3n, { state: SliceState.Printed }), { account: deskAccount({ claimable: 1_500_000n }) })} symbol={SYM} account={undefined} />));
    assert.match(held, /You Payments held for you \$1\.50 tUSDC: a desk payment to this account that the settlement token refused, held so it never blocks the other side of a slice\. Claim it once the token lets this account receive again\. Claim \$1\.50/);
  });

  it('opens the attest and reject forms on intake and settlement once executed; a final state has none', () => {
    const intake = text(inApp(<SliceActions protocol={LOCAL} detail={sliceDetail(slice(1n, { state: SliceState.Intake, askPrice: 0n }), { account: deskAccount({ roles: { attestor: true, kyb: false, operator: false } }) })} symbol={SYM} account={undefined} />));
    assert.match(intake, /Attestor Attest documents and values Records the SHA-256 of the order form/);
    assert.match(intake, /Face value · tUSDC/);
    assert.match(intake, /Operator Reject Before listing only/);
    const executed = text(inApp(<SliceActions protocol={LOCAL} detail={sliceDetail(slice(3n, { ...MATCHED, state: SliceState.Executed }))} symbol={SYM} account={undefined} />));
    assert.match(executed, /Anyone Settle and print Pays the seller \$54,000\.00 plus the bond, fees \$6,000\.00 to the treasury, the title NFT to the buyer, and records the print in the slice index\./);
    const printed = text(inApp(<SliceActions protocol={LOCAL} detail={sliceDetail(slice(3n, { state: SliceState.Printed }))} symbol={SYM} account={undefined} />));
    assert.match(printed, /No actions open This slice is in a final state; its history stays on chain\./);
  });
});

describe('desk intake, KYB and rules', () => {
  it('opens the intake form on the known instrument with the hubs and the first missing field as the reason', () => {
    const out = inApp(<IntakePanel protocol={LOCAL} />);
    assert.match(out, /value="PTU\.AZURE-OPENAI"/);
    for (const hub of ['USE · US East', 'EUW · EU West', 'TRC · T']) assert.ok(out.includes(`>${hub}`), hub);
    assert.match(out, /disabled="">Open slice<\/button><span class="reason">Enter a whole number of units<\/span>/);
    // Nothing typed yet: no inline errors.
    assert.ok(!out.includes('field__error'));
    assert.match(out, /name="intake-billing" checked=""/);
  });

  it('shows the account roles and gates clearing to the KYB role', () => {
    const none = text(inApp(<KybPanel protocol={LOCAL} snapshot={snapshot([])} />));
    assert.match(none, /This account no wallet connected Roles —/);
    assert.match(none, /Clear KYB Connect a wallet/);
    const plain = text(inApp(<KybPanel protocol={LOCAL} snapshot={snapshot([], { account: deskAccount() })} />));
    assert.match(plain, /not KYB-cleared: buyers are cleared by the desk before matching Roles none/);
    assert.match(plain, /Clear KYB Needs the KYB role/);
    const kyb = text(inApp(<KybPanel protocol={LOCAL} snapshot={snapshot([], { account: deskAccount({ kybCleared: true, roles: { attestor: true, kyb: true, operator: false } }) })} />));
    assert.match(kyb, /KYB-cleared Roles attestor · KYB/);
    assert.match(kyb, /Clear KYB Enter an address/);
  });

  it('states the bond, the execution window, the fees per mode and whether trading is paused', () => {
    const open = text(inApp(<DeskParams snapshot={snapshot([])} symbol={SYM} />));
    assert.ok(open.includes(`Listing bond $250.00 tUSDC Execution window ${durationText(7n * DAY)} after consent`));
    assert.match(open, /Desk fees seller 10\.00% · buyer 0\.00% RFQ fees seller 8\.00% · buyer 0\.00% Posted fees seller 8\.00% · buyer 2\.00%/);
    assert.match(open, /Trading open/);
    const paused = inApp(<DeskParams snapshot={snapshot([], { paused: true })} symbol={SYM} />);
    assert.match(paused, /<span class="tone-critical">paused by governance<\/span>/);
  });
});

// ── Provide ─────────────────────────────────────────────────────────────────────────────────────

const FORM: RegistrationForm = {
  kind: ProviderKind.DataCenter,
  region: 1,
  dataClass: 2,
  name: 'Kestrel DC',
  entity: 'Kestrel Compute',
  model: 'llama3.1:8b',
  digest: '',
  hardware: '8x H100',
  backend: 'ollama',
};

function record(over: Record<string, unknown> = {}): RegistryRecord {
  const r = toRegistryRecord({
    kind: ProviderKind.DataCenter,
    status: ProviderStatus.Qualified,
    track: 0,
    grade: 2,
    region: 1,
    dataClass: 2,
    registeredAt: START - 10n * DAY,
    updatedAt: START - 9n * DAY,
    entityId: providerEntityId(zeroAddress, FORM.entity),
    modelDigest: `0x${'ab'.repeat(32)}`,
    teeQuoteHash: zeroHash,
    metadataURI: registrationMetadataURI(FORM),
    ...over,
  } as Parameters<typeof toRegistryRecord>[0]);
  assert.ok(r);
  return r;
}

const HISTORY: readonly RegistryEvent[] = [
  { kind: 'registered', text: 'Registered as data center in EU West (EUW): provisional', blockNumber: 10n, timestamp: START - 10n * DAY, transactionHash: tx(1) },
  { kind: 'qualified', text: 'Qualified G2 Workhorse · D2 ZDR · Attested', blockNumber: 12n, timestamp: START - 9n * DAY, transactionHash: tx(2) },
];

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

function consoleData(over: Partial<ProviderConsole> = {}): ProviderConsole {
  return {
    head: HEAD,
    now: START - HOUR,
    account: ADDR.kestrel,
    params: DEFAULT_EXCHANGE_PARAMS,
    provider: record(),
    history: HISTORY,
    collateral: { deposited: 10_000_000_000n, required: 5_000_000_000n, openNotional: 2_940_000n, exposure: 0n, exposureKnown: false, free: 5_000_000_000n },
    balance: 2_000_000_000n,
    allowance: 0n,
    asks: [],
    positions: [],
    ...over,
  };
}

describe('registry record and register form', () => {
  it('shows a qualified record: status and what it means, grade, class, track, what it may sell, and the history newest first', () => {
    const out = inApp(<RegistryRecordView record={record()} history={HISTORY} />);
    assert.match(out, /<span class="chip chip--ok" title="Qualified: may place primary asks/);
    const t = text(out);
    assert.match(t, /Kind Data center Hub EU West \(EUW\) Grade G2 Workhorse Data class D2 ZDR Verification Attested May sell G2–G4 · EU West \(EUW\) · D0–D2/);
    const entity = providerEntityId(zeroAddress, FORM.entity);
    assert.ok(t.includes(`Name Kestrel DC Models llama3.1:8b Entity id ${entity.slice(0, 10)}…${entity.slice(-6)}`), t);
    assert.ok(t.includes(`Registered ${timeText(START - 10n * DAY)}`));
    assert.match(out, /<ol class="plain-list provide-history" aria-label="Registry history">/);
    assert.ok(t.indexOf('Qualified G2 Workhorse') < t.indexOf('Registered as data center'));
  });

  it('shows the class applied for and the em dash for what qualification sets, before an attestor qualifies', () => {
    const out = inApp(<RegistryRecordView record={record({ status: ProviderStatus.Provisional, grade: 0, dataClass: 0 })} history={[]} />);
    const t = text(out);
    assert.match(t, /Provisional Registered\. An attestor probes the node/);
    assert.match(t, /Data class applied for D2 ZDR/);
    assert.match(t, /May sell None yet/);
    assert.ok(out.includes(dash('set by the attestor at qualification')));
    assert.ok(out.includes(dash('set at qualification')));
    assert.ok(!out.includes('Registry history'));
  });

  it('explains both kinds with their collateral rule and waits for the required fields', () => {
    const out = inApp(<RegisterForm protocol={LOCAL} params={DEFAULT_EXCHANGE_PARAMS} form={EMPTY_REGISTRATION} onChange={() => undefined} backend="ollama" onBackend={() => undefined} />);
    assert.match(out, /aria-label="Register as a provider"/);
    const t = text(out);
    assert.match(t, /Local personal or community hardware: a GPU box or a Mac running open weights Collateral: 20% of open notional, at least \$25\.00/);
    assert.match(t, /Data center institutional capacity: neocloud, colocation or an enterprise cluster Collateral: 10% of open notional, at least \$5,000\.00/);
    assert.match(out, /<label class="provide-kind is-selected"><input type="radio" name="provider-kind" checked=""\/><span class="provide-kind__name">Local</);
    assert.match(out, /<option value="1" selected="">EUW · EU West<\/option>/);
    assert.match(out, /disabled="">Register<\/button><span class="reason">Enter the name buyers see<\/span>/);
    // Nothing typed yet: the button names the first missing field, the fields keep their hints.
    assert.ok(!out.includes('field__error'));
    assert.match(t, /Wallets of one operator are one entity to the index, once an attestor confirms it/);
    const typed = inApp(<RegisterForm protocol={LOCAL} params={DEFAULT_EXCHANGE_PARAMS} form={{ ...EMPTY_REGISTRATION, name: 'Lisbon Homelab' }} onChange={() => undefined} backend="ollama" onBackend={() => undefined} />);
    assert.match(typed, /<div class="field__error" id="[^"]+">Enter the operator or company name<\/div>/);
    assert.match(typed, /disabled="">Register<\/button><span class="reason">Enter the operator or company name<\/span>/);
  });

  it('shows the entity id and model digest the call will store as the form is filled in', () => {
    const out = inApp(<RegisterForm protocol={LOCAL} params={DEFAULT_EXCHANGE_PARAMS} form={FORM} onChange={() => undefined} backend="ollama" onBackend={() => undefined} />);
    const t = text(out);
    const entity = providerEntityId(zeroAddress, FORM.entity);
    assert.ok(t.includes(`entity id ${entity.slice(0, 10)}…${entity.slice(-6)}: keccak256 of the lower-cased name; it counts for the index once an attestor confirms it (qualification does)`), t);
    assert.match(t, /model digest 0x[0-9a-f]{8}…[0-9a-f]{6}: derived from the model id until you give the weights digest/);
    // Every field is valid: only the wallet is missing.
    assert.match(out, /disabled="">Register<\/button><span class="reason">Connect a wallet<\/span>/);
  });
});

describe('collateral, asks and positions', () => {
  it('shows deposited, required, open notional and free with the kind rule and both forms', () => {
    const out = inApp(<CollateralPanel protocol={LOCAL} data={consoleData()} symbol={SYM} />);
    const t = text(out);
    assert.match(t, /Deposited · tUSDC \$10,000\.00/);
    assert.match(t, /Required · tUSDC \$5,000\.00 max\(rate × open notional, minimum\)/);
    assert.match(t, /Open notional · tUSDC \$2\.94 resting primary asks and unsettled positions/);
    assert.match(t, /Free · tUSDC \$5,000\.00 withdrawable now/);
    assert.match(t, /Data center rule: 10% of open notional, at least \$5,000\.00 · chain 31337 · block 420/);
    assert.match(t, /balance \$2,000\.00/);
    assert.match(t, /Deposit Enter an amount/);
    assert.match(t, /free \$5,000\.00/);
    const unregistered = text(inApp(<CollateralPanel protocol={LOCAL} data={consoleData({ provider: null })} symbol={SYM} />));
    assert.match(unregistered, /Local: 20% of open notional, at least \$25\.00 · Data center: 10% of open notional, at least \$5,000\.00/);
  });

  it('lists resting asks with the posted price, how much buyers can fill, and cancel, or where to place one', () => {
    const ask = { id: 5n, seriesId: 7n, ticker: TICKER, source: Source.Primary, price: 2_450_000n, lots: 4n, remaining: 2n, createdAt: START - 2n * HOUR, start: START, lotDTok: 600_000n, reference: undefined };
    const out = inApp(<AsksTable protocol={LOCAL} data={consoleData({ asks: [ask] })} />);
    assert.match(out, /href="\/series\/7"/);
    assert.match(out, /<span class="num tone-posted">\$2\.450<\/span>/);
    const t = text(out);
    assert.ok(t.includes(`#5 ${TICKER} Primary $2.450 2 of 4 — this deployment has no default-exposure rule ${timeCell(START - 2n * HOUR)} Cancel Connect a wallet`), t);
    assert.ok(out.includes(dash('this deployment has no default-exposure rule')));
    // with the rule: all, part, or none of the ask, and why
    const reference = { price: 2_500_000n, source: 'index' as const, floorBps: 7_000n };
    const exposed = { deposited: 10_000_000_000n, required: 5_000_000_000n, openNotional: 2_940_000n, exposure: 0n, exposureKnown: true, free: 5_000_000_000n };
    const all = text(inApp(<AsksTable protocol={LOCAL} data={consoleData({ asks: [{ ...ask, reference }], collateral: exposed })} />));
    assert.ok(all.includes(`$2.450 2 of 4 all ${timeCell(START - 2n * HOUR)}`), all);
    // a lot here adds $0.255 of exposure: $0.30 of room fills one of the two lots left, $0.20 none
    const part = text(inApp(<AsksTable protocol={LOCAL} data={consoleData({ asks: [{ ...ask, reference }], collateral: { ...exposed, deposited: 5_000_000_000n, exposure: 4_999_700_000n } })} />));
    assert.ok(part.includes('$2.450 2 of 4 1 of 2'), part);
    const none = text(inApp(<AsksTable protocol={LOCAL} data={consoleData({ asks: [{ ...ask, reference }], collateral: { ...exposed, deposited: 5_000_000_000n, exposure: 4_999_800_000n } })} />));
    assert.ok(none.includes('$2.450 2 of 4 none: collateral does not cover the default exposure of a fill'), none);
    const low = text(inApp(<AsksTable protocol={LOCAL} data={consoleData({ asks: [{ ...ask, reference: { ...reference, price: 4_000_000n } }], collateral: exposed })} />));
    assert.match(low, /none: below 70% of the reference price now: reprice it/);
    assert.match(t, /n = 1 ask · prices \$\/M dTok/);
    const empty = inApp(<AsksTable protocol={LOCAL} data={consoleData()} />);
    assert.match(text(empty), /No resting asks Place primary asks on a series in trading from its page on Markets →/);
    assert.match(empty, /href="\/markets"/);
  });

  it('gives each position its outcome: open with when it settles, settleable, delivered, short with the cover, no report', () => {
    const positions = [
      position(11n, { phase: 'delivering' }),
      position(12n, { report: { deliveredBps: 9_500, spotPrice: 2_400_000n }, settle: { can: true, basis: 'report' } }),
      position(13n, { phase: 'finalized', settled: true, deliveredBps: 10_000, sellerPayout: 2_851_800n }),
      position(14n, { phase: 'finalized', settled: true, deliveredBps: 9_000, imbalance: 120_000_000n, collateralSlashed: 100_000_000n, vaultCovered: 20_000_000n }),
      position(15n, { phase: 'finalized', settled: true, defaulted: true, deliveredBps: 10_000, sellerPayout: 2_851_800n }),
    ];
    const out = inApp(<PositionsTable protocol={LOCAL} data={consoleData({ positions })} />);
    const t = text(out);
    assert.ok(out.includes(dash('the window has not ended')));
    assert.ok(t.includes(`The delivery window has not ended · from ${timeCell(END)} UTC`), t);
    assert.match(out, /<span class="tone-critical" title="reported, not settled yet">95\.00%<\/span>/);
    assert.match(out, /<span class="chip chip--accent chip--dashed" title="The delivery report is in: anyone may settle">Settleable<\/span>/);
    assert.match(t, /Settle Connect a wallet/);
    assert.match(out, /<span class="tone-ok" title="settled">100\.00%<\/span>/);
    assert.match(out, /<span class="chip chip--ok chip--solid" title="Delivered in full: paid the notional less the seller fee">Delivered<\/span>/);
    assert.ok(out.includes(`title="Delivered 90.00%; imbalance $120.00: collateral paid $100.00, the fund covered $20.00">Short</span>`));
    assert.match(out, /title="Settled after the grace period without a delivery report: counted as delivered in full">No report<\/span>/);
    assert.ok(out.includes(dash('known after settlement')));
    assert.match(t, /\$2\.85/);
    assert.ok(t.includes(`n = 5 series · ${lotsText(10n)} sold`));
    assert.match(text(inApp(<PositionsTable protocol={LOCAL} data={consoleData()} />)), /No positions yet A position opens when a buyer fills one of your primary asks/);
  });
});

describe('node setup and gateway measurement', () => {
  it('fills the commands from the form, signing with the seed key of the connected demo account on the local devnet', () => {
    const lisbon = demoAccountAt(9);
    const out = inApp(<NodeSetup protocol={LOCAL} account={lisbon.address} form={{ ...FORM, kind: ProviderKind.Local, name: 'Lisbon Homelab' }} backend="ollama" onBackend={() => undefined} registered={false} />);
    assert.match(out, /<button type="button" aria-pressed="true" title="[^"]*">Ollama<\/button>/);
    assert.match(out, /<button type="button" aria-pressed="false" title="[^"]*">vLLM<\/button>/);
    const t = text(out);
    assert.match(t, /1 · Register Copy Or use the form above/);
    assert.match(t, /2 · Serve with Ollama/);
    assert.match(t, /pnpm --filter @tne\/node start register \\ --dev-account 9 \\ --kind local \\ --region EUW \\ --name 'Lisbon Homelab'/);
    assert.match(t, /--gateway ws:\/\/127\.0\.0\.1:8787\/v1\/nodes\/connect/);
    assert.ok(t.includes(`--dev-account 9 signs with ${lisbon.name}'s public Hardhat test key (local devnet only).`));
    assert.match(t, /Gateway http:\/\/127\.0\.0\.1:8787\./);
    assert.equal(count(out, 'class="codeblock"'), 2);
  });

  it('adds a key step without a demo account and falls back to the default gateway where none is configured', () => {
    const local = text(inApp(<NodeSetup protocol={LOCAL} account={undefined} form={EMPTY_REGISTRATION} backend="mock" onBackend={() => undefined} registered={false} />));
    assert.match(local, /1 · Key .* 2 · Register .* 3 · Serve the mock backend/);
    assert.match(local, /The node signs with its own key file; it never sees a wallet\./);
    const fuji = text(inApp(<NodeSetup protocol={FUJI} account={undefined} form={FORM} backend="vllm" onBackend={() => undefined} registered />));
    assert.match(fuji, /This build knows no hosted gateway for this network: the commands use the local one that pnpm dev starts, ws:\/\/127\.0\.0\.1:8787\/v1\/nodes\/connect\./);
    assert.ok(!fuji.includes('· Register'));
  });

  it('reads the gateway where it answers and explains the local stack otherwise', () => {
    const localMarkup = inApp(<GatewayMeasurement protocol={LOCAL} account={ADDR.kestrel} />, localStack());
    assert.match(localMarkup, /aria-label="Your connected nodes"/);
    assert.match(localMarkup, /aria-label="Your seats in delivery"/);
    const local = text(localMarkup);
    assert.match(local, /Reading the chain…/);
    const fuji = text(inApp(<GatewayMeasurement protocol={FUJI} account={ADDR.kestrel} />));
    assert.match(fuji, /^Runs with the local stack Live measurement \(your connected nodes, their probes and availability per series\) comes from the metering gateway\. This public build .* pnpm dev/);
    const down = inApp(<GatewayMeasurement protocol={LOCAL} account={ADDR.kestrel} />, localStack({ gateway: false }));
    assert.match(text(down), /^Gateway not running .* Check again$/);
    assert.ok(!down.includes('error-state'));
  });
});

// ── Use ─────────────────────────────────────────────────────────────────────────────────────────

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

describe('holdings', () => {
  const VIEW: HoldingsView = {
    head: HEAD,
    now: START + 600n,
    seriesCount: 5,
    holdings: [holding(7n), holding(8n, { phase: 'finalized', payout: 2_940_000n }), holding(9n, { phase: 'finalized', payout: 0n }), holding(10n, { phase: 'settling' })],
  };

  it('shows units, window, state, rate and redemption per series with what the holder can do now', () => {
    const out = inApp(<HoldingsTable protocol={LOCAL} view={VIEW} symbol={SYM} />);
    assert.match(out, /href="\/series\/7"/);
    const t = text(out);
    assert.ok(t.includes(`${TICKER}#7 3 ${windowText(SERIES.start, SERIES.end)} Delivering 30,000`), t);
    assert.ok(out.includes(dash('known once every seller is settled')));
    assert.match(t, /drawing: use the API key/);
    assert.match(t, /\$2\.94 Redeem Connect a wallet/);
    assert.match(t, /redeem after every seller settles/);
    assert.match(t, /n = 4 of 5 series held · 3 active · 1 finalized with nothing to redeem · redeemable now \$2\.94 tUSDC in 1 series · 1 unit = 10,000 dTok per minute/);
  });

  it('lists what needs the holder first: drawing, redeemable, settling, then folds the finalized rest into one row', () => {
    const out = inApp(<HoldingsTable protocol={LOCAL} view={VIEW} symbol={SYM} />);
    const t = text(out);
    const at = (id: bigint) => t.indexOf(`${TICKER}#${id} `);
    assert.ok(at(7n) < at(8n) && at(8n) < at(10n), t);
    // Series 9 (finalized, $0.00) is not listed: one summary row with a closed disclosure stands for it.
    assert.equal(at(9n), -1);
    assert.match(t, /1 finalized series · 3 units · nothing to redeem Show them/);
    assert.match(out, /<button type="button" class="btn btn--small" aria-expanded="false" aria-controls="([^"]+)">Show them<\/button>/);
    const controls = /aria-controls="([^"]+)"/.exec(out)?.[1];
    assert.ok(controls && out.includes(`<tbody id="${controls}" hidden="">`));
  });

  it('says so when every series held is finalized with nothing to redeem', () => {
    const view = { ...VIEW, holdings: [holding(9n, { phase: 'finalized', payout: 0n }), holding(11n, { phase: 'finalized', payout: 0n, units: 4n })] };
    const t = text(inApp(<HoldingsTable protocol={LOCAL} view={view} symbol={SYM} />));
    assert.match(t, /Nothing to draw, redeem or wait for: every series held is finalized with nothing left to redeem\. 2 finalized series · 7 units · nothing to redeem Show them/);
    assert.ok(!t.includes('No units held'));
    assert.match(t, /n = 2 of 5 series held · 0 active · 2 finalized with nothing to redeem · redeemable now \$0\.00 tUSDC ·/);
  });

  it('points to Markets when nothing is held', () => {
    const out = inApp(<HoldingsTable protocol={LOCAL} view={{ ...VIEW, holdings: [] }} symbol={SYM} />);
    assert.match(text(out), /No units held Buy lots of a series on Markets → ?; one unit draws 10,000 dTok per minute/);
    assert.ok(!out.includes('Show them'));
  });
});

describe('API key panel', () => {
  // Hardhat account #0: a public test key.
  const OPS = privateKeyToAccount('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80');
  const signed = (gateway = 'http://127.0.0.1:8787') => signApiKey(OPS.address, ({ message }) => OPS.signMessage({ message }), 30, keyBinding(31337, gateway));
  afterEach(() => {
    keyStore.set(null);
    keyStore.noteRevocation(null);
  });

  it('shows a new key once, in full, to copy', async () => {
    const k = await signed();
    keyStore.set({ key: k.key, buyer: k.payload.buyer, exp: k.payload.exp, iat: Number(START), revealed: true });
    const out = inApp(<ApiKeyPanel account={OPS.address} protocol={LOCAL} />);
    assert.ok(out.includes(`<div class="use-key__value mono" aria-label="API key">${k.key}</div>`));
    const t = text(out);
    assert.match(t, /Copy this key now It is shown once\. It is not stored anywhere: reloading the page forgets it\./);
    assert.ok(t.includes(`Copy key I have copied it expires ${timeText(BigInt(k.payload.exp))}`));
    assert.match(t, /Sign a new key/);
  });

  it('keeps the key masked once copied, names its gateway, and says when it belongs to another wallet or gateway', async () => {
    const k = await signed();
    keyStore.set({ key: k.key, buyer: k.payload.buyer, exp: k.payload.exp, iat: Number(START), revealed: true });
    keyStore.hide();
    const out = inApp(<ApiKeyPanel account={OPS.address} protocol={LOCAL} />);
    assert.ok(!out.includes(k.key));
    const t = text(out);
    assert.ok(t.includes(`Key in use ${maskKey(k.key)} Signed by ${OPS.address} For http://127.0.0.1:8787 · chain 31337`), t);
    assert.match(t, /Forget this key/);
    assert.ok(!t.includes('not the connected wallet'));
    const other = text(inApp(<ApiKeyPanel account={ADDR.indie} protocol={LOCAL} />));
    assert.ok(other.includes(`This key belongs to ${OPS.address}, not the connected wallet`));
    const foreign = await signed('http://127.0.0.1:9999');
    keyStore.set({ key: foreign.key, buyer: OPS.address, exp: foreign.payload.exp, iat: Number(START), revealed: false });
    assert.match(text(inApp(<ApiKeyPanel account={OPS.address} protocol={LOCAL} />)), /This key is for http:\/\/127\.0\.0\.1:9999 on chain 31337, not http:\/\/127\.0\.0\.1:8787 on chain 31337; sign a new key here/);
  });

  it('offers lifetimes up to 90 days for this gateway and chain, or to paste a key saved earlier', () => {
    const out = inApp(<ApiKeyPanel account={OPS.address} protocol={LOCAL} />);
    assert.match(out, /<button type="button" aria-pressed="true">30 days<\/button>/);
    assert.match(out, /<button type="button" aria-pressed="false">7 days<\/button>/);
    assert.match(out, /<button type="button" aria-pressed="false">90 days<\/button>/);
    const t = text(out);
    assert.match(t, /Keys here are for http:\/\/127\.0\.0\.1:8787 · chain 31337/);
    assert.match(t, /Sign API key/);
    assert.match(t, /works nowhere else, for at most 90 days/);
    assert.match(t, /Or use a key you saved/);
    assert.match(t, /No transaction, no fee\./);
  });

  it('revokes through the gateway once it answers, after a confirmation, and says what a revocation did', () => {
    const down = inApp(<ApiKeyPanel account={OPS.address} protocol={LOCAL} />, localStack({ gateway: false }));
    assert.match(down, /disabled="">Revoke keys<\/button><span class="reason">The gateway at http:\/\/127\.0\.0\.1:8787 does not answer: a revocation is sent to it<\/span>/);
    const up = inApp(<ApiKeyPanel account={OPS.address} protocol={LOCAL} />, localStack());
    assert.match(up, /<button type="button" class="btn btn--small">Revoke keys<\/button>/);
    assert.match(text(up), /A leaked key\? Revoke: the gateway then refuses every key this wallet signed for it until now\./);
    keyStore.noteRevocation({ buyer: OPS.address, gateway: 'http://127.0.0.1:8787', chainId: 31337, before: Number(START) });
    assert.ok(text(inApp(<ApiKeyPanel account={OPS.address} protocol={LOCAL} />, localStack())).includes(`Revoked The gateway refuses every key this wallet signed for it until ${timeText(START)}. Sign a new key to keep calling it.`));
  });
});

describe('quickstart, try it and usage', () => {
  it('shows curl and OpenAI SDK snippets against the gateway, pinning a series when one is in delivery', () => {
    const out = inApp(<Quickstart chainId={31337} seriesId={7n} />);
    assert.match(out, /<button type="button" role="tab" aria-selected="true" title="Shell, streamed">curl<\/button>/);
    assert.match(out, /role="tab" aria-selected="false" title="npm install openai">OpenAI SDK · JS<\/button>/);
    assert.match(out, /role="tab" aria-selected="false" title="pip install openai">OpenAI SDK · Python<\/button>/);
    const t = text(out);
    assert.match(t, /curl -N http:\/\/127\.0\.0\.1:8787\/v1\/chat\/completions/);
    assert.match(t, /-H "Authorization: Bearer \$TNE_API_KEY"/);
    assert.match(t, /-H "X-TNE-Series: 7"/);
    assert.match(t, /export TNE_API_KEY=<the key you signed> · model "auto" serves whatever your series' sellers run · X-TNE-Series pins series #7/);
    assert.ok(!text(inApp(<Quickstart chainId={31337} seriesId={undefined} />)).includes('X-TNE-Series'));
    assert.ok(!t.includes('this public build hosts no gateway'));
    // No gateway for Fuji in this build: the snippets still show the API, against the local stack's gateway.
    const fuji = text(inApp(<Quickstart chainId={43113} seriesId={undefined} />));
    assert.match(fuji, /^These point at the local gateway that pnpm dev starts; this public build hosts no gateway\. curl/);
    assert.match(fuji, /curl -N http:\/\/127\.0\.0\.1:8787\/v1\/chat\/completions/);
  });

  it('holds the try-it box until there is a key and a series in delivery, then lets it send', () => {
    const noKey = inApp(<TryIt protocol={LOCAL} apiKey={undefined} holdings={[]} names={NO_NAMES} />, localStack());
    assert.match(noKey, /disabled="">Send<\/button><span class="reason">Sign an API key first<\/span>/);
    assert.match(noKey, /In two sentences: what is a delivery window\?/);
    assert.match(text(noKey), /auto · any model your sellers serve/);
    const idle = inApp(<TryIt protocol={LOCAL} apiKey="tne_key" holdings={[holding(7n, { phase: 'finalized', payout: 0n })]} names={NO_NAMES} />, localStack());
    assert.match(idle, /<span class="reason">Hold units of a series in its delivery window to draw throughput<\/span>/);
    const ready = inApp(<TryIt protocol={LOCAL} apiKey="tne_key" holdings={[holding(7n)]} names={NO_NAMES} />, localStack());
    assert.match(ready, /<button type="button" class="btn btn--primary">Send<\/button>/);
    assert.ok(ready.includes(`<option value="7">${TICKER}#7</option>`));
  });

  it('explains calmly, with the command to run, when the gateway is not part of the build or not running', () => {
    const fuji = inApp(<TryIt protocol={FUJI} apiKey="tne_key" holdings={[holding(7n)]} names={NO_NAMES} />);
    assert.ok(fuji.includes('<div class="empty service-notice" role="status">'));
    assert.ok(!fuji.includes('error-state') && !fuji.includes('critical'), 'no red error');
    assert.match(text(fuji), /^Runs with the local stack Try it sends one chat request through the metering gateway and draws on the units you hold\. This public build reads the chain directly and hosts no gateway\. To see it work, run the whole stack on your machine with pnpm dev/);
    const down = inApp(<TryIt protocol={LOCAL} apiKey="tne_key" holdings={[holding(7n)]} names={NO_NAMES} />, localStack({ gateway: false }));
    assert.match(text(down), /^Gateway not running Try it sends one chat request .* The gateway at http:\/\/127\.0\.0\.1:8787 is not answering\. Start the local stack with pnpm dev ?, then check again\. Check again$/);
    // Before the local chain answers, the gateway is not asked yet.
    assert.match(text(inApp(<TryIt protocol={LOCAL} apiKey="tne_key" holdings={[holding(7n)]} names={NO_NAMES} />)), /^Asking the gateway/);
  });

  it('asks the gateway for usage only with a key, on a network that has one', () => {
    const tickers = new Map([[7n, TICKER]]);
    assert.match(text(inApp(<UsagePanel protocol={FUJI} apiKey="tne_key" names={NO_NAMES} tickers={tickers} />)), /^Runs with the local stack Usage \(requests, metered dTok and receipts per series\) is counted by the metering gateway\. This public build/);
    assert.match(text(inApp(<UsagePanel protocol={LOCAL} apiKey={undefined} names={NO_NAMES} tickers={tickers} />, localStack())), /No key yet Sign an API key above/);
    assert.match(text(inApp(<UsagePanel protocol={LOCAL} apiKey="tne_key" names={NO_NAMES} tickers={tickers} />, localStack({ gateway: false }))), /^Gateway not running/);
    const out = inApp(<UsagePanel protocol={LOCAL} apiKey="tne_key" names={NO_NAMES} tickers={tickers} />, localStack());
    for (const table of ['Entitlements', 'Usage per series', 'Recent requests']) assert.ok(out.includes(`aria-label="${table}"`), table);
  });
});

// ── Assurance ───────────────────────────────────────────────────────────────────────────────────

const SHARE = 10n ** 12n;
const cover = (over: Partial<CoverEntry> = {}): CoverEntry => ({
  claimId: `0x${'cd'.repeat(32)}`,
  to: CONTRACTS.CapacityExchange,
  requested: 20_000_000n,
  paid: 20_000_000n,
  shortfall: 0n,
  blockNumber: 30n,
  timestamp: START + 2n * HOUR,
  transactionHash: tx(30),
  seriesId: 7n,
  seller: ADDR.kestrel,
  ticker: TICKER,
  ...over,
});
const EXIT_RULES = { cooldown: 86_400n, window: 172_800n };
const VAULT: VaultView = {
  head: HEAD,
  now: HEAD.timestamp,
  exitRules: EXIT_RULES,
  address: CONTRACTS.AssuranceVault,
  name: 'T&E Delivery Assurance Fund',
  symbol: 'tneDAF',
  decimals: 12,
  totalAssets: 100_000_000_000n,
  totalSupply: 100_000n * SHARE,
  totalLevies: 12_000_000n,
  totalCovered: 170_000_000n,
  coverCap: 15_000_000_000n,
  capAbsolute: 250_000_000_000n,
  capBps: 1_500,
  sharePrice: 1_000_000n,
  levies: [
    { tag: 'PRIMARY_BUYER_FEE', label: 'Primary buyer fee', count: 4, amount: 10_000_000n },
    { tag: 'RESALE_FEE', label: 'Resale fee', count: 3, amount: 2_000_000n },
  ],
  levyCount: 7,
  covers: [cover(), cover({ claimId: `0x${'ef'.repeat(32)}`, requested: 300_000_000n, paid: 150_000_000n, shortfall: 150_000_000n, transactionHash: tx(31), seriesId: undefined, seller: undefined, ticker: undefined })],
  // inside an exit window requested a day ago: open for two more days, covering 40,000 of 50,000 shares
  account: {
    address: ADDR.ops,
    shares: 50_000n * SHARE,
    assets: 50_000_000_000n,
    maxWithdraw: 40_000_000_000n,
    maxRedeem: 40_000n * SHARE,
    exit: { opensAt: HEAD.timestamp - 60n, closesAt: HEAD.timestamp - 60n + 172_800n, shares: 40_000n * SHARE },
    balance: 5_000_000_000n,
    allowance: maxUint256,
  },
};

describe('assurance fund', () => {
  it("shows the account's shares, its exit window and what it covers, and the forms with share previews", () => {
    const t = text(inApp(<YourShare protocol={LOCAL} view={VAULT} symbol={SYM} />));
    const closes = timeText(HEAD.timestamp - 60n + 172_800n);
    assert.ok(
      t.includes(
        `Shares 50,000.00 tneDAF Worth now $50,000.00 tUSDC Exit window open until ${closes} Covered by the request 40,000.00 tneDAF · 10,000.00 tneDAF not covered Withdrawable now $40,000.00 tUSDC Wallet $5,000.00 tUSDC · allowance to the fund unlimited`,
      ),
      t,
    );
    assert.ok(t.includes(`Your exit window is open until ${closes} (in 1 d 23 h): withdraw or redeem the shares it covers before then.`), t);
    assert.match(t, /Request a new exit/);
    assert.match(t, /Shares you deposit now are not covered by your pending exit: they need a request of their own\./);
    assert.match(t, /mints shares at the current share price/);
    assert.match(t, /Deposit Enter an amount/);
    assert.match(t, /Redeem covered shares/);
    assert.match(t, /Deposits carry the risk of cover payments: cover paid to buyers lowers the share price, levies raise it\. Withdrawals are limited to assets the fund holds idle, and take two steps: request an exit, then withdraw in a 2-day window that opens 1 day later\./);
    const anon = text(inApp(<YourShare protocol={LOCAL} view={{ ...VAULT, account: undefined }} symbol={SYM} />));
    assert.ok(!anon.includes('Worth now'));
  });

  it('asks for an exit first, then counts down the cooldown, and offers no redemption until the window opens', () => {
    const none = { ...VAULT, account: { ...VAULT.account!, maxWithdraw: 0n, maxRedeem: 0n, exit: null } };
    const out = inApp(<YourShare protocol={LOCAL} view={none} symbol={SYM} />);
    const t = text(out);
    assert.match(t, /Exit not requested/);
    assert.match(t, /No exit requested\. Request one: after a cooldown of 1 d, a window of 2 d opens in which you can withdraw\. Request exit/);
    assert.match(t, /Withdraw Request an exit first: withdrawals open in its window after the cooldown/);
    assert.ok(!t.includes('Redeem'), 'no redeem button outside a window');
    const opens = HEAD.timestamp + 3_600n;
    const cooling = { ...none, account: { ...none.account, exit: { opensAt: opens, closesAt: opens + 172_800n, shares: 50_000n * SHARE } } };
    const c = text(inApp(<YourShare protocol={LOCAL} view={cooling} symbol={SYM} />));
    assert.ok(c.includes(`Exit requested · window opens ${timeText(opens)}`), c);
    assert.ok(c.includes(`Exit requested: your window opens ${timeText(opens)} (in 1 h) and closes ${timeText(opens + 172_800n)} (in 2 d 1 h).`), c);
    assert.match(c, /Withdraw Your exit window opens /);
    // a fund without two-step exits (an older deployment) keeps the one-step form
    const free = text(inApp(<YourShare protocol={LOCAL} view={{ ...none, exitRules: null }} symbol={SYM} />));
    assert.ok(!free.includes('Request exit') && !free.includes('Exit not requested'), free);
    assert.match(free, /Redeem all/);
  });

  it('lists levies by source with the raw tag as the tooltip', () => {
    const out = inApp(<LevyTable protocol={LOCAL} view={VAULT} symbol={SYM} />);
    assert.match(out, /<span title="PRIMARY_BUYER_FEE">Primary buyer fee<\/span>/);
    const t = text(out);
    assert.match(t, /Primary buyer fee 4 \$10\.00/);
    assert.match(t, /n = 7 levies/);
    assert.match(text(inApp(<LevyTable protocol={LOCAL} view={{ ...VAULT, levies: [], levyCount: 0 }} symbol={SYM} />)), /No levies yet A share of every trade fee goes to the fund as a levy\./);
  });

  it('traces each cover to its series and seller, shows what was not covered, and links the transaction where there is an explorer', () => {
    const out = inApp(<CoverLog protocol={FUJI} view={VAULT} symbol={SYM} names={NAMES} />);
    assert.match(out, /<a class="mono" href="\/series\/7"[^>]*>/);
    const t = text(out);
    assert.ok(t.includes(`${timeCell(START + 2n * HOUR)} ${TICKER} · Kestrel DC $20.00 $20.00`), t);
    assert.ok(out.includes(dash('paid in full')));
    assert.match(out, /<span class="tone-critical" title="above the cap or the idle assets">\$150\.00<\/span>/);
    assert.ok(t.includes(`0x${'ef'.repeat(4)}…`));
    assert.ok(out.includes(`href="https://testnet.snowtrace.io/tx/${tx(30)}"`));
    assert.match(t, /n = 2 claims covered/);
    const local = inApp(<CoverLog protocol={LOCAL} view={VAULT} symbol={SYM} names={NAMES} />);
    assert.ok(local.includes(`title="${tx(30)} (no block explorer on this network)"`));
    assert.match(text(inApp(<CoverLog protocol={LOCAL} view={{ ...VAULT, covers: [] }} symbol={SYM} names={NAMES} />)), /No cover paid yet Cover is paid when a seller delivers short/);
  });
});

// ── Network ─────────────────────────────────────────────────────────────────────────────────────

describe('network panels', () => {
  it('lists the contracts with explorer links on Fuji, and their code once read', () => {
    const d = deployment(43113);
    const loading = inApp(<ContractsTable deployment={d} explorer="https://testnet.snowtrace.io" live={undefined} />);
    assert.ok(loading.includes(`href="https://testnet.snowtrace.io/address/${CONTRACTS.CommitmentDesk}"`));
    assert.equal(count(loading, dash('reading the chain')), Object.keys(CONTRACTS).length);
    assert.ok(text(loading).includes(`chain 43113 · single deployment · block 1 · ${timeText(BigInt(Math.floor(Date.parse(d.deployedAt) / 1000)))} · n = 9 contracts`));
    const live: NetworkLive = { head: HEAD, rpcChainId: 43113, code: { ...Object.fromEntries(Object.keys(CONTRACTS).map((k) => [k, true])), CommitmentDesk: false }, icm: null };
    const read = inApp(<ContractsTable deployment={d} explorer="https://testnet.snowtrace.io" live={live} />);
    assert.equal(count(read, '<span class="chip chip--ok">Deployed</span>'), 8);
    assert.match(read, /<span class="chip chip--critical" title="nothing at this address: a stale deployments file or another chain">No code<\/span>/);
    const plain = inApp(<ContractsTable deployment={deployment(31337)} explorer={null} live={undefined} />);
    assert.ok(!plain.includes('href="http'));
    assert.ok(plain.includes(`title="${CONTRACTS.USDC} (no block explorer on this network)"`));
  });

  it('describes the L1 as its genesis does, with its precompiles, and says when no wallet can add it', () => {
    const chain = CHAINS.find((c) => c.id === TNE_L1_CHAIN_ID);
    assert.ok(chain);
    const out = inApp(<L1Panel chain={chain} />);
    const t = text(out);
    assert.match(t, /Chain id 202612 VM subnet-evm Gas token TNEG · gas only, allocated by the native minter/);
    assert.ok(t.includes(`Validators ${L1_FACTS.validators}`));
    assert.match(t, /Block gas limit 15,000,000 Target block rate 2 s Min base fee 1,000,000,000 wei Target gas 60,000,000 per 10 s/);
    assert.ok(t.includes(`Warp quorum ${L1_FACTS.warp.quorumNumerator}% of validator weight`));
    assert.match(t, /Allowlisted senders 18 at genesis/);
    for (const p of PRECOMPILES) assert.ok(t.includes(`${p.name} ${p.address}`), p.name);
    assert.match(out, /disabled="">Add T&amp;E Compute L1 \(local\) to wallet<\/button><span class="reason">No browser wallet found<\/span>/);
  });

  it('shows the ICM link: messenger, broadcaster and mirror, the bridge home and remote', () => {
    const id = (b: string): Hex => `0x${b.repeat(32)}`;
    const icm: IcmView = {
      messenger: '0x253bA4F6f5BC5A3E3F48aFbe4FFc0aB1c6D2E8e5',
      blockchainID: id('12'),
      messengerHasCode: false,
      peerChainId: 43113,
      broadcaster: { address: CONTRACTS.SettlementKeeper, destinationBlockchainID: id('34'), mirror: CONTRACTS.ComputePriceIndex, destinationEpoch: 3n },
      mirror: { address: CONTRACTS.ComputePriceIndex, sourceBlockchainID: id('12'), broadcaster: CONTRACTS.SettlementKeeper, keys: 5 },
      home: { address: CONTRACTS.USDC, locked: 1_000_000_000n, remote: CONTRACTS.CapacityToken, remoteBlockchainID: id('34') },
      remote: { address: CONTRACTS.CapacityToken, totalSupply: 1_000_000_000n, home: CONTRACTS.USDC, homeBlockchainID: id('12') },
    };
    const out = inApp(<IcmPanel icm={icm} mode="l1" />);
    const t = text(out);
    assert.match(out, /<span class="chip chip--critical">No code<\/span>/);
    assert.ok(t.includes(`This blockchain ID 0x12121212…121212 Peer chain 43113`), t);
    assert.ok(t.includes(`IndexBroadcaster ${CONTRACTS.SettlementKeeper} → mirror ${CONTRACTS.ComputePriceIndex} on 0x34343434…343434 · epoch 3`));
    assert.ok(t.includes(`IndexMirror ${CONTRACTS.ComputePriceIndex} from broadcaster ${CONTRACTS.SettlementKeeper} · 5 keys mirrored`));
    assert.ok(t.includes(`SettlementTokenHome ${CONTRACTS.USDC} · $1,000.00 locked for the remote ${CONTRACTS.CapacityToken}`));
    assert.ok(t.includes(`SettlementTokenRemote ${CONTRACTS.CapacityToken} · $1,000.00 minted against the home ${CONTRACTS.USDC}`));
    const lone = inApp(<IcmPanel icm={{ ...icm, messengerHasCode: true, peerChainId: undefined, broadcaster: null, mirror: null, home: null, remote: null }} mode="l1" />);
    assert.ok(lone.includes(dash('no peer chain in the deployment')));
    assert.ok(!lone.includes('No code'));
  });

  it('explains a single-chain deployment, and a deployment without a messenger', () => {
    assert.match(text(inApp(<IcmPanel icm={null} mode="single" />)), /Single chain: no ICM This deployment runs every contract on one chain\. In l1 mode/);
    assert.match(text(inApp(<IcmPanel icm={null} mode={undefined} />)), /The deployment for this network lists no ICM messenger\./);
  });

  it('offers fast-forward only on a local chain, and says calmly how to start the keeper when it does not answer', () => {
    assert.equal(inApp(<DevnetPanel chainId={43113} />), inApp(null));
    const down = inApp(<DevnetPanel chainId={31337} />, localStack({ keeper: false }));
    assert.match(
      text(down),
      /^Keeper not running Fast-forward moves chain time through the keeper's dev server, which then lists, publishes and settles what fell due\. The keeper's dev server at http:\/\/127\.0\.0\.1:8788 is not answering\. Start the local stack with pnpm dev ?, then check again\. Check again$/,
    );
    assert.ok(!down.includes('critical'));
    const up = text(inApp(<DevnetPanel chainId={31337} />, localStack()));
    assert.match(up, /^\+10 min \+1 h \+1 d \+7 d mines a block at the new time/);
  });
});

// ── Shared ──────────────────────────────────────────────────────────────────────────────────────

describe('code blocks and the connect prompt', () => {
  it('shows a labelled snippet with its note and a copy button, escaping the code', () => {
    const out = inApp(<CodeBlock label="1 · Serve" note="runs in the foreground" code={'echo "<hi>" && exit'} />);
    // The copy button names what it copies; the block takes focus so the keyboard can scroll long lines.
    assert.match(out, /<span class="codeblock__label">1 · Serve<\/span><button type="button" class="btn btn--small" title="Copy to the clipboard" aria-label="Copy 1 · Serve" aria-live="polite">Copy<\/button>/);
    assert.match(out, /<p class="codeblock__note">runs in the foreground<\/p>/);
    assert.ok(out.includes('<pre class="code" tabindex="0"><code>echo &quot;&lt;hi&gt;&quot; &amp;&amp; exit</code></pre>'));
    assert.ok(!inApp(<CodeBlock label="x" code="y" />).includes('codeblock__note'));
  });

  it('offers the seed accounts that fit the page on the local devnet, and only the wallet elsewhere', () => {
    const local = inApp(<ConnectPrompt chainId={31337} purpose="register a node and sell capacity" accounts={[9, 5]} />);
    const t = text(local);
    assert.match(t, /Connect a wallet Connect a wallet to register a node and sell capacity, or act as a seed account:/);
    assert.ok(t.includes(`${shortDemoName(demoAccountAt(9).name)} · provider`));
    assert.ok(t.includes(`${shortDemoName(demoAccountAt(5).name)} · provider`));
    // Fuji: no demo accounts; the browser wallet, the network helper and where test funds come from.
    const fuji = text(inApp(<ConnectPrompt chainId={43113} purpose="see your units" accounts={[13]} />));
    assert.equal(
      fuji,
      'Connect a wallet Connect a browser wallet (Core or MetaMask) on Avalanche Fuji to see your units. No browser wallet found: install Core ↗ or MetaMask ↗ , then reload. Gas: test AVAX from the Fuji faucet ↗ . Test tUSDC: the Faucet button in the header, once connected.',
    );
    assert.ok(!fuji.includes(demoAccountAt(13).name));
    assert.ok(inApp(<ConnectPrompt chainId={43113} purpose="see your units" accounts={[]} />).includes('href="https://core.app/tools/testnet-faucet/"'));
    assert.equal(text(inApp(<ConnectPrompt chainId={31337} purpose="see your units" accounts={[]} />)), 'Connect a wallet Connect a wallet to see your units.');
    assert.match(text(inApp(<ConnectPrompt chainId={31337} purpose="sign" accounts={[2]} />)), /Provider consent desk \(simulated\) · consent authority/);
  });
});
