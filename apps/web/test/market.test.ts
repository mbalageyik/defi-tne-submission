/** Chain reads behind the market pages (lib/market.ts), against an in-memory chain. */
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Address, Hex } from 'viem';
import { encodeProviderMetadata, indexKey, instrumentId, ProviderKind, ProviderStatus, Side, sliceIndexKey, Source } from '@tne/sdk';
import { resetLogCache } from '../src/lib/logs.js';
import {
  loadFund,
  loadIndexTiles,
  loadMarket,
  loadProviders,
  loadSeriesDetail,
  loadToken,
  nameBook,
  nameOf,
  OVERVIEW_KEYS,
  readActiveOrderIds,
  SeriesNotFoundError,
  type IndexKeySpec,
} from '../src/lib/market.js';
import { ADDR, CONTRACTS, HOUR, protocol, SERIES, START, END } from './fixtures.js';
import {
  emptyState,
  fakeClient,
  positionKey as key,
  reportLog,
  tradeLog,
  type ChainState,
  type RawBook,
  type RawOrder,
  type RawPoint,
  type RawPosition,
  type RawProvider,
  type RawSeries,
} from './fakeChain.js';

const P = protocol(31337);

const rawSeries = (start: bigint, end: bigint = start + HOUR): RawSeries => ({ ...SERIES, start, end });

const rawBook = (b: Partial<RawBook> = {}): RawBook => ({
  primaryLots: 0n,
  settledLots: 0n,
  redeemedLots: 0n,
  sellerCount: 0,
  settledSellers: 0,
  escrow: 0n,
  buyerPool: 0n,
  redeemedAmount: 0n,
  finalized: false,
  ...b,
});

const rawOrder = (seriesId: bigint, side: number, price: bigint, o: Partial<RawOrder> = {}): RawOrder => ({
  seriesId,
  maker: side === Side.Ask ? ADDR.brightwater : ADDR.atlas,
  side,
  source: Source.Primary,
  price,
  lots: 4n,
  remaining: 4n,
  createdAt: START - 2n * HOUR,
  active: true,
  ...o,
});

const position = (p: Partial<RawPosition> = {}): RawPosition => ({
  lots: 0n,
  notional: 0n,
  settled: false,
  defaulted: false,
  deliveredBps: 0,
  sellerPayout: 0n,
  refund: 0n,
  imbalance: 0n,
  collateralSlashed: 0n,
  vaultCovered: 0n,
  ...p,
});

const report = { deliveredBps: 10_000, spotPrice: 2_400_000n, servedDTok: 2_400_000n, evidenceHash: `0x${'11'.repeat(32)}` as Hex };

function addSeries(state: ChainState, id: bigint, series: RawSeries, book: RawBook, orders: Record<string, RawOrder> = {}, sellers: Address[] = []): void {
  for (const [oid, o] of Object.entries(orders)) state.orders.set(BigInt(oid), o);
  state.series.set(id, { series, book, orderIds: Object.keys(orders).map(BigInt), sellers });
}

describe('loadMarket', () => {
  beforeEach(() => resetLogCache());

  // Chain time 11:30 on 4 Dec 2026, one series in each phase: 1 and 2 trade (14:00, 12:00), 3 delivers
  // (11:00-12:00), 4 and 5 ended at 11:00 (Kestrel reported on 5), 6 is finalized and 7 closed.
  const NOW = START + HOUR / 2n;
  function marketState(): ChainState {
    const s = emptyState({ number: 200n, timestamp: NOW });
    addSeries(s, 1n, rawSeries(START + 3n * HOUR), rawBook(), {
      11: rawOrder(1n, Side.Ask, 2_500_000n),
      12: rawOrder(1n, Side.Ask, 2_450_000n),
      13: rawOrder(1n, Side.Bid, 2_400_000n),
      14: rawOrder(1n, Side.Ask, 2_000_000n, { active: false }),
    });
    addSeries(s, 2n, rawSeries(START + HOUR), rawBook());
    addSeries(s, 3n, rawSeries(START), rawBook({ primaryLots: 4n, sellerCount: 1, escrow: 100n }), {
      15: rawOrder(3n, Side.Ask, 2_600_000n, { source: Source.Resale, maker: ADDR.fjord }),
    });
    addSeries(s, 4n, rawSeries(START - HOUR), rawBook({ primaryLots: 3n, sellerCount: 1, escrow: 200n }), {}, [ADDR.brightwater]);
    s.positions.set(key(4n, ADDR.brightwater), position({ lots: 3n }));
    addSeries(s, 5n, rawSeries(START - HOUR), rawBook({ primaryLots: 2n, sellerCount: 1, escrow: 300n }), { 16: rawOrder(5n, Side.Bid, 2_300_000n) }, [
      ADDR.kestrel,
    ]);
    s.positions.set(key(5n, ADDR.kestrel), position({ lots: 2n }));
    s.reports.set(key(5n, ADDR.kestrel), report);
    addSeries(s, 6n, rawSeries(START - 24n * HOUR), rawBook({ primaryLots: 10n, sellerCount: 1, settledSellers: 1, finalized: true }), {
      17: rawOrder(6n, Side.Ask, 2_700_000n),
    });
    addSeries(s, 7n, rawSeries(START - 26n * HOUR), rawBook());
    s.logs.push(
      tradeLog(150n, { seriesId: 6n, orderId: 1n, buyer: ADDR.indie, seller: ADDR.brightwater, source: Source.Primary, price: 2_400_000n, lots: 2n, notional: 2_880_000n }),
      tradeLog(160n, { seriesId: 1n, orderId: 12n, buyer: ADDR.atlas, seller: ADDR.brightwater, source: Source.Primary, price: 2_450_000n, lots: 1n, notional: 1_470_000n }),
      tradeLog(170n, { seriesId: 6n, orderId: 2n, buyer: ADDR.fjord, seller: ADDR.indie, source: Source.Resale, price: 2_500_000n, lots: 1n, notional: 1_500_000n }),
      reportLog(180n, 5n, ADDR.kestrel),
    );
    return s;
  }

  it('derives each series phase from chain time, the book and the oracle', async () => {
    const { client } = fakeClient(marketState());
    const m = await loadMarket(client, P);
    const phase = new Map(m.rows.map((r) => [r.id, r.phase]));
    assert.deepEqual(Object.fromEntries([...phase].map(([id, p]) => [String(id), p])), {
      1: 'trading',
      2: 'trading',
      3: 'delivering',
      4: 'awaiting-reports',
      5: 'settling',
      6: 'finalized',
      7: 'closed',
    });
    assert.equal(m.now, NOW);
    assert.deepEqual(m.head, { number: 200n, timestamp: NOW });
  });

  it('sorts trading by start, then the delivery and settlement phases by end, then finished series newest first', async () => {
    const { client } = fakeClient(marketState());
    const m = await loadMarket(client, P);
    assert.deepEqual(
      m.rows.map((r) => r.id),
      [2n, 1n, 3n, 4n, 5n, 6n, 7n],
    );
  });

  it('shows best prices only while a series trades, skipping inactive orders', async () => {
    const { client, calls } = fakeClient(marketState());
    const m = await loadMarket(client, P);
    const row = (id: bigint) => m.rows.find((r) => r.id === id)!;
    assert.equal(row(1n).bestAsk, 2_450_000n);
    assert.equal(row(1n).bestBid, 2_400_000n);
    assert.equal(row(2n).bestAsk, null);
    assert.equal(row(3n).bestAsk, 2_600_000n);
    assert.equal(row(3n).bestBid, null);
    assert.equal(row(5n).bestBid, null, 'settling series are not quoted');
    assert.equal(row(6n).bestAsk, null, 'finalized series are not quoted');
    assert.equal(calls.get('activeOrderCount'), 3, 'only trading and delivering books are read');
    assert.equal(calls.get('activeOrderIds'), undefined, 'in pages, not with the unbounded view');
    assert.equal(calls.get('sellersOf'), 2, 'sellers are read only for ended series inside the grace period');
  });

  it('carries the last print, volume and trade count of each series', async () => {
    const { client } = fakeClient(marketState());
    const m = await loadMarket(client, P);
    const row = (id: bigint) => m.rows.find((r) => r.id === id)!;
    assert.deepEqual(row(6n).lastPrint, { price: 2_500_000n, blockNumber: 170n });
    assert.equal(row(6n).volumeLots, 3n);
    assert.equal(row(6n).volumeNotional, 4_380_000n);
    assert.equal(row(6n).trades, 2);
    assert.deepEqual(row(1n).lastPrint, { price: 2_450_000n, blockNumber: 160n });
    assert.equal(row(2n).lastPrint, null);
    assert.equal(row(2n).volumeLots, 0n);
    assert.equal(row(1n).ticker, 'DGT.G2.EUW.D2.H.2026-12-04T14');
  });

  it('totals series, open series, open interest, escrow and traded volume', async () => {
    const { client } = fakeClient(marketState());
    const m = await loadMarket(client, P);
    assert.deepEqual(m.totals, {
      series: 7,
      open: 5,
      openInterestLots: 9n,
      escrow: 600n,
      notionalTraded: 5_850_000n,
      volumeLots: 4n,
      trades: 3,
    });
  });

  it('normalizes the exchange parameters', async () => {
    const { client } = fakeClient(marketState());
    const { params } = await loadMarket(client, P);
    assert.equal(params.primaryBuyerFeeBps, 600);
    assert.equal(params.reportGrace, 3_600n);
    assert.equal(typeof params.adderFloor, 'bigint');
  });

  it('computes phases at the chain-clock time it is given', async () => {
    const { client } = fakeClient(marketState());
    const m = await loadMarket(client, P, (head) => head.timestamp + 3n * HOUR);
    const phase = (id: bigint) => m.rows.find((r) => r.id === id)!.phase;
    assert.equal(m.now, NOW + 3n * HOUR);
    assert.equal(phase(1n), 'delivering');
    assert.equal(phase(2n), 'closed');
    assert.equal(phase(4n), 'settling', 'the grace period is over');
  });

  it('reads an empty deployment as an empty market', async () => {
    const { client } = fakeClient(emptyState({ number: 3n, timestamp: NOW }));
    const m = await loadMarket(client, P);
    assert.deepEqual(m.rows, []);
    assert.deepEqual(m.totals, { series: 0, open: 0, openInterestLots: 0n, escrow: 0n, notionalTraded: 0n, volumeLots: 0n, trades: 0 });
  });
});

describe('loadSeriesDetail', () => {
  beforeEach(() => resetLogCache());

  // Ten minutes after the end of SERIES (id 1): Brightwater has a finalized report, Kestrel none.
  const NOW = END + 600n;
  const time = (block: bigint): bigint => 1_800_000_000n + block;
  function detailState(): ChainState {
    const s = emptyState({ number: 130n, timestamp: NOW });
    s.blockTimes = new Map(Array.from({ length: 130 }, (_, i) => [BigInt(i), time(BigInt(i))] as const));
    addSeries(
      s,
      1n,
      rawSeries(START, END),
      rawBook({ primaryLots: 6n, sellerCount: 2, escrow: 7_000_000n, buyerPool: 0n }),
      {
        21: rawOrder(1n, Side.Ask, 2_500_000n, { source: Source.Resale, maker: ADDR.indie, lots: 1n, remaining: 1n }),
        22: rawOrder(1n, Side.Bid, 2_350_000n),
      },
      [ADDR.brightwater, ADDR.kestrel],
    );
    addSeries(s, 2n, rawSeries(START + HOUR), rawBook());
    s.positions.set(key(1n, ADDR.brightwater), position({ lots: 4n, notional: 9_600_000n }));
    s.positions.set(key(1n, ADDR.kestrel), position({ lots: 2n, notional: 4_800_000n }));
    s.reports.set(key(1n, ADDR.brightwater), report);
    for (let b = 101n; b <= 105n; b++) {
      s.logs.push(tradeLog(b, { seriesId: 1n, orderId: b, buyer: ADDR.indie, seller: ADDR.brightwater, source: Source.Primary, price: 2_400_000n + b, lots: 1n, notional: 1_440_000n }));
    }
    s.logs.push(
      tradeLog(103n, { seriesId: 2n, orderId: 99n, buyer: ADDR.atlas, seller: ADDR.kestrel, source: Source.Primary, price: 2_000_000n, lots: 5n, notional: 6_000_000n }),
      reportLog(120n, 1n, ADDR.brightwater),
      reportLog(121n, 2n, ADDR.kestrel),
    );
    s.usdcBalances.set(key(ADDR.indie), 5_000_000n);
    s.allowances.set(key(ADDR.indie, CONTRACTS.CapacityExchange), 1_000_000n);
    s.units.set(key(ADDR.indie, 1n), 2n);
    s.approvals.add(key(ADDR.indie, CONTRACTS.CapacityExchange));
    s.providers.push({
      address: ADDR.brightwater,
      eligible: true,
      record: provider(ProviderKind.DataCenter, ProviderStatus.Qualified, ''),
    });
    s.collateral.set(key(ADDR.brightwater), [10_000_000_000n, 5_000_000_000n, 1_000_000_000n]);
    return s;
  }

  it('refuses a series id that does not exist', async () => {
    const { client } = fakeClient(detailState());
    await assert.rejects(loadSeriesDetail(client, P, 9n, undefined), (e: unknown) => e instanceof SeriesNotFoundError && e.seriesId === 9n);
  });

  it('reads terms, book, sellers and phase of the series', async () => {
    const s = detailState();
    s.paused = true;
    const { client } = fakeClient(s);
    const d = await loadSeriesDetail(client, P, 1n, undefined);
    assert.equal(d.ticker, 'DGT.G2.EUW.D2.H.2026-12-04T11');
    assert.equal(d.phase, 'awaiting-reports', 'Kestrel has no report and the grace period runs');
    assert.equal(d.paused, true);
    assert.equal(d.orders.bestAsk?.id, 21n);
    assert.equal(d.orders.bestBid?.id, 22n);
    assert.deepEqual(
      d.sellers.map((x) => [x.seller, x.lots, x.report?.deliveredBps]),
      [
        [ADDR.brightwater, 4n, 10_000],
        [ADDR.kestrel, 2n, undefined],
      ],
    );
    assert.equal(d.book.escrow, 7_000_000n);
  });

  it('lists the newest trades of this series first with block times, and totals all of them', async () => {
    const { client } = fakeClient(detailState());
    const d = await loadSeriesDetail(client, P, 1n, undefined, undefined, 3);
    assert.deepEqual(
      d.trades.map((t) => [t.blockNumber, t.timestamp]),
      [
        [105n, time(105n)],
        [104n, time(104n)],
        [103n, time(103n)],
      ],
    );
    assert.equal(d.tradeCount, 5);
    assert.equal(d.volumeLots, 5n);
    assert.equal(d.volumeNotional, 7_200_000n);
  });

  it('records when each report of this series was finalized', async () => {
    const { client } = fakeClient(detailState());
    const d = await loadSeriesDetail(client, P, 1n, undefined);
    assert.deepEqual([...d.reportTimes], [[ADDR.brightwater.toLowerCase(), time(120n)]]);
  });

  it('scans oracle logs only when some seller has a report', async () => {
    const s = detailState();
    s.reports.clear();
    const { client, calls } = fakeClient(s);
    const d = await loadSeriesDetail(client, P, 1n, undefined);
    assert.equal(calls.get('getLogs'), 1, 'trades only');
    assert.equal(d.reportTimes.size, 0);
  });

  it('reads nothing about an account when none is connected', async () => {
    const { client, calls } = fakeClient(detailState());
    const d = await loadSeriesDetail(client, P, 1n, undefined);
    assert.equal(d.account, undefined);
    assert.equal(calls.get('allowance'), undefined);
  });

  it("reads a holder's balance, allowance, units and approval", async () => {
    const { client } = fakeClient(detailState());
    const d = await loadSeriesDetail(client, P, 1n, ADDR.indie);
    assert.deepEqual(d.account, {
      address: ADDR.indie,
      balance: 5_000_000n,
      allowance: 1_000_000n,
      units: 2n,
      approvedForAll: true,
      eligible: false,
      provider: undefined,
      collateral: { deposited: 0n, required: 0n, openNotional: 0n, exposure: 0n },
    });
  });

  it("reads a provider's registration, eligibility and collateral", async () => {
    const { client } = fakeClient(detailState());
    const d = await loadSeriesDetail(client, P, 1n, ADDR.brightwater);
    assert.equal(d.account?.eligible, true);
    assert.deepEqual(d.account?.provider, { kind: ProviderKind.DataCenter, status: ProviderStatus.Qualified, grade: 2, region: 1, dataClass: 2 });
    assert.deepEqual(d.account?.collateral, { deposited: 10_000_000_000n, required: 5_000_000_000n, openNotional: 1_000_000_000n, exposure: 0n });
  });

  it("reads the key's reference price and the collateral of every maker of a resting primary ask", async () => {
    const s = detailState();
    s.orders.set(23n, rawOrder(1n, Side.Ask, 2_450_000n, { source: Source.Primary, maker: ADDR.brightwater, lots: 3n, remaining: 3n }));
    s.series.get(1n)!.orderIds.push(23n);
    s.references.set(SERIES.indexKey, 2_000_000n);
    s.index.official.set(SERIES.indexKey, { value: 2_000_000n, period: 3n });
    s.exposure.set(ADDR.brightwater.toLowerCase(), 70_000_000n);
    const { client } = fakeClient(s);
    const d = await loadSeriesDetail(client, P, 1n, undefined);
    assert.deepEqual(d.reference, { price: 2_000_000n, source: 'index', floorBps: 7_000n });
    const primaryMakers = [...new Set(d.orders.asks.filter((o) => o.source === Source.Primary).map((o) => o.maker.toLowerCase()))].sort();
    assert.deepEqual([...d.makers.keys()].sort(), primaryMakers);
    assert.equal(d.makers.get(ADDR.brightwater.toLowerCase())?.exposure, 70_000_000n);
    // a governance value while the index has none
    s.index.official.clear();
    const g = await loadSeriesDetail(fakeClient(s).client, P, 1n, undefined);
    assert.equal(g.reference?.source, 'governance');
  });

  it('reads a deployment from before the review fixes without the views they added', async () => {
    const s = { ...detailState(), legacy: true };
    const { client, calls } = fakeClient(s);
    const d = await loadSeriesDetail(client, P, 1n, ADDR.brightwater);
    assert.equal(d.reference, undefined);
    assert.equal(d.makers.size, 0);
    assert.equal(d.account?.collateral.exposure, 0n);
    assert.equal(calls.get('activeOrderIds'), 1, 'the one-call order list');
    assert.ok(d.orders.asks.length + d.orders.bids.length > 0);
  });

  it('reads the active orders in pages: the count, then every page, each id once', async () => {
    const s = detailState();
    const ids = s.series.get(1n)!.orderIds;
    const { client, calls } = fakeClient(s);
    const read = await readActiveOrderIds(client, P.addresses.exchange, 1n, 2n);
    assert.deepEqual(read, ids);
    assert.equal(calls.get('activeOrderCount'), 1);
    assert.equal(calls.get('activeOrderIdsPage'), Math.ceil(ids.length / 2));
    assert.equal(calls.get('activeOrderIds'), undefined, 'the unbounded view is not read');
  });
});

function provider(kind: number, status: number, metadataURI: string): RawProvider {
  return { kind, status, track: 0, grade: 2, region: 1, dataClass: 2, registeredAt: 1_000n, metadataURI };
}

describe('loadIndexTiles', () => {
  const KEY = indexKey(2, 1, 2);
  const SLICE = sliceIndexKey(instrumentId('PTU.AZURE-OPENAI'));
  const specs: IndexKeySpec[] = [
    { label: 'DGT.G2.EUW.D2', key: KEY, kind: 'dgt' },
    { label: 'SLICE.PTU.AZURE-OPENAI', key: SLICE, kind: 'slice' },
  ];
  const point = (period: bigint): RawPoint => ({
    period,
    value: 2_400_000n + period,
    vwap: 2_390_000n,
    publishedAt: 1_000n + period,
    n: 3,
    pairs: 2,
    flags: 0,
    volume: 10n,
  });
  function indexState(periods: readonly bigint[]): ChainState {
    const s = emptyState({ number: 50n, timestamp: START });
    s.index.published.set(KEY, [...periods]);
    for (const p of periods) s.index.points.set(key(KEY, p), point(p));
    return s;
  }

  it('reads the latest point and the history window, with gaps as null', async () => {
    const { client, calls } = fakeClient(indexState([5n, 10n, 11n, 13n]));
    const snap = await loadIndexTiles(client, P, specs, 4);
    assert.equal(snap.periodLength, 3_600n);
    const [tile, slice] = snap.tiles;
    assert.equal(tile?.latest?.period, 13n);
    assert.equal(tile?.latest?.value, 2_400_013n);
    assert.deepEqual(
      tile?.history.map((p) => p?.period ?? null),
      [10n, 11n, null, 13n],
    );
    assert.equal(calls.get('pointAt'), 3, 'periods outside the window are not read');
    assert.deepEqual(slice, { spec: specs[1], latest: null, history: [], official: null, publishedCount: 0 });
    // No sufficient period yet: no official value, whatever the latest point says.
    assert.equal(tile?.official, null);
    assert.equal(tile?.publishedCount, 4);
  });

  it('reads the official value with the point of its period, inside or before the history window', async () => {
    const inside = indexState([10n, 11n, 12n, 13n]);
    inside.index.official.set(KEY, { value: 2_400_011n, period: 11n });
    const a = await loadIndexTiles(fakeClient(inside).client, P, specs, 4);
    assert.deepEqual([a.tiles[0]?.official?.value, a.tiles[0]?.official?.period, a.tiles[0]?.official?.point.publishedAt], [2_400_011n, 11n, 1_011n]);

    // The official period ended long before the window: its point is read on its own.
    const before = indexState([2n, 10n, 11n, 12n, 13n]);
    before.index.official.set(KEY, { value: 2_400_002n, period: 2n });
    const { client, calls } = fakeClient(before);
    const b = await loadIndexTiles(client, P, specs, 4);
    assert.deepEqual([b.tiles[0]?.official?.period, b.tiles[0]?.official?.point.period, b.tiles[0]?.latest?.period], [2n, 2n, 13n]);
    assert.equal(calls.get('pointAt'), 5, 'four in the window and the official period');
  });

  it('starts the history at the first published period inside the window', async () => {
    const { client } = fakeClient(indexState([10n, 11n, 13n]));
    const { tiles } = await loadIndexTiles(client, P, specs, 6);
    assert.deepEqual(
      tiles[0]?.history.map((p) => p?.period ?? null),
      [10n, 11n, null, 13n],
    );
  });

  it('handles a window that reaches before period zero', async () => {
    const { client } = fakeClient(indexState([0n, 1n]));
    const { tiles } = await loadIndexTiles(client, P, specs, 4);
    assert.deepEqual(
      tiles[0]?.history.map((p) => p?.period ?? null),
      [0n, 1n],
    );
  });

  it('shows the four DGT families and the slice family the seed labels', () => {
    assert.deepEqual(
      OVERVIEW_KEYS.map((k) => k.label),
      ['DGT.G1.USE.D2', 'DGT.G2.EUW.D2', 'DGT.G3.EUW.D1', 'DGT.G4.EUW.D0', 'SLICE.PTU.AZURE-OPENAI'],
    );
    assert.equal(OVERVIEW_KEYS[1]?.key, KEY);
    assert.equal(OVERVIEW_KEYS[4]?.key, SLICE);
  });
});

describe('providers and names', () => {
  const OUTSIDE = '0x00000000000000000000000000000000000000aa' as Address;
  function providerState(): ChainState {
    const s = emptyState({ number: 10n, timestamp: START });
    s.providers.push(
      { address: ADDR.brightwater, eligible: true, record: provider(ProviderKind.DataCenter, ProviderStatus.Qualified, encodeProviderMetadata({ name: 'Brightwater DC (H100)' })) },
      { address: ADDR.kestrel, eligible: true, record: provider(ProviderKind.DataCenter, ProviderStatus.Provisional, '') },
      { address: OUTSIDE, eligible: false, record: provider(ProviderKind.Local, ProviderStatus.Qualified, encodeProviderMetadata({ name: 'Outside Co' })) },
      { address: ADDR.lisbon, eligible: false, record: provider(ProviderKind.Local, ProviderStatus.Suspended, 'not metadata') },
    );
    return s;
  }

  it('lists every registered provider with its metadata name', async () => {
    const { client } = fakeClient(providerState());
    const list = await loadProviders(client, P);
    assert.deepEqual(
      list.map((p) => [p.address, p.name, p.status]),
      [
        [ADDR.brightwater, 'Brightwater DC (H100)', ProviderStatus.Qualified],
        [ADDR.kestrel, undefined, ProviderStatus.Provisional],
        [OUTSIDE, 'Outside Co', ProviderStatus.Qualified],
        [ADDR.lisbon, undefined, ProviderStatus.Suspended],
      ],
    );
    assert.equal(list[0]?.registeredAt, 1_000n);
  });

  it('prefers metadata names, and falls back to the seed names only on local chains', async () => {
    const { client } = fakeClient(providerState());
    const list = await loadProviders(client, P);
    const local = nameBook(31337, list);
    assert.equal(nameOf(local, 31337, ADDR.brightwater), 'Brightwater DC (H100)');
    assert.equal(nameOf(local, 31337, ADDR.kestrel.toUpperCase().replace('0X', '0x')), 'Kestrel Labs');
    assert.equal(nameOf(local, 31337, OUTSIDE), 'Outside Co');
    assert.equal(nameOf(local, 31337, ADDR.indie), 'Indie developer', 'non-providers too');
    const fuji = nameBook(43113, list);
    assert.equal(nameOf(fuji, 43113, ADDR.brightwater), 'Brightwater DC (H100)');
    assert.equal(nameOf(fuji, 43113, ADDR.kestrel), undefined);
    assert.equal(nameOf(fuji, 43113, ADDR.indie), undefined);
  });
});

describe('loadFund and loadToken', () => {
  it('reads the assurance fund totals', async () => {
    const s = emptyState({ number: 1n, timestamp: START });
    s.fund = { totalAssets: 49_999_630_000n, totalLevies: 12_340_000n, totalCovered: 1_000_000n };
    const { client } = fakeClient(s);
    assert.deepEqual(await loadFund(client, P), s.fund);
  });

  it('reads the settlement token and its faucet limit, or null without a faucet', async () => {
    const s = emptyState({ number: 1n, timestamp: START });
    const { client } = fakeClient(s);
    assert.deepEqual(await loadToken(client, CONTRACTS.USDC), { symbol: 'tUSDC', decimals: 6, faucetLimit: 10_000_000_000n });
    s.token = { symbol: 'USDC', decimals: 6, faucetLimit: null };
    assert.deepEqual(await loadToken(client, CONTRACTS.USDC), { symbol: 'USDC', decimals: 6, faucetLimit: null });
  });
});
