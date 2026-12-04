/**
 * The gateway's cached view of the market: series definitions (immutable once created, cached for
 * good), which windows are active at chain time, and each series' sellers with their position lots.
 *
 * Primary trades are only possible before a series starts (SPEC §4.3), so a series' seller list and
 * position lots are frozen once its window opens: they are re-read every SELLERS_TTL before the start
 * (plus a short margin for blocks mined just before it) and then kept.
 */
import { seriesTicker, type Series } from '@tne/sdk';
import type { Address } from 'viem';
import type { ChainView } from './chain.js';

export interface SeriesEntry {
  readonly id: bigint;
  readonly series: Series;
  /** `DGT.<G>.<R>.<D>.<W>.<label>`. */
  readonly ticker: string;
}

export interface SellerPosition {
  readonly seller: Address;
  readonly lots: bigint;
  readonly notional: bigint;
}

export type SeriesPhase = 'upcoming' | 'active' | 'ended';

export function phaseOf(series: Series, now: bigint): SeriesPhase {
  if (now < series.start) return 'upcoming';
  return now < series.end ? 'active' : 'ended';
}

export interface MarketOptions {
  /** How long a seriesCount read stays fresh, ms (default 5,000). */
  readonly seriesTtlMs?: number;
  /** How long a seller list stays fresh before the window starts, ms (default 15,000). */
  readonly sellersTtlMs?: number;
  /** Seconds after the start during which seller lists are still re-read (default 60). */
  readonly freezeMarginSeconds?: bigint;
  readonly nowMs?: () => number;
}

interface PositionsCache {
  readonly atMs: number;
  readonly frozen: boolean;
  readonly positions: readonly SellerPosition[];
}

const FETCH_CONCURRENCY = 16;
/** A forced refresh (an unknown series id was asked for) still waits this long after the last read. */
const MIN_FORCED_REFRESH_MS = 1_000;

export class Market {
  private readonly chain: ChainView;
  private readonly seriesTtlMs: number;
  private readonly sellersTtlMs: number;
  private readonly freezeMargin: bigint;
  private readonly nowMs: () => number;
  private readonly entries = new Map<string, SeriesEntry>();
  private count = 0n;
  private countAtMs = Number.NEGATIVE_INFINITY;
  private refreshing: Promise<void> | undefined;
  private readonly positionsCache = new Map<string, PositionsCache>();
  private readonly positionsInflight = new Map<string, Promise<readonly SellerPosition[]>>();

  constructor(chain: ChainView, options: MarketOptions = {}) {
    this.chain = chain;
    this.seriesTtlMs = options.seriesTtlMs ?? 5_000;
    this.sellersTtlMs = options.sellersTtlMs ?? 15_000;
    this.freezeMargin = options.freezeMarginSeconds ?? 60n;
    this.nowMs = options.nowMs ?? Date.now;
  }

  /** Reads seriesCount (at most every seriesTtlMs) and fetches series created since the last read. */
  async refresh(force = false): Promise<void> {
    const age = this.nowMs() - this.countAtMs;
    if (age < (force ? MIN_FORCED_REFRESH_MS : this.seriesTtlMs)) return;
    this.refreshing ??= (async () => {
      try {
        const count = await this.chain.seriesCount();
        const missing: bigint[] = [];
        for (let id = 1n; id <= count; id++) if (!this.entries.has(id.toString())) missing.push(id);
        for (let i = 0; i < missing.length; i += FETCH_CONCURRENCY) {
          const batch = missing.slice(i, i + FETCH_CONCURRENCY);
          const fetched = await Promise.all(batch.map(async (id) => ({ id, series: await this.chain.getSeries(id) })));
          for (const { id, series } of fetched) this.entries.set(id.toString(), { id, series, ticker: seriesTicker(series) });
        }
        this.count = count;
        this.countAtMs = this.nowMs();
      } finally {
        this.refreshing = undefined;
      }
    })();
    return this.refreshing;
  }

  /** Number of series on chain at the last refresh. */
  get seriesCount(): bigint {
    return this.count;
  }

  /** Every series, ascending by id. */
  async allSeries(): Promise<SeriesEntry[]> {
    await this.refresh();
    return [...this.entries.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  /** Series whose window contains `now` (start ≤ now < end). */
  async activeSeries(now: bigint): Promise<SeriesEntry[]> {
    return (await this.allSeries()).filter((e) => phaseOf(e.series, now) === 'active');
  }

  /** One series, or undefined when no such id exists. */
  async getSeries(id: bigint): Promise<SeriesEntry | undefined> {
    if (id <= 0n) return undefined;
    const cached = this.entries.get(id.toString());
    if (cached) return cached;
    await this.refresh(id > this.count);
    return this.entries.get(id.toString());
  }

  /** The cached entry of a series already seen (no RPC). */
  peekSeries(id: bigint): SeriesEntry | undefined {
    return this.entries.get(id.toString());
  }

  /** Sellers of a series with their position lots (lots > 0 only), ascending by address. */
  async positions(entry: SeriesEntry, now: bigint): Promise<readonly SellerPosition[]> {
    const key = entry.id.toString();
    const cached = this.positionsCache.get(key);
    if (cached && (cached.frozen || this.nowMs() - cached.atMs < this.sellersTtlMs)) return cached.positions;
    const inflight = this.positionsInflight.get(key);
    if (inflight) return inflight;
    const load = (async () => {
      try {
        const sellers = await this.chain.sellersOf(entry.id);
        const infos = await Promise.all(sellers.map(async (seller) => ({ seller, info: await this.chain.positionOf(entry.id, seller) })));
        const positions = infos
          .filter(({ info }) => info.lots > 0n)
          .map(({ seller, info }) => ({ seller, lots: info.lots, notional: info.notional }))
          .sort((a, b) => (a.seller.toLowerCase() < b.seller.toLowerCase() ? -1 : 1));
        this.positionsCache.set(key, { atMs: this.nowMs(), frozen: now >= entry.series.start + this.freezeMargin, positions });
        return positions;
      } finally {
        this.positionsInflight.delete(key);
      }
    })();
    this.positionsInflight.set(key, load);
    return load;
  }

  /** The position of one seller in a series, if it has lots. */
  async positionOf(entry: SeriesEntry, seller: Address, now: bigint): Promise<SellerPosition | undefined> {
    const k = seller.toLowerCase();
    return (await this.positions(entry, now)).find((p) => p.seller.toLowerCase() === k);
  }
}
