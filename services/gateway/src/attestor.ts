/**
 * Attestor (SPEC §5.1). After a series ends, for every seller with a position:
 *
 *  1. builds the evidence bundle (contracted dTok, probe log, request outcomes, the shortfall terms
 *     and deliveredBps, the spot price and its source), writes it once as canonical JSON under
 *     `evidence/<instance>/<seriesId>/<seller>.json`; evidenceHash = keccak256 of those exact bytes;
 *  2. signs the EIP-712 DeliveryReport with every configured key that is an active oracle attestor;
 *  3. submits it to DeliveryOracle when it holds `threshold` signatures (demo: 1 of 1), otherwise
 *     publishes the signed report (GET /v1/evidence/:seriesId/:seller/report) for co-signers.
 *
 * Spot = the index value `latest(key).value` (an official value: a SUFFICIENT period's VWAP, or one
 * carried forward), else the seller's own VWAP, so the imbalance is the adder alone. A single print
 * (`lastPrint`) never sets the spot: it passes none of the index's sufficiency, concentration or
 * outlier tests, and one trade by anyone would otherwise price every report of the key.
 * Only series whose window the gateway observed are attested: without observations it has no
 * evidence, and the contract's report grace settles such sellers as full delivery.
 * The evidence file is written once and reused, so a restart re-signs the identical report.
 */
import {
  TxError,
  canonicalJson,
  deliveryOracleDomain,
  evidenceHash,
  orderSignaturesBySigner,
  signDeliveryReport,
  speedFloor,
  vwap,
  type DeliveryReport,
} from '@tne/sdk';
import type { Address, Hex, LocalAccount } from 'viem';
import { errorMessage, type Logger } from '../../shared/log.js';
import type { ChainView, SpotInputs } from './chain.js';
import { formatScaledDTok, type DeliveryLedger, type DeliveryOutcome } from './delivery.js';
import type { Market, SellerPosition, SeriesEntry } from './market.js';
import type { DataStore } from './storage.js';

export type SpotSource = 'index' | 'sellerVwap';

/** SPEC §5.1 spot rule: the key's official index value, else the seller's VWAP (never a single print). */
export function chooseSpot(inputs: SpotInputs, position: { readonly notional: bigint; readonly lots: bigint }, lotDTok: bigint): { price: bigint; source: SpotSource } {
  if (inputs.indexValue > 0n) return { price: inputs.indexValue, source: 'index' };
  return { price: vwap(position.notional, position.lots, lotDTok), source: 'sellerVwap' };
}

const UINT64_MAX = (1n << 64n) - 1n;

export const EVIDENCE_KIND = 'tne.delivery-evidence';
export const EVIDENCE_VERSION = 1;

/** The evidence bundle (all integers above 2^53 as decimal strings). */
export interface Evidence {
  readonly kind: typeof EVIDENCE_KIND;
  readonly version: typeof EVIDENCE_VERSION;
  readonly chainId: number;
  readonly deliveryOracle: Address;
  readonly gateway: { readonly instance: string; readonly attestors: readonly Address[]; readonly probeIntervalSeconds: number; readonly mockSpeedTrusted: boolean };
  readonly series: {
    readonly id: string;
    readonly ticker: string;
    readonly grade: number;
    readonly region: number;
    readonly dataClass: number;
    readonly window: number;
    readonly start: string;
    readonly end: string;
    readonly lotDTok: string;
    readonly indexKey: Hex;
  };
  readonly seller: Address;
  readonly position: { readonly lots: string; readonly notional: string };
  readonly contractedDTok: string;
  readonly rule: string;
  readonly availability: {
    readonly probes: number;
    readonly passed: number;
    readonly availabilityBps: number | null;
    readonly speedFloorTokPerSec: number;
    /** [chainTime, passed 1|0, tokPerSec|null, error|null] per probe. */
    readonly log: readonly (readonly [string, number, number | null, string | null])[];
  };
  readonly traffic: {
    readonly requests: number;
    readonly ok: number;
    readonly failed: number;
    /** Failed attempts that do not count against the seller (failedDTokScaled 0; the receipts say why). */
    readonly excused: number;
    readonly cancelled: number;
    readonly servedDTok: string;
    readonly failedDTok: string;
    /** [receiptId, status, dTokScaled, failedDTokScaled] per routed request attempt. */
    readonly receipts: readonly (readonly [string, string, string, string])[];
  };
  readonly shortfall: { readonly availabilityDTok: string; readonly trafficDTok: string; readonly totalDTok: string; readonly boundBy: DeliveryOutcome['boundBy'] };
  readonly deliveredBps: number;
  readonly servedDTok: string;
  readonly spot: { readonly price: string; readonly source: SpotSource };
  readonly chainTime: string;
  readonly generatedAt: string;
}

export const DELIVERY_RULE =
  'deliveredBps = floor(1e4 × (1 − S / contracted)); S = max(S_avail, S_traffic); S_avail = (1 − probes passed / probes run) × contracted; ' +
  'S_traffic = dTok of failed buyer requests routed to the seller that the seller caused, at most contracted ' +
  '(not counted: requests beyond the grade’s context at par, refusals no other seller served, jobs sent while the seller had a minute of its contracted dTok in flight, ' +
  'outputs streamed at the speed floor past the job time limit; each buyer counts for at most its entitlement so far); contracted = lots × lotDTok (SPEC §5.1)';

export type ReportStatus = 'awaiting_signatures' | 'signed' | 'onchain' | 'failed';

/** `<seller>.report.json`: the signed report and its submission state. */
export interface ReportState {
  readonly version: 1;
  readonly chainId: number;
  readonly oracle: Address;
  readonly report: { readonly seriesId: string; readonly seller: Address; readonly deliveredBps: number; readonly spotPrice: string; readonly servedDTok: string; readonly evidenceHash: Hex };
  readonly signatures: readonly { readonly signer: Address; readonly signature: Hex }[];
  readonly threshold: number;
  readonly status: ReportStatus;
  readonly txHash: Hex | null;
  /** Who put the report on chain: this gateway, or another submitter. */
  readonly submittedBy: 'gateway' | 'other' | null;
  readonly error: string | null;
  readonly attempts: number;
  readonly nextAttemptAt: string | null;
  readonly updatedAt: string;
}

export interface AttestorOptions {
  readonly chain: ChainView;
  readonly market: Market;
  readonly ledger: DeliveryLedger;
  readonly store: DataStore;
  readonly logger: Logger;
  /** Attestor keys held by this gateway. */
  readonly signers: readonly LocalAccount[];
  readonly instance: string;
  readonly probeIntervalSeconds: number;
  readonly trustMockSpeed: boolean;
  /** Interval between attestation rounds, ms (default 5,000). */
  readonly intervalMs?: number;
  readonly nowMs?: () => number;
}

export interface AttestRound {
  readonly chainTime: bigint;
  readonly reports: readonly ReportState[];
}

const MAX_BACKOFF_MS = 300_000;

export class Attestor {
  private readonly o: AttestorOptions;
  private readonly nowMs: () => number;
  private readonly done = new Set<string>();
  private timer: NodeJS.Timeout | undefined;
  private stopped = true;
  private running: Promise<AttestRound> | undefined;

  constructor(options: AttestorOptions) {
    this.o = options;
    this.nowMs = options.nowMs ?? Date.now;
  }

  get enabled(): boolean {
    return this.o.signers.length > 0;
  }

  get attestors(): readonly Address[] {
    return this.o.signers.map((s) => s.address);
  }

  start(): void {
    if (!this.stopped || !this.enabled) return;
    this.stopped = false;
    const interval = this.o.intervalMs ?? 5_000;
    const loop = (): void => {
      if (this.stopped) return;
      void this.tick()
        .catch((error: unknown) => this.o.logger.warn('attestation round failed', { error: errorMessage(error) }))
        .finally(() => {
          if (!this.stopped) this.timer = setTimeout(loop, interval);
        });
    };
    this.timer = setTimeout(loop, interval);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.running?.catch(() => undefined);
  }

  /** One round over every observed series that has ended. Rounds never overlap. */
  tick(): Promise<AttestRound> {
    this.running ??= this.round().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  /** The saved report state of a seller in a series, if any. */
  reportState(seriesId: bigint, seller: Address): ReportState | undefined {
    const text = this.o.store.readText(this.o.store.reportFile(seriesId, seller));
    if (text === undefined) return undefined;
    try {
      return JSON.parse(text) as ReportState;
    } catch {
      return undefined;
    }
  }

  private async round(): Promise<AttestRound> {
    const { chain, market, ledger } = this.o;
    const now = await chain.now();
    const reports: ReportState[] = [];
    if (!this.enabled) return { chainTime: now, reports };
    let signers: LocalAccount[] | undefined;
    let threshold: number | undefined;
    for (const seriesId of ledger.watchedSeries()) {
      const key = seriesId.toString();
      if (this.done.has(key)) continue;
      const entry = await market.getSeries(seriesId);
      if (!entry || now < entry.series.end) continue;
      if (ledger.inflight(seriesId) > 0) continue; // requests admitted before the end are still running
      signers ??= await this.activeSigners();
      threshold ??= await chain.oracleThreshold();
      let complete = true;
      for (const position of await market.positions(entry, now)) {
        const state = await this.attest(entry, position, now, signers, threshold);
        reports.push(state);
        if (state.status !== 'onchain') complete = false;
      }
      if (complete) this.done.add(key);
    }
    return { chainTime: now, reports };
  }

  private async activeSigners(): Promise<LocalAccount[]> {
    const flags = await Promise.all(this.o.signers.map((s) => this.o.chain.isAttestor(s.address)));
    const active = this.o.signers.filter((_, i) => flags[i]);
    if (active.length < this.o.signers.length) {
      const inactive = this.o.signers.filter((_, i) => !flags[i]).map((s) => s.address);
      this.o.logger.warn('configured keys that are not DeliveryOracle attestors are not used', { inactive });
    }
    return active;
  }

  /** Builds the evidence bundle of one seller (pure apart from the ledger reads). */
  buildEvidence(entry: SeriesEntry, position: SellerPosition, spot: { price: bigint; source: SpotSource }, now: bigint): Evidence {
    const { ledger, chain } = this.o;
    const s = entry.series;
    const contracted = position.lots * s.lotDTok;
    const outcome = ledger.delivery(entry.id, position.seller, contracted);
    const stats = ledger.sellerStats(entry.id, position.seller);
    const probes = ledger.probesOf(entry.id, position.seller);
    const receipts = ledger.receiptsOf(entry.id, position.seller);
    return {
      kind: EVIDENCE_KIND,
      version: EVIDENCE_VERSION,
      chainId: chain.chainId,
      deliveryOracle: chain.oracle,
      gateway: {
        instance: this.o.instance,
        attestors: this.attestors,
        probeIntervalSeconds: this.o.probeIntervalSeconds,
        mockSpeedTrusted: this.o.trustMockSpeed,
      },
      series: {
        id: entry.id.toString(),
        ticker: entry.ticker,
        grade: s.grade,
        region: s.region,
        dataClass: s.dataClass,
        window: s.window,
        start: s.start.toString(),
        end: s.end.toString(),
        lotDTok: s.lotDTok.toString(),
        indexKey: s.indexKey,
      },
      seller: position.seller,
      position: { lots: position.lots.toString(), notional: position.notional.toString() },
      contractedDTok: contracted.toString(),
      rule: DELIVERY_RULE,
      availability: {
        probes: stats.probesTotal,
        passed: stats.probesPassed,
        availabilityBps: outcome.availabilityBps,
        speedFloorTokPerSec: speedFloor(s.grade),
        log: probes.map((p) => [p.chainTime, p.passed ? 1 : 0, p.tokPerSec, p.error] as const),
      },
      traffic: {
        requests: stats.requests,
        ok: stats.ok,
        failed: stats.failed,
        excused: stats.excused,
        cancelled: stats.cancelled,
        servedDTok: formatScaledDTok(stats.servedScaled),
        failedDTok: formatScaledDTok(stats.failedScaled),
        receipts: receipts.map((r) => [r.id, r.status, r.dTokScaled, r.failedDTokScaled] as const),
      },
      shortfall: {
        availabilityDTok: outcome.availabilityShortfallDTok.toString(),
        trafficDTok: outcome.trafficShortfallDTok.toString(),
        totalDTok: outcome.shortfallDTok.toString(),
        boundBy: outcome.boundBy,
      },
      deliveredBps: outcome.deliveredBps,
      servedDTok: (outcome.servedDTok > UINT64_MAX ? UINT64_MAX : outcome.servedDTok).toString(),
      spot: { price: spot.price.toString(), source: spot.source },
      chainTime: now.toString(),
      generatedAt: new Date(this.nowMs()).toISOString(),
    };
  }

  private write(seriesId: bigint, seller: Address, state: ReportState): ReportState {
    this.o.store.writeAtomic(this.o.store.reportFile(seriesId, seller), `${JSON.stringify(state, null, 2)}\n`);
    return state;
  }

  private async attest(entry: SeriesEntry, position: SellerPosition, now: bigint, signers: readonly LocalAccount[], threshold: number): Promise<ReportState> {
    const { chain, store, logger } = this.o;
    const seller = position.seller;
    const previous = this.reportState(entry.id, seller);
    if (previous?.status === 'onchain') return previous;
    if (previous?.nextAttemptAt && Date.parse(previous.nextAttemptAt) > this.nowMs()) return previous;

    // the evidence is written once; later rounds re-sign exactly the same report
    const evidenceFile = store.evidenceFile(entry.id, seller);
    let text = store.readText(evidenceFile);
    if (text === undefined) {
      const spotInputs = await chain.spotInputs(entry.series.indexKey);
      const spot = chooseSpot(spotInputs, position, entry.series.lotDTok);
      text = canonicalJson(this.buildEvidence(entry, position, spot, now));
      store.writeAtomic(evidenceFile, text);
    }
    const evidence = JSON.parse(text) as Evidence;
    const report: DeliveryReport = {
      seriesId: entry.id,
      seller,
      deliveredBps: evidence.deliveredBps,
      spotPrice: BigInt(evidence.spot.price),
      servedDTok: BigInt(evidence.servedDTok),
      evidenceHash: evidenceHash(text),
    };
    const domain = deliveryOracleDomain(chain.chainId, chain.oracle);
    const signatures = await Promise.all(signers.map(async (s) => ({ signer: s.address, signature: await signDeliveryReport(s, domain, report) })));
    const base = {
      version: 1 as const,
      chainId: chain.chainId,
      oracle: chain.oracle,
      report: {
        seriesId: entry.id.toString(),
        seller,
        deliveredBps: report.deliveredBps,
        spotPrice: report.spotPrice.toString(),
        servedDTok: report.servedDTok.toString(),
        evidenceHash: report.evidenceHash,
      },
      signatures,
      threshold,
      attempts: previous?.attempts ?? 0,
    };
    const stamp = (): string => new Date(this.nowMs()).toISOString();

    if (await chain.reportExists(entry.id, seller)) {
      return this.write(entry.id, seller, { ...base, status: 'onchain', txHash: previous?.txHash ?? null, submittedBy: previous?.txHash ? 'gateway' : 'other', error: null, nextAttemptAt: null, updatedAt: stamp() });
    }
    if (signatures.length < threshold) {
      if (previous?.status === 'awaiting_signatures' && previous.signatures.length === signatures.length && previous.threshold === threshold) return previous;
      return this.write(entry.id, seller, {
        ...base,
        status: 'awaiting_signatures',
        txHash: null,
        submittedBy: null,
        error: `holds ${signatures.length} of ${threshold} attestor signatures`,
        nextAttemptAt: null,
        updatedAt: stamp(),
      });
    }
    const attempts = base.attempts + 1;
    try {
      const txHash = await chain.submitReport(report, orderSignaturesBySigner(signatures));
      logger.info('delivery report submitted', { series: entry.id, seller, deliveredBps: report.deliveredBps, tx: txHash });
      return this.write(entry.id, seller, { ...base, attempts, status: 'onchain', txHash, submittedBy: 'gateway', error: null, nextAttemptAt: null, updatedAt: stamp() });
    } catch (error) {
      const name = error instanceof TxError ? error.errorName : undefined;
      if (name === 'ReportExists') {
        return this.write(entry.id, seller, { ...base, attempts, status: 'onchain', txHash: null, submittedBy: 'other', error: null, nextAttemptAt: null, updatedAt: stamp() });
      }
      if (name === 'WindowNotEnded') {
        // our chain-time estimate ran ahead of the next block; retry next round
        return this.write(entry.id, seller, { ...base, attempts, status: 'signed', txHash: null, submittedBy: null, error: 'the chain has not reached the window end yet', nextAttemptAt: null, updatedAt: stamp() });
      }
      const backoff = Math.min(MAX_BACKOFF_MS, (this.o.intervalMs ?? 5_000) * 2 ** Math.min(attempts, 10));
      logger.warn('delivery report submission failed', { series: entry.id, seller, attempts, error: errorMessage(error) });
      return this.write(entry.id, seller, {
        ...base,
        attempts,
        status: 'failed',
        txHash: null,
        submittedBy: null,
        error: errorMessage(error),
        nextAttemptAt: new Date(this.nowMs() + backoff).toISOString(),
        updatedAt: stamp(),
      });
    }
  }
}
