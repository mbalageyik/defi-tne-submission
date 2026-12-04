/**
 * Delivery accounting per (series × seller) and the deliveredBps rule of SPEC §5.1:
 *
 *   contracted = position lots × series lotDTok
 *   S_avail    = (1 − availability) × contracted,   availability = probes passed / probes run in the window
 *   S_traffic  = dTok of failed buyer requests routed to the seller that the seller caused, at most contracted
 *   S          = max(S_avail, S_traffic)
 *   deliveredBps = floor(1e4 × (1 − S / contracted))
 *
 * Which failures the seller caused is decided per attempt by the gateway (server.ts): a failed receipt
 * with failedDTokScaled 0 carries the reason it does not count (`excused`). The ledger is rebuilt from
 * the append-only JSONL files at startup, so a restart keeps the evidence. A seller without probes has
 * unknown availability, which is not evidence of a shortfall (S_avail = 0).
 */
import { DTOK_SCALE, type NodeUsage } from '@tne/sdk';
import { getAddress, type Address } from 'viem';
import type { DataStore } from './storage.js';

const BPS = 10_000n;

export interface DeliveryInputs {
  /** lots × lotDTok. */
  readonly contractedDTok: bigint;
  readonly probesTotal: number;
  readonly probesPassed: number;
  /** Σ dTok of failed requests routed to the seller, scaled by DTOK_SCALE. */
  readonly failedScaled: bigint;
  /** Σ dTok served, scaled by DTOK_SCALE. */
  readonly servedScaled: bigint;
}

export interface DeliveryOutcome {
  readonly contractedDTok: bigint;
  /** passed / total in basis points (floor); null without probes. */
  readonly availabilityBps: number | null;
  /** (1 − availability) × contracted, rounded up to whole dTok. */
  readonly availabilityShortfallDTok: bigint;
  /** Failed-request dTok, rounded up, at most contracted. */
  readonly trafficShortfallDTok: bigint;
  /** S = max of the two. */
  readonly shortfallDTok: bigint;
  readonly deliveredBps: number;
  /** Which term set S. */
  readonly boundBy: 'availability' | 'traffic' | 'none';
  /** Served dTok, whole (floor) — the report's informational servedDTok. */
  readonly servedDTok: bigint;
}

const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

/** SPEC §5.1 deliveredBps with exact integer arithmetic (the availability term is kept as a fraction). */
export function computeDelivery(inputs: DeliveryInputs): DeliveryOutcome {
  const contracted = inputs.contractedDTok;
  if (contracted < 0n) throw new RangeError('contractedDTok must be non-negative');
  const { probesTotal: total, probesPassed: passed } = inputs;
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(passed) || total < 0 || passed < 0 || passed > total) {
    throw new RangeError('expected 0 ≤ probesPassed ≤ probesTotal');
  }
  if (inputs.failedScaled < 0n || inputs.servedScaled < 0n) throw new RangeError('dTok amounts must be non-negative');
  const servedDTok = inputs.servedScaled / DTOK_SCALE;
  const failedDTok = ceilDiv(inputs.failedScaled, DTOK_SCALE);
  const trafficShortfallDTok = failedDTok < contracted ? failedDTok : contracted;

  if (contracted === 0n) {
    return {
      contractedDTok: 0n,
      availabilityBps: total > 0 ? Number((BigInt(passed) * BPS) / BigInt(total)) : null,
      availabilityShortfallDTok: 0n,
      trafficShortfallDTok: 0n,
      shortfallDTok: 0n,
      deliveredBps: 10_000,
      boundBy: 'none',
      servedDTok,
    };
  }

  // availability term: 1 − S_avail / contracted = passed / total
  const availabilityBps = total > 0 ? Number((BigInt(passed) * BPS) / BigInt(total)) : null;
  const failedProbes = BigInt(total - passed);
  const availabilityShortfallDTok = total > 0 ? ceilDiv(contracted * failedProbes, BigInt(total)) : 0n;
  const availDelivered = total > 0 ? (BigInt(passed) * BPS) / BigInt(total) : BPS;
  // traffic term: 1 − S_traffic / contracted
  const trafficDelivered = ((contracted - trafficShortfallDTok) * BPS) / contracted;
  const deliveredBps = Number(availDelivered < trafficDelivered ? availDelivered : trafficDelivered);

  // compare S_avail (fraction contracted × failed / total) with S_traffic exactly
  const availNumerator = contracted * failedProbes; // S_avail × total
  const trafficNumerator = trafficShortfallDTok * BigInt(total > 0 ? total : 1);
  let boundBy: DeliveryOutcome['boundBy'] = 'none';
  if (total > 0 && failedProbes > 0n && availNumerator >= trafficNumerator) boundBy = 'availability';
  else if (trafficShortfallDTok > 0n) boundBy = 'traffic';
  const shortfallDTok = availabilityShortfallDTok > trafficShortfallDTok ? availabilityShortfallDTok : trafficShortfallDTok;

  return {
    contractedDTok: contracted,
    availabilityBps,
    availabilityShortfallDTok,
    trafficShortfallDTok,
    shortfallDTok,
    deliveredBps,
    boundBy,
    servedDTok,
  };
}

export type ReceiptStatus = 'ok' | 'failed' | 'cancelled';

/**
 * Why a failed attempt is not the seller's shortfall:
 * - `outside_terms`: the request may exceed the grade's context at par (by the gateway's upper bound of its tokens);
 * - `request_rejected`: the backend refused the request itself and no other seller served it;
 * - `over_contracted_load`: the seller already had a minute of its contracted dTok in flight when it got the job;
 * - `output_beyond_time_limit`: the output streamed at the grade's speed floor or faster until the job time limit;
 * - `output_limit`: the output exceeded the gateway's per-job limit;
 * - `buyer_entitlement`: the buyer's failures against this seller already equal its entitlement so far.
 */
export type FailureExcuse =
  | 'outside_terms'
  | 'request_rejected'
  | 'over_contracted_load'
  | 'output_beyond_time_limit'
  | 'output_limit'
  | 'buyer_entitlement';

/** One routed request attempt (JSONL under receipts/). */
export interface UsageReceipt {
  readonly id: string;
  readonly requestId: string;
  readonly attempt: number;
  /** Wall time, ISO-8601. */
  readonly at: string;
  /** Chain time estimate when the request was routed, unix seconds. */
  readonly chainTime: string;
  readonly seriesId: string;
  readonly buyer: Address;
  readonly seller: Address;
  /** Gateway connection id of the node. */
  readonly node: string;
  readonly backend: string;
  readonly model: string;
  readonly stream: boolean;
  readonly status: ReceiptStatus;
  readonly error?: string;
  /** Usage billed: the node's report bounded by what the gateway observed. */
  readonly usage?: NodeUsage;
  /** The node's own report, when it was more than the gateway billed. */
  readonly reportedUsage?: NodeUsage;
  /** Served normalized dTok (decimal) and the exact scaled amount. */
  readonly dTok: string;
  readonly dTokScaled: string;
  /** Scaled dTok this attempt adds to the seller's traffic shortfall (failed attempts only). */
  readonly failedDTokScaled: string;
  /** Why a failed attempt does not count against the seller (failedDTokScaled 0), when it does not. */
  readonly excused?: FailureExcuse;
  readonly ttftMs?: number;
  readonly durationMs: number;
  readonly tokPerSec?: number;
}

/** A probe outcome for one seller in one series (JSONL under probes/). */
export interface ProbeRecord {
  readonly kind: 'probe';
  readonly id: string;
  readonly at: string;
  readonly chainTime: string;
  readonly seller: Address;
  readonly passed: boolean;
  readonly completed: boolean;
  readonly tokPerSec: number | null;
  readonly floorTokPerSec: number;
  readonly durationMs: number | null;
  readonly error: string | null;
  readonly node: string | null;
  readonly backend: string | null;
}

/** The gateway observed the series' window as active (it can attest it). */
export interface WatchRecord {
  readonly kind: 'watch';
  readonly at: string;
  readonly chainTime: string;
}

export interface SellerStats {
  readonly requests: number;
  readonly ok: number;
  readonly failed: number;
  /** Failed attempts that do not count against the seller (their receipts say why). */
  readonly excused: number;
  readonly cancelled: number;
  readonly servedScaled: bigint;
  readonly failedScaled: bigint;
  readonly probesTotal: number;
  readonly probesPassed: number;
  readonly lastProbe: ProbeRecord | undefined;
}

interface MutableSellerStats {
  requests: number;
  ok: number;
  failed: number;
  excused: number;
  cancelled: number;
  servedScaled: bigint;
  failedScaled: bigint;
  probesTotal: number;
  probesPassed: number;
  lastProbe: ProbeRecord | undefined;
}

interface SeriesState {
  watched: boolean;
  inflight: number;
  readonly sellers: Map<string, MutableSellerStats>;
}

export interface BuyerSeriesUsage {
  readonly seriesId: string;
  readonly requests: number;
  readonly failed: number;
  readonly dTok: string;
  readonly dTokScaled: bigint;
}

const RECENT_RECEIPTS = 100;

const emptyStats = (): MutableSellerStats => ({
  requests: 0,
  ok: 0,
  failed: 0,
  excused: 0,
  cancelled: 0,
  servedScaled: 0n,
  failedScaled: 0n,
  probesTotal: 0,
  probesPassed: 0,
  lastProbe: undefined,
});

/** Aggregates per series, seller and buyer, backed by the JSONL files of a DataStore. */
export class DeliveryLedger {
  private readonly series = new Map<string, SeriesState>();
  private readonly buyers = new Map<string, { perSeries: Map<string, { requests: number; failed: number; dTokScaled: bigint }>; recent: UsageReceipt[] }>();
  /** Σ failedDTokScaled per (series, seller, buyer). */
  private readonly failedByBuyer = new Map<string, bigint>();
  readonly store: DataStore;

  constructor(store: DataStore) {
    this.store = store;
  }

  private state(seriesId: bigint | string): SeriesState {
    const k = String(seriesId);
    let s = this.series.get(k);
    if (!s) {
      s = { watched: false, inflight: 0, sellers: new Map() };
      this.series.set(k, s);
    }
    return s;
  }

  private seller(seriesId: bigint | string, seller: Address): MutableSellerStats {
    const s = this.state(seriesId);
    const k = seller.toLowerCase();
    let st = s.sellers.get(k);
    if (!st) {
      st = emptyStats();
      s.sellers.set(k, st);
    }
    return st;
  }

  /** Rebuilds the aggregates from disk (call once at startup). */
  replay(): void {
    for (const seriesId of this.store.seriesWithData()) {
      for (const rec of this.store.readJsonl(this.store.probesFile(seriesId))) {
        const r = rec as Partial<ProbeRecord | WatchRecord>;
        if (r.kind === 'watch') this.state(seriesId).watched = true;
        else if (r.kind === 'probe') this.applyProbe(seriesId, r as ProbeRecord);
      }
      for (const rec of this.store.readJsonl(this.store.receiptsFile(seriesId))) this.applyReceipt(rec as UsageReceipt);
    }
  }

  /** Records that the series' window was observed active (persisted once). */
  markWatched(seriesId: bigint, chainTime: bigint, wallMs: number = Date.now()): void {
    const s = this.state(seriesId);
    if (s.watched) return;
    s.watched = true;
    const record: WatchRecord = { kind: 'watch', at: new Date(wallMs).toISOString(), chainTime: chainTime.toString() };
    this.store.appendJsonl(this.store.probesFile(seriesId), record);
  }

  isWatched(seriesId: bigint): boolean {
    return this.series.get(String(seriesId))?.watched ?? false;
  }

  /** Series whose window the gateway observed, ascending. */
  watchedSeries(): bigint[] {
    return [...this.series.entries()]
      .filter(([, s]) => s.watched)
      .map(([k]) => BigInt(k))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }

  /** In-flight requests of a series (the attestor waits for them). */
  begin(seriesId: bigint): void {
    this.state(seriesId).inflight++;
  }

  end(seriesId: bigint): void {
    const s = this.state(seriesId);
    s.inflight = Math.max(0, s.inflight - 1);
  }

  inflight(seriesId: bigint): number {
    return this.series.get(String(seriesId))?.inflight ?? 0;
  }

  recordReceipt(receipt: UsageReceipt): void {
    this.store.appendJsonl(this.store.receiptsFile(BigInt(receipt.seriesId)), receipt);
    this.applyReceipt(receipt);
  }

  recordProbe(seriesId: bigint, probe: ProbeRecord): void {
    this.store.appendJsonl(this.store.probesFile(seriesId), probe);
    this.applyProbe(seriesId, probe);
  }

  private applyReceipt(r: UsageReceipt): void {
    const st = this.seller(r.seriesId, getAddress(r.seller));
    st.requests++;
    if (r.status === 'ok') st.ok++;
    else if (r.status === 'failed') {
      st.failed++;
      if (BigInt(r.failedDTokScaled) === 0n) st.excused++;
    } else st.cancelled++;
    st.servedScaled += BigInt(r.dTokScaled);
    st.failedScaled += BigInt(r.failedDTokScaled);
    if (BigInt(r.failedDTokScaled) > 0n) {
      const fk = `${r.seriesId}:${r.seller.toLowerCase()}:${r.buyer.toLowerCase()}`;
      this.failedByBuyer.set(fk, (this.failedByBuyer.get(fk) ?? 0n) + BigInt(r.failedDTokScaled));
    }

    const bk = r.buyer.toLowerCase();
    let b = this.buyers.get(bk);
    if (!b) {
      b = { perSeries: new Map(), recent: [] };
      this.buyers.set(bk, b);
    }
    let ps = b.perSeries.get(r.seriesId);
    if (!ps) {
      ps = { requests: 0, failed: 0, dTokScaled: 0n };
      b.perSeries.set(r.seriesId, ps);
    }
    ps.requests++;
    if (r.status === 'failed') ps.failed++;
    ps.dTokScaled += BigInt(r.dTokScaled);
    b.recent.push(r);
    if (b.recent.length > RECENT_RECEIPTS) b.recent.splice(0, b.recent.length - RECENT_RECEIPTS);
  }

  private applyProbe(seriesId: bigint | string, p: ProbeRecord): void {
    const st = this.seller(seriesId, getAddress(p.seller));
    st.probesTotal++;
    if (p.passed) st.probesPassed++;
    st.lastProbe = p;
  }

  /** Scaled dTok of `buyer`'s failed requests counted against `seller` in a series. */
  failedOf(seriesId: bigint, seller: Address, buyer: Address): bigint {
    return this.failedByBuyer.get(`${seriesId}:${seller.toLowerCase()}:${buyer.toLowerCase()}`) ?? 0n;
  }

  sellerStats(seriesId: bigint, seller: Address): SellerStats {
    const st = this.series.get(String(seriesId))?.sellers.get(seller.toLowerCase());
    return st ? { ...st } : { ...emptyStats() };
  }

  /** Delivery outcome so far (provisional while the window runs). */
  delivery(seriesId: bigint, seller: Address, contractedDTok: bigint): DeliveryOutcome {
    const st = this.sellerStats(seriesId, seller);
    return computeDelivery({
      contractedDTok,
      probesTotal: st.probesTotal,
      probesPassed: st.probesPassed,
      failedScaled: st.failedScaled,
      servedScaled: st.servedScaled,
    });
  }

  /** The buyer's usage by series and recent receipts (newest last). */
  buyerUsage(buyer: Address): { readonly series: BuyerSeriesUsage[]; readonly recent: readonly UsageReceipt[] } {
    const b = this.buyers.get(buyer.toLowerCase());
    if (!b) return { series: [], recent: [] };
    const series = [...b.perSeries.entries()].map(([seriesId, u]) => ({
      seriesId,
      requests: u.requests,
      failed: u.failed,
      dTokScaled: u.dTokScaled,
      dTok: formatScaledDTok(u.dTokScaled),
    }));
    return { series, recent: [...b.recent] };
  }

  /** Receipts of one seller in one series, read from disk (evidence). */
  receiptsOf(seriesId: bigint, seller: Address): UsageReceipt[] {
    const k = seller.toLowerCase();
    return (this.store.readJsonl(this.store.receiptsFile(seriesId)) as UsageReceipt[]).filter((r) => r.seller.toLowerCase() === k);
  }

  /** Probe records of one seller in one series, read from disk (evidence). */
  probesOf(seriesId: bigint, seller: Address): ProbeRecord[] {
    const k = seller.toLowerCase();
    return (this.store.readJsonl(this.store.probesFile(seriesId)) as (ProbeRecord | WatchRecord)[]).filter(
      (r): r is ProbeRecord => r.kind === 'probe' && r.seller.toLowerCase() === k,
    );
  }
}

/** Scaled dTok as a decimal string (exact). */
export function formatScaledDTok(scaled: bigint): string {
  const whole = scaled / DTOK_SCALE;
  const frac = (scaled % DTOK_SCALE).toString().padStart(5, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole.toString();
}
