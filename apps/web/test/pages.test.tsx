/**
 * The Provide, Use, Desk, Index, Assurance and Network pages inside the app's providers on the bundled
 * local deployment with no wallet connected: what each says before its data arrives, its sections
 * once the chain's data is in the query cache (the slice page with lifecycle, corridor, escrow, bond
 * and the simulated consent authority; a key's history, provisional figures, exclusions and feed;
 * the fund's totals and cap), unknown slice and key addresses, and the page helpers.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { WagmiProvider } from 'wagmi';
import { zeroAddress, zeroHash, type Address, type Hex } from 'viem';
import { IndexFlag, indexKey, instrumentId, listDeployments, ProviderKind, ProviderStatus, SaleMode, SliceState } from '@tne/sdk';
import { sharesText } from '../src/components/assurance/Fund.js';
import { copyLabel, copyText } from '../src/components/CopyButton.js';
import { keyHref } from '../src/components/cpi/KeysTable.js';
import { EMPTY_INTAKE } from '../src/components/desk/Intake.js';
import { EMPTY_REGISTRATION } from '../src/components/provide/Registry.js';
import { ToastProvider } from '../src/components/Toast.js';
import { holdingAction } from '../src/components/use/Holdings.js';
import { tryItBlocker } from '../src/components/use/TryIt.js';
import { dTokText } from '../src/components/use/Usage.js';
import { capText, type VaultView } from '../src/lib/assurance.js';
import { demoAccountAt, shortDemoName } from '../src/lib/demoAccounts.js';
import { checkIntake, toSliceRecord, type DeskSnapshot, type SliceDetail, type SliceRecord, type SliceTransitionEvent } from '../src/lib/desk.js';
import { clockText, timeCell, timeText } from '../src/lib/format.js';
import { SDK_THRESHOLDS, type IndexKeysView, type KeyDetail } from '../src/lib/indexData.js';
import type { IndexPointData } from '../src/lib/market.js';
import { MODE_TEXT, type NetworkLive } from '../src/lib/networkInfo.js';
import { resolveProtocol } from '../src/lib/protocol.js';
import { checkRegistration, registrationMetadataURI, toRegistryRecord, type ProviderConsole, type RegistrationForm } from '../src/lib/provide.js';
import { createQueryClient } from '../src/lib/queryClient.js';
import { wagmiConfig } from '../src/lib/wagmi.js';
import { ASSURANCE_DEMO_ACCOUNTS, AssurancePage } from '../src/pages/Assurance.js';
import { DeskPage, SlicePage } from '../src/pages/Desk.js';
import { IndexKeyPage, IndexPage, safeDecode, sparkPoints } from '../src/pages/IndexPage.js';
import { NetworkPage, paramsText } from '../src/pages/Network.js';
import { nodeForm, PROVIDE_DEMO_ACCOUNTS, ProvidePage } from '../src/pages/Provide.js';
import { USE_DEMO_ACCOUNTS, UsePage } from '../src/pages/Use.js';
import { ADDR, HOUR, START } from './fixtures.js';

// The bundled local deployment the app resolves on its default network.
const BUNDLED = resolveProtocol(31337, listDeployments());
if (BUNDLED.status !== 'deployed') throw new Error('the bundled local deployment is missing');
const A = BUNDLED.addresses;
const SYM = BUNDLED.network.tokenSymbol;

/** `element` routed at `pattern`, rendered at `path` inside the app's providers; `seed` fills the query cache first. */
function page(path: string, pattern: string, element: ReactNode, seed?: (qc: QueryClient) => void): string {
  const qc = createQueryClient();
  seed?.(qc);
  return renderToStaticMarkup(
    <WagmiProvider config={wagmiConfig} reconnectOnMount={false}>
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[path]}>
          <ToastProvider>
            <Routes>
              <Route path={pattern} element={element} />
            </Routes>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </WagmiProvider>,
  );
}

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

const dash = (why: string): string => `<span class="text-fg-3" title="${why.replace(/'/g, '&#x27;')}"><span aria-hidden="true">—</span><span class="sr-only">${why.replace(/'/g, '&#x27;')}</span></span>`;
const count = (markup: string, needle: string): number => markup.split(needle).length - 1;

const DAY = 86_400n;
const HEAD = { number: 420n, timestamp: START + 1_800n };
const AUTHORITY: Address = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const TRANSFER_BY = START + 30n * DAY;
const tx = (n: number): Hex => `0x${n.toString(16).padStart(64, '0')}`;
const TERMS_URI = `data:application/json,${encodeURIComponent(JSON.stringify({ instrument: 'PTU.AZURE-OPENAI', units: 50, unit: 'PTU', termMonthsRemaining: 4, billing: 'prepaid' }))}`;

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
    docsHash: `0x${'d0'.repeat(32)}`,
    consentLetterHash: zeroHash,
    executionHash: zeroHash,
    termsURI: TERMS_URI,
    ...patch,
  } as Parameters<typeof toSliceRecord>[1]);
}

// ── Before the data: wallet prompts and reading states ────────────────────────────────────────

describe('pages before their data arrives, with no wallet', () => {
  it('Provide offers the seed providers and the node commands, and measures nothing without an account', () => {
    const t = text(page('/provide', '/provide', <ProvidePage />));
    assert.match(t, /^Provide Sell graded throughput Register a node, post collateral and sell primary lots/);
    assert.ok(
      t.includes(`Connect a wallet to register a node and sell capacity, or act as a seed account: ${shortDemoName(demoAccountAt(9).name)} · provider ${shortDemoName(demoAccountAt(5).name)} · provider`),
      t,
    );
    assert.match(t, /Node tne-node connects your backend to the gateway/);
    assert.match(t, /1 · Key Copy/);
    assert.ok(!t.includes('Gateway measurement'));
    assert.ok(!t.includes('Your asks'));
    assert.ok(!t.includes('Not deployed on'));
  });

  it('Use offers the seed buyers and the quickstart, and nothing that needs a key', () => {
    const t = text(page('/use', '/use', <UsePage />));
    assert.match(t, /^Use Your capacity Units of a series entitle the wallet to throughput during its delivery window/);
    assert.ok(t.includes(`or act as a seed account: ${shortDemoName(demoAccountAt(13).name)} · buyer ${shortDemoName(demoAccountAt(11).name)} · buyer`), t);
    assert.match(t, /Quickstart OpenAI-compatible: change the base URL and the key curl OpenAI SDK · JS OpenAI SDK · Python/);
    assert.ok(!t.includes('Try it'));
    assert.ok(!t.includes('API key signed by your wallet, not stored'));
  });

  it('Desk, Index, Assurance and a slice say they are reading the chain', () => {
    for (const [path, pattern, el, title] of [
      ['/desk', '/desk', <DeskPage />, 'Commitment slices'],
      ['/index', '/index', <IndexPage />, 'Compute Price Index'],
      ['/assurance', '/assurance', <AssurancePage />, 'Delivery Assurance Fund'],
      ['/desk/3', '/desk/:id', <SlicePage />, 'Slice #3'],
      ['/index/DGT.G2.EUW.D2', '/index/:label', <IndexKeyPage />, 'DGT.G2.EUW.D2'],
    ] as const) {
      const t = text(page(path, pattern, el));
      assert.ok(t.includes(title), `${path}: ${t}`);
      assert.ok(t.includes('Reading chain 31337…'), path);
    }
  });

  it('answers an address that is not a slice or a key with the way back', () => {
    const s = page('/desk/abc', '/desk/:id', <SlicePage />);
    assert.match(text(s), /No such slice "abc" is not a slice id\. All slices/);
    assert.match(s, /href="\/desk"/);
    // the way back is a 44 px target on phones and touch screens
    assert.match(s, /<a class="[^"]*max-md:min-h-11[^"]*pointer-coarse:min-h-11[^"]*" href="\/desk"/);
    const km = page('/index/%E0%A4%A', '/index/:label', <IndexKeyPage />);
    assert.match(text(km), /No such key This address does not name an index key: a key reads like DGT\.G1\.USE\.D2\. All keys/);
    assert.match(km, /href="\/index"/);
  });
});

// ── Desk ────────────────────────────────────────────────────────────────────────────────────────

describe('Desk pages with the chain read', () => {
  const snapshot = (over: Partial<DeskSnapshot> = {}): DeskSnapshot => ({
    head: HEAD,
    now: START + DAY,
    slices: [slice(3n), slice(2n, { state: SliceState.Printed, buyer: ADDR.indie })],
    total: 2,
    read: 2,
    hiddenIntake: 0,
    floorParams: { bps: 4_000n, maxReferenceAge: 90n * DAY },
    maxTransferWindow: 180n * DAY,
    listingBond: 250_000_000n,
    executionWindow: 7n * DAY,
    paused: false,
    account: undefined,
    ...over,
  });
  const seedDesk = (s: DeskSnapshot) => (qc: QueryClient) => qc.setQueryData([31337, 'desk', A.desk, undefined, 50], s);

  it('lists the slices with the all/open switch, the intake, the desk rules and KYB', () => {
    const out = page('/desk', '/desk', <DeskPage />, seedDesk(snapshot()));
    assert.match(out, /aria-label="Which slices"><button type="button" class="[^"]*" aria-pressed="true">All<\/button><button type="button" class="[^"]*" aria-pressed="false">Open<\/button>/);
    assert.match(out, /href="\/desk\/3"/);
    assert.match(out, /href="\/desk\/2"/);
    const t = text(out);
    assert.match(t, /n = 2 of 2 slices/);
    assert.match(t, /On the desk: 1 listed and 1 printed\./);
    assert.match(t, /Open a slice A seller offers part of a commitment\. The terms go on chain as public JSON; the documents stay off chain until an attestor reviews them\./);
    assert.match(t, /Instrument family/);
    assert.ok(t.includes(`Desk rules Listing bond $250.00 ${SYM}`));
    assert.match(t, /Transfer by at most 180 days after listing Stolen-inventory floor asks at least 40% of the official slice index value, while it is at most 90 days old/);
    assert.match(t, /KYB KYB-role holders clear accounts This account no wallet connected/);
    assert.ok(!t.includes('Paused'));
  });

  it("counts the intake slices it does not list in review, and says why they are not listed", () => {
    const one = text(page('/desk', '/desk', <DeskPage />, seedDesk(snapshot({ hiddenIntake: 1, total: 3, read: 3 }))));
    assert.match(one, /On the desk: 1 in review, 1 listed and 1 printed\./);
    assert.match(one, /1 In review 1 of them not listed 1 Listed/);
    assert.match(one, /2 of 2 slices shown/);
    assert.match(one, /1 slice in intake is not listed here until an attestor has reviewed its documents\./);
    const only = text(page('/desk', '/desk', <DeskPage />, seedDesk(snapshot({ slices: [], hiddenIntake: 2, total: 2, read: 2 }))));
    assert.match(only, /On the desk: 2 in review\./);
    assert.match(only, /No slices listed Every slice on the desk is still in intake; a slice is listed once an attestor has reviewed its documents\./);
    assert.match(only, /2 slices in intake are not listed here until an attestor has reviewed their documents\./);
    assert.ok(!only.includes('No commitment has been offered'));
  });

  it('says when governance has paused listing and matching', () => {
    const t = text(page('/desk', '/desk', <DeskPage />, seedDesk(snapshot({ paused: true }))));
    assert.match(t, /Paused Listing and matching are paused by governance; slices in flight can still be refunded and settled\./);
  });

  it('shows one slice: terms, escrow and bond, lifecycle, corridor, the simulated consent authority and the actions', () => {
    const TRANSITIONS: SliceTransitionEvent[] = [1, 2, 3, 4, 5, 6, 7].map((to, i) => ({
      from: to - 1,
      to,
      actor: to === 6 ? ADDR.indie : ADDR.ops,
      note: zeroHash,
      blockNumber: BigInt(10 + i),
      timestamp: START + BigInt(i) * HOUR,
      transactionHash: tx(i + 1),
    }));
    const LETTER: Hex = `0x${'1e'.repeat(32)}`;
    const detail: SliceDetail = {
      head: HEAD,
      now: START + DAY,
      slice: slice(3n, { state: SliceState.ConsentRequested, buyer: ADDR.indie, matchedAt: START + 5n * HOUR, escrowed: 60_000_000_000n, consentLetterHash: LETTER }),
      transitions: TRANSITIONS,
      executionDeadline: 0n,
      consentAuthority: AUTHORITY,
      sliceAuthority: AUTHORITY,
      sellerKybCleared: true,
      indexValue: 0n,
      floor: { bps: 4_000n, maxReferenceAge: 90n * DAY, reference: 0n, why: 'no-value' },
      maxTransferWindow: 180n * DAY,
      listingBond: 250_000_000n,
      executionWindow: 7n * DAY,
      paused: false,
      account: undefined,
    };
    const out = page('/desk/3', '/desk/:id', <SlicePage />, (qc) => qc.setQueryData([31337, 'slice', A.desk, 3n, undefined], detail));
    // keys read whole: KeyText sets each dot in its own element
    const t = text(out).replace(/ \. /g, '.');
    assert.ok(
      t.startsWith(
        `Desk / Slice #3 Slice #3 Consent requested 50 PTU of PTU.AZURE-OPENAI in US East, 4 months left, prepaid. Listed in Desk mode; consent and execution must land by ${timeText(TRANSFER_BY)}.`,
      ),
      t,
    );
    assert.ok(t.includes(`Seller ${shortDemoName(demoAccountAt(15).name)} Buyer ${shortDemoName(demoAccountAt(13).name)} Hub US East`), t);
    // Escrow and bond with what they are for; the ask is posted until printed.
    assert.ok(t.includes(`Face value $100,000.00 ${SYM} the commitment's remaining value Ask $60,000.00 ${SYM} posted Escrow $60,000.00 ${SYM} the ask; no buyer fee in Desk mode Bond $250.00 ${SYM} returned at settlement`), t);
    // the lifecycle's dek: the state, since when, and what it means, as sentences; the aside says where the times come from
    assert.ok(t.includes(`Lifecycle Consent requested since ${timeCell(START + 6n * HOUR)} UTC. Waiting for the instrument's consent authority to sign.`), t);
    assert.match(t, /Times from the desk's records, in UTC/);
    assert.ok(out.includes(dash('no official value yet')));
    assert.match(out, /<ol aria-label="Lifecycle"/);
    assert.match(out, /<li aria-current="step"[^>]*>(?:(?!<\/li>).)*Consent requested/);
    // on phones the actions come right after the figures, and the sheets are numbered in that order there
    assert.match(out, /<section aria-labelledby="actions-head" class="[^"]*max-md:order-first/);
    assert.match(out, /Sheet <span class="md:hidden">1<\/span><span class="max-md:hidden">3<\/span>/);
    assert.match(out, /aria-label="Price corridor in Desk mode"/);
    assert.match(t, /Price corridor in the listed mode/);
    assert.match(out, /title="a demo key on the local devnet stands in for the provider&#x27;s consent desk"/);
    // hashes in full (they wrap, never cut)
    assert.ok(t.includes(`Consent Simulated Authority Provider consent desk (simulated) At listing the same: it signs for this slice Letter hash ${LETTER}`), t);
    assert.match(t, /Stolen-inventory floor: 40% of the official slice index value while it is at most 90 days old; no official value yet, so no floor applies\./);
    assert.ok(out.includes(dash('no consent yet')));
    assert.ok(out.includes(dash('set at consent')));
    assert.ok(out.includes(dash('not executed yet')));
    // No wallet: the seed accounts that take this flow's steps are offered first, then the role cards.
    assert.match(
      t,
      /Actions What each role can do in this state; each step says why the connected account cannot take it\. chain 31337 · block 420 · .+ · n = 7 transitions Connect a wallet Connect a wallet to take this slice's next step, or act as a seed account: Corporate holder · commitment seller Fjord Health · buyer Provider consent desk \(simulated\) · consent authority Consent authority · simulated Sign consent decision/,
    );
    assert.match(t, /Sign as the authority \(simulated\) Connect a wallet/);
    assert.match(t, /n = 7 transitions/);
  });

  it('closes the actions of a slice in a final state: what happened, no wallet prompt, and its history first on phones', () => {
    const TRANSITIONS: SliceTransitionEvent[] = [1, 2, 3, 4, 5, 6, 7, 15].map((to, i) => ({
      from: to === 15 ? 7 : to - 1,
      to,
      actor: ADDR.ops,
      note: zeroHash,
      blockNumber: BigInt(10 + i),
      timestamp: START + BigInt(i) * HOUR,
      transactionHash: tx(i + 1),
    }));
    const detail: SliceDetail = {
      head: HEAD,
      now: START + DAY,
      slice: slice(3n, { state: SliceState.Refused, buyer: ADDR.indie, matchedAt: START + 5n * HOUR, escrowed: 0n }),
      transitions: TRANSITIONS,
      executionDeadline: 0n,
      consentAuthority: AUTHORITY,
      sliceAuthority: AUTHORITY,
      sellerKybCleared: true,
      indexValue: 0n,
      floor: { bps: 4_000n, maxReferenceAge: 90n * DAY, reference: 0n, why: 'no-value' },
      maxTransferWindow: 180n * DAY,
      listingBond: 250_000_000n,
      executionWindow: 7n * DAY,
      paused: false,
      account: undefined,
    };
    const out = page('/desk/3', '/desk/:id', <SlicePage />, (qc) => qc.setQueryData([31337, 'slice', A.desk, 3n, undefined], detail));
    const t = text(out);
    // one account-independent sentence: what happened, and that nothing is left; no wallet prompt for steps that do not exist
    assert.ok(t.includes('Actions The consent authority refused and the buyer was refunded in full. Nothing is left to do.'), t);
    assert.ok(!t.includes("Connect a wallet to take this slice's next step"), t);
    assert.match(t, /No actions open This slice is in a final state; its history stays on chain\./);
    // nothing to do here, so on phones the page keeps its order and numbering: the lifecycle comes first
    assert.doesNotMatch(out, /max-md:order-first/);
    assert.doesNotMatch(out, /<span class="md:hidden">/);
    // a closed state reads with its time, without "since", then what it means
    assert.ok(t.includes(`Lifecycle Refused ${timeCell(START + 7n * HOUR)} UTC. The consent authority refused; the buyer was refunded in full.`), t);
  });

  it('says a slice id the desk does not have is not on the desk', () => {
    // An unknown id reads as an error from the loader; before it does, the page is reading.
    const t = text(page('/desk/99', '/desk/:id', <SlicePage />));
    assert.match(t, /Slice #99 Reading chain 31337…/);
  });
});

// ── Index ───────────────────────────────────────────────────────────────────────────────────────

describe('Index pages with the chain read', () => {
  const PERIOD = START / HOUR;
  const LABEL = 'DGT.G2.EUW.D2';
  const KEY = indexKey(2, 1, 2);
  const FEED = BUNDLED.deployment.feeds[LABEL];
  assert.ok(FEED);
  const point = (period: bigint, value: bigint, flags: number = IndexFlag.SUFFICIENT): IndexPointData => ({
    period,
    value,
    vwap: value,
    publishedAt: (period + 1n) * HOUR + 30n,
    n: 12,
    pairs: 4,
    flags,
    volume: 600_000n,
  });

  /** Visible text with keys read as one word (KeyText and KeyDecoder set each segment and dot in its own span). */
  const keyed = (markup: string): string => text(markup).replace(/(\w) \. (?=\w)/g, '$1.');
  /** The em dash with its reason (Missing), whatever classes it carries. */
  const missing = (why: string): string => `title="${why.replace(/'/g, '&#x27;')}"><span aria-hidden="true">—</span>`;

  it('shows the keys, the running period, the methodology and the feeds with a reader snippet', () => {
    const view: IndexKeysView = {
      head: HEAD,
      index: A.index,
      periodLength: HOUR,
      currentPeriod: PERIOD,
      thresholds: SDK_THRESHOLDS,
      rows: [
        {
          key: KEY,
          label: LABEL,
          kind: 'dgt',
          latest: point(PERIOD - 1n, 2_460_000n),
          periodEnd: START,
          official: { value: 2_460_000n, period: PERIOD - 1n, point: point(PERIOD - 1n, 2_460_000n) },
          publishedCount: 3,
          provisional: { period: PERIOD, n: 1, pairs: 1, volume: 600_000n, vwap: 2_455_000n, flags: IndexFlag.LOW_N | IndexFlag.LOW_PAIRS },
          lastPrint: { price: 2_455_000n, timestamp: START + 600n },
          feed: FEED,
        },
      ],
    };
    const out = page('/index', '/index', <IndexPage />, (qc) => qc.setQueryData([31337, 'index-keys', A.index], view));
    const t = keyed(out);
    assert.match(t, /^Index Compute Price Index A reference price for graded AI compute/);
    // Four sheets, each opened by its label and a title that says what it shows.
    // The board says what an official value is in its own header (no dek above it: its rows reach the first screen).
    assert.match(t, /Sheet 1 · Keys Official values of 1 key Compute Price Index Official value: the VWAP of a key's last sufficient 1 h period, carried until the next/);
    assert.match(t, /Sheet 2 · Current period 1 print so far this period/);
    assert.ok(t.includes(`${timeCell(START)}–${timeCell(START + HOUR).split(' ').pop()} UTC, period ${PERIOD}: what each key would publish if the period ended now`), t);
    assert.match(t, /Sheet 3 · Methodology 9 rules the contract enforces IOSCO Principle 7/);
    const feeds = Object.keys(BUNDLED.deployment.feeds).length;
    assert.ok(t.includes(`Sheet 4 · Feeds ${feeds} ${feeds === 1 ? 'feed' : 'feeds'} other contracts can read`), t);
    assert.ok(t.includes(`chain 31337 · n = ${Object.keys(BUNDLED.deployment.feeds).length} feeds`), t);
    assert.ok(t.includes(`Solidity · ${LABEL} Copy`));
    assert.ok(t.includes(`AggregatorV3Interface(${FEED})`));
    // The reader follows the feeds table.
    assert.ok(out.indexOf('aria-label="Feeds"') < out.indexOf(`AggregatorV3Interface(${FEED})`));
    // Each section is a region named by its heading.
    for (const id of ['keys-head', 'prov-head', 'method-head', 'feeds-head']) assert.ok(out.includes(`aria-labelledby="${id}"`) && out.includes(`id="${id}"`), id);
  });

  it("shows one key's official value, history with a step line, provisional figures, exclusions and its feed", () => {
    const history = [point(PERIOD - 3n, 2_400_000n), point(PERIOD - 2n, 2_400_000n, IndexFlag.CARRIED | IndexFlag.NO_TRADES), point(PERIOD - 1n, 2_460_000n)];
    const detail: KeyDetail = {
      official: { value: 2_460_000n, period: PERIOD - 1n, point: point(PERIOD - 1n, 2_460_000n) },
      head: HEAD,
      key: KEY,
      label: LABEL,
      kind: 'dgt',
      periodLength: HOUR,
      currentPeriod: PERIOD,
      history,
      publishedCount: 3,
      officialValue: 2_460_000n,
      officialPeriod: PERIOD - 1n,
      provisional: { period: PERIOD, n: 1, pairs: 1, volume: 600_000n, vwap: 2_455_000n, flags: IndexFlag.LOW_N },
      excluded: [{ period: PERIOD, price: 2_100_000n, buyer: ADDR.atlas, seller: ADDR.brightwater, reason: 'RELATED', blockNumber: 400n, timestamp: START + 900n, transactionHash: tx(40) }],
      feed: { address: FEED, description: `T&E Compute Price Index ${LABEL}`, decimals: 6, latest: { roundId: PERIOD - 1n, answer: 2_460_000n, updatedAt: START + 30n } },
    };
    const out = page(`/index/${LABEL}`, '/index/:label', <IndexKeyPage />, (qc) => qc.setQueryData([31337, 'index-key', A.index, LABEL], detail));
    const t = keyed(out);
    // The breadcrumb and the h1 name the key in the words of its series; the code follows, decoded for screen readers.
    assert.match(t, new RegExp(`^Index / Pulsar · EU West Pulsar · EU West G2 Workhorse · Zero retention · every Pulsar series in EU West Index key ${LABEL.replace(/\./g, '\\.')} ${LABEL.replace(/\./g, '\\.')} Graded throughput, G2 Workhorse, EU West hub, zero data retention, index key`));
    assert.match(out, /<h1[^>]*>/);
    assert.ok(t.includes('Pulsar · EU West · Zero retention: one value per 1 h period, in $/M dTok, from the primary trades of every series under this key.'), t);
    // The key id is whole, with its copy button, first in the Feed list (never cut short outside a dense table).
    assert.ok(t.includes(`Index key (bytes32) ${KEY} Copy Address ${FEED} Copy`), t);
    assert.ok(out.includes(`aria-label="Copy ${LABEL} key id"`));
    const span = `${timeCell(START - HOUR)}–${timeCell(START).split(' ').pop()} UTC`;
    // each time says what it is: when the period ended, and when its point was published
    assert.ok(t.includes(`Official value $2.460 /M dTok period ${span} · ended 30 min ago published ${clockText(START + 30n)} · n = 12 prints`), t);
    assert.ok(t.includes(`Latest period $2.460 /M dTok ${span} Sufficient published ${clockText(START + 30n)} · n = 12 prints`), t);
    assert.match(t, /This period so far \$2\.455 \/M dTok ends [^·]+ UTC · 1 pair/);
    // History: the step line of three published values, the carried one dashed, then the table.
    assert.match(t, /Sheet 1 · Published History 3 published points shown: 2 sufficient, 1 carried, 0 without a value\./);
    assert.match(out, new RegExp(`role="img" aria-label="${LABEL.replace(/\./g, '\\.')} history: 3 periods from [^"]*, latest \\$2\\.460 /M dTok at [^"]*, 1 carried\\."`));
    assert.match(t, /n = 3 of 3 points · newest first · values \$\/M dTok/);
    assert.ok(t.indexOf('Carried') > 0);
    assert.match(t, /Excluded prints Related entities: a print between two wallets of the same entity id is logged as PrintExcluded/);
    assert.ok(t.includes(`${timeCell(START + 900n)} $2.100 ${demoAccountAt(11).name} ${demoAccountAt(5).name} RELATED`), t);
    assert.match(t, /n = 1 excluded print ·/);
    assert.ok(t.includes(`Address ${FEED} Copy description() T&E Compute Price Index ${LABEL} decimals() 6 latestRoundData() round ${PERIOD - 1n} · answer $2.460 · updated ${timeText(START + 30n)}`), t);
    assert.ok(t.includes(`Solidity · ${LABEL}`));
    // The sections the demo video and the screen reader find by name.
    for (const [id, name] of [['hist-head', 'History'], ['feed-head', 'Feed']] as const) {
      assert.match(out, new RegExp(`aria-labelledby="${id}"`));
      assert.match(out, new RegExp(`id="${id}"[^>]*>${name}</h2>`));
    }
  });

  it('says when a key has no feed or its feed has no official value yet', () => {
    const base: KeyDetail = {
      head: HEAD,
      key: KEY,
      label: LABEL,
      kind: 'dgt',
      periodLength: HOUR,
      currentPeriod: PERIOD,
      history: [],
      publishedCount: 0,
      officialValue: 0n,
      officialPeriod: 0n,
      official: null,
      provisional: { period: PERIOD, n: 0, pairs: 0, volume: 0n, vwap: 0n, flags: IndexFlag.NO_TRADES },
      excluded: [],
      feed: null,
    };
    const seed = (d: KeyDetail) => (qc: QueryClient) => qc.setQueryData([31337, 'index-key', A.index, LABEL], d);
    const none = page(`/index/${LABEL}`, '/index/:label', <IndexKeyPage />, seed(base));
    const t = keyed(none);
    assert.ok(t.includes(`No feed for this key The deployment has no IndexFeed for ${LABEL}. A contract reads its official value from ComputePriceIndex.keyInfo(key) with the key above. All feeds`), t);
    assert.ok(t.includes(`Index key (bytes32) ${KEY} Copy`), t);
    assert.ok(none.includes('href="/index"'));
    assert.match(t, /No published point yet The keeper publishes each period once it has ended\./);
    assert.match(t, /None excluded Every print under this key so far was between unrelated entities\./);
    assert.ok(none.includes(missing("no arm's-length print this period")));
    // No history to draw: no step line.
    assert.ok(!none.includes('history:'));
    // No official value: said in words, not only with a dash.
    assert.ok(t.includes('Official value — no official value yet No official value yet: no period published yet'), t);
    assert.ok(t.includes('Latest period — no period published yet'), t);
    const empty = keyed(page(`/index/${LABEL}`, '/index/:label', <IndexKeyPage />, seed({ ...base, feed: { address: FEED, description: LABEL, decimals: 6, latest: null } })));
    assert.match(empty, /latestRoundData\(\) reverts NoData\(\): no official value yet/);
  });
});

// ── Assurance ───────────────────────────────────────────────────────────────────────────────────

describe('Assurance page with the chain read', () => {
  const SHARE = 10n ** 12n;
  const VAULT: VaultView = {
    head: HEAD,
    now: HEAD.timestamp,
    exitRules: { cooldown: 86_400n, window: 172_800n },
    address: A.vault,
    name: 'T&E Delivery Assurance Fund',
    symbol: 'tneDAF',
    decimals: 12,
    totalAssets: 100_000_000_000n,
    totalSupply: 100_000n * SHARE,
    totalLevies: 12_000_000n,
    totalCovered: 20_000_000n,
    coverCap: 15_000_000_000n,
    capAbsolute: 250_000_000_000n,
    capBps: 1_500,
    sharePrice: 1_000_000n,
    levies: [{ tag: 'PRIMARY_BUYER_FEE', label: 'Primary buyer fee', count: 7, amount: 12_000_000n }],
    levyCount: 7,
    covers: [
      {
        claimId: `0x${'cd'.repeat(32)}`,
        to: A.exchange,
        requested: 20_000_000n,
        paid: 20_000_000n,
        shortfall: 0n,
        blockNumber: 30n,
        timestamp: START + 2n * HOUR,
        transactionHash: tx(30),
        seriesId: 7n,
        seller: ADDR.kestrel,
        ticker: 'DGT.G2.EUW.D2.H.2026-12-04T11',
      },
    ],
    account: undefined,
  };

  it('shows totals with the share price and cap, explains the cap, and asks for a wallet to deposit', () => {
    const out = page('/assurance', '/assurance', <AssurancePage />, (qc) => qc.setQueryData([31337, 'vault', A.vault, undefined], VAULT));
    const t = text(out);
    // money figures carry the token as their unit, so a label never splits from its token (DESIGN 6.8)
    assert.ok(t.includes(`Fund assets $100,000.00 ${SYM} ${timeText(HEAD.timestamp)}`), t);
    assert.ok(t.includes(`Shares 100,000.00 tneDAF 1 tneDAF = 1.000000 ${SYM}`), t);
    assert.ok(t.includes(`Levies received $12.00 ${SYM} n = 7 levies`), t);
    assert.ok(t.includes(`Cover paid $20.00 ${SYM} n = 1 claim`), t);
    assert.ok(t.includes(`Cap per claim $15,000.00 ${SYM} 15.00% of assets, at most $250,000.00`), t);
    // a visitor sees how an exit runs on this fund, from its own rules
    assert.match(t, /How an exit runs cooldown 1 day · window 2 days/);
    assert.ok(t.includes(`ERC-4626 shares of T&E Delivery Assurance Fund ${A.vault.slice(0, 21)}`), t);
    // the fund's address, whole in its tooltip and copyable (it breaks only in its middle)
    assert.ok(out.includes(`title="${A.vault}"`));
    assert.match(out, /aria-label="Copy fund address"/);
    assert.match(t, /Sheet 2 · Cover rules Cover is capped at \$15,000\.00 a claim/);
    assert.ok(
      t.replace(/ ([;,])/g, '$1').includes(
        `The cap ${capText(VAULT)} Fund assets $100,000.00 ${SYM} 15.00% of the assets is $15,000.00; the absolute cap, $250,000.00, is larger, so the 15.00% share sets the cap. One claim is one seller in one series.`,
      ),
      t,
    );
    assert.ok(t.includes(`Connect a wallet to deposit to the fund or withdraw your share, or act as a seed account: ${shortDemoName(demoAccountAt(16).name)} · liquidity provider`), t);
    assert.match(t, /Levies by source Source Levies Amount · tUSDC Primary buyer fee 7 \$12\.00/);
    assert.match(t, /Cover log \$20\.00 paid on 1 claim Covered events, newest first/);
    assert.match(out, /href="\/series\/7"/);
  });

  it('uses no investment language', () => {
    const t = text(page('/assurance', '/assurance', <AssurancePage />, (qc) => qc.setQueryData([31337, 'vault', A.vault, undefined], VAULT)));
    assert.doesNotMatch(t, /\b(returns?|ROI|investment|invest|yield|APY|APR|profit|earn)\b/i);
  });
});

// ── Network ─────────────────────────────────────────────────────────────────────────────────────

describe('Network page', () => {
  const D = BUNDLED.deployment;
  const live = (over: Partial<NetworkLive> = {}): NetworkLive => ({
    head: HEAD,
    rpcChainId: 31337,
    code: Object.fromEntries(Object.keys(D.contracts).map((k) => [k, true])),
    icm: null,
    ...over,
  });
  const seed = (l: NetworkLive) => (qc: QueryClient) => qc.setQueryData([31337, 'network-live', D.deployedAt], l);
  /** The em dash with its reason (Missing), whatever classes it carries. */
  const missing = (why: string): string => `title="${why}"><span aria-hidden="true">—</span>`;

  it('shows the chain, every contract with its code, the feeds, the L1, ICM and the devnet controls', () => {
    const out = page('/network', '/network', <NetworkPage />, seed(live()));
    const t = text(out);
    assert.match(t, /^Network Chain and contracts Where the market runs: one chain holds every contract of this deployment\./);
    // The lede claims no L1 on a single chain: the L1 is the one we are building.
    assert.ok(t.includes('the T&E Compute L1 we are building'));
    assert.match(out, /title="a chain on this machine: every token on it is a test token with no value"><span aria-hidden="true"[^>]*>.*?<\/span><span>Local devnet: test tokens, no value<\/span>/);
    // The deployment as a map: this chain and its contracts grouped by what they do.
    assert.match(t, /Sheet 1 · Chain Local devnet, chain 31337 Single chain: every contract on this network, no ICM\./);
    assert.match(out, /aria-label="Deployment map"/);
    assert.match(t, /Local devnet \(chain 31337\) holds CapacityExchange, CapacityToken, ProviderRegistry, DeliveryOracle, SettlementKeeper, CommitmentDesk, ComputePriceIndex, IndexFeed × 5, USDC, AssuranceVault\./);
    assert.match(t, /Network Local devnet · chain id 31337 RPC http:\/\/127\.0\.0\.1:8545 Explorer/);
    assert.ok(out.includes(missing('local chains have no block explorer')));
    assert.ok(t.includes(`Block 420 Chain time ${timeText(HEAD.timestamp)}`), t);
    assert.ok(t.includes(`Deployment ${MODE_TEXT.single}`));
    assert.match(t, /Index period 3,600 s · report grace 3,600 s/);
    // No Avalanche IDs on a chain whose record has none.
    assert.ok(!t.includes('Subnet ID'));
    assert.equal(count(out, '<span>Deployed</span>'), Object.keys(D.contracts).length);
    assert.match(t, /Sheet 2 · Deployment Contracts \d+ contracts deployed at block \d+ on [^:]+:\d\d UTC: what each does, its address and whether its code is there now\. no explorer on this network/);
    assert.ok(t.includes(`n = ${Object.keys(D.contracts).length} contracts`));
    assert.match(t, /Index feeds One IndexFeed per key, for other contracts: AggregatorV3Interface, 6 decimals, roundId = period\./);
    assert.match(out, /href="\/index\/DGT\.G2\.EUW\.D2"/);
    assert.match(t, /T&E Compute L1 The Avalanche L1 we are building for institutional throughput: KYB-gated senders, its own gas token and ICM to C-Chain, as its genesis defines it \(l1\/genesis\.local\.json\)\. Chain id 202612/);
    assert.match(t, /Interchain Messaging How the L1 and C-Chain pass index points and USDC to each other when the market runs on the L1\. Single chain: no ICM/);
    assert.match(t, /Chain time and the keeper On the local devnet the keeper's dev server moves chain time forward; the keeper then lists, publishes and settles what fell due\. Asking the keeper/);
    // The sections the demo video finds by name.
    for (const [id, name] of [['contracts-head', 'Contracts'], ['l1-head', 'T&amp;E Compute L1']] as const) {
      assert.match(out, new RegExp(`aria-labelledby="${id}"`));
      assert.match(out, new RegExp(`id="${id}"[^>]*>${name}</h2>`));
    }
  });

  it('says when the RPC serves another chain, and what is still unread before the chain answers', () => {
    const t = text(page('/network', '/network', <NetworkPage />, seed(live({ rpcChainId: 43113 }))));
    assert.match(t, /RPC reports chain id 43113: the RPC URL points at another chain/);
    const before = page('/network', '/network', <NetworkPage />);
    assert.ok(before.includes(missing('reading the chain')));
    assert.ok(!text(before).includes('RPC reports'));
  });
});

// ── Helpers ─────────────────────────────────────────────────────────────────────────────────────

describe('page helpers', () => {
  it('says what a holder can do with each holding', () => {
    assert.deepEqual(holdingAction({ phase: 'finalized', payout: 2_940_000n }), { redeem: true, text: '' });
    assert.deepEqual(holdingAction({ phase: 'finalized', payout: 0n }), { redeem: false, text: 'nothing to redeem' });
    assert.deepEqual(holdingAction({ phase: 'finalized', payout: null }), { redeem: false, text: 'nothing to redeem' });
    assert.equal(holdingAction({ phase: 'trading', payout: null }).text, 'draw from delivery start');
    assert.equal(holdingAction({ phase: 'delivering', payout: null }).text, 'drawing: use the API key');
    assert.equal(holdingAction({ phase: 'awaiting-reports', payout: null }).text, 'redeem after every seller settles');
    assert.equal(holdingAction({ phase: 'settling', payout: null }).text, 'redeem after every seller settles');
    assert.equal(holdingAction({ phase: 'closed', payout: null }).text, 'closed without a primary trade');
  });

  it('names the first thing the try-it box needs', () => {
    const ok = { base: 'http://127.0.0.1:8787', apiKey: 'tne_k', drawable: 1, prompt: 'Hi' };
    assert.equal(tryItBlocker(ok), undefined);
    assert.equal(tryItBlocker({ ...ok, base: null, apiKey: undefined }), 'No gateway is configured for this network');
    assert.equal(tryItBlocker({ ...ok, apiKey: undefined, drawable: 0 }), 'Sign an API key first');
    assert.equal(tryItBlocker({ ...ok, drawable: 0, prompt: '' }), 'Hold units of a series in its delivery window to draw throughput');
    assert.equal(tryItBlocker({ ...ok, prompt: '  \n ' }), 'Write a prompt');
  });

  it('formats metered dTok with separators and at most two decimals, and shares in whole units', () => {
    assert.equal(dTokText('600000'), '600,000');
    assert.equal(dTokText('600000.00'), '600,000');
    assert.equal(dTokText('1234.5'), '1,234.50');
    assert.equal(dTokText('12.345'), '12.34');
    assert.equal(dTokText('0.004'), '0.00');
    assert.equal(sharesText(50_000n * 10n ** 12n, 12, 'tneDAF'), '50,000.00 tneDAF');
    assert.equal(sharesText(1n, 12, 'tneDAF'), '0.00 tneDAF');
  });

  it('fills the node commands from the registered record once there is one', () => {
    const form: RegistrationForm = { ...EMPTY_REGISTRATION, name: 'typed', model: 'typed:1b', digest: 'sha256:' + 'a'.repeat(64) };
    assert.equal(nodeForm(form, undefined), form);
    const meta: RegistrationForm = { kind: ProviderKind.DataCenter, region: 2, dataClass: 1, name: 'Kestrel DC', entity: 'Kestrel Compute', model: 'qwen2.5:7b', digest: '', hardware: '', backend: 'vllm' };
    const provider = toRegistryRecord({
      kind: ProviderKind.DataCenter,
      status: ProviderStatus.Qualified,
      track: 0,
      grade: 3,
      region: 2,
      dataClass: 1,
      registeredAt: START,
      updatedAt: START,
      entityId: zeroHash,
      modelDigest: zeroHash,
      teeQuoteHash: zeroHash,
      metadataURI: registrationMetadataURI(meta),
    } as Parameters<typeof toRegistryRecord>[0]);
    const data = { provider } as unknown as ProviderConsole;
    assert.deepEqual(nodeForm(form, data), { ...form, kind: ProviderKind.DataCenter, region: 2, name: 'Kestrel DC', model: 'qwen2.5:7b', digest: '' });
    assert.equal(nodeForm(form, { provider: null } as unknown as ProviderConsole), form);
  });

  it('decodes key labels from the address without throwing, and links keys by their label', () => {
    assert.equal(safeDecode('DGT.G2.EUW.D2'), 'DGT.G2.EUW.D2');
    assert.equal(safeDecode('SLICE.PTU%2EAZURE-OPENAI'), 'SLICE.PTU.AZURE-OPENAI');
    assert.equal(safeDecode('%E0%A4%A'), undefined);
    assert.equal(keyHref('DGT.G2.EUW.D2'), '/index/DGT.G2.EUW.D2');
    assert.equal(keyHref('SLICE.A/B C'), '/index/SLICE.A%2FB%20C');
  });

  it('turns a key history into sparkline points: gaps where nothing was official, carried points marked', () => {
    const p = (value: bigint, flags: number): IndexPointData => ({ period: 1n, value, vwap: value, publishedAt: 1n, n: 1, pairs: 1, flags, volume: 1n });
    assert.deepEqual(sparkPoints([p(2_400_000n, IndexFlag.SUFFICIENT), p(0n, IndexFlag.NO_TRADES), p(2_400_000n, IndexFlag.CARRIED | IndexFlag.NO_TRADES)]), [
      { value: 2_400_000, carried: false },
      null,
      { value: 2_400_000, carried: true },
    ]);
  });

  it('states the deployment timing only as the deployment file gives it', () => {
    assert.equal(paramsText({ indexPeriod: 3600, reportGrace: 7200 }), '3,600 s · report grace 7,200 s');
    assert.equal(paramsText({ indexPeriod: 3600 }), '3,600 s');
    assert.equal(paramsText({ reportGrace: 60 }), 'report grace 60 s');
    assert.equal(paramsText({}), 'not stated in the deployment file');
  });

  it('copies through the clipboard and says when the browser refuses', async () => {
    const written: string[] = [];
    assert.equal(await copyText('tne_key', { writeText: async (t) => void written.push(t) }), true);
    assert.deepEqual(written, ['tne_key']);
    assert.equal(
      await copyText('x', {
        writeText: async () => {
          throw new Error('denied');
        },
      }),
      false,
    );
    assert.equal(await copyText('x', undefined), false);
    assert.equal(copyLabel('idle', 'Copy key'), 'Copy key');
    assert.equal(copyLabel('copied', 'Copy key'), 'Copied');
    assert.equal(copyLabel('failed', 'Copy key'), 'Select and copy');
  });

  it('starts the forms empty: the intake on the known instrument, the registration as a Local node in EU West', () => {
    assert.equal(EMPTY_INTAKE.instrument, 'PTU.AZURE-OPENAI');
    assert.deepEqual(Object.keys(checkIntake(EMPTY_INTAKE).errors), ['units', 'termMonths']);
    assert.equal(checkIntake({ ...EMPTY_INTAKE, units: '50', termMonths: '4' }).errors.units, undefined);
    assert.equal(EMPTY_REGISTRATION.kind, ProviderKind.Local);
    assert.equal(EMPTY_REGISTRATION.region, 1);
    assert.deepEqual(Object.keys(checkRegistration(EMPTY_REGISTRATION).errors), ['name', 'entity', 'model']);
  });

  it('offers seed accounts whose role fits each page', () => {
    for (const i of PROVIDE_DEMO_ACCOUNTS) assert.equal(demoAccountAt(i).role, 'provider');
    for (const i of USE_DEMO_ACCOUNTS) assert.equal(demoAccountAt(i).role, 'buyer');
    for (const i of ASSURANCE_DEMO_ACCOUNTS) assert.equal(demoAccountAt(i).role, 'liquidityProvider');
  });
});
