/**
 * The Overview (docs/DESIGN.md §4.1): its loaders and helpers in lib/overview.ts (notional per hour of
 * chain time, the busiest open book, the series the story follows and the rule that picks it, the
 * settlement totals and the data headline, live and delivering providers on the map, the index board's
 * rows), and the page before its data, with nothing settled and on a network without a deployment.
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { WagmiProvider } from 'wagmi';
import { IndexFlag, indexKey, listDeployments, ProviderKind, ProviderStatus, Source, type Series } from '@tne/sdk';
import type { Address, Hex } from 'viem';
import { ToastProvider } from '../src/components/Toast.js';
import { glueAll, glueLast, Parts, partsOf } from '../src/components/overview/Parts.js';
import { HourBars } from '../src/components/atlas/HourBars.js';
import { glueDots } from '../src/components/atlas/IndexBoard.js';
import { withoutCaption } from '../src/components/overview/Hero.js';
import { PhoneLayer } from '../src/components/atlas/HeroMap.js';
import type { MapProvider } from '../src/components/atlas/heroLayout.js';
import { parsePlace } from '../src/lib/geo.js';
import { spanCell } from '../src/components/overview/SeriesStory.js';
import { sampleBase } from '../src/components/overview/StartHere.js';
import { buildBook } from '../src/lib/book.js';
import type { GatewayProviders } from '../src/lib/gateway.js';
import type { IndexPointData, IndexTile, ProviderRecord, SellerRecord, SeriesRow, TradeEvent } from '../src/lib/market.js';
import { getSelectedChainId, setSelectedChainId } from '../src/lib/network.js';
import {
  boardRows,
  buyerLines,
  deliveredText,
  deliveringSellers,
  hourlyNotional,
  hourOf,
  latestKeyBySeller,
  loadingRows,
  mapProviders,
  percentWords,
  pickBusiest,
  partialSeries,
  pickStorySeries,
  printsIn,
  providersSignature,
  recentTrades,
  shortSeries,
  storyFlow,
  storyHeadline,
  storyTotals,
  tileDelta,
  type BusiestBook,
  type StoryTrade,
} from '../src/lib/overview.js';
import { resolveProtocol } from '../src/lib/protocol.js';
import { SNAPSHOT_CHAIN_ID } from '../src/lib/snapshot.js';
import { createQueryClient } from '../src/lib/queryClient.js';
import { wagmiConfig } from '../src/lib/wagmi.js';
import { OverviewPage } from '../src/pages/Overview.js';
import { ADDR, ask, bid, HOUR, SERIES, START } from './fixtures.js';

const text = (markup: string): string =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

const TX = `0x${'ab'.repeat(32)}` as Hex;

const trade = (over: Partial<TradeEvent>): TradeEvent => ({
  seriesId: 1n,
  orderId: 1n,
  buyer: ADDR.atlas,
  seller: ADDR.brightwater,
  source: Source.Primary,
  price: 621_000n,
  lots: 6n,
  notional: 3_726_000n,
  buyerFee: 0n,
  sellerFee: 0n,
  blockNumber: 10n,
  logIndex: 0,
  transactionHash: TX,
  ...over,
});

const row = (id: bigint, over: Omit<Partial<SeriesRow>, 'series' | 'book'> & { series?: Partial<Series>; book?: Partial<SeriesRow['book']> } = {}): SeriesRow => {
  const { series, book, ...rest } = over;
  return {
    id,
    series: { ...SERIES, ...series },
    ticker: `DGT.G2.EUW.D2.H.T${id}`,
    book: { primaryLots: 10n, settledLots: 0n, redeemedLots: 0n, sellerCount: 1, settledSellers: 0, escrow: 0n, buyerPool: 0n, redeemedAmount: 0n, finalized: false, ...book },
    phase: 'trading',
    bestBid: null,
    bestAsk: null,
    lastPrint: null,
    volumeLots: 0n,
    volumeNotional: 0n,
    trades: 0,
    ...rest,
  } as SeriesRow;
};

const seller = (over: Partial<SellerRecord>): SellerRecord => ({
  seller: ADDR.brightwater,
  lots: 10n,
  settled: true,
  defaulted: false,
  deliveredBps: 10_000,
  notional: 10_000_000n,
  sellerPayout: 9_700_000n,
  refund: 0n,
  imbalance: 0n,
  collateralSlashed: 0n,
  vaultCovered: 0n,
  report: undefined,
  ...over,
});

describe('notional per hour of chain time', () => {
  const now = START + 1_800n; // half way through the hour that starts at START

  it('buckets the last 24 hours, oldest first, ending with the hour in progress', () => {
    const buckets = hourlyNotional(
      [
        { notional: 2_000_000n, timestamp: START + 60n },
        { notional: 500_000n, timestamp: START + 1_700n },
        { notional: 1_000_000n, timestamp: START - HOUR },
        // before the window, and after now's hour: left out
        { notional: 9_000_000n, timestamp: START - 24n * HOUR },
        { notional: 9_000_000n, timestamp: START + HOUR },
      ],
      now,
    );
    assert.equal(buckets.length, 24);
    assert.equal(buckets[23]!.t, Number(START));
    assert.deepEqual(buckets[23], { t: Number(START), value: 2.5, trades: 2 });
    assert.deepEqual(buckets[22], { t: Number(START - HOUR), value: 1, trades: 1 });
    assert.equal(buckets[0]!.t, Number(START - 23n * HOUR));
    assert.equal(buckets.reduce((s, b) => s + b.trades, 0), 3);
    assert.equal(hourOf(START + 3_599n), START);
  });

  it('reads block times newest first and stops once a batch reaches before the window', async () => {
    const asked: bigint[] = [];
    const client = {
      getBlock: async ({ blockNumber }: { blockNumber: bigint }) => {
        asked.push(blockNumber);
        return { timestamp: START + (blockNumber - 100n) * 60n };
      },
    };
    // blocks 1..100: block 100 is START, block 41 is an hour earlier
    const trades = Array.from({ length: 100 }, (_, i) => trade({ blockNumber: BigInt(i + 1) }));
    const recent = await recentTrades(client as never, 990_001, trades, START - HOUR, 24);
    assert.deepEqual(
      recent.map((t) => t.blockNumber),
      Array.from({ length: 61 }, (_, i) => BigInt(i + 40)),
    );
    assert.ok(asked.length < 100, `read ${asked.length} blocks`);
  });
});

describe('the busiest open book', () => {
  const open = (id: bigint, start: bigint, lots: [bigint, bigint]): BusiestBook => ({
    row: row(id, { series: { start } }),
    book: buildBook([ask(4_840_000n, { remaining: lots[0], seriesId: id }), bid(4_800_000n, { remaining: lots[1], seriesId: id })]),
  });

  it('picks the open series with the most resting lots, the sooner start on a tie, none when every book is empty', () => {
    assert.equal(pickBusiest([open(1n, START, [2n, 1n]), open(2n, START, [6n, 4n]), open(3n, START + HOUR, [5n, 5n])])?.row.id, 2n);
    assert.equal(pickBusiest([open(3n, START + HOUR, [5n, 5n]), open(4n, START, [5n, 5n])])?.row.id, 4n);
    assert.equal(pickBusiest([{ row: row(5n), book: buildBook([]) }]), null);
  });
});

describe('the series the story follows', () => {
  const settled = (seriesId: bigint, deliveredBps: number, defaulted = false) => ({ eventName: 'SellerSettled', args: { seriesId, deliveredBps, defaulted } }) as never;
  const done = (id: bigint, end: bigint, primaryLots = 10n) => row(id, { series: { end }, book: { finalized: true, primaryLots } });

  it('follows the latest series a seller delivered part of, else the latest that settled short, else the latest, and says which', () => {
    const rows = [done(1n, START), done(2n, START + HOUR), done(3n, START + 2n * HOUR), row(4n), done(5n, START + 3n * HOUR, 0n), done(6n, START + 4n * HOUR)];
    const logs = [settled(1n, 8_200), settled(2n, 10_000), settled(3n, 10_000), settled(2n, 10_000, true), settled(6n, 0)];
    const short = shortSeries(logs);
    const partial = partialSeries(logs);
    assert.deepEqual([...short].sort(), [1n, 2n, 6n]);
    assert.deepEqual([...partial], [1n]);
    // a later series that delivered nothing reads as a default: the one with a meter reading tells the story
    assert.deepEqual(pickStorySeries(rows, short, partial), { row: rows[0], rule: 'partial' });
    assert.deepEqual(pickStorySeries(rows, short), { row: rows[5], rule: 'shortfall' });
    // nothing short: the latest finalized series somebody bought
    assert.deepEqual(pickStorySeries(rows, new Set()), { row: rows[5], rule: 'latest' });
    // nothing finalized
    assert.equal(pickStorySeries([row(4n)], new Set()), null);
  });

  const story = {
    id: 18n,
    trades: [
      { at: START - 3_000n, tx: TX, buyer: ADDR.atlas, seller: ADDR.brightwater, source: Source.Primary, price: 619_000n, lots: 4n, notional: 2_476_000n },
      { at: START - 2_000n, tx: TX, buyer: ADDR.atlas, seller: ADDR.kestrel, source: Source.Primary, price: 621_000n, lots: 2n, notional: 1_242_000n },
      { at: START - 1_000n, tx: TX, buyer: ADDR.indie, seller: ADDR.brightwater, source: Source.Primary, price: 621_000n, lots: 2n, notional: 1_242_000n },
      // a resale moves units between buyers: not money into escrow
      { at: START + 600n, tx: TX, buyer: ADDR.fjord, seller: ADDR.indie, source: Source.Resale, price: 640_000n, lots: 1n, notional: 640_000n },
    ] satisfies StoryTrade[],
    sellers: [
      seller({ seller: ADDR.brightwater, lots: 6n, deliveredBps: 8_200, notional: 3_718_000n, sellerPayout: 2_957_000n, refund: 669_240n, imbalance: 120_000n, collateralSlashed: 120_000n }),
      seller({ seller: ADDR.kestrel, lots: 2n, deliveredBps: 10_000, notional: 1_242_000n, sellerPayout: 1_204_740n }),
    ],
    reports: [{ at: START + HOUR + 60n, tx: TX, seller: ADDR.brightwater, deliveredBps: 8_200, servedDTok: 14_400_000n, signers: 1 }],
  };
  const names = new Map([
    [ADDR.atlas.toLowerCase(), 'Atlas Robotics'],
    [ADDR.indie.toLowerCase(), 'Indie developer'],
    [ADDR.brightwater.toLowerCase(), 'Brightwater DC'],
  ]);

  it('adds up what was paid in, what the sellers got and what went back, and headlines it with numbers', () => {
    const t = storyTotals(story);
    assert.equal(t.escrow, 4_960_000n);
    assert.equal(t.lots, 8n);
    assert.equal(t.paidToSellers, 4_161_740n);
    assert.equal(t.backToBuyers, 789_240n);
    // lot-weighted: (6 x 8,200 + 2 x 10,000) / 8
    assert.equal(t.deliveredBps, 8_650);
    assert.equal(storyHeadline(story), 'Series #18: 86% delivered, $0.79 back to buyers');
    assert.equal(storyHeadline({ ...story, sellers: [story.sellers[1]!] }), 'Series #18: 100% delivered, $1.20 paid to sellers');
  });

  it('says delivered shares in whole percents that never round a shortfall up to 100%', () => {
    assert.equal(percentWords(8_200), '82%');
    assert.equal(percentWords(9_950), '99%');
    assert.equal(percentWords(9_999), '99%');
    assert.equal(percentWords(10_000), '100%');
    assert.equal(percentWords(50), '0.5%');
    assert.equal(percentWords(0), '0%');
  });

  it('lists each buyer once, the largest first, with the prices it paid', () => {
    const lines = buyerLines(story.trades, names);
    assert.deepEqual(
      lines.map((l) => [l.name, l.lots, l.price]),
      [
        ['Atlas Robotics', 6n, '$0.619 to $0.621'],
        ['Indie developer', 2n, '$0.621'],
      ],
    );
  });

  it('dates a station across days, and only once within a day', () => {
    assert.equal(spanCell(START, START + HOUR), '4 Dec 11:00–12:00');
    const day = BigInt(Date.UTC(2026, 11, 5) / 1000);
    assert.equal(spanCell(day, day + 24n * HOUR), '5 Dec 00:00 – 6 Dec 00:00');
  });

  it('says what the meter counted and the share of what was sold', () => {
    assert.equal(deliveredText(story), '14.4M dTok metered, 86.50% of what was sold');
  });

  it('turns the settlement into the flow of money: buyers, sellers with their outcome, who bought from whom', () => {
    const flow = storyFlow(story, names);
    assert.deepEqual(
      flow.buyers.map((b) => [b.name, b.lots]),
      [
        ['Atlas Robotics', 6],
        ['Indie developer', 2],
      ],
    );
    assert.equal(flow.links.length, 3);
    const bw = flow.sellers.find((s) => s.name === 'Brightwater DC')!;
    assert.equal(bw.deliveredBps, 8_200);
    assert.equal(bw.refund, 0.66924);
    // a seller's fee is what it delivered less what it was paid
    assert.equal(Math.round(bw.sellerFee * 1e6), 91_760);
    // no name known: a short address, never "undefined"
    assert.match(flow.sellers.find((s) => s.id === ADDR.kestrel.toLowerCase())!.name, /^0x976E…0aa9$/);
  });
});

describe('providers on the map', () => {
  const record = (address: Address, over: Partial<ProviderRecord> = {}): ProviderRecord => ({
    address,
    name: undefined,
    kind: ProviderKind.DataCenter,
    status: ProviderStatus.Qualified,
    track: 0,
    grade: 2,
    region: 1,
    dataClass: 2,
    registeredAt: START - 30n * 24n * HOUR,
    ...over,
  });
  const records = [
    record(ADDR.brightwater, { name: 'Brightwater DC', hardware: 'H100 cluster, Frankfurt' }),
    record(ADDR.lisbon, { name: 'Lisbon Homelab (RTX 4090)', hardware: 'RTX 4090, Lisbon', kind: ProviderKind.Local, grade: 4, dataClass: 0, status: ProviderStatus.Deranked }),
    record(ADDR.kestrel, { name: 'Halden Compute', hardware: 'H200 cluster, US East', region: 0, grade: 1 }),
    record(ADDR.fjord, { status: ProviderStatus.None }),
  ];
  const names = new Map(records.flatMap((r) => (r.name ? [[r.address.toLowerCase(), r.name] as const] : [])));

  it('places each registered provider at its city, else at its hub marked approximate, US East first', () => {
    const map = mapProviders(records, { names, latestKey: new Map(), printed: new Set(), delivering: new Set(), recorded: false });
    assert.deepEqual(
      map.map((p) => [p.name, p.place.label, p.place.approximate, p.status, p.kind, p.key]),
      [
        ['Halden Compute', 'US East', true, 'active', 'dc', 'DGT.G1.USE.D2'],
        ['Brightwater DC', 'Frankfurt', false, 'active', 'dc', 'DGT.G2.EUW.D2'],
        ['Lisbon Homelab (RTX 4090)', 'Lisbon', false, 'at-risk', 'local', 'DGT.G4.EUW.D0'],
      ],
    );
  });

  it('feeds the key of the latest primary trade, and is live when it printed this period or delivers now', () => {
    const series = new Map<bigint, Series>([
      [1n, { ...SERIES, grade: 3, dataClass: 1, indexKey: indexKey(3, 1, 1) }],
      [2n, { ...SERIES, grade: 4, dataClass: 0, indexKey: indexKey(4, 1, 0) }],
    ]);
    const latestKey = latestKeyBySeller(
      [trade({ seriesId: 1n, seller: ADDR.brightwater }), trade({ seriesId: 2n, seller: ADDR.brightwater, source: Source.Resale }), trade({ seriesId: 2n, seller: ADDR.lisbon })],
      series,
    );
    assert.deepEqual([...latestKey], [
      [ADDR.brightwater.toLowerCase(), 'DGT.G3.EUW.D1'],
      [ADDR.lisbon.toLowerCase(), 'DGT.G4.EUW.D0'],
    ]);
    const view: GatewayProviders = {
      chainTime: START + 60n,
      probeIntervalSeconds: 30,
      nodes: [],
      series: [
        { seriesId: 2n, ticker: 'x', start: START, end: START + HOUR, sellers: [{ seller: ADDR.lisbon, lots: 2n, connected: true, probes: 1, probesPassed: 1, availabilityBps: 10_000, lastProbe: null }] },
        // not in its window yet: nobody delivers it
        { seriesId: 3n, ticker: 'y', start: START + HOUR, end: START + 2n * HOUR, sellers: [{ seller: ADDR.kestrel, lots: 2n, connected: true, probes: 0, probesPassed: 0, availabilityBps: 0, lastProbe: null }] },
      ],
    };
    const delivering = deliveringSellers(view, START + 60n);
    assert.deepEqual([...delivering], [ADDR.lisbon.toLowerCase()]);
    assert.equal(deliveringSellers(undefined, START).size, 0, 'no gateway: nobody is marked as delivering');
    const printed = printsIn(
      [
        { eventName: 'PrintRecorded', args: { period: START / HOUR, seller: ADDR.brightwater, key: indexKey(3, 1, 1) } },
        { eventName: 'PrintRecorded', args: { period: START / HOUR - 1n, seller: ADDR.kestrel, key: indexKey(1, 0, 2) } },
      ] as never,
      START / HOUR,
      new Map([[indexKey(3, 1, 1).toLowerCase(), 'DGT.G3.EUW.D1']]),
    );
    assert.deepEqual([...printed.sellers], [ADDR.brightwater.toLowerCase()]);
    assert.deepEqual([...printed.keys], ['DGT.G3.EUW.D1']);
    const map = mapProviders(records, { names, latestKey, printed: printed.sellers, delivering, recorded: false });
    const by = new Map(map.map((p) => [p.name, p] as const));
    assert.deepEqual([by.get('Brightwater DC')!.key, by.get('Brightwater DC')!.live, by.get('Brightwater DC')!.delivering], ['DGT.G3.EUW.D1', true, false]);
    assert.deepEqual([by.get('Lisbon Homelab (RTX 4090)')!.live, by.get('Lisbon Homelab (RTX 4090)')!.delivering], [true, true]);
    assert.equal(by.get('Halden Compute')!.live, false);
    // a recording (the Demo snapshot) or a stale head: nothing is live; who was delivering at the recorded time stays known
    const still = mapProviders(records, { names, latestKey, printed: printed.sellers, delivering, recorded: true });
    assert.ok(still.every((p) => !p.live));
    assert.deepEqual(still.filter((p) => p.delivering).map((p) => p.name), ['Lisbon Homelab (RTX 4090)']);
  });
});

describe('the index board', () => {
  const KEY = indexKey(2, 1, 2);
  const PERIOD = START / HOUR;
  const point = (period: bigint, value: bigint, flags: number = IndexFlag.SUFFICIENT): IndexPointData => ({ period, value, vwap: value, publishedAt: (period + 1n) * HOUR + 30n, n: 9, pairs: 3, flags, volume: 1_000_000n });
  const tile = (history: (IndexPointData | null)[], official: IndexTile['official']): IndexTile => ({ spec: { label: 'DGT.G2.EUW.D2', key: KEY, kind: 'dgt' }, latest: history[history.length - 1] ?? null, history, official, publishedCount: history.length });

  it('compares the official value with the official value before it, never with a carried repeat', () => {
    const carried = IndexFlag.CARRIED | IndexFlag.NO_TRADES;
    assert.equal(tileDelta(tile([point(PERIOD - 4n, 2_400_000n), point(PERIOD - 3n, 2_460_000n), point(PERIOD - 2n, 2_460_000n, carried), point(PERIOD - 1n, 2_460_000n, carried)], null))?.toFixed(2), '2.50');
    // one official value in the history: no earlier value to compare
    assert.equal(tileDelta(tile([point(PERIOD - 2n, 2_460_000n), point(PERIOD - 1n, 2_460_000n, carried)], null)), null);
    // an outlier hold the administrator released counts as official
    assert.equal(tileDelta(tile([point(PERIOD - 2n, 2_000_000n), point(PERIOD - 1n, 2_100_000n, IndexFlag.RELEASED | IndexFlag.OUTLIER_HOLD)], null))?.toFixed(2), '5.00');
  });

  it('shows the official value with its period and sample, carried when the latest period only repeated it', () => {
    const history = [point(PERIOD - 3n, 2_400_000n), point(PERIOD - 2n, 2_460_000n), point(PERIOD - 1n, 2_460_000n, IndexFlag.CARRIED | IndexFlag.NO_TRADES)];
    const [r] = boardRows({ tiles: [tile(history, { value: 2_460_000n, period: PERIOD - 2n, point: history[1]! })], periodLength: HOUR, head: { number: 9n, timestamp: START + 1_800n } }, new Set(['DGT.G2.EUW.D2']));
    assert.deepEqual([r!.value, r!.unit, r!.status, r!.live, r!.href], ['$2.460', '/M dTok', 'carried', true, '/index/DGT.G2.EUW.D2']);
    assert.equal(r!.note, 'official 4 Dec 09:00–10:00 UTC · 1 h 30 min ago · n = 9 · 3 pairs');
    assert.deepEqual(r!.spark, [2.4, 2.46, 2.46]);
  });

  it('says why a key has no value, and shows every key as being read before the index arrives', () => {
    const [r] = boardRows({ tiles: [tile([point(PERIOD - 1n, 0n, IndexFlag.LOW_N)], null)], periodLength: HOUR, head: { number: 9n, timestamp: START } }, new Set());
    assert.deepEqual([r!.value, r!.status, r!.delta, r!.note], [null, 'none', null, 'no official value yet: none of 1 published period passed the sufficiency tests']);
    const loading = loadingRows([
      { label: 'DGT.G1.USE.D2', kind: 'dgt' },
      { label: 'SLICE.PTU.AZURE-OPENAI', kind: 'slice' },
    ]);
    assert.deepEqual(
      loading.map((x) => [x.name, x.value, x.unit, x.note]),
      [
        ['Nova · US East', null, '/M dTok', 'reading the chain'],
        ['Commitment slices · Desk', null, 'per $1 face', 'reading the chain'],
      ],
    );
  });
});

describe('glued phrases', () => {
  it('keep a line from ending on one word alone, and a figure with its unit', () => {
    assert.equal(glueLast('levies $11.37 · cover paid $32.00'), 'levies $11.37 · cover paid\u00a0$32.00');
    assert.equal(glueLast('one'), 'one');
    assert.equal(glueAll('23 h 43 min'), '23\u00a0h\u00a043\u00a0min');
    // a board row's name: the dot never starts a line, a last word never sits alone
    assert.equal(glueDots('Commitment slices · Desk'), 'Commitment slices\u00a0·\u00a0Desk');
    assert.equal(glueDots('G1 Frontier · US East'), 'G1 Frontier\u00a0· US East');
  });
});

describe('the hour bars of a recording', () => {
  const t0 = Date.UTC(2026, 11, 5, 0) / 1000;
  const bars = (recorded: boolean): string =>
    renderToStaticMarkup(<HourBars bars={[{ t: t0, value: 10 }, { t: t0 + 3600, value: 30 }]} now={t0 + 4000} valueText={(v) => `$${v.toFixed(2)}`} unit="tUSDC" label="Notional per hour" recorded={recorded} />);

  it('call the last hour the hour of the recording, never in progress, and draw nothing live', () => {
    const out = bars(true);
    assert.match(out, /the last bar is the hour of the recording/);
    assert.match(out, /\(the hour of the recording\)/);
    assert.ok(!out.includes('in progress') && !out.includes('live-wash') && !out.includes('live-mark'), out.slice(0, 400));
    // live, the same bars keep the hour in progress
    assert.match(bars(false), /the last bar is the hour in progress/);
  });
});

describe('provenance lines', () => {
  it('break only between their parts, never before a dot or before a last single word', () => {
    assert.deepEqual(partsOf('chain 31337 · block 1,112 · 6 Dec 2026 13:04 UTC · n = 51 series'), ['chain 31337', 'block 1,112', '6 Dec 2026 13:04 UTC', 'n = 51 series']);
    const out = renderToStaticMarkup(<Parts text="Cities from the providers' metadata; approx. where only the hub is known · Mercator" />);
    // the long part may wrap inside; the dot and the last word are glued to it with no-break spaces
    assert.ok(out.endsWith('known · <span class="whitespace-nowrap">Mercator</span>'), out);
    const short = renderToStaticMarkup(<Parts text="chain 31337 · block 1,112 · 6 Dec 2026 13:04 UTC" />);
    assert.equal(short, '<span class="whitespace-nowrap">chain 31337</span> · <span class="whitespace-nowrap">block 1,112</span> · <span class="whitespace-nowrap">6 Dec 2026 13:04 UTC</span>');
  });
});

describe('the code card', () => {
  it('shows the configured gateway, a loopback one only on a local chain, else a placeholder', () => {
    assert.equal(sampleBase(31337, 'http://127.0.0.1:7102'), 'http://127.0.0.1:7102');
    assert.equal(sampleBase(43113, 'http://127.0.0.1:7102'), 'https://<your-gateway>');
    assert.equal(sampleBase(43113, 'http://localhost:7102/'), 'https://<your-gateway>');
    assert.equal(sampleBase(43113, 'https://gateway.example.org'), 'https://gateway.example.org');
    assert.equal(sampleBase(43113, null), 'https://<your-gateway>');
    assert.equal(sampleBase(SNAPSHOT_CHAIN_ID), 'https://<your-gateway>');
  });
});

describe('the providers of the hero map', () => {
  const p = (over: Partial<MapProvider> = {}): MapProvider => ({
    id: '0xa',
    name: 'Brightwater DC',
    kind: 'dc',
    grade: 2,
    key: 'DGT.G2.EUW.D2',
    place: parsePlace('H100 cluster, Frankfurt', 'Brightwater DC', 1)!,
    status: 'active',
    delivering: false,
    live: false,
    hardware: 'H100 cluster, Frankfurt',
    ...over,
  });

  it('keep one signature while they read the same, so the map keeps its geometry between blocks', () => {
    assert.equal(providersSignature([p()]), providersSignature([{ ...p() }]));
    assert.notEqual(providersSignature([p()]), providersSignature([p({ delivering: true })]));
    assert.notEqual(providersSignature([p()]), providersSignature([p({ live: true })]));
    assert.notEqual(providersSignature([p()]), providersSignature([p({ key: 'DGT.G3.EUW.D1' })]));
    assert.equal(providersSignature([]), '');
  });

  const phone = (read: Parameters<typeof PhoneLayer>[0]['read'], providers: readonly MapProvider[] = []): string =>
    renderToStaticMarkup(<PhoneLayer width={390} providers={providers} board={<p>board</p>} legend={<p>legend</p>} recorded={false} read={read} />);

  it('draw the hubs and say the chain is being read on a phone, never that no provider is registered', () => {
    const out = phone({ state: 'loading', note: 'Reading chain 31337…' });
    const t = text(out);
    assert.ok(t.includes('Reading chain 31337…'), t);
    assert.ok(!t.includes('No providers registered yet'), t);
    // the land of US East and EU West, without markers
    assert.match(out, /US EAST/);
    assert.match(out, /EU WEST/);
    assert.ok(!out.includes('aria-label="Providers on the map"'));
  });

  it('show the read error with its retry in place of the list, and the empty state only after a read', () => {
    const failed = text(phone({ state: 'error', note: <button type="button">Retry</button> }));
    assert.ok(failed.includes('Retry') && !failed.includes('No providers registered yet'), failed);
    assert.ok(text(phone(undefined)).includes('No providers registered yet.'));
    const listed = phone(undefined, [p()]);
    assert.match(listed, /aria-label="Providers on the map"/);
    assert.ok(text(listed).includes('Brightwater DC'));
    // nothing to read on this network: a strip of land, no list and no hub maps
    const none = phone({ state: 'none' });
    assert.ok(!text(none).includes('No providers registered yet') && !none.includes('US EAST'), none);
  });

  it('name the phone map by itself, not by its caption with the list and the legend in it', () => {
    const out = phone(undefined, [p()]);
    assert.match(out, /<figure[^>]*aria-label="Map of the providers"/);
  });

  it('say why a hero has no market: nothing deployed, the RPC down, a deployment record that does not match', () => {
    assert.equal(withoutCaption(43113, { why: 'not-deployed' }), 'Chain 43113 · no market contracts deployed on this network');
    assert.equal(withoutCaption(31337, { state: 'down', error: new Error('x') }), 'Chain 31337 · the RPC is not answering');
    assert.equal(withoutCaption(31337, { state: 'stale', missing: [] }), 'Chain 31337 · the deployment record does not match the chain');
    assert.equal(withoutCaption(31337, { state: 'wrong-chain', rpcChainId: 1 }), 'Chain 31337 · the RPC answers as chain 1');
  });
});

describe('the Overview page', () => {
  const page = (seed?: (qc: QueryClient) => void, children: ReactNode = <OverviewPage />): string => {
    const qc = createQueryClient();
    seed?.(qc);
    return renderToStaticMarkup(
      <WagmiProvider config={wagmiConfig} reconnectOnMount={false}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <ToastProvider>{children}</ToastProvider>
          </MemoryRouter>
        </QueryClientProvider>
      </WagmiProvider>,
    );
  };
  const before = getSelectedChainId();
  after(() => setSelectedChainId(before));

  it('draws the land at once and reads the chain for the providers, the index and the sheets', () => {
    setSelectedChainId(31337);
    const out = page();
    const t = text(out);
    assert.match(t, /^Exchange of AI · a market for AI compute on Avalanche Compute from anywhere\. Priced in one place\./);
    assert.ok(t.includes('Reading chain 31337…'), t);
    // every board row is there with an em dash that says why, never $0.000
    assert.equal((out.match(/aria-label="(Nova|Pulsar|Comet|Spark) · [^"]*, reading the chain"/g) ?? []).length, 4);
    assert.ok(!t.includes('$0.000') && !/NaN|undefined|null/.test(t), t);
    // the sheets: the market, one series, where to start
    assert.match(t, /Sheet 1 · Market .*Sheet 2 · One series, start to finish .*Sheet 3 · Start here/);
    assert.equal((out.match(/<h1/g) ?? []).length, 1);
    // the demo buttons name their action and the account; the column head says the action in two words
    assert.match(out, /aria-label="Act as Lisbon Homelab"[^>]*>Lisbon Homelab</);
    assert.ok(!t.includes('(local devnet)') && !t.includes('READ-'), t);
  });

  it('says plainly when nothing has settled yet', () => {
    setSelectedChainId(31337);
    const p = resolveProtocol(31337, listDeployments());
    if (p.status !== 'deployed') throw new Error('the bundled local deployment is missing');
    const t = text(page((qc) => qc.setQueryData([31337, 'overview-story', p.addresses.exchange, undefined], null)));
    assert.match(t, /Nothing has settled yet A series settles after its delivery window and the report window that follows it/);
  });

  it('keeps the headline and the ways in on a network with no market contracts, and shows why in place of the board', () => {
    // the planned T&E L1: offered in the network list, but this build has no deployment on it (Fuji has one)
    setSelectedChainId(202612);
    const t = text(page());
    assert.match(t, /Compute from anywhere\. Priced in one place\./);
    assert.match(t, /Buy compute .*Sell capacity .*Read the index/);
    assert.match(t, /Not deployed on T&E Compute L1/);
    assert.ok(!t.includes('Sheet 1 · Market') && !t.includes('Sheet 2'), 'no market sheets without contracts');
    // where to start is then the first sheet, and the edition line says why nothing is read
    assert.ok(t.includes('Sheet 1 · Start here'), t);
    assert.ok(t.includes('no market contracts deployed on this network'), t);
    // no provider is drawn, so the legend lists no symbol
    assert.ok(!t.includes('GPU or Mac at home'), t);
    assert.ok(t.includes('Where to start, by what you do'));
    // the T&E L1 of this build runs on the machine (RPC 127.0.0.1:8546), so its code sample uses the local gateway
    assert.ok(t.includes('http://127.0.0.1:8787/v1'), t);
    // Fuji is not local: its code sample never shows a local address
    setSelectedChainId(43113);
    assert.ok(!text(page()).includes('127.0.0.1'), 'the code sample never shows a local address off the local devnet');
    setSelectedChainId(31337);
  });
});

describe('the ways in on the hero', () => {
  it('says what buying costs from the lowest official value, else how many series are open', async () => {
    const { buyNote } = await import('../src/components/overview/Hero.js');
    assert.equal(buyNote({ from: 615_000n, open: 20 }), 'from $0.615 /M dTok');
    assert.equal(buyNote({ from: null, open: 20 }), '20 series open');
    assert.equal(buyNote(undefined), 'graded hours in escrow');
  });
});
