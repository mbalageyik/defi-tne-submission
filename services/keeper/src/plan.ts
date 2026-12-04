/**
 * The keeper's decisions as pure functions (no I/O), so each rule is tested on plain data:
 *
 *  - which hourly series to keep listed for each configured index key,
 *  - which index periods to publish this tick (in sequence per key, interleaved across keys),
 *  - which sellers of a series are due for settlement, and when a series needs no more work,
 *  - how to split a block range into log queries,
 *  - when to retry an action that failed.
 */
import { DeliveryWindow, keyLabel, type KeyTerms } from '@tne/sdk';
import type { Address, Hex } from 'viem';

export const HOUR_SECONDS = 3_600n;

// ── Listing ──────────────────────────────────────────────────────────────────────────────────

/** An hourly series the keeper wants to exist. */
export interface ListingTarget extends KeyTerms {
  readonly label: string;
  readonly window: typeof DeliveryWindow.H;
  /** Inclusive start, unix seconds (a whole UTC hour). */
  readonly start: bigint;
  /** Exclusive end: start + 1 h. */
  readonly end: bigint;
}

/**
 * The next `ahead` hourly windows of each key, starting with the first whole hour that begins more
 * than `leadSeconds` after `now`. A window starting sooner is not listed any more: it would have no
 * time to trade, and CapacityToken.createSeries refuses a start that is not in the future.
 * Ordered by start, then by the order of `keys`.
 */
export function hourlyTargets(now: bigint, keys: readonly KeyTerms[], ahead: number, leadSeconds: bigint = 60n): ListingTarget[] {
  if (ahead <= 0 || keys.length === 0) return [];
  const first = ((now + leadSeconds) / HOUR_SECONDS + 1n) * HOUR_SECONDS;
  const out: ListingTarget[] = [];
  for (let i = 0; i < ahead; i++) {
    const start = first + BigInt(i) * HOUR_SECONDS;
    for (const k of keys) {
      out.push({
        grade: k.grade,
        region: k.region,
        dataClass: k.dataClass,
        label: keyLabel(k.grade, k.region, k.dataClass),
        window: DeliveryWindow.H,
        start,
        end: start + HOUR_SECONDS,
      });
    }
  }
  return out;
}

// ── Index publication ────────────────────────────────────────────────────────────────────────

/** Publication state of one index key (ComputePriceIndex.keyInfo). */
export interface KeyProgress {
  readonly key: Hex;
  readonly known: boolean;
  /** The only period publish() accepts next. */
  readonly nextPeriod: bigint;
}

export interface PublishItem {
  readonly key: Hex;
  readonly period: bigint;
}

export interface PublishPlan {
  readonly items: readonly PublishItem[];
  /** Ended, unpublished periods over all keys (including those beyond the cap). */
  readonly backlog: bigint;
}

/** The first period that has not ended at `now`: floor(now / periodLength). */
export function firstOpenPeriod(now: bigint, periodLength: bigint): bigint {
  if (periodLength <= 0n) throw new RangeError('periodLength must be positive');
  return now < 0n ? 0n : now / periodLength;
}

/**
 * Every ended, unpublished period of each known key (nextPeriod … openPeriod − 1), in sequence per
 * key and interleaved across keys (round robin), so every key advances even when the backlog is
 * larger than `cap`. At most `cap` items.
 */
export function publishPlan(keys: readonly KeyProgress[], openPeriod: bigint, cap: number): PublishPlan {
  const pending = keys.filter((k) => k.known && k.nextPeriod < openPeriod);
  const backlog = pending.reduce((sum, k) => sum + (openPeriod - k.nextPeriod), 0n);
  const items: PublishItem[] = [];
  for (let round = 0n; items.length < cap; round++) {
    let any = false;
    for (const k of pending) {
      const period = k.nextPeriod + round;
      if (period >= openPeriod) continue;
      any = true;
      items.push({ key: k.key, period });
      if (items.length >= cap) break;
    }
    if (!any) break;
  }
  return { items, backlog };
}

// ── Settlement ───────────────────────────────────────────────────────────────────────────────

/** A seller's settlement state in one series. */
export interface SellerState {
  readonly seller: Address;
  readonly settled: boolean;
  /** The DeliveryOracle holds a report for this seller. */
  readonly reported: boolean;
}

/**
 * Sellers that CapacityExchange.settleSeller accepts at `now`, in the given order: the window has
 * ended, the seller is not settled, and either its report is in or the report grace has passed
 * (the rule of SettlementKeeper.settleable).
 */
export function dueSellers(end: bigint, reportGrace: bigint, now: bigint, sellers: readonly SellerState[]): Address[] {
  if (now < end) return [];
  const graceOver = now >= end + reportGrace;
  return sellers.filter((s) => !s.settled && (graceOver || s.reported)).map((s) => s.seller);
}

/** When the grace of a window ending at `end` runs out (settlement without a report from then on). */
export const graceEndsAt = (end: bigint, reportGrace: bigint): bigint => end + reportGrace;

/**
 * Whether a series needs no more settlement work, ever: its window has ended (no seller can join
 * any more) and every seller is settled (or it never had one).
 */
export function seriesDone(end: bigint, now: bigint, sellerCount: number, settledSellers: number): boolean {
  return now >= end && settledSellers >= sellerCount;
}

/** Moves `cursor` past every id in `done` that directly follows it, removing those ids from `done`. */
export function advanceCursor(cursor: bigint, done: Set<bigint>): bigint {
  let c = cursor;
  while (done.has(c)) {
    done.delete(c);
    c++;
  }
  return c;
}

// ── Log scanning ─────────────────────────────────────────────────────────────────────────────

export interface BlockRange {
  readonly fromBlock: bigint;
  readonly toBlock: bigint;
}

/**
 * Splits [from, to] into consecutive ranges of at most `span` blocks, covering at most `budget`
 * blocks in total (the rest waits for the next tick). Empty when from > to.
 */
export function scanRanges(from: bigint, to: bigint, span: bigint, budget: bigint): BlockRange[] {
  if (span <= 0n || budget <= 0n) throw new RangeError('span and budget must be positive');
  const out: BlockRange[] = [];
  const last = to < from + budget - 1n ? to : from + budget - 1n;
  for (let a = from; a <= last; a += span) {
    const b = a + span - 1n;
    out.push({ fromBlock: a, toBlock: b < last ? b : last });
  }
  return out;
}

// ── Retries ──────────────────────────────────────────────────────────────────────────────────

/**
 * Exponential backoff per action key (e.g. "settle:12:0xab…"): after the n-th consecutive failure an
 * action waits base × 2^(n−1), at most `maxMs`, before it is tried again. A success forgets it.
 */
export class RetryGate {
  private readonly baseMs: number;
  private readonly maxMs: number;
  private readonly entries = new Map<string, { failures: number; until: number }>();

  constructor(baseMs = 15_000, maxMs = 15 * 60_000) {
    if (!(baseMs > 0) || !(maxMs >= baseMs)) throw new RangeError('need 0 < baseMs ≤ maxMs');
    this.baseMs = baseMs;
    this.maxMs = maxMs;
  }

  /** Whether `key` may be tried at wall time `nowMs`. */
  ready(key: string, nowMs: number): boolean {
    const e = this.entries.get(key);
    return !e || nowMs >= e.until;
  }

  /** Records a failure at `nowMs`; gives the number of consecutive failures so far. */
  failure(key: string, nowMs: number): number {
    const failures = (this.entries.get(key)?.failures ?? 0) + 1;
    const delay = Math.min(this.maxMs, this.baseMs * 2 ** Math.min(failures - 1, 30));
    this.entries.set(key, { failures, until: nowMs + delay });
    return failures;
  }

  success(key: string): void {
    this.entries.delete(key);
  }

  /** Consecutive failures of `key` (0 when none). */
  failures(key: string): number {
    return this.entries.get(key)?.failures ?? 0;
  }

  /** Keys currently waiting. */
  get size(): number {
    return this.entries.size;
  }
}
