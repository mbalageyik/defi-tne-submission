/**
 * The keeper loop (SPEC §5.3). Each tick runs four stages in order, each isolated so one failing
 * stage never blocks the others:
 *
 *  1. list:    keep the next N hourly series listed for each configured index key (lister key only);
 *  2. publish: publish every ended, unpublished period of every known index key, in sequence per key,
 *              and broadcast each new point over ICM when an IndexBroadcaster is deployed;
 *  3. settle:  settle the sellers of ended series, directly (CapacityExchange.settleSeller) or through
 *              SettlementKeeper.checkUpkeep / performUpkeep;
 *  4. relay:   in multichain-local mode, deliver MessageSent events between the two mock messengers.
 *
 * "Not yet" answers from the chain (a period or window that has not ended by the time the transaction
 * is mined, a report still inside its grace) and races with other senders (a series or point that
 * someone else created first) are expected and logged at debug level; anything else is retried with
 * exponential backoff per action. A stage that hits its per-tick limit asks for the next tick at once.
 */
import { decodeErrorResult, type Abi, type Address, type Hex } from 'viem';
import { abis, labelForIndexKey, TxError, type KeyTerms } from '@tne/sdk';
import { errorMessage, type Logger } from '../../shared/log.js';
import type { CoreChain, SeriesInfo } from './chain.js';
import { advanceCursor, dueSellers, firstOpenPeriod, hourlyTargets, publishPlan, RetryGate, seriesDone } from './plan.js';
import type { Relay, RelayTickSummary } from './relay.js';

export type SettleVia = 'direct' | 'upkeep';
export type Stage = 'list' | 'publish' | 'settle' | 'relay';

export interface KeeperSettings {
  /** Index keys whose hourly series stay listed; empty disables listing. */
  readonly listKeys: readonly KeyTerms[];
  /** Hourly series kept listed ahead per key; 0 disables listing. */
  readonly listAhead: number;
  /** Series starting sooner than this are not listed any more, seconds (default 60). */
  readonly listLeadSeconds?: number;
  readonly settleVia: SettleVia;
  /** Pairs per checkUpkeep / performUpkeep (default 20). */
  readonly upkeepMaxItems?: number;
  /** Index points published per tick, over all keys (default 200). */
  readonly maxPublishPerTick?: number;
  /** Settlements per tick (default 100). */
  readonly maxSettlePerTick?: number;
  /** Broadcast each published point when the deployment has an IndexBroadcaster (default true). */
  readonly broadcast?: boolean;
  /**
   * Seconds taken off the chain-time estimate before deciding that a period or window has ended
   * (default 5), so a transaction is not sent a moment before the chain agrees.
   */
  readonly marginSeconds?: number;
}

export interface KeeperDeps {
  readonly core: CoreChain;
  readonly relay?: Relay | undefined;
  readonly logger: Logger;
  /** Wall clock (ms) for retry backoff. */
  readonly wallNowMs?: () => number;
  /** Retry backoff of failed actions: first delay and cap, ms (default 15 s and 15 min). */
  readonly retryBaseMs?: number;
  readonly retryMaxMs?: number;
}

export interface ListedSeries {
  readonly seriesId: bigint;
  readonly label: string;
  readonly start: bigint;
  readonly hash: Hex;
}

export interface PublishedEntry {
  readonly key: Hex;
  readonly label: string;
  readonly period: bigint;
  readonly value: bigint;
  readonly flags: number;
  readonly hash: Hex;
}

export interface SettledEntry {
  readonly seriesId: bigint;
  readonly seller: Address;
  readonly via: SettleVia;
}

export interface StageError {
  readonly stage: Stage;
  readonly message: string;
}

export interface TickSummary {
  readonly startedAtMs: number;
  readonly durationMs: number;
  /** Chain time estimate at the start of the tick. */
  readonly chainTime: bigint;
  readonly listed: readonly ListedSeries[];
  readonly published: readonly PublishedEntry[];
  readonly broadcasts: number;
  readonly settled: readonly SettledEntry[];
  /** performUpkeep transactions sent. */
  readonly upkeeps: number;
  /** Settlements that reverted inside performUpkeep. */
  readonly upkeepFailures: number;
  readonly relay: RelayTickSummary | undefined;
  readonly errors: readonly StageError[];
  /** A stage stopped at its per-tick limit: the next tick should follow at once. */
  readonly more: boolean;
}

/** Errors that mean "not yet": the chain will accept the action a little later. */
const NOT_YET = new Set(['PeriodNotEnded', 'WindowNotEnded', 'ReportPending', 'StartInPast']);

/** ABI fragments to name the revert reasons SettlementKeeper reports in SettlementFailed. */
const SETTLEMENT_ERRORS = [...abis.CapacityExchange, ...abis.AssuranceVault, ...abis.CapacityToken].filter((x) => x.type === 'error') as Abi;

/** Name (and arguments) of the revert data a SettlementFailed event carries. */
export function settlementFailureReason(reason: Hex): string {
  if (reason === '0x') return 'reverted without a reason';
  try {
    const decoded = decodeErrorResult({ abi: SETTLEMENT_ERRORS, data: reason });
    const args = decoded.args && decoded.args.length > 0 ? `(${decoded.args.map(String).join(', ')})` : '';
    return `${decoded.errorName}${args}`;
  } catch {
    try {
      const generic = decodeErrorResult({ data: reason });
      return `${generic.errorName}(${(generic.args ?? []).map(String).join(', ')})`;
    } catch {
      return `unknown revert data ${reason.slice(0, 10)}`;
    }
  }
}

const label = (key: Hex): string => labelForIndexKey(key) ?? `${key.slice(0, 10)}…`;

/** How often LISTER_ROLE is read again, ms. */
const ROLE_RECHECK_MS = 5 * 60_000;

/** An ended series that still has sellers to settle. */
type PendingSeries = SeriesInfo & { readonly id: bigint };
const errorName = (error: unknown): string | undefined => (error instanceof TxError ? error.errorName : undefined);

/** Serializable totals and state for the status endpoint. */
export interface KeeperStatus {
  readonly ticks: number;
  readonly running: boolean;
  readonly lastTick: TickSummary | undefined;
  readonly totals: { readonly listed: number; readonly published: number; readonly broadcasts: number; readonly settled: number; readonly relayed: number; readonly errors: number };
  readonly listing: 'enabled' | 'disabled' | 'lister-lacks-role' | 'no-lister-key';
  readonly broadcast: 'enabled' | 'disabled' | 'not-deployed' | 'keeper-lacks-role' | 'destination-not-set';
  readonly settleVia: SettleVia;
  /** Lowest series id that may still need settlement work. */
  readonly settleCursor: bigint;
  readonly relayPending: number | undefined;
}

export class Keeper {
  private readonly core: CoreChain;
  private readonly relay: Relay | undefined;
  private readonly logger: Logger;
  private readonly wallNowMs: () => number;
  private readonly gate: RetryGate;
  private readonly listKeys: readonly KeyTerms[];
  private readonly listAhead: number;
  private readonly listLead: bigint;
  private readonly settleVia: SettleVia;
  private readonly upkeepMaxItems: number;
  private readonly maxPublish: number;
  private readonly maxSettle: number;
  private readonly margin: bigint;

  private listing: KeeperStatus['listing'];
  private listerCheckedAtMs = Number.NEGATIVE_INFINITY;
  private broadcastState: KeeperStatus['broadcast'];
  /** When broadcasting was paused (missing role or destination); it is tried again ROLE_RECHECK_MS later. */
  private broadcastPausedAtMs = 0;
  /** "label@start" of series known to exist. */
  private readonly listedCache = new Map<string, bigint>();
  /** Immutable series terms by id. */
  private readonly seriesCache = new Map<bigint, SeriesInfo>();
  /** Series ids at or above the cursor that need no more settlement work. */
  private readonly doneSeries = new Set<bigint>();
  private settleCursor = 1n;

  private ticks = 0;
  private lastTick: TickSummary | undefined;
  private readonly totals = { listed: 0, published: 0, broadcasts: 0, settled: 0, relayed: 0, errors: 0 };
  private current: Promise<TickSummary> | undefined;
  private queued: Promise<TickSummary> | undefined;
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(settings: KeeperSettings, deps: KeeperDeps) {
    this.core = deps.core;
    this.relay = deps.relay;
    this.logger = deps.logger;
    this.wallNowMs = deps.wallNowMs ?? Date.now;
    this.gate = new RetryGate(deps.retryBaseMs ?? 15_000, deps.retryMaxMs ?? 15 * 60_000);
    this.listKeys = settings.listKeys;
    this.listAhead = settings.listAhead;
    this.listLead = BigInt(settings.listLeadSeconds ?? 60);
    if (settings.settleVia === 'upkeep' && !deps.core.hasUpkeep) throw new RangeError('settlement via upkeep needs a SettlementKeeper deployment');
    this.settleVia = settings.settleVia;
    this.upkeepMaxItems = settings.upkeepMaxItems ?? 20;
    this.maxPublish = settings.maxPublishPerTick ?? 200;
    this.maxSettle = settings.maxSettlePerTick ?? 100;
    this.margin = BigInt(settings.marginSeconds ?? 5);
    this.listing =
      this.listAhead <= 0 || this.listKeys.length === 0 ? 'disabled' : deps.core.listerAddress === undefined ? 'no-lister-key' : 'enabled';
    this.broadcastState = !deps.core.hasBroadcaster ? 'not-deployed' : settings.broadcast === false ? 'disabled' : 'enabled';
  }

  /** Runs one tick now, or, while one is running, one more right after it (shared by every caller meanwhile). */
  runTick(): Promise<TickSummary> {
    if (!this.current) {
      this.current = this.tick().finally(() => {
        this.current = undefined;
      });
      return this.current;
    }
    this.queued ??= this.current
      .then(
        () => undefined,
        () => undefined,
      )
      .then(() => {
        this.queued = undefined;
        return this.runTick();
      });
    return this.queued;
  }

  /** Ticks every `intervalMs` (at once again while a stage reports more work, after `burstMs`). */
  start(intervalMs: number, burstMs = 250): void {
    if (this.timer || this.stopped) return;
    const loop = async (): Promise<void> => {
      this.timer = undefined;
      let more = false;
      try {
        more = (await this.runTick()).more;
      } catch (error) {
        this.logger.error('tick failed', { error: errorMessage(error) });
      }
      if (!this.stopped) {
        this.timer = setTimeout(() => void loop(), more ? burstMs : intervalMs);
      }
    };
    this.timer = setTimeout(() => void loop(), 0);
  }

  /** Stops the timer and waits for a running tick. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await Promise.allSettled([this.current, this.queued]);
  }

  status(): KeeperStatus {
    return {
      ticks: this.ticks,
      running: this.current !== undefined,
      lastTick: this.lastTick,
      totals: { ...this.totals },
      listing: this.listing,
      broadcast: this.broadcastState,
      settleVia: this.settleVia,
      settleCursor: this.settleCursor,
      relayPending: this.relay?.pending,
    };
  }

  private async tick(): Promise<TickSummary> {
    const startedAtMs = this.wallNowMs();
    const errors: StageError[] = [];
    const listed: ListedSeries[] = [];
    const published: PublishedEntry[] = [];
    const settled: SettledEntry[] = [];
    const counters = { broadcasts: 0, upkeeps: 0, upkeepFailures: 0 };
    let more = false;
    let relay: RelayTickSummary | undefined;
    const fail = (stage: Stage, error: unknown): void => {
      const message = errorMessage(error);
      errors.push({ stage, message });
      this.logger.warn(`${stage} stage failed`, { error: message });
    };

    const chainTime = await this.core.now();
    try {
      more = (await this.list(chainTime, listed, errors)) || more;
    } catch (error) {
      fail('list', error);
    }
    try {
      more = (await this.publish(published, counters, errors)) || more;
    } catch (error) {
      fail('publish', error);
    }
    try {
      more = (await this.settle(settled, counters, errors)) || more;
    } catch (error) {
      fail('settle', error);
    }
    if (this.relay) {
      try {
        relay = await this.relay.tick();
        more ||= relay.more;
        for (const f of relay.failures) errors.push({ stage: 'relay', message: `${f.messageID} → chain ${f.toChainId}: ${f.error}` });
      } catch (error) {
        fail('relay', error);
      }
    }

    const summary: TickSummary = {
      startedAtMs,
      durationMs: this.wallNowMs() - startedAtMs,
      chainTime,
      listed,
      published,
      broadcasts: counters.broadcasts,
      settled,
      upkeeps: counters.upkeeps,
      upkeepFailures: counters.upkeepFailures,
      relay,
      errors,
      more,
    };
    this.ticks++;
    this.lastTick = summary;
    this.totals.listed += listed.length;
    this.totals.published += published.length;
    this.totals.broadcasts += counters.broadcasts;
    this.totals.settled += settled.length;
    this.totals.relayed += relay?.delivered.length ?? 0;
    this.totals.errors += errors.length;
    const did = listed.length + published.length + settled.length + (relay?.delivered.length ?? 0);
    if (did > 0 || errors.length > 0) {
      this.logger.info('tick', {
        chainTime,
        listed: listed.length,
        published: published.length,
        broadcasts: counters.broadcasts,
        settled: settled.length,
        relayed: relay?.delivered.length ?? 0,
        errors: errors.length,
        ms: summary.durationMs,
        more,
      });
    }
    return summary;
  }

  /** Records an unexpected action failure: backoff, a warning and a summary entry. */
  private actionFailed(stage: Stage, key: string, error: unknown, errors: StageError[], fields: Record<string, unknown>): void {
    const failures = this.gate.failure(key, this.wallNowMs());
    const message = errorMessage(error);
    errors.push({ stage, message });
    this.logger.warn(`${stage} failed; will retry`, { ...fields, failures, error: message });
  }

  // ── 1. listing ───────────────────────────────────────────────────────────────────────────

  /**
   * Whether the lister may list: LISTER_ROLE is read on the first tick and again every
   * ROLE_RECHECK_MS, so a role granted (or revoked) later is picked up without a restart.
   */
  private async listerReady(): Promise<boolean> {
    if (this.listing === 'disabled' || this.listing === 'no-lister-key') return false;
    const wall = this.wallNowMs();
    if (wall - this.listerCheckedAtMs < ROLE_RECHECK_MS) return this.listing === 'enabled';
    const allowed = await this.core.listerAllowed();
    this.listerCheckedAtMs = wall;
    if (!allowed && this.listing !== 'lister-lacks-role') {
      this.logger.error('the lister account lacks LISTER_ROLE on CapacityToken: hourly series are not listed', { lister: this.core.listerAddress });
    }
    if (allowed && this.listing === 'lister-lacks-role') this.logger.info('the lister account holds LISTER_ROLE now: listing resumes', { lister: this.core.listerAddress });
    this.listing = allowed ? 'enabled' : 'lister-lacks-role';
    return allowed;
  }

  private async list(now: bigint, listed: ListedSeries[], errors: StageError[]): Promise<boolean> {
    if (!(await this.listerReady())) return false;
    for (const [k, start] of this.listedCache) if (start <= now) this.listedCache.delete(k);
    for (const t of hourlyTargets(now, this.listKeys, this.listAhead, this.listLead)) {
      const cacheKey = `${t.label}@${t.start}`;
      if (this.listedCache.has(cacheKey)) continue;
      const action = `list:${cacheKey}`;
      if (!this.gate.ready(action, this.wallNowMs())) continue;
      const existing = await this.core.seriesIdOf(t.grade, t.region, t.dataClass, t.window, t.start);
      if (existing !== 0n) {
        this.listedCache.set(cacheKey, t.start);
        continue;
      }
      try {
        const created = await this.core.createSeries(t.grade, t.region, t.dataClass, t.window, t.start, t.end);
        this.listedCache.set(cacheKey, t.start);
        this.gate.success(action);
        listed.push({ seriesId: created.seriesId, label: t.label, start: t.start, hash: created.hash });
        this.logger.info('listed series', { seriesId: created.seriesId, key: t.label, window: 'H', start: t.start, tx: created.hash });
      } catch (error) {
        const name = errorName(error);
        if (name === 'DuplicateSeries') {
          this.listedCache.set(cacheKey, t.start);
          continue;
        }
        if (name === 'StartInPast') {
          this.logger.debug('series start passed before listing', { key: t.label, start: t.start });
          continue;
        }
        if (name === 'AccessControlUnauthorizedAccount') {
          this.listing = 'lister-lacks-role';
          this.listerCheckedAtMs = this.wallNowMs();
          this.logger.error('the lister account lost LISTER_ROLE on CapacityToken: hourly series are not listed', { lister: this.core.listerAddress });
          return false;
        }
        this.actionFailed('list', action, error, errors, { key: t.label, start: t.start });
      }
    }
    return false;
  }

  // ── 2. publication ───────────────────────────────────────────────────────────────────────

  private async publish(published: PublishedEntry[], counters: { broadcasts: number }, errors: StageError[]): Promise<boolean> {
    const [now, periodLength, keys] = await Promise.all([this.core.now(), this.core.periodLength(), this.core.indexKeys()]);
    if (keys.length === 0) return false;
    const open = firstOpenPeriod(now - this.margin, periodLength);
    const progress = await Promise.all(keys.map((k) => this.core.keyProgress(k)));
    const wall = this.wallNowMs();
    const plan = publishPlan(
      progress.filter((p) => this.gate.ready(`publish:${p.key}`, wall)),
      open,
      this.maxPublish,
    );
    const stopped = new Set<Hex>();
    for (const item of plan.items) {
      if (stopped.has(item.key)) continue;
      const action = `publish:${item.key}`;
      try {
        const point = await this.core.publish(item.key, item.period);
        this.gate.success(action);
        published.push({ key: item.key, label: label(item.key), period: item.period, value: point.value, flags: point.flags, hash: point.hash });
        this.logger.info('published index point', { key: label(item.key), period: item.period, value: point.value, flags: point.flags, n: point.n, tx: point.hash });
      } catch (error) {
        stopped.add(item.key);
        const name = errorName(error);
        if (name === 'PeriodNotEnded' || name === 'AlreadyPublished' || name === 'PeriodOutOfSequence') {
          // the chain disagrees on time, or someone else published meanwhile: plan again next tick
          this.logger.debug('index period not published now', { key: label(item.key), period: item.period, reason: name });
        } else {
          this.actionFailed('publish', action, error, errors, { key: label(item.key), period: item.period });
        }
        continue;
      }
      if (this.broadcastReady()) {
        if (await this.broadcast(item.key, errors)) counters.broadcasts++;
      }
    }
    return plan.backlog > BigInt(plan.items.length) && stopped.size === 0;
  }

  /**
   * Whether to broadcast after a publish. Broadcasting paused by a missing role or destination is
   * tried again ROLE_RECHECK_MS later, so a fix on chain is picked up without a restart.
   */
  private broadcastReady(): boolean {
    if (this.broadcastState === 'keeper-lacks-role' || this.broadcastState === 'destination-not-set') {
      if (this.wallNowMs() - this.broadcastPausedAtMs < ROLE_RECHECK_MS) return false;
      this.broadcastState = 'enabled';
    }
    return this.broadcastState === 'enabled';
  }

  private async broadcast(key: Hex, errors: StageError[]): Promise<boolean> {
    try {
      const tx = await this.core.broadcast(key);
      this.logger.debug('broadcast index point', { key: label(key), tx: tx.hash });
      return true;
    } catch (error) {
      const name = errorName(error);
      if (name === 'AlreadyBroadcast') {
        // broadcasting is open to anyone: someone else sent this point first
        this.logger.debug('index point already broadcast', { key: label(key) });
        return false;
      }
      if (name === 'AccessControlUnauthorizedAccount' || name === 'DestinationNotSet') {
        this.broadcastState = name === 'DestinationNotSet' ? 'destination-not-set' : 'keeper-lacks-role';
        this.broadcastPausedAtMs = this.wallNowMs();
        this.logger.error(
          name === 'DestinationNotSet'
            ? 'IndexBroadcaster has no mirror set: index points are not sent to C-Chain (checked again in 5 min)'
            : 'the keeper account may not call IndexBroadcaster.broadcast: index points are not sent to the mirror (checked again in 5 min)',
          { keeper: this.core.keeperAddress, error: errorMessage(error) },
        );
        return false;
      }
      const message = errorMessage(error);
      errors.push({ stage: 'publish', message });
      this.logger.warn('broadcast failed; the mirror gets the next point', { key: label(key), error: message });
      return false;
    }
  }

  // ── 3. settlement ────────────────────────────────────────────────────────────────────────

  /** Ended series at or above the cursor whose sellers are not all settled (also advances the cursor). */
  private async pendingSeries(now: bigint): Promise<PendingSeries[]> {
    const count = await this.core.seriesCount();
    const ids: bigint[] = [];
    for (let id = this.settleCursor; id <= count; id++) if (!this.doneSeries.has(id)) ids.push(id);
    const out: PendingSeries[] = [];
    for (let i = 0; i < ids.length; i += 50) {
      const chunk = ids.slice(i, i + 50);
      const terms = await Promise.all(
        chunk.map(async (id) => {
          let s = this.seriesCache.get(id);
          if (!s) {
            s = await this.core.getSeries(id);
            this.seriesCache.set(id, s);
          }
          return { ...s, id };
        }),
      );
      const ended = terms.filter((s) => now >= s.end);
      const books = await Promise.all(ended.map((s) => this.core.seriesBook(s.id)));
      ended.forEach((s, j) => {
        const book = books[j]!;
        if (seriesDone(s.end, now, book.sellerCount, book.settledSellers)) this.doneSeries.add(s.id);
        else out.push(s);
      });
    }
    const before = this.settleCursor;
    this.settleCursor = advanceCursor(this.settleCursor, this.doneSeries);
    for (let id = before; id < this.settleCursor; id++) this.seriesCache.delete(id);
    return out;
  }

  private async settle(settled: SettledEntry[], counters: { upkeeps: number; upkeepFailures: number }, errors: StageError[]): Promise<boolean> {
    const now = (await this.core.now()) - this.margin;
    const pending = await this.pendingSeries(now);
    if (pending.length === 0) return false;
    if (this.settleVia === 'upkeep') return this.settleViaUpkeep(pending[0]!.id, settled, counters, errors);

    const grace = await this.core.reportGrace();
    for (const s of pending) {
      const sellers = await this.core.sellersOf(s.id);
      const states = await Promise.all(
        sellers.map(async (seller) => {
          const isSettled = await this.core.sellerSettled(s.id, seller);
          return { seller, settled: isSettled, reported: isSettled ? false : await this.core.reportExists(s.id, seller) };
        }),
      );
      for (const seller of dueSellers(s.end, grace, now, states)) {
        if (settled.length >= this.maxSettle) return true;
        const action = `settle:${s.id}:${seller.toLowerCase()}`;
        if (!this.gate.ready(action, this.wallNowMs())) continue;
        try {
          const r = await this.core.settleSeller(s.id, seller);
          this.gate.success(action);
          settled.push({ seriesId: s.id, seller, via: 'direct' });
          this.logger.info('settled seller', { seriesId: s.id, seller, deliveredBps: r.deliveredBps, defaulted: r.defaulted, tx: r.hash });
        } catch (error) {
          const name = errorName(error);
          if (name === 'AlreadySettled') continue;
          if (name !== undefined && NOT_YET.has(name)) {
            this.logger.debug('seller not settleable yet', { seriesId: s.id, seller, reason: name });
            continue;
          }
          this.actionFailed('settle', action, error, errors, { seriesId: s.id, seller });
        }
      }
    }
    return false;
  }

  private async settleViaUpkeep(fromSeriesId: bigint, settled: SettledEntry[], counters: { upkeeps: number; upkeepFailures: number }, errors: StageError[]): Promise<boolean> {
    const action = 'upkeep';
    if (!this.gate.ready(action, this.wallNowMs())) return false;
    while (settled.length < this.maxSettle) {
      const check = await this.core.checkUpkeep(fromSeriesId, 0n, Math.min(this.upkeepMaxItems, this.maxSettle - settled.length));
      if (!check.needed) return false;
      let result;
      try {
        result = await this.core.performUpkeep(check.performData);
      } catch (error) {
        this.actionFailed('settle', action, error, errors, { pairs: check.pairs.length });
        return false;
      }
      counters.upkeeps++;
      counters.upkeepFailures += result.failed;
      for (const p of result.settledPairs) settled.push({ seriesId: p.seriesId, seller: p.seller, via: 'upkeep' });
      for (const f of result.failures) {
        const reason = settlementFailureReason(f.reason);
        errors.push({ stage: 'settle', message: `settleSeller(${f.seriesId}, ${f.seller}) failed in performUpkeep: ${reason}` });
        this.logger.warn('settlement failed inside performUpkeep', { seriesId: f.seriesId, seller: f.seller, reason, tx: result.hash });
      }
      this.logger.info('performed upkeep', { settled: result.settled, failed: result.failed, tx: result.hash });
      if (result.settled === 0) {
        // nothing moved: wait before paying for the same failing pairs again
        this.gate.failure(action, this.wallNowMs());
        return false;
      }
      this.gate.success(action);
      if (check.pairs.length < this.upkeepMaxItems) return false;
    }
    return true;
  }
}
