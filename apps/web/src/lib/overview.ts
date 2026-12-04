/**
 * The Overview's loaders and helpers (docs/DESIGN.md §4.1): notional per hour of chain time, the open
 * series with the most resting lots, the one finalized series the page follows from listing to
 * settlement (with ALL of its trades, its reports and its settlement), and the providers as the hero
 * map draws them, live when they printed in the current index period or deliver now. Loaders are plain
 * async functions over a viem PublicClient (tests pass a fake one); the helpers are pure.
 */
import type { Address, Hex, PublicClient } from 'viem';
import {
  capacityExchangeAbi,
  capacityTokenAbi,
  computePriceIndexAbi,
  deliveryOracleAbi,
  formatDTok,
  GRADE_INFO,
  IndexFlag,
  keyLabel,
  PRICE_UNIT,
  ProviderKind,
  ProviderStatus,
  REGION_INFO,
  Source,
  type Series,
} from '@tne/sdk';
import type { BoardRow } from '../components/atlas/IndexBoard.js';
import type { MapProvider } from '../components/atlas/heroLayout.js';
import type { Book } from './book.js';
import { readHead, type ChainHead } from './chainReads.js';
import { moneyText, priceText, sliceValueText } from './format.js';
import type { GatewayProviders } from './gateway.js';
import { parsePlace } from './geo.js';
import { indexHeadline, officialCaption } from './headline.js';
import { blockTimestamps, readLogs, type EventLog } from './logs.js';
import { readBook, readSellers, readTrades, type IndexPointData, type IndexSnapshot, type IndexTile, type ProviderRecord, type SellerRecord, type SeriesRow, type TradeEvent } from './market.js';
import type { DeployedProtocol } from './protocol.js';
import { keyHref } from './routes.js';

const HOUR = 3_600n;

/** Settlement-token base units (6 decimals) as dollars, for charts. */
export const dollars = (amount: bigint): number => Number(amount) / 1e6;

/** A DGT price in base units as a number ($/M dTok), for charts. */
export const priceNumber = (price: bigint): number => Number(price) / 1e6;

/** The display name of an address: provider metadata, demo name (local chains, the Demo snapshot), else a short address. */
export function displayName(names: ReadonlyMap<string, string>, address: string): string {
  return names.get(address.toLowerCase()) ?? `${address.slice(0, 6)}…${address.slice(-4)}`;
}

// ── Notional per hour ──────────────────────────────────────────────────────────────────────────

export interface TimedTrade extends TradeEvent {
  /** Block time (unix seconds, chain time). */
  readonly timestamp: bigint;
}

export interface HourBucket {
  /** Start of the hour (unix seconds, chain time). */
  readonly t: number;
  /** Notional traded in the hour, in dollars of the settlement token. */
  readonly value: number;
  readonly trades: number;
}

/** The start of the hour `t` falls in. */
export const hourOf = (t: bigint): bigint => t - (((t % HOUR) + HOUR) % HOUR);

/**
 * One bucket per hour of chain time, the oldest first, ending with the hour in progress (the one `now`
 * falls in): the notional of every trade in it, primary and resale. Trades outside the window are left out.
 */
export function hourlyNotional(trades: readonly Pick<TimedTrade, 'notional' | 'timestamp'>[], now: bigint, hours = 24): HourBucket[] {
  const current = hourOf(now);
  const first = current - BigInt(hours - 1) * HOUR;
  const sums = Array.from({ length: hours }, () => ({ notional: 0n, trades: 0 }));
  for (const tr of trades) {
    if (tr.timestamp < first || tr.timestamp >= current + HOUR) continue;
    const b = sums[Number((tr.timestamp - first) / HOUR)]!;
    b.notional += tr.notional;
    b.trades += 1;
  }
  return sums.map((s, i) => ({ t: Number(first + BigInt(i) * HOUR), value: dollars(s.notional), trades: s.trades }));
}

/**
 * Block times of the newest trades back to `since`: blocks are read newest first, a batch at a time,
 * and the walk stops at the first batch that reaches before `since` (blocks are in time order).
 */
export async function recentTrades(client: Pick<PublicClient, 'getBlock'>, chainId: number, trades: readonly TradeEvent[], since: bigint, batch = 24): Promise<TimedTrade[]> {
  const blocks = [...new Set(trades.map((t) => t.blockNumber))].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  const times = new Map<bigint, bigint>();
  for (let i = 0; i < blocks.length; i += batch) {
    const part = blocks.slice(i, i + batch);
    const got = await blockTimestamps(client as never, chainId, part);
    for (const [b, t] of got) times.set(b, t);
    if (part.some((b) => (times.get(b) ?? 0n) < since)) break;
  }
  return trades.flatMap((t) => {
    const timestamp = times.get(t.blockNumber);
    return timestamp !== undefined && timestamp >= since ? [{ ...t, timestamp }] : [];
  });
}

export interface HourlyActivity {
  readonly head: ChainHead;
  /** Chain time of the read. */
  readonly now: bigint;
  readonly buckets: readonly HourBucket[];
  /** Trades in the window. */
  readonly trades: number;
}

/** Notional per hour over the last `hours` hours of chain time. */
export async function loadHourly(client: PublicClient, protocol: DeployedProtocol, now: (head: ChainHead) => bigint = (h) => h.timestamp, hours = 24): Promise<HourlyActivity> {
  const head = await readHead(client);
  const t = now(head);
  const since = hourOf(t) - BigInt(hours - 1) * HOUR;
  const trades = await readTrades(client, protocol, head.number);
  const recent = await recentTrades(client, protocol.chainId, trades, since);
  return { head, now: t, buckets: hourlyNotional(recent, t, hours), trades: recent.length };
}

// ── The busiest book ───────────────────────────────────────────────────────────────────────────

export interface BusiestBook {
  readonly row: SeriesRow;
  readonly book: Book;
  /** The chain head the books were read at (the figure's provenance). */
  readonly head?: ChainHead | undefined;
}

/** Of the series that trade now, the one with the most resting lots (the sooner start on a tie); null when no book has any. */
export function pickBusiest(books: readonly BusiestBook[]): BusiestBook | null {
  let best: BusiestBook | null = null;
  for (const b of books) {
    const lots = b.book.askLots + b.book.bidLots;
    if (lots === 0n) continue;
    if (!best) {
      best = b;
      continue;
    }
    const bestLots = best.book.askLots + best.book.bidLots;
    if (lots > bestLots || (lots === bestLots && b.row.series.start < best.row.series.start)) best = b;
  }
  return best;
}

/** The open series (trading or delivering) with the most resting lots, with its book. */
export async function loadBusiestBook(client: PublicClient, protocol: DeployedProtocol, rows: readonly SeriesRow[]): Promise<BusiestBook | null> {
  const open = rows.filter((r) => r.phase === 'trading' || r.phase === 'delivering');
  const head = await readHead(client);
  const books = await Promise.all(open.map(async (row) => ({ row, book: (await readBook(client, protocol.addresses.exchange, row.id)).book })));
  const busiest = pickBusiest(books);
  return busiest ? { ...busiest, head } : null;
}

/** Resting orders as depth levels (price in $/M dTok, remaining lots). */
export function depthLevels(book: Book): { bids: { price: number; lots: number }[]; asks: { price: number; lots: number }[] } {
  return {
    bids: book.bids.map((o) => ({ price: priceNumber(o.price), lots: Number(o.remaining) })),
    asks: book.asks.map((o) => ({ price: priceNumber(o.price), lots: Number(o.remaining) })),
  };
}

// ── One series, start to finish ────────────────────────────────────────────────────────────────

/**
 * Which rule picked the story's series (the dek says it): `partial`, the latest series a seller delivered
 * only part of (something metered, less than was sold); `shortfall`, the latest that settled short in
 * any way (nothing delivered, or a default); `latest`, the latest that settled.
 */
export type StoryRule = 'partial' | 'shortfall' | 'latest';

/** Ids of the series in which some seller settled short (delivered below 100%, or defaulted). */
export function shortSeries(settled: readonly EventLog[]): Set<bigint> {
  const out = new Set<bigint>();
  for (const l of settled) {
    if (l.eventName !== 'SellerSettled') continue;
    if (Number(l.args['deliveredBps']) < 10_000 || l.args['defaulted'] === true) out.add(l.args['seriesId'] as bigint);
  }
  return out;
}

/** Ids of the series in which some seller delivered part of what it sold: more than nothing, less than all. */
export function partialSeries(settled: readonly EventLog[]): Set<bigint> {
  const out = new Set<bigint>();
  for (const l of settled) {
    if (l.eventName !== 'SellerSettled' || l.args['defaulted'] === true) continue;
    const bps = Number(l.args['deliveredBps']);
    if (bps > 0 && bps < 10_000) out.add(l.args['seriesId'] as bigint);
  }
  return out;
}

/**
 * The series the Overview follows: the latest finalized series a seller delivered part of (the meter,
 * the refund and the imbalance all show), else the latest that settled short in any way, else the
 * latest finalized one; "latest" is the later delivery end (the higher id on a tie). Series nobody
 * bought are left out. Null when nothing has settled.
 */
export function pickStorySeries(rows: readonly SeriesRow[], short: ReadonlySet<bigint>, partial: ReadonlySet<bigint> = new Set()): { readonly row: SeriesRow; readonly rule: StoryRule } | null {
  const done = rows.filter((r) => r.book.finalized && r.book.primaryLots > 0n);
  const later = (a: SeriesRow, b: SeriesRow): number => (a.series.end === b.series.end ? (a.id < b.id ? 1 : -1) : a.series.end < b.series.end ? 1 : -1);
  const partialRows = done.filter((r) => partial.has(r.id)).sort(later);
  if (partialRows[0]) return { row: partialRows[0], rule: 'partial' };
  const shortRows = done.filter((r) => short.has(r.id)).sort(later);
  if (shortRows[0]) return { row: shortRows[0], rule: 'shortfall' };
  const all = [...done].sort(later);
  return all[0] ? { row: all[0], rule: 'latest' } : null;
}

export interface StoryEvent {
  /** Block time (unix seconds). */
  readonly at: bigint;
  readonly tx: Hex;
}

export interface StoryTrade extends StoryEvent {
  readonly buyer: Address;
  readonly seller: Address;
  readonly source: number;
  readonly price: bigint;
  readonly lots: bigint;
  readonly notional: bigint;
}

export interface StoryReport extends StoryEvent {
  readonly seller: Address;
  readonly deliveredBps: number;
  readonly servedDTok: bigint;
  readonly signers: number;
}

export interface SeriesStory {
  readonly id: bigint;
  readonly ticker: string;
  readonly series: Series;
  readonly rule: StoryRule;
  /** SeriesCreated: when and in which transaction the series was listed. */
  readonly listed: StoryEvent | null;
  /** Every trade of the series, oldest first (primary and resale). */
  readonly trades: readonly StoryTrade[];
  readonly sellers: readonly SellerRecord[];
  /** Finalized delivery reports, oldest first. */
  readonly reports: readonly StoryReport[];
  /** SellerSettled, one per seller, oldest first. */
  readonly settlements: readonly (StoryEvent & { readonly seller: Address })[];
  /** SeriesFinalized. */
  readonly finalized: StoryEvent | null;
  /** Head block of the read. */
  readonly block: bigint;
}

const of = (logs: readonly EventLog[], name: string, seriesId: bigint): EventLog[] => logs.filter((l) => l.eventName === name && l.args['seriesId'] === seriesId);

/**
 * The story series (pickStorySeries over `rows`, the market's series) with all of its trades, sellers,
 * reports and settlement, each event with its block time and transaction. Null when nothing has settled.
 */
export async function loadStory(client: PublicClient, protocol: DeployedProtocol, rows: readonly SeriesRow[]): Promise<SeriesStory | null> {
  const { exchange, oracle, token } = protocol.addresses;
  const head = await readHead(client);
  const settled = await readLogs(client as never, {
    chainId: protocol.chainId,
    address: exchange,
    abi: capacityExchangeAbi,
    eventNames: ['SellerSettled', 'SeriesFinalized'],
    fromBlock: protocol.fromBlock,
    toBlock: head.number,
  });
  const pick = pickStorySeries(rows, shortSeries(settled), partialSeries(settled));
  if (!pick) return null;
  const id = pick.row.id;
  const [sellers, trades, reportLogs, createdLogs] = await Promise.all([
    readSellers(client, protocol, id),
    readTrades(client, protocol, head.number),
    readLogs(client as never, { chainId: protocol.chainId, address: oracle, abi: deliveryOracleAbi, eventNames: ['ReportFinalized'], fromBlock: protocol.fromBlock, toBlock: head.number }),
    readLogs(client as never, { chainId: protocol.chainId, address: token, abi: capacityTokenAbi, eventNames: ['SeriesCreated'], fromBlock: protocol.fromBlock, toBlock: head.number }),
  ]);
  const mine = trades.filter((t) => t.seriesId === id);
  const reports = of(reportLogs, 'ReportFinalized', id);
  const created = of(createdLogs, 'SeriesCreated', id)[0];
  const settles = of(settled, 'SellerSettled', id);
  const finalized = of(settled, 'SeriesFinalized', id)[0];
  const times = await blockTimestamps(client as never, protocol.chainId, [
    ...mine.map((t) => t.blockNumber),
    ...reports.map((l) => l.blockNumber),
    ...settles.map((l) => l.blockNumber),
    ...(created ? [created.blockNumber] : []),
    ...(finalized ? [finalized.blockNumber] : []),
  ]);
  const at = (block: bigint): bigint => times.get(block) ?? 0n;
  return {
    id,
    ticker: pick.row.ticker,
    series: pick.row.series,
    rule: pick.rule,
    listed: created ? { at: at(created.blockNumber), tx: created.transactionHash } : null,
    trades: mine.map((t) => ({ at: at(t.blockNumber), tx: t.transactionHash, buyer: t.buyer, seller: t.seller, source: t.source, price: t.price, lots: t.lots, notional: t.notional })),
    sellers,
    reports: reports.map((l) => ({
      at: at(l.blockNumber),
      tx: l.transactionHash,
      seller: l.args['seller'] as Address,
      deliveredBps: Number(l.args['deliveredBps']),
      servedDTok: BigInt(l.args['servedDTok'] as bigint),
      signers: Number(l.args['signers']),
    })),
    settlements: settles.map((l) => ({ at: at(l.blockNumber), tx: l.transactionHash, seller: l.args['seller'] as Address })),
    finalized: finalized ? { at: at(finalized.blockNumber), tx: finalized.transactionHash } : null,
    block: head.number,
  };
}

/** Lot-weighted delivered share of the sellers, in basis points (10,000 = everything sold arrived). */
export function deliveredBps(sellers: readonly Pick<SellerRecord, 'lots' | 'deliveredBps'>[]): number {
  const lots = sellers.reduce((s, x) => s + x.lots, 0n);
  if (lots === 0n) return 0;
  return Number(sellers.reduce((s, x) => s + x.lots * BigInt(Math.min(10_000, Math.max(0, x.deliveredBps))), 0n) / lots);
}

export interface StoryTotals {
  /** Notional the buyers paid into escrow (primary trades). */
  readonly escrow: bigint;
  readonly paidToSellers: bigint;
  readonly sellerFees: bigint;
  readonly refund: bigint;
  readonly imbalance: bigint;
  readonly slashed: bigint;
  readonly covered: bigint;
  /** Refund plus imbalance. */
  readonly backToBuyers: bigint;
  /** Lots sold in primary trades. */
  readonly lots: bigint;
  readonly deliveredBps: number;
}

/** A seller's fee at settlement: its delivered notional less what it was paid. */
export const sellerFeeOf = (s: Pick<SellerRecord, 'notional' | 'deliveredBps' | 'sellerPayout'>): bigint => {
  const delivered = (s.notional * BigInt(Math.min(10_000, Math.max(0, s.deliveredBps)))) / 10_000n;
  return delivered > s.sellerPayout ? delivered - s.sellerPayout : 0n;
};

export function storyTotals(story: Pick<SeriesStory, 'trades' | 'sellers'>): StoryTotals {
  const primary = story.trades.filter((t) => t.source === Source.Primary);
  const sum = (f: (s: SellerRecord) => bigint): bigint => story.sellers.reduce((acc, s) => acc + f(s), 0n);
  const refund = sum((s) => s.refund);
  const imbalance = sum((s) => s.imbalance);
  return {
    escrow: primary.reduce((s, t) => s + t.notional, 0n),
    paidToSellers: sum((s) => s.sellerPayout),
    sellerFees: sum(sellerFeeOf),
    refund,
    imbalance,
    slashed: sum((s) => s.collateralSlashed),
    covered: sum((s) => s.vaultCovered),
    backToBuyers: refund + imbalance,
    lots: primary.reduce((s, t) => s + t.lots, 0n),
    deliveredBps: deliveredBps(story.sellers),
  };
}

/**
 * Whole percent for prose (docs/DESIGN.md §6.8): 8,200 bps to "82%", 9,950 to "99%" (floored, so a
 * shortfall never reads as 100%), and below 1% one decimal: 50 to "0.5%".
 */
export function percentWords(bps: number): string {
  if (bps >= 10_000) return '100%';
  const whole = Math.floor(bps / 100);
  return bps % 100 === 0 || whole === 0 ? `${bps % 100 === 0 ? whole : (bps / 100).toFixed(1)}%` : `${whole}%`;
}

/** The data headline of the story sheet: "Series #18: 82% delivered, $45.10 back to buyers". */
export function storyHeadline(story: Pick<SeriesStory, 'id' | 'trades' | 'sellers'>): string {
  const t = storyTotals(story);
  const delivered = `${percentWords(t.deliveredBps)} delivered`;
  return t.backToBuyers > 0n ? `Series #${story.id}: ${delivered}, ${moneyText(t.backToBuyers)} back to buyers` : `Series #${story.id}: ${delivered}, ${moneyText(t.paidToSellers)} paid to sellers`;
}

export interface BuyerLine {
  readonly buyer: Address;
  readonly name: string;
  readonly lots: bigint;
  readonly notional: bigint;
  /** "$0.621", or "$0.619 to $0.621" when the buyer paid several prices. */
  readonly price: string;
  /** The buyer's first trade. */
  readonly tx: Hex;
  readonly at: bigint;
}

/** Primary buyers, the largest first: lots, notional and price of what each bought. */
export function buyerLines(trades: readonly StoryTrade[], names: ReadonlyMap<string, string>): BuyerLine[] {
  const by = new Map<string, { buyer: Address; lots: bigint; notional: bigint; lo: bigint; hi: bigint; tx: Hex; at: bigint }>();
  for (const t of trades) {
    if (t.source !== Source.Primary) continue;
    const k = t.buyer.toLowerCase();
    const b = by.get(k);
    if (!b) by.set(k, { buyer: t.buyer, lots: t.lots, notional: t.notional, lo: t.price, hi: t.price, tx: t.tx, at: t.at });
    else by.set(k, { ...b, lots: b.lots + t.lots, notional: b.notional + t.notional, lo: t.price < b.lo ? t.price : b.lo, hi: t.price > b.hi ? t.price : b.hi });
  }
  return [...by.values()]
    .sort((a, b) => (a.lots === b.lots ? (a.at < b.at ? -1 : 1) : a.lots > b.lots ? -1 : 1))
    .map((b) => ({ buyer: b.buyer, name: displayName(names, b.buyer), lots: b.lots, notional: b.notional, price: b.lo === b.hi ? priceText(b.lo) : `${priceText(b.lo)} to ${priceText(b.hi)}`, tx: b.tx, at: b.at }));
}

/** "14.4M dTok metered, 82.00% of what was sold" from the delivery reports. */
export function deliveredText(story: Pick<SeriesStory, 'reports' | 'sellers'>): string {
  const served = story.reports.reduce((s, r) => s + r.servedDTok, 0n);
  const bps = deliveredBps(story.sellers);
  return `${formatDTok(served, { compact: true })} metered, ${(bps / 100).toFixed(2)}% of what was sold`;
}

/** The settlement as SettlementFlow props: buyers (primary), sellers with their outcome, and who bought from whom. */
export function storyFlow(story: Pick<SeriesStory, 'trades' | 'sellers'>, names: ReadonlyMap<string, string>) {
  const primary = story.trades.filter((t) => t.source === Source.Primary);
  const buyers = new Map<string, { id: string; name: string; notional: number; lots: number }>();
  const links = new Map<string, { buyer: string; seller: string; notional: number }>();
  for (const t of primary) {
    const b = t.buyer.toLowerCase();
    const s = t.seller.toLowerCase();
    const cur = buyers.get(b) ?? { id: b, name: displayName(names, t.buyer), notional: 0, lots: 0 };
    buyers.set(b, { ...cur, notional: cur.notional + dollars(t.notional), lots: cur.lots + Number(t.lots) });
    const lk = `${b}|${s}`;
    const l = links.get(lk) ?? { buyer: b, seller: s, notional: 0 };
    links.set(lk, { ...l, notional: l.notional + dollars(t.notional) });
  }
  const sellers = story.sellers.map((s) => ({
    id: s.seller.toLowerCase(),
    name: displayName(names, s.seller),
    notional: dollars(s.notional),
    deliveredBps: s.deliveredBps,
    payout: dollars(s.sellerPayout),
    sellerFee: dollars(sellerFeeOf(s)),
    refund: dollars(s.refund),
    imbalance: dollars(s.imbalance),
    slashed: dollars(s.collateralSlashed),
    cover: dollars(s.vaultCovered),
  }));
  return { buyers: [...buyers.values()].sort((a, b) => b.notional - a.notional), sellers, links: [...links.values()] };
}

// ── Providers on the map, live and delivering ─────────────────────────────────────────────────

/**
 * Sellers delivering now: a seller of a series whose delivery window contains `now` (chain time),
 * with its node connected at the gateway. Lowercase addresses.
 */
export function deliveringSellers(view: GatewayProviders | undefined, now: bigint): Set<string> {
  const out = new Set<string>();
  if (!view) return out;
  for (const s of view.series) {
    if (now < s.start || now >= s.end) continue;
    for (const seller of s.sellers) if (seller.connected) out.add(seller.seller.toLowerCase());
  }
  return out;
}

export interface PeriodPrints {
  /** Sellers (lowercase) with a print in the current index period. */
  readonly sellers: ReadonlySet<string>;
  /** Key labels with a print in the current index period. */
  readonly keys: ReadonlySet<string>;
  /** The current period. */
  readonly period: bigint;
}

/** The key labels of the overview board, by their bytes32 key (lowercase). */
type KeyLabels = ReadonlyMap<string, string>;

/** Who printed and which keys got prints in `period`, from PrintRecorded logs. */
export function printsIn(logs: readonly EventLog[], period: bigint, labels: KeyLabels): PeriodPrints {
  const sellers = new Set<string>();
  const keys = new Set<string>();
  for (const l of logs) {
    if (l.eventName !== 'PrintRecorded' || BigInt(l.args['period'] as bigint) !== period) continue;
    sellers.add(String(l.args['seller']).toLowerCase());
    const label = labels.get(String(l.args['key']).toLowerCase());
    if (label) keys.add(label);
  }
  return { sellers, keys, period };
}

/** Prints of the current index period (chain time `now`). */
export async function loadPeriodPrints(client: PublicClient, protocol: DeployedProtocol, now: bigint, periodLength: bigint, labels: KeyLabels): Promise<PeriodPrints> {
  const head = await readHead(client);
  const logs = await readLogs(client as never, {
    chainId: protocol.chainId,
    address: protocol.addresses.index,
    abi: computePriceIndexAbi,
    eventNames: ['PrintRecorded'],
    fromBlock: protocol.fromBlock,
    toBlock: head.number,
  });
  return printsIn(logs, periodLength > 0n ? now / periodLength : 0n, labels);
}

/** For each seller (lowercase), the key label of the series its latest primary trade sold. */
export function latestKeyBySeller(trades: readonly TradeEvent[], seriesById: ReadonlyMap<bigint, Series>): Map<string, string> {
  const out = new Map<string, string>();
  for (const t of trades) {
    if (t.source !== Source.Primary) continue;
    const s = seriesById.get(t.seriesId);
    if (s) out.set(t.seller.toLowerCase(), keyLabel(s.grade, s.region, s.dataClass));
  }
  return out;
}

const HUB_ORDER: Readonly<Record<string, number>> = { USE: 0, EUW: 1, TRC: 2 };

export interface MapInputs {
  readonly names: ReadonlyMap<string, string>;
  /** The key each seller's latest print fed. */
  readonly latestKey: ReadonlyMap<string, string>;
  /** Sellers that printed in the current period. */
  readonly printed: ReadonlySet<string>;
  readonly delivering: ReadonlySet<string>;
  /** The Demo snapshot or a stale head: nothing is live. */
  readonly recorded: boolean;
}

/** Map status: qualified providers are active; deranked or suspended ones at risk; provisional ones idle. */
export function mapStatus(status: number): MapProvider['status'] {
  if (status === ProviderStatus.Deranked || status === ProviderStatus.Suspended) return 'at-risk';
  return status === ProviderStatus.Qualified ? 'active' : 'idle';
}

/**
 * Registered providers as the hero map draws them, US East first, then EU West and Turkiye, by name:
 * at the city of their metadata (or their hub's centre, approximate); their key is the board key of
 * their latest print (else their own family's); live when they printed this period or deliver now,
 * never on the Demo snapshot or with a stale head. A recording still says who was delivering at the
 * recorded time (the map draws it in ink, still).
 */
export function mapProviders(records: readonly ProviderRecord[], inputs: MapInputs): MapProvider[] {
  const out: MapProvider[] = [];
  for (const r of records) {
    if (r.status === ProviderStatus.None) continue;
    const name = displayName(inputs.names, r.address);
    const place = parsePlace(r.hardware, name, r.region);
    if (!place) continue;
    const a = r.address.toLowerCase();
    const delivering = inputs.delivering.has(a);
    out.push({
      id: a,
      name,
      kind: r.kind === ProviderKind.DataCenter ? 'dc' : 'local',
      grade: r.grade,
      key: inputs.latestKey.get(a) ?? (r.grade >= 1 && r.grade <= 4 && r.region >= 0 && r.region <= 2 && r.dataClass >= 0 && r.dataClass <= 3 ? keyLabel(r.grade, r.region, r.dataClass) : null),
      place,
      status: mapStatus(r.status),
      delivering,
      live: !inputs.recorded && (delivering || inputs.printed.has(a)),
      ...(r.hardware ? { hardware: r.hardware } : {}),
    });
  }
  return out.sort((x, y) => (HUB_ORDER[x.place.hub ?? 'EUW'] ?? 1) - (HUB_ORDER[y.place.hub ?? 'EUW'] ?? 1) || x.name.localeCompare(y.name, 'en'));
}

/**
 * Everything the map draws of its providers, as one string: two lists with the same signature draw the
 * same map, so the map keeps its geometry (docs/DESIGN.md §9: memoized on the provider list, not
 * recomputed on every block or clock tick).
 */
export function providersSignature(list: readonly MapProvider[]): string {
  return list
    .map((p) => [p.id, p.name, p.kind, p.grade, p.key ?? '', p.place.lon, p.place.lat, p.place.label, p.place.hub ?? '', p.place.approximate ? 1 : 0, p.status, p.delivering ? 1 : 0, p.live === undefined ? '' : p.live ? 1 : 0, p.hardware ?? ''].join('|'))
    .join('\n');
}

// ── The index board ───────────────────────────────────────────────────────────────────────────

/** "G1 Frontier · US East", "Commitment slices · Desk". */
export function boardName(tile: Pick<IndexTile, 'spec'>): string {
  if (tile.spec.kind === 'slice') return 'Commitment slices · Desk';
  const m = /^DGT\.G([1-4])\.(USE|EUW|TRC)\.D[0-3]$/.exec(tile.spec.label);
  if (!m) return tile.spec.label;
  const grade = Number(m[1]) as 1 | 2 | 3 | 4;
  const region = m[2] === 'USE' ? 0 : m[2] === 'EUW' ? 1 : 2;
  return `${GRADE_INFO[grade].code} ${GRADE_INFO[grade].name} · ${REGION_INFO[region].name}`;
}

/**
 * A published point that set an official value: a sufficient period, or an outlier hold the
 * administrator released. A carried point only repeats the official value before it.
 */
export const setsOfficial = (p: Pick<IndexPointData, 'value' | 'flags'>): boolean =>
  p.value > 0n && (p.flags & IndexFlag.CARRIED) === 0 && (p.flags & (IndexFlag.SUFFICIENT | IndexFlag.RELEASED)) !== 0;

/**
 * Percent change of the official value against the official value before it (null with fewer than two
 * in the history). Periods that only carried a value forward are skipped: they repeat a value, so
 * counting them would turn every quiet hour into a 0.00% change.
 */
export function tileDelta(tile: Pick<IndexTile, 'history'>): number | null {
  const values = tile.history.filter((p): p is NonNullable<typeof p> => p !== null && setsOfficial(p)).map((p) => Number(p.value));
  if (values.length < 2) return null;
  const prev = values[values.length - 2]!;
  const last = values[values.length - 1]!;
  return prev > 0 ? ((last - prev) / prev) * 100 : null;
}

/**
 * The board's rows from the index tiles: the official value (never $0.000; an em dash with the reason
 * when a key has none), sufficient or carried, the change against the previous published value, the
 * last twelve published values, and live when the key has prints in the current period.
 */
export function boardRows(snapshot: Pick<IndexSnapshot, 'tiles' | 'periodLength' | 'head'>, liveKeys: ReadonlySet<string>): BoardRow[] {
  return snapshot.tiles.map((tile) => {
    const slice = tile.spec.kind === 'slice';
    const h = indexHeadline({ official: tile.official, latest: tile.latest, publishedCount: tile.publishedCount, periodLength: snapshot.periodLength, now: snapshot.head.timestamp });
    const value = h.official ? (slice ? sliceValueText(h.official.value) : priceText(h.official.value)) : null;
    const carried = h.latest !== null && h.official !== null && !h.latest.isOfficial;
    const spark = tile.history.slice(-12).map((p) => (p && p.value > 0n ? Number(p.value) / 1e6 : null));
    return {
      label: tile.spec.label,
      name: boardName(tile),
      href: keyHref(tile.spec.label),
      value,
      unit: slice ? 'per $1 face' : PRICE_UNIT,
      delta: value === null ? null : tileDelta(tile),
      status: h.official === null ? 'none' : carried ? 'carried' : 'sufficient',
      // the period, age and sample behind the value (the row's title and accessible name), or why there is none
      note: h.official ? `official ${officialCaption(h.official)}` : h.none ? `${h.none.title.toLowerCase()}: ${h.none.detail}` : 'no official value yet',
      ...(spark.filter((v) => v !== null).length > 1 ? { spark } : {}),
      live: liveKeys.has(tile.spec.label),
    };
  });
}

/** Board rows while the index is being read: every key with an em dash. */
export function loadingRows(labels: readonly { readonly label: string; readonly kind: 'dgt' | 'slice' }[]): BoardRow[] {
  return labels.map((spec) => ({
    label: spec.label,
    name: boardName({ spec: { ...spec, key: '0x' as Hex } }),
    href: keyHref(spec.label),
    value: null,
    unit: spec.kind === 'slice' ? 'per $1 face' : PRICE_UNIT,
    delta: null,
    status: 'none' as const,
    note: 'reading the chain',
  }));
}

/** The bytes32 key to label map of the board's keys (lowercase keys). */
export function keyLabels(specs: readonly { readonly label: string; readonly key: Hex }[]): Map<string, string> {
  return new Map(specs.map((s) => [s.key.toLowerCase(), s.label] as const));
}

