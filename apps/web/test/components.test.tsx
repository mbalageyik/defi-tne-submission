/**
 * Components and page helpers, rendered to static markup: figures and their provenance, chips, the
 * honest em dash, table states, the sparkline geometry, Markets filters, route titles, and the Series
 * page sections (book, trades, settlement, ticket) inside the app's providers with no wallet connected.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { WagmiProvider } from 'wagmi';
import type { Address, Hex } from 'viem';
import { DEFAULT_EXCHANGE_PARAMS, indexKey, lotDTok, seriesTicker, Side, Source, type Series } from '@tne/sdk';
import { titleFor } from '../src/App.js';
import { NAV } from '../src/components/AppShell.js';
import { DataTable, type Column } from '../src/components/DataTable.js';
import { OrderBook } from '../src/components/series/OrderBook.js';
import { Settlement, shortTime } from '../src/components/series/Settlement.js';
import { Ticket } from '../src/components/series/Ticket.js';
import { askFill } from '../src/lib/ticket.js';
import { Trades } from '../src/components/series/Trades.js';
import { Sparkline, sparkSegments } from '../src/components/Sparkline.js';
import { Stat, statCaption } from '../src/components/Stat.js';
import { Empty, ErrorState, Loading, Notice } from '../src/components/States.js';
import { chipDot, StatusChip } from '../src/components/StatusChip.js';
import { ToastProvider } from '../src/components/Toast.js';
import { Account, Missing, Price } from '../src/components/Value.js';
import { buildBook, type BookOrder } from '../src/lib/book.js';
import { providerStatusChip } from '../src/lib/chips.js';
import type { SellerRecord, SeriesDetail, SeriesRow, TradeRow } from '../src/lib/market.js';
import { createQueryClient } from '../src/lib/queryClient.js';
import { wagmiConfig } from '../src/lib/wagmi.js';
import { filterRows } from '../src/pages/Markets.js';
import { NotFoundPage } from '../src/pages/NotFound.js';
import { countdownText, parseSeriesId } from '../src/pages/Series.js';
import { ADDR, protocol } from './fixtures.js';

const html = (node: ReactNode): string => renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);

/** The app's providers (main.tsx) around `node`, with no wallet connected. */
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

/** Visible text of markup, tags removed and whitespace collapsed. */
const text = (markup: string): string =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

// A series far in the future, so the browser clock never overtakes the chain time the tests set.
const START = BigInt(Date.UTC(2100, 0, 4, 11) / 1000);
const END = START + 3_600n;
const SERIES: Series = {
  grade: 2,
  region: 1,
  dataClass: 2,
  window: 0,
  start: START,
  end: END,
  lotDTPM: 10_000,
  minLots: 1,
  tick: 5_000n,
  lotDTok: lotDTok(START, END),
  indexKey: indexKey(2, 1, 2),
};

describe('Stat', () => {
  it('shows the value with its unit and a provenance caption', () => {
    const out = html(<Stat label="Last print" value="2.455" unit="$/M dTok" at={START} n={[312, 'trades']} tone="transacted" />);
    // The figure in the figure face (never wrapped), in ink: a price says what it is in its label.
    assert.match(out, /<span class="type-figure text-fig-l text-fg">2\.455<\/span><span class="[^"]*text-fg-3">\$\/M dTok<\/span>/);
    assert.match(text(out), /^Last print 2\.455 \$\/M dTok 4 Jan 2100 11:00 UTC · n = 312 trades$/);
    assert.doesNotMatch(out, /truncate|ellipsis/);
    assert.match(html(<Stat label="Escrow" value="$1,316.06" size="xl" tone="caution" />), /type-figure text-fig-xl text-caution/);
  });

  it('renders a missing value as the em dash, titled with the reason', () => {
    const out = html(<Stat label="Best bid" value={null} missing="no resting bid" />);
    assert.ok(out.includes('<span class="text-fg-3" title="no resting bid"><span aria-hidden="true">—</span><span class="sr-only">no resting bid</span></span>'), out);
    assert.equal(text(out), 'Best bid — no resting bid');
  });

  it('builds captions from either part', () => {
    assert.equal(statCaption(START, [312, 'trades']), '4 Jan 2100 11:00 UTC · n = 312 trades');
    assert.equal(statCaption(undefined, [1, 'trade']), 'n = 1 trade');
    assert.equal(statCaption(START, undefined), '4 Jan 2100 11:00 UTC');
  });
});

describe('StatusChip and values', () => {
  it('draws a chip as a dot and its word, keeping the description as title', () => {
    const plain = html(<StatusChip label="Trading" />);
    assert.equal(text(plain), 'Trading');
    assert.match(plain, /bg-fg-3/, 'neutral: a muted dot');
    const done = html(<StatusChip chip={{ tone: 'ok', variant: 'solid', label: 'Finalized', title: 'every seller settled' }} />);
    assert.match(done, /title="every seller settled"/);
    assert.match(done, /bg-fg\b/, 'ok: an ink dot');
    assert.doesNotMatch(done, /chip/);
    // Failure in the down colour with its word; provisional (dashed) as a hollow dot.
    assert.match(html(<StatusChip tone="critical" label="No code" />), /text-down/);
    assert.deepEqual(chipDot('accent', 'dashed', 'Settleable'), { tone: 'ink', hollow: true });
    assert.deepEqual(chipDot('ghost', 'outline', 'No trades'), { tone: 'muted', hollow: true });
  });

  it('draws the shortfall-type index flags in caution, as the diamond, never in the signal colour', () => {
    for (const label of ['Low n', 'Few pairs', 'Pair concentration', 'Contributor concentration', 'Buyer concentration', 'Outlier hold', 'Drift hold']) {
      assert.deepEqual(chipDot('neutral', 'dashed', label), { tone: 'caution', hollow: false }, label);
    }
    assert.deepEqual(chipDot('ok', 'outline', 'Sufficient'), { tone: 'ink', hollow: false });
    const low = html(<StatusChip chip={{ tone: 'neutral', variant: 'dashed', label: 'Low n' }} />);
    assert.match(low, /rotate-45/);
    assert.match(low, /text-caution/);
    assert.doesNotMatch(low, /live|magenta|primary/);
  });

  it('draws a provider at risk (deranked, suspended) in caution, as the map does, and a qualified one in ink', () => {
    assert.deepEqual(chipDot(providerStatusChip(3).tone, providerStatusChip(3).variant, providerStatusChip(3).label), { tone: 'caution', hollow: false });
    assert.deepEqual(chipDot(providerStatusChip(4).tone, providerStatusChip(4).variant, providerStatusChip(4).label), { tone: 'caution', hollow: false });
    assert.deepEqual(chipDot(providerStatusChip(2).tone, providerStatusChip(2).variant, providerStatusChip(2).label), { tone: 'ink', hollow: false });
    const suspended = html(<StatusChip chip={providerStatusChip(4)} />);
    assert.equal(text(suspended), 'Suspended');
    assert.match(suspended, /rotate-45/);
    assert.doesNotMatch(suspended, /text-down/);
  });

  it('shows prices in ink whatever their kind, and the em dash without one', () => {
    assert.equal(html(<Price value={2_455_000n} kind="transacted" />), '<span class="whitespace-nowrap tabular-nums text-fg" data-kind="transacted">$2.455</span>');
    assert.equal(html(<Price value={2_450_000n} kind="posted" />), '<span class="whitespace-nowrap tabular-nums text-fg" data-kind="posted">$2.450</span>');
    assert.equal(html(<Price value={null} kind="posted" why="no resting bid" />), '<span class="text-fg-3" title="no resting bid"><span aria-hidden="true">—</span><span class="sr-only">no resting bid</span></span>');
    // The reason is also read out (visually hidden); the dash itself is not.
    assert.equal(html(<Missing why="known after settlement" />), '<span class="text-fg-3" title="known after settlement"><span aria-hidden="true">—</span><span class="sr-only">known after settlement</span></span>');
  });

  it('names accounts when known, else shows the short address, with the full address as title', () => {
    assert.equal(text(html(<Account address={ADDR.indie} name="Indie developer" you />)), 'Indie developer · you');
    const anon = html(<Account address={ADDR.indie} />);
    assert.match(anon, new RegExp(`title="${ADDR.indie}"`));
    assert.equal(text(anon), '0x1CBd…C9Ec');
  });
});

describe('States', () => {
  it('renders empty, error, loading and notice states', () => {
    assert.equal(text(html(<Empty label="No series">The keeper lists series hourly.</Empty>)), 'No series The keeper lists series hourly.');
    const err = html(<ErrorState label="Could not read the market" error={new Error('fetch failed')} onRetry={() => undefined} />);
    assert.match(err, /role="alert"/);
    assert.equal(text(err), 'Could not read the market Could not reach the network RPC Retry');
    assert.doesNotMatch(html(<ErrorState label="x" error={new Error('boom')} />), /Retry/);
    assert.equal(text(html(<Loading chainId={31337} />)), 'Reading chain 31337…');
    assert.equal(text(html(<Notice kicker="Network" title="Not deployed" actions={<button type="button">Switch</button>} />)), 'Network Not deployed Switch');
  });
});

describe('DataTable', () => {
  type Row = { readonly id: string; readonly v: number };
  const columns: Column<Row>[] = [
    { key: 'id', header: 'Ticker', primary: true, mono: true, render: (r) => r.id },
    { key: 'v', header: <abbr title="Volume">Vol</abbr>, label: 'Volume', align: 'right', render: (r) => String(r.v) },
    { key: 'end', header: 'End (UTC)', hidePhone: true, render: () => 'later' },
    { key: 'note', header: 'What', block: true, render: () => 'a long sentence' },
  ];

  it('says it is reading while rows are unknown, and shows an error or the empty state in the body', () => {
    assert.match(html(<DataTable columns={columns} rows={undefined} rowKey={(r) => r.id} />), /<td colSpan="4"><span class="text-caption text-fg-3">Reading the chain…<\/span><\/td>/);
    assert.match(html(<DataTable columns={columns} rows={[]} rowKey={(r) => r.id} error={<b>bad</b>} />), /<td colSpan="4"><b>bad<\/b><\/td>/);
    assert.match(html(<DataTable columns={columns} rows={[]} rowKey={(r) => r.id} empty="No series yet" />), /No series yet/);
    assert.match(html(<DataTable columns={columns} rows={[]} rowKey={(r) => r.id} />), /Nothing to show\./);
  });

  it('labels cells for the stacked phone layout and marks primary, block and phone-hidden cells', () => {
    const out = html(<DataTable columns={columns} rows={[{ id: 'DGT.G2', v: 3 }]} rowKey={(r) => r.id} mobile="stack2" caption="chain 31337" label="Series" />);
    assert.match(out, /<table class="atlas-table" data-mobile="stack2" aria-label="Series">/);
    assert.match(out, /<td data-mono="" data-label="Ticker" data-primary="">DGT\.G2<\/td>/);
    assert.match(out, /<td data-align="right" data-label="Volume">3<\/td>/);
    assert.match(out, /<td data-hide-phone="" data-label="End \(UTC\)">later<\/td>/);
    assert.match(out, /<td data-label="What" data-block="">a long sentence<\/td>/);
    assert.match(out, /<th data-align="right" scope="col"><abbr title="Volume">Vol<\/abbr><\/th>/);
    assert.match(out, /<div class="mt-2 text-caption text-fg-3">chain 31337<\/div>/);
    assert.match(html(<DataTable columns={columns} rows={[]} rowKey={(r) => r.id} mobile="scroll" dense />), /<table class="atlas-table" data-mobile="scroll" data-dense="">/);
  });
});

describe('Sparkline', () => {
  it('splits the line at gaps and dashes segments into carried points', () => {
    const { segments, last } = sparkSegments([{ value: 1 }, { value: 3 }, null, { value: 2 }, { value: 2, carried: true }], 100, 20, 0);
    assert.deepEqual(segments, [
      { d: 'M0.0 20.0L25.0 0.0', carried: false },
      { d: 'M75.0 10.0L100.0 10.0', carried: true },
    ]);
    assert.deepEqual(last, { x: 100, y: 10 });
  });

  it('centres a single point and a flat series', () => {
    assert.deepEqual(sparkSegments([{ value: 5 }], 100, 20).last, { x: 50, y: 10 });
    assert.deepEqual(sparkSegments([{ value: 5 }, { value: 5 }], 100, 20, 0).segments, [{ d: 'M0.0 10.0L100.0 10.0', carried: false }]);
    assert.deepEqual(sparkSegments([null, null], 100, 20), { segments: [], last: null });
  });

  it('is an image with a text summary', () => {
    const out = html(<Sparkline points={[{ value: 1 }, { value: 2, carried: true }]} summary="2 published points" />);
    assert.match(out, /role="img" aria-label="2 published points"/);
    // The carried segment is dashed; the latest point is an ink dot, the live mark only for the current period.
    assert.match(out, /stroke-dasharray="2 3"[^>]*data-carried=""/);
    assert.match(out, /class="stroke-fg"[^>]*data-last=""/);
    assert.match(html(<Sparkline points={[{ value: 1 }, { value: 2 }]} summary="x" live />), /class="stroke-live-mark"[^>]*data-last=""/);
  });
});

describe('page helpers', () => {
  const row = (id: bigint, grade: number, window: number, phase: SeriesRow['phase']): SeriesRow => ({
    id,
    series: { ...SERIES, grade, window },
    ticker: '',
    book: { primaryLots: 0n, settledLots: 0n, redeemedLots: 0n, sellerCount: 0, settledSellers: 0, escrow: 0n, buyerPool: 0n, redeemedAmount: 0n, finalized: false },
    phase,
    bestBid: null,
    bestAsk: null,
    lastPrint: null,
    volumeLots: 0n,
    volumeNotional: 0n,
    trades: 0,
  });

  it('filters Markets rows by index key, window and open state', () => {
    const rows = [row(1n, 2, 0, 'trading'), row(2n, 3, 0, 'finalized'), row(3n, 2, 1, 'settling'), row(4n, 2, 0, 'closed')];
    const ids = (f: Parameters<typeof filterRows>[1]) => filterRows(rows, f).map((r) => r.id);
    assert.deepEqual(ids({ key: 'all', window: 'all', openOnly: true }), [1n, 3n]);
    assert.deepEqual(ids({ key: 'all', window: 'all', openOnly: false }), [1n, 2n, 3n, 4n]);
    assert.deepEqual(ids({ key: 'DGT.G2.EUW.D2', window: 'all', openOnly: false }), [1n, 3n, 4n]);
    assert.deepEqual(ids({ key: 'all', window: 1, openOnly: false }), [3n]);
  });

  it('accepts only positive decimal series ids', () => {
    assert.equal(parseSeriesId('12'), 12n);
    for (const bad of [undefined, '', '0', '-1', '1.5', '0x1', 'abc', '1'.repeat(31)]) assert.equal(parseSeriesId(bad), undefined, String(bad));
  });

  it('says what the clock means for the series', () => {
    const d = (phase: SeriesRow['phase']) => ({ series: SERIES, book: row(1n, 2, 0, phase).book, phase });
    assert.equal(countdownText(d('trading'), START - 7_200n), 'primary closes in 2 h');
    assert.equal(countdownText(d('delivering'), START + 600n), 'delivery ends in 50 min');
    assert.equal(countdownText(d('settling'), END + 90n), 'delivery ended 1 min ago');
    assert.equal(countdownText(d('finalized'), END + 99_999n), 'finalized: holders redeem');
  });

  it('gives short settlement times, with the date only on another day', () => {
    assert.equal(shortTime(START + 7_200n, END), '13:00 UTC');
    assert.equal(shortTime(START + 86_400n + 7_200n, END), '5 Jan 13:00 UTC');
  });

  it('titles every route', () => {
    assert.equal(titleFor('/'), 'Exchange of AI — the market for AI compute on Avalanche');
    assert.equal(titleFor('/markets'), 'Markets · Exchange of AI');
    assert.equal(titleFor('/series/12'), 'Series #12 · Exchange of AI');
    assert.equal(titleFor('/provide'), 'Provide · Exchange of AI');
    assert.equal(titleFor('/desk/3'), 'Slice #3 · Desk · Exchange of AI');
    assert.equal(titleFor('/index/DGT.G2.EUW.D2'), 'DGT.G2.EUW.D2 · Index · Exchange of AI');
    assert.equal(titleFor('/index/SLICE.PTU.AZURE-OPENAI'), 'SLICE.PTU.AZURE-OPENAI · Index · Exchange of AI');
    assert.equal(titleFor('/index/%E0%A4%A'), '%E0%A4%A · Index · Exchange of AI');
    for (const item of NAV.filter((n) => n.to !== '/')) assert.equal(titleFor(item.to), `${item.label} · Exchange of AI`);
    assert.equal(titleFor('/nope'), 'Not found · Exchange of AI');
  });

  it('says where to go from an unknown address', () => {
    const out = text(html(<NotFoundPage />));
    assert.match(out, /No page at this address/);
    assert.match(out, /Overview/);
    assert.match(out, /Markets/);
  });
});

// ── Series page sections ─────────────────────────────────────────────────────────────────────────

const P = protocol(31337);
const NAMES: ReadonlyMap<string, string> = new Map([[ADDR.brightwater.toLowerCase(), 'Brightwater DC']]);
const EVIDENCE = `0x${'22'.repeat(32)}` as Hex;

const seller = (address: Address, s: Partial<SellerRecord> = {}): SellerRecord => ({
  seller: address,
  lots: 2n,
  settled: false,
  defaulted: false,
  deliveredBps: 0,
  notional: 2_940_000n,
  sellerPayout: 0n,
  refund: 0n,
  imbalance: 0n,
  collateralSlashed: 0n,
  vaultCovered: 0n,
  report: undefined,
  ...s,
});

const bookOrder = (id: bigint, side: number, price: bigint, maker: Address, source: number = Source.Primary): BookOrder => ({
  id,
  seriesId: 7n,
  maker,
  side,
  source,
  price,
  lots: 3n,
  remaining: 3n,
  createdAt: START - 7_200n,
  active: true,
});

function detail(over: Partial<SeriesDetail> = {}): SeriesDetail {
  return {
    reference: undefined,
    makers: new Map(),
    head: { number: 420n, timestamp: END + 600n },
    now: END + 600n,
    id: 7n,
    series: SERIES,
    ticker: seriesTicker(SERIES),
    book: { primaryLots: 6n, settledLots: 2n, redeemedLots: 0n, sellerCount: 3, settledSellers: 1, escrow: 5_880_000n, buyerPool: 0n, redeemedAmount: 0n, finalized: false },
    params: DEFAULT_EXCHANGE_PARAMS,
    paused: false,
    phase: 'awaiting-reports',
    orders: buildBook([]),
    sellers: [
      seller(ADDR.brightwater, { settled: true, deliveredBps: 10_000, sellerPayout: 2_851_800n }),
      seller(ADDR.kestrel, { report: { deliveredBps: 9_500, spotPrice: 2_400_000n, servedDTok: 1_140_000n, evidenceHash: EVIDENCE } }),
      seller(ADDR.lisbon),
    ],
    trades: [],
    tradeCount: 0,
    volumeLots: 0n,
    volumeNotional: 0n,
    reportTimes: new Map([[ADDR.kestrel.toLowerCase(), END + 300n]]),
    account: undefined,
    ...over,
  };
}

describe('Settlement', () => {
  it('shows each seller: settled, settleable with a report, or waiting for the grace period', () => {
    const out = inApp(<Settlement protocol={P} detail={detail()} names={NAMES} account={undefined} />);
    const t = text(out);
    assert.match(t, /Sellers settled 1 of 3/);
    assert.match(t, /Brightwater DC .*Settled/);
    assert.match(t, /Kestrel Labs .*signed 12:05 UTC .*95\.00% .*Settle Connect a wallet/);
    assert.match(t, /Lisbon Homelab \(RTX 4090\) .*grace to 13:00 UTC .*waiting · 13:00 UTC/);
    assert.match(out, /title="known after settlement"/);
    assert.match(out, /title="evidence 0x2222/);
    assert.match(t, /Connect a wallet to see the units you hold and redeem them after settlement\./);
  });

  it('marks a seller settled without a report (counted as full delivery) and lets anyone settle one once the grace is over', () => {
    const late = detail({
      now: END + 3_700n,
      sellers: [seller(ADDR.brightwater, { settled: true, defaulted: true, deliveredBps: 10_000 }), seller(ADDR.lisbon)],
    });
    const out = inApp(<Settlement protocol={P} detail={late} names={NAMES} account={undefined} />);
    const t = text(out);
    assert.match(t, /Settled No report/);
    assert.match(out, /title="settled after the grace period without a delivery report: counted as delivered in full"/);
    assert.match(t, /none · grace over .*Settle Connect a wallet/);
  });

  it('works out a holder payout once the series is finalized', () => {
    const fin = detail({
      phase: 'finalized',
      book: { ...detail().book, finalized: true, settledSellers: 3, buyerPool: 900_000n },
      account: {
        address: ADDR.indie,
        balance: 0n,
        allowance: 0n,
        units: 2n,
        approvedForAll: false,
        eligible: false,
        provider: undefined,
        collateral: { deposited: 0n, required: 0n, openNotional: 0n, exposure: 0n },
      },
    });
    const t = text(inApp(<Settlement protocol={P} detail={fin} names={NAMES} account={ADDR.indie} />));
    assert.match(t, /You hold 2 lots payout \$0\.30 = buyer pool \$0\.90 × 2 \/ 6 Redeem 2 lots/);
  });

  it('tells a holder the payout waits for finalization', () => {
    const open = detail({
      account: {
        address: ADDR.indie,
        balance: 0n,
        allowance: 0n,
        units: 1n,
        approvedForAll: false,
        eligible: false,
        provider: undefined,
        collateral: { deposited: 0n, required: 0n, openNotional: 0n, exposure: 0n },
      },
    });
    const t = text(inApp(<Settlement protocol={P} detail={open} names={NAMES} account={ADDR.indie} />));
    assert.match(t, /payout at finalization = buyer pool × 1 \/ 6; .*Redeem 1 lot Redeemable once every seller is settled/);
  });
});

describe('OrderBook and Trades', () => {
  const orders = buildBook([
    bookOrder(11n, Side.Ask, 2_500_000n, ADDR.brightwater),
    bookOrder(12n, Side.Ask, 2_460_000n, ADDR.fjord, Source.Resale),
    bookOrder(13n, Side.Bid, 2_400_000n, ADDR.atlas),
  ]);

  it('lists asks above the spread and bids below it, each takeable', () => {
    const out = inApp(<OrderBook protocol={P} book={orders} names={NAMES} account={undefined} takeable selectedId={undefined} onTake={() => undefined} />);
    const t = text(out);
    assert.ok(t.indexOf('#11') < t.indexOf('#12'), 'the best ask sits next to the spread line');
    assert.match(t, /spread \$0\.060 6 lots offered · 3 lots bid/);
    assert.match(t, /#13 \$2\.400 bid 3 any Atlas Robotics Sell/, 'the side is spelled out for screen readers');
    assert.ok((t.match(/Buy/g) ?? []).length >= 2, 'asks offer Buy');
    assert.match(t, /Sell/);
  });

  it('shows fills newest first with counterparties and, without an explorer, the hash as text', () => {
    const trade = (n: bigint, buyer: Address, source: number): TradeRow => ({
      seriesId: 7n,
      orderId: n,
      buyer,
      seller: ADDR.brightwater,
      source,
      price: 2_450_000n,
      lots: 1n,
      notional: 1_470_000n,
      buyerFee: 88_200n,
      sellerFee: 0n,
      blockNumber: n,
      logIndex: 0,
      transactionHash: `0x${n.toString(16).padStart(64, '0')}` as Hex,
      timestamp: START - 3_600n,
    });
    const d = detail({ trades: [trade(9n, ADDR.indie, Source.Resale), trade(8n, ADDR.atlas, Source.Primary)], tradeCount: 2 });
    const out = inApp(<Trades protocol={P} detail={d} names={NAMES} account={ADDR.indie} />);
    const t = text(out);
    assert.match(t, /4 Jan 10:00 .*2\.450 .*1 .*\$1\.47 .*Resale .*Indie developer · you .*Brightwater DC/);
    assert.match(out, /title="[^"]*no block explorer on this network/);
  });
});

describe('Ticket', () => {
  it('asks for a wallet, offering the seed accounts on the local devnet, and still quotes the cost', () => {
    const trading = detail({
      now: START - 3_600n,
      phase: 'trading',
      orders: buildBook([bookOrder(11n, Side.Ask, 2_450_000n, ADDR.brightwater)]),
      sellers: [],
    });
    const t = text(
      inApp(
        <Ticket protocol={P} detail={trading} names={NAMES} symbol="tUSDC" mode="buy" onMode={() => undefined} selectedId={undefined} onSelect={() => undefined} />,
      ),
    );
    assert.match(t, /Buy .*Sell .*Place ask .*Place bid/);
    // the option stays short (a native select cannot wrap): the maker is named beside the field's label
    assert.match(t, /Ask from Brightwater DC #11 · \$2\.450 · 3 lots/);
    assert.match(t, /Connect a wallet to buy/);
    assert.match(t, /act as a seed account: Indie developer · buyer Brightwater DC · provider/);
    assert.match(t, /Total \(max cost\) \$1\.56 tUSDC Buy/, 'the total sits right above the button');
    assert.match(t, /Notional 1 × 600k dTok × \$2\.450 \$1\.47 Buyer fee 6\.00% \$0\.09/);
  });

  it("states the account's balance, an infinite approval as unlimited, and the units held", () => {
    const trading = detail({
      now: START - 3_600n,
      phase: 'trading',
      orders: buildBook([bookOrder(11n, Side.Ask, 2_450_000n, ADDR.brightwater)]),
      sellers: [],
      account: {
        address: ADDR.indie,
        balance: 1_844_560_000n,
        allowance: 2n ** 256n - 1n,
        units: 0n,
        approvedForAll: false,
        eligible: false,
        provider: undefined,
        collateral: { deposited: 0n, required: 0n, openNotional: 0n, exposure: 0n },
      },
    });
    const t = text(
      inApp(
        <Ticket protocol={P} detail={trading} names={NAMES} symbol="tUSDC" mode="buy" onMode={() => undefined} selectedId={undefined} onSelect={() => undefined} />,
      ),
    );
    assert.match(t, /Balance \$1,844\.56 tUSDC · after this order \$1,843\.00 · you hold 0 lots/);
    // an infinite approval is never a neutral fact: it reads in caution, with how to revoke it
    assert.match(t, /Unlimited approval to CapacityExchange · you can revoke it in your wallet/);
  });

  it('explains the primary price band, and how many lots of an ask its maker can cover', () => {
    const reference = { price: 2_500_000n, source: 'index' as const, floorBps: 7_000n };
    const maker = { deposited: 5_000_000_000n, required: 5_000_000_000n, openNotional: 0n, exposure: 4_999_500_000n };
    const trading = detail({
      now: START - 3_600n,
      phase: 'trading',
      orders: buildBook([bookOrder(11n, Side.Ask, 2_450_000n, ADDR.brightwater), bookOrder(12n, Side.Ask, 1_700_000n, ADDR.kestrel)]),
      sellers: [],
      reference,
      makers: new Map([[ADDR.brightwater.toLowerCase(), maker]]),
    });
    const t = text(
      inApp(
        <Ticket protocol={P} detail={trading} names={NAMES} symbol="tUSDC" mode="buy" onMode={() => undefined} selectedId={11n} onSelect={() => undefined} />,
      ),
    );
    assert.match(t, /Primary prices: at least \$1\.750, 70% of the reference price \$2\.500 \(the key's official index value\)\./);
    assert.match(t, /Fillable now 1 lot of 3 lots/);
    const ask = text(
      inApp(<Ticket protocol={P} detail={trading} names={NAMES} symbol="tUSDC" mode="ask" onMode={() => undefined} selectedId={undefined} onSelect={() => undefined} />),
    );
    assert.match(ask, /Primary prices: at least \$1\.750/);
    // the book: part of an ask fillable, an ask below the floor not fillable, its Buy button disabled with the reason
    const book = inApp(
      <OrderBook protocol={P} book={trading.orders} names={NAMES} account={undefined} takeable selectedId={undefined} onTake={() => undefined} fillOf={(o) => askFill(trading, o)} />,
    );
    assert.match(text(book), /1 of 3/);
    assert.match(text(book), /3 not fillable/);
    assert.match(book, /disabled="" title="This ask is below 70% of the reference price \$2\.500 now: it cannot be filled until the seller reprices"/);
  });
});
