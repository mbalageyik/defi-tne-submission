/**
 * Chain reads behind the market pages. Plain async functions over a viem PublicClient (tests pass a
 * fake one); React Query hooks in queries.ts call them. Reads fan out with Promise.all, which the
 * transport turns into JSON-RPC batches (local) or Multicall3 calls (Fuji).
 */
import type { Address, Hex, PublicClient } from 'viem';
import {
  capacityExchangeAbi,
  capacityTokenAbi,
  computePriceIndexAbi,
  assuranceVaultAbi,
  deliveryOracleAbi,
  providerRegistryAbi,
  mockUsdcAbi,
  decodeProviderMetadata,
  indexKey,
  instrumentId,
  seriesTicker,
  sliceIndexKey,
  Source,
  type ExchangeParams,
  type Series,
} from '@tne/sdk';
import { buildBook, toBookOrder, type Book, type BookOrder } from './book.js';
import { optionalRead, readHead, type ChainHead } from './chainReads.js';
import { PRIMARY_PRICE_FLOOR_BPS, toReference, type ReferencePrice, type SellerCollateral } from './collateral.js';

export { loadToken, readHead, type ChainHead, type TokenInfo } from './chainReads.js';
import { blockTimestamps, readLogs, type EventLog } from './logs.js';
import { compareSeries, isOpenPhase, seriesPhase, type SellerSettlementState, type SeriesPhase } from './seriesState.js';
import { demoAccountOf } from './demoAccounts.js';
import type { DeployedProtocol } from './protocol.js';
import { isDemoChain } from './snapshot.js';

// ── Shared shapes ─────────────────────────────────────────────────────────────────────────────

export interface SeriesBookData {
  readonly primaryLots: bigint;
  readonly settledLots: bigint;
  readonly redeemedLots: bigint;
  readonly sellerCount: number;
  readonly settledSellers: number;
  readonly escrow: bigint;
  readonly buyerPool: bigint;
  readonly redeemedAmount: bigint;
  readonly finalized: boolean;
}

export interface TradeEvent {
  readonly seriesId: bigint;
  readonly orderId: bigint;
  readonly buyer: Address;
  readonly seller: Address;
  readonly source: number;
  readonly price: bigint;
  readonly lots: bigint;
  readonly notional: bigint;
  readonly buyerFee: bigint;
  readonly sellerFee: bigint;
  readonly blockNumber: bigint;
  readonly logIndex: number;
  readonly transactionHash: Hex;
}

/** CapacityExchange.params() with numeric fields normalized. */
export async function readParams(client: PublicClient, exchange: Address): Promise<ExchangeParams> {
  const p = await client.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'params' });
  return {
    primaryBuyerFeeBps: Number(p.primaryBuyerFeeBps),
    primarySellerFeeBps: Number(p.primarySellerFeeBps),
    resaleFeeBps: Number(p.resaleFeeBps),
    levyBps: Number(p.levyBps),
    collateralBpsLocal: Number(p.collateralBpsLocal),
    collateralBpsDataCenter: Number(p.collateralBpsDataCenter),
    adderAlphaBps: Number(p.adderAlphaBps),
    adderFloor: BigInt(p.adderFloor),
    reportGrace: BigInt(p.reportGrace),
    minCollateralLocal: BigInt(p.minCollateralLocal),
    minCollateralDataCenter: BigInt(p.minCollateralDataCenter),
  };
}

/** A CapacityToken.getSeries result with numeric fields normalized. */
export const toSeries = (s: {
  grade: number;
  region: number;
  dataClass: number;
  window: number;
  start: bigint;
  end: bigint;
  lotDTPM: number;
  minLots: number;
  tick: bigint;
  lotDTok: bigint;
  indexKey: Hex;
}): Series => ({
  grade: Number(s.grade),
  region: Number(s.region),
  dataClass: Number(s.dataClass),
  window: Number(s.window),
  start: BigInt(s.start),
  end: BigInt(s.end),
  lotDTPM: Number(s.lotDTPM),
  minLots: Number(s.minLots),
  tick: BigInt(s.tick),
  lotDTok: BigInt(s.lotDTok),
  indexKey: s.indexKey,
});

/** A CapacityExchange.seriesBook result with numeric fields normalized. */
export const toBookData = (b: {
  primaryLots: bigint;
  settledLots: bigint;
  redeemedLots: bigint;
  sellerCount: number;
  settledSellers: number;
  escrow: bigint;
  buyerPool: bigint;
  redeemedAmount: bigint;
  finalized: boolean;
}): SeriesBookData => ({
  primaryLots: BigInt(b.primaryLots),
  settledLots: BigInt(b.settledLots),
  redeemedLots: BigInt(b.redeemedLots),
  sellerCount: Number(b.sellerCount),
  settledSellers: Number(b.settledSellers),
  escrow: BigInt(b.escrow),
  buyerPool: BigInt(b.buyerPool),
  redeemedAmount: BigInt(b.redeemedAmount),
  finalized: b.finalized,
});

/** Every CapacityExchange Trade event so far (incrementally cached), oldest first. */
export async function readTrades(client: PublicClient, protocol: DeployedProtocol, toBlock: bigint): Promise<TradeEvent[]> {
  const logs = await readLogs(client as never, {
    chainId: protocol.chainId,
    address: protocol.addresses.exchange,
    abi: capacityExchangeAbi,
    eventNames: ['Trade'],
    fromBlock: protocol.fromBlock,
    toBlock,
  });
  return logs.map(toTrade);
}

function toTrade(log: EventLog): TradeEvent {
  const a = log.args;
  return {
    seriesId: a['seriesId'] as bigint,
    orderId: a['orderId'] as bigint,
    buyer: a['buyer'] as Address,
    seller: a['seller'] as Address,
    source: Number(a['source']),
    price: BigInt(a['price'] as bigint),
    lots: BigInt(a['lots'] as bigint),
    notional: a['notional'] as bigint,
    buyerFee: a['buyerFee'] as bigint,
    sellerFee: a['sellerFee'] as bigint,
    blockNumber: log.blockNumber,
    logIndex: log.logIndex,
    transactionHash: log.transactionHash,
  };
}

/** Ids read per activeOrderIdsPage call. */
export const ORDER_PAGE_SIZE = 100n;

/**
 * Ids of a series' resting orders, in pages (activeOrderCount, then activeOrderIdsPage: bounded calls
 * whatever the book's size, security review C8); a deployment from before the paged views answers
 * activeOrderIds in one call instead.
 */
export async function readActiveOrderIds(client: PublicClient, exchange: Address, seriesId: bigint, pageSize: bigint = ORDER_PAGE_SIZE): Promise<readonly bigint[]> {
  const count = await optionalRead(client.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'activeOrderCount', args: [seriesId] }));
  if (count === undefined) return client.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'activeOrderIds', args: [seriesId] });
  const pages = await Promise.all(
    Array.from({ length: Number((BigInt(count) + pageSize - 1n) / pageSize) }, (_, i) =>
      client.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'activeOrderIdsPage', args: [seriesId, BigInt(i) * pageSize, pageSize] }),
    ),
  );
  // a fill between two pages can move an id from one page into another already read: read each once
  return [...new Set(pages.flat())];
}

/** Resting orders of a series, as a book. */
export async function readBook(client: PublicClient, exchange: Address, seriesId: bigint): Promise<{ book: Book; orders: BookOrder[] }> {
  const ids = await readActiveOrderIds(client, exchange, seriesId);
  const orders = await Promise.all(
    ids.map(async (id) =>
      toBookOrder(id, await client.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'getOrder', args: [id] })),
    ),
  );
  return { book: buildBook(orders), orders };
}

export interface SellerRecord {
  readonly seller: Address;
  readonly lots: bigint;
  readonly settled: boolean;
  readonly defaulted: boolean;
  readonly deliveredBps: number;
  readonly notional: bigint;
  readonly sellerPayout: bigint;
  readonly refund: bigint;
  readonly imbalance: bigint;
  readonly collateralSlashed: bigint;
  readonly vaultCovered: bigint;
  readonly report:
    | { readonly deliveredBps: number; readonly spotPrice: bigint; readonly servedDTok: bigint; readonly evidenceHash: Hex }
    | undefined;
}

/** Sellers of a series with their positions and delivery reports. */
export async function readSellers(client: PublicClient, protocol: DeployedProtocol, seriesId: bigint): Promise<SellerRecord[]> {
  const { exchange, oracle } = protocol.addresses;
  const sellers = await client.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'sellersOf', args: [seriesId] });
  return Promise.all(
    sellers.map(async (seller) => {
      const [p, [exists, r]] = await Promise.all([
        client.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'positionOf', args: [seriesId, seller] }),
        client.readContract({ address: oracle, abi: deliveryOracleAbi, functionName: 'getReport', args: [seriesId, seller] }),
      ]);
      return {
        seller,
        lots: BigInt(p.lots),
        settled: p.settled,
        defaulted: p.defaulted,
        deliveredBps: Number(p.deliveredBps),
        notional: BigInt(p.notional),
        sellerPayout: BigInt(p.sellerPayout),
        refund: BigInt(p.refund),
        imbalance: BigInt(p.imbalance),
        collateralSlashed: BigInt(p.collateralSlashed),
        vaultCovered: BigInt(p.vaultCovered),
        report: exists
          ? { deliveredBps: Number(r.deliveredBps), spotPrice: BigInt(r.spotPrice), servedDTok: BigInt(r.servedDTok), evidenceHash: r.evidenceHash }
          : undefined,
      };
    }),
  );
}

// ── Market snapshot (Markets, Overview) ───────────────────────────────────────────────────────

export interface SeriesRow {
  readonly id: bigint;
  readonly series: Series;
  readonly ticker: string;
  readonly book: SeriesBookData;
  readonly phase: SeriesPhase;
  /**
   * Best resting prices that can be taken; null when that side is empty or the series no longer trades.
   * While the series delivers the best ask is the best resale ask (primary asks closed at delivery start).
   */
  readonly bestBid: bigint | null;
  readonly bestAsk: bigint | null;
  readonly lastPrint: { readonly price: bigint; readonly blockNumber: bigint } | null;
  /** The trade before the last one, for the change of the last print; null with fewer than two trades. */
  readonly previousPrint?: { readonly price: bigint } | null | undefined;
  readonly volumeLots: bigint;
  readonly volumeNotional: bigint;
  readonly trades: number;
}

export interface MarketTotals {
  readonly series: number;
  readonly open: number;
  /** Units minted in series not yet finalized. */
  readonly openInterestLots: bigint;
  /** Buyer cash escrowed against unsettled obligations. */
  readonly escrow: bigint;
  readonly notionalTraded: bigint;
  readonly volumeLots: bigint;
  readonly trades: number;
}

export interface MarketSnapshot {
  readonly head: ChainHead;
  /** Chain time the phases were computed at. */
  readonly now: bigint;
  readonly params: ExchangeParams;
  readonly rows: readonly SeriesRow[];
  readonly totals: MarketTotals;
}

/**
 * Every listed series with its state, best prices, last print and volume. `now` maps the head to the
 * chain-time estimate (the chain clock); it defaults to the head's timestamp.
 */
export async function loadMarket(
  client: PublicClient,
  protocol: DeployedProtocol,
  now: (head: ChainHead) => bigint = (h) => h.timestamp,
): Promise<MarketSnapshot> {
  const { exchange, token } = protocol.addresses;
  const head = await readHead(client);
  const t = now(head);
  const [count, params, trades] = await Promise.all([
    client.readContract({ address: token, abi: capacityTokenAbi, functionName: 'seriesCount' }),
    readParams(client, exchange),
    readTrades(client, protocol, head.number),
  ]);
  const ids = Array.from({ length: Number(count) }, (_, i) => BigInt(i + 1));
  const base = await Promise.all(
    ids.map(async (id) => {
      const [s, b] = await Promise.all([
        client.readContract({ address: token, abi: capacityTokenAbi, functionName: 'getSeries', args: [id] }),
        client.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'seriesBook', args: [id] }),
      ]);
      return { id, series: toSeries(s), book: toBookData(b) };
    }),
  );

  const stats = new Map<bigint, { lots: bigint; notional: bigint; trades: number; last: TradeEvent | undefined; previous: TradeEvent | undefined }>();
  for (const tr of trades) {
    const s = stats.get(tr.seriesId) ?? { lots: 0n, notional: 0n, trades: 0, last: undefined, previous: undefined };
    stats.set(tr.seriesId, { lots: s.lots + tr.lots, notional: s.notional + tr.notional, trades: s.trades + 1, last: tr, previous: s.last });
  }

  const rows = await Promise.all(
    base.map(async ({ id, series, book }): Promise<SeriesRow> => {
      let sellers: SellerSettlementState[] | undefined;
      const ended = t >= series.end;
      if (ended && !book.finalized && book.sellerCount > 0 && t < series.end + params.reportGrace) {
        sellers = (await readSellers(client, protocol, id)).map((r) => ({ settled: r.settled, hasReport: r.report !== undefined }));
      }
      const phase = seriesPhase({
        start: series.start,
        end: series.end,
        now: t,
        finalized: book.finalized,
        sellerCount: book.sellerCount,
        reportGrace: params.reportGrace,
        sellers,
      });
      let bestBid: bigint | null = null;
      let bestAsk: bigint | null = null;
      if (phase === 'trading' || phase === 'delivering') {
        const { book: orders } = await readBook(client, exchange, id);
        bestBid = orders.bestBid?.price ?? null;
        // primary asks close at delivery start: while a series delivers, its best ask is the best resale ask
        bestAsk = (phase === 'delivering' ? orders.asks.find((o) => o.source === Source.Resale) : orders.bestAsk)?.price ?? null;
      }
      const st = stats.get(id);
      return {
        id,
        series,
        ticker: seriesTicker(series),
        book,
        phase,
        bestBid,
        bestAsk,
        lastPrint: st?.last ? { price: st.last.price, blockNumber: st.last.blockNumber } : null,
        previousPrint: st?.previous ? { price: st.previous.price } : null,
        volumeLots: st?.lots ?? 0n,
        volumeNotional: st?.notional ?? 0n,
        trades: st?.trades ?? 0,
      };
    }),
  );
  rows.sort((a, b) => compareSeries({ ...a, start: a.series.start, end: a.series.end }, { ...b, start: b.series.start, end: b.series.end }));

  const totals: MarketTotals = {
    series: rows.length,
    open: rows.filter((r) => isOpenPhase(r.phase)).length,
    openInterestLots: rows.filter((r) => !r.book.finalized).reduce((s, r) => s + r.book.primaryLots, 0n),
    escrow: rows.reduce((s, r) => s + r.book.escrow, 0n),
    notionalTraded: trades.reduce((s, tr) => s + tr.notional, 0n),
    volumeLots: trades.reduce((s, tr) => s + tr.lots, 0n),
    trades: trades.length,
  };
  return { head, now: t, params, rows, totals };
}

// ── Index tiles (Overview) ─────────────────────────────────────────────────────────────────────

export interface IndexPointData {
  readonly period: bigint;
  readonly value: bigint;
  readonly vwap: bigint;
  readonly publishedAt: bigint;
  readonly n: number;
  readonly pairs: number;
  readonly flags: number;
  readonly volume: bigint;
}

export interface IndexKeySpec {
  readonly label: string;
  readonly key: Hex;
  readonly kind: 'dgt' | 'slice';
}

/** The keys the seed labels (SPEC §9) and the Overview shows: four DGT families and one slice family. */
export const OVERVIEW_KEYS: readonly IndexKeySpec[] = [
  { label: 'DGT.G1.USE.D2', key: indexKey(1, 0, 2), kind: 'dgt' },
  { label: 'DGT.G2.EUW.D2', key: indexKey(2, 1, 2), kind: 'dgt' },
  { label: 'DGT.G3.EUW.D1', key: indexKey(3, 1, 1), kind: 'dgt' },
  { label: 'DGT.G4.EUW.D0', key: indexKey(4, 1, 0), kind: 'dgt' },
  { label: 'SLICE.PTU.AZURE-OPENAI', key: sliceIndexKey(instrumentId('PTU.AZURE-OPENAI')), kind: 'slice' },
];

/**
 * A key's official value: the value of its last sufficient period (or of an outlier hold the
 * administrator released), with the published point of that period, whose n, pairs and volume are
 * the data behind the value. Later insufficient periods carry this value forward.
 */
export interface OfficialValue {
  readonly value: bigint;
  readonly period: bigint;
  readonly point: IndexPointData;
}

export interface IndexTile {
  readonly spec: IndexKeySpec;
  /** Latest published point, or null when none has been published. */
  readonly latest: IndexPointData | null;
  /** Up to `historyLength` latest periods, oldest first; null where a period was not published. */
  readonly history: readonly (IndexPointData | null)[];
  /** The official value, or null when no period of the key has been sufficient yet. */
  readonly official: OfficialValue | null;
  /** Periods published so far. */
  readonly publishedCount: number;
}

export interface IndexSnapshot {
  readonly head: ChainHead;
  readonly periodLength: bigint;
  readonly tiles: readonly IndexTile[];
}

/** An IComputePriceIndex IndexPoint with numeric fields normalized. */
export const toPoint = (p: {
  period: bigint;
  value: bigint;
  vwap: bigint;
  publishedAt: bigint;
  n: number;
  pairs: number;
  flags: number;
  volume: bigint;
}): IndexPointData => ({
  period: BigInt(p.period),
  value: BigInt(p.value),
  vwap: BigInt(p.vwap),
  publishedAt: BigInt(p.publishedAt),
  n: Number(p.n),
  pairs: Number(p.pairs),
  flags: Number(p.flags),
  volume: BigInt(p.volume),
});

/** keyInfo's official value with the point of its period (from `known` when it holds it); null before the first. */
export async function readOfficial(
  client: PublicClient,
  index: Address,
  key: Hex,
  info: { readonly officialValue: bigint | number; readonly officialPeriod: bigint | number },
  known: readonly (IndexPointData | null)[] = [],
): Promise<OfficialValue | null> {
  const value = BigInt(info.officialValue);
  if (value === 0n) return null;
  const period = BigInt(info.officialPeriod);
  const point =
    known.find((p) => p !== null && p.period === period) ??
    toPoint(await client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'pointAt', args: [key, period] }));
  return { value, period, point };
}

/** Latest point, recent history and official value of each key in `keys`. */
export async function loadIndexTiles(
  client: PublicClient,
  protocol: DeployedProtocol,
  keys: readonly IndexKeySpec[] = OVERVIEW_KEYS,
  historyLength = 48,
): Promise<IndexSnapshot> {
  const index = protocol.addresses.index;
  const [head, periodLength] = await Promise.all([
    readHead(client),
    client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'periodLength' }),
  ]);
  const tiles = await Promise.all(
    keys.map(async (spec): Promise<IndexTile> => {
      const [periods, info] = await Promise.all([
        client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'publishedPeriods', args: [spec.key] }),
        client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'keyInfo', args: [spec.key] }),
      ]);
      if (periods.length === 0) return { spec, latest: null, history: [], official: null, publishedCount: 0 };
      const last = BigInt(periods[periods.length - 1]!);
      const first = last - BigInt(historyLength) + 1n;
      const published = new Set(periods.map((p) => BigInt(p)).filter((p) => p >= first));
      const history = await Promise.all(
        Array.from({ length: historyLength }, (_, i) => first + BigInt(i)).map(async (period) =>
          period >= 0n && published.has(period)
            ? toPoint(await client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'pointAt', args: [spec.key, period] }))
            : null,
        ),
      );
      const firstPublished = history.findIndex((p) => p !== null);
      const official = await readOfficial(client, index, spec.key, info, history);
      return { spec, latest: history[history.length - 1] ?? null, history: history.slice(firstPublished), official, publishedCount: periods.length };
    }),
  );
  return { head, periodLength: BigInt(periodLength), tiles };
}

// ── Providers and names ─────────────────────────────────────────────────────────────────────────

export interface ProviderRecord {
  readonly address: Address;
  readonly name: string | undefined;
  readonly kind: number;
  readonly status: number;
  readonly track: number;
  readonly grade: number;
  readonly region: number;
  readonly dataClass: number;
  readonly registeredAt: bigint;
  /** The metadata's hardware text ("H100 cluster, Frankfurt"), where the map reads the city from. */
  readonly hardware?: string | undefined;
  /** The metadata's model ids. */
  readonly models?: readonly string[] | undefined;
}

/** Every registered provider with its decoded metadata name (and hardware and models, when the metadata has them). */
export async function loadProviders(client: PublicClient, protocol: DeployedProtocol): Promise<ProviderRecord[]> {
  const registry = protocol.addresses.registry;
  const count = await client.readContract({ address: registry, abi: providerRegistryAbi, functionName: 'providerCount' });
  const addresses = await Promise.all(
    Array.from({ length: Number(count) }, (_, i) =>
      client.readContract({ address: registry, abi: providerRegistryAbi, functionName: 'providerAt', args: [BigInt(i)] }),
    ),
  );
  return Promise.all(
    addresses.map(async (address) => {
      const p = await client.readContract({ address: registry, abi: providerRegistryAbi, functionName: 'getProvider', args: [address] });
      const meta = decodeProviderMetadata(p.metadataURI);
      return {
        address,
        name: meta?.name,
        ...(meta?.hardware ? { hardware: meta.hardware } : {}),
        ...(meta?.models ? { models: meta.models } : {}),
        kind: Number(p.kind),
        status: Number(p.status),
        track: Number(p.track),
        grade: Number(p.grade),
        region: Number(p.region),
        dataClass: Number(p.dataClass),
        registeredAt: BigInt(p.registeredAt),
      };
    }),
  );
}

/**
 * Display names by lowercase address: registry metadata names first, then (local chains and the Demo
 * snapshot of one) the seed's demo names. Everything else renders as a short address.
 */
export function nameBook(chainId: number, providers: readonly ProviderRecord[]): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  if (isDemoChain(chainId)) {
    for (const p of providers) {
      const demo = demoAccountOf(p.address);
      if (demo) names.set(p.address.toLowerCase(), demo.name);
    }
  }
  for (const p of providers) if (p.name) names.set(p.address.toLowerCase(), p.name);
  return names;
}

/** The display name of `address`: provider metadata, demo account (local chains, the Demo snapshot), or undefined. */
export function nameOf(names: ReadonlyMap<string, string>, chainId: number, address: string): string | undefined {
  return names.get(address.toLowerCase()) ?? (isDemoChain(chainId) ? demoAccountOf(address)?.name : undefined);
}

// ── Assurance fund (Overview) ───────────────────────────────────────────────────────────────────

export interface FundSnapshot {
  readonly totalAssets: bigint;
  readonly totalLevies: bigint;
  readonly totalCovered: bigint;
}

export async function loadFund(client: PublicClient, protocol: DeployedProtocol): Promise<FundSnapshot> {
  const vault = protocol.addresses.vault;
  const [totalAssets, totalLevies, totalCovered] = await Promise.all([
    client.readContract({ address: vault, abi: assuranceVaultAbi, functionName: 'totalAssets' }),
    client.readContract({ address: vault, abi: assuranceVaultAbi, functionName: 'totalLevies' }),
    client.readContract({ address: vault, abi: assuranceVaultAbi, functionName: 'totalCovered' }),
  ]);
  return { totalAssets, totalLevies, totalCovered };
}

// ── One series (Series page) ─────────────────────────────────────────────────────────────────────

export interface TradeRow extends TradeEvent {
  readonly timestamp: bigint;
}

export interface AccountView {
  readonly address: Address;
  readonly balance: bigint;
  readonly allowance: bigint;
  readonly units: bigint;
  readonly approvedForAll: boolean;
  readonly eligible: boolean;
  readonly provider: { readonly kind: number; readonly status: number; readonly grade: number; readonly region: number; readonly dataClass: number } | undefined;
  /** `exposure` is 0 on a deployment without exposureOf (before the default-exposure rule). */
  readonly collateral: SellerCollateral;
}

export interface SeriesDetail {
  readonly head: ChainHead;
  readonly now: bigint;
  readonly id: bigint;
  readonly series: Series;
  readonly ticker: string;
  readonly book: SeriesBookData;
  readonly params: ExchangeParams;
  readonly paused: boolean;
  readonly phase: SeriesPhase;
  readonly orders: Book;
  readonly sellers: readonly SellerRecord[];
  /** Newest first, at most `tradeLimit`. */
  readonly trades: readonly TradeRow[];
  readonly tradeCount: number;
  readonly volumeLots: bigint;
  readonly volumeNotional: bigint;
  /** When each seller's delivery report was finalized (lowercase seller -> unix seconds). */
  readonly reportTimes: ReadonlyMap<string, bigint>;
  readonly account: AccountView | undefined;
  /**
   * The reference price primary trades of this series' key are checked against; undefined on a
   * deployment without referencePrice (before the primary price floor).
   */
  readonly reference: ReferencePrice | undefined;
  /** Collateral of each maker of a resting primary ask (lowercase address); empty without the exposure rule. */
  readonly makers: ReadonlyMap<string, SellerCollateral>;
}

/** collateralOf and exposureOf of a seller (exposure 0 where the deployment has no exposureOf). */
export async function readSellerCollateral(client: PublicClient, exchange: Address, seller: Address): Promise<SellerCollateral & { readonly exposureKnown: boolean }> {
  const [c, exposure] = await Promise.all([
    client.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'collateralOf', args: [seller] }),
    optionalRead(client.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'exposureOf', args: [seller] })),
  ]);
  return { deposited: c[0], required: c[1], openNotional: c[2], exposure: exposure ?? 0n, exposureKnown: exposure !== undefined };
}

/**
 * The reference price of `key` (CapacityExchange.referencePrice, labelled by whether the index has a
 * value); undefined on a deployment without it.
 */
export async function readReference(client: PublicClient, protocol: DeployedProtocol, key: Hex): Promise<ReferencePrice | undefined> {
  const { exchange, index } = protocol.addresses;
  const [price, floorBps, latest] = await Promise.all([
    optionalRead(client.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'referencePrice', args: [key] })),
    optionalRead(client.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'PRIMARY_PRICE_FLOOR_BPS' })),
    optionalRead(client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'latest', args: [key] })),
  ]);
  if (price === undefined) return undefined;
  return toReference(BigInt(price), latest ? BigInt(latest.value) : 0n, floorBps !== undefined ? BigInt(floorBps) : PRIMARY_PRICE_FLOOR_BPS);
}

export class SeriesNotFoundError extends Error {
  constructor(readonly seriesId: bigint) {
    super(`series ${seriesId} does not exist`);
    this.name = 'SeriesNotFoundError';
  }
}

/** Everything the Series page shows, for `account` when one is connected. */
export async function loadSeriesDetail(
  client: PublicClient,
  protocol: DeployedProtocol,
  seriesId: bigint,
  account: Address | undefined,
  now: (head: ChainHead) => bigint = (h) => h.timestamp,
  tradeLimit = 50,
): Promise<SeriesDetail> {
  const { exchange, token, usdc, registry } = protocol.addresses;
  const head = await readHead(client);
  const t = now(head);
  const exists = await client.readContract({ address: token, abi: capacityTokenAbi, functionName: 'exists', args: [seriesId] });
  if (!exists) throw new SeriesNotFoundError(seriesId);

  const [rawSeries, rawBook, params, paused, { book: orders }, sellers, allTrades] = await Promise.all([
    client.readContract({ address: token, abi: capacityTokenAbi, functionName: 'getSeries', args: [seriesId] }),
    client.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'seriesBook', args: [seriesId] }),
    readParams(client, exchange),
    client.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'paused' }),
    readBook(client, exchange, seriesId),
    readSellers(client, protocol, seriesId),
    readTrades(client, protocol, head.number),
  ]);
  const series = toSeries(rawSeries);
  const book = toBookData(rawBook);
  const phase = seriesPhase({
    start: series.start,
    end: series.end,
    now: t,
    finalized: book.finalized,
    sellerCount: book.sellerCount,
    reportGrace: params.reportGrace,
    sellers: sellers.map((s) => ({ settled: s.settled, hasReport: s.report !== undefined })),
  });

  const seriesTrades = allTrades.filter((tr) => tr.seriesId === seriesId);
  const recent = seriesTrades.slice(-tradeLimit).reverse();
  const reportLogs =
    sellers.some((s) => s.report !== undefined)
      ? (
          await readLogs(client as never, {
            chainId: protocol.chainId,
            address: protocol.addresses.oracle,
            abi: deliveryOracleAbi,
            eventNames: ['ReportFinalized'],
            fromBlock: protocol.fromBlock,
            toBlock: head.number,
          })
        ).filter((l) => l.args['seriesId'] === seriesId)
      : [];
  const times = await blockTimestamps(client as never, protocol.chainId, [
    ...recent.map((tr) => tr.blockNumber),
    ...reportLogs.map((l) => l.blockNumber),
  ]);
  const trades = recent.map((tr) => ({ ...tr, timestamp: times.get(tr.blockNumber) ?? 0n }));
  const reportTimes = new Map(reportLogs.map((l) => [String(l.args['seller']).toLowerCase(), times.get(l.blockNumber) ?? 0n] as const));

  // primary trades: the key's reference price and, where the deployment has the exposure rule, the
  // collateral of every maker of a resting primary ask (a maker that cannot be read is left out)
  const reference = await readReference(client, protocol, series.indexKey);
  const makerAddresses = reference ? ([...new Set(orders.asks.filter((o) => o.source === Source.Primary).map((o) => o.maker.toLowerCase()))] as Address[]) : [];
  const makerCollateral = await Promise.all(makerAddresses.map((m) => optionalRead(readSellerCollateral(client, exchange, m))));
  const makers = new Map(makerCollateral.flatMap((c, i) => (c?.exposureKnown ? [[makerAddresses[i]!, c] as const] : [])));

  let accountView: AccountView | undefined;
  if (account) {
    const [balance, allowance, units, approvedForAll, eligible, provider, collateral] = await Promise.all([
      client.readContract({ address: usdc, abi: mockUsdcAbi, functionName: 'balanceOf', args: [account] }),
      client.readContract({ address: usdc, abi: mockUsdcAbi, functionName: 'allowance', args: [account, exchange] }),
      client.readContract({ address: token, abi: capacityTokenAbi, functionName: 'balanceOf', args: [account, seriesId] }),
      client.readContract({ address: token, abi: capacityTokenAbi, functionName: 'isApprovedForAll', args: [account, exchange] }),
      client.readContract({
        address: registry,
        abi: providerRegistryAbi,
        functionName: 'isEligible',
        args: [account, series.grade, series.region, series.dataClass],
      }),
      client.readContract({ address: registry, abi: providerRegistryAbi, functionName: 'getProvider', args: [account] }),
      readSellerCollateral(client, exchange, account),
    ]);
    accountView = {
      address: account,
      balance,
      allowance,
      units,
      approvedForAll,
      eligible,
      provider:
        Number(provider.status) === 0
          ? undefined
          : {
              kind: Number(provider.kind),
              status: Number(provider.status),
              grade: Number(provider.grade),
              region: Number(provider.region),
              dataClass: Number(provider.dataClass),
            },
      collateral: { deposited: collateral.deposited, required: collateral.required, openNotional: collateral.openNotional, exposure: collateral.exposure },
    };
  }

  return {
    head,
    now: t,
    id: seriesId,
    series,
    ticker: seriesTicker(series),
    book,
    params,
    paused,
    phase,
    orders,
    sellers,
    trades,
    tradeCount: seriesTrades.length,
    volumeLots: seriesTrades.reduce((s, tr) => s + tr.lots, 0n),
    volumeNotional: seriesTrades.reduce((s, tr) => s + tr.notional, 0n),
    reportTimes,
    account: accountView,
    reference,
    makers,
  };
}
