/**
 * Availability probes (SPEC §5.1): every PROBE_INTERVAL, each seller with an open position in an
 * active series gets one short generation job. The probe passes for a series if it completes and its
 * speed meets the series grade's floor (G1 40 · G2 60 · G3 150 · G4 400 tok/s). Speed is measured by the
 * gateway (completion tokens over the generation phase); a `mock` backend reports its configured speed
 * and that report is used when TRUST_MOCK_SPEED is on (default on local chains only). A seller with
 * no connected node fails the probe.
 */
import { probePasses, speedFloor } from '@tne/sdk';
import { randomBytes } from 'node:crypto';
import type { Address } from 'viem';
import { errorMessage, type Logger } from '../../shared/log.js';
import type { ChainView } from './chain.js';
import type { DeliveryLedger, ProbeRecord } from './delivery.js';
import type { Market, SeriesEntry } from './market.js';
import { JobFailure, type JobOutcome, type NodeSession } from './nodes.js';
import type { NodeRegistry } from './router.js';

/** The fixed probe prompt: short, deterministic for the mock backend, cheap for real ones. */
export const PROBE_MESSAGES = [
  { role: 'system' as const, content: 'You are answering an availability probe. Reply briefly.' },
  { role: 'user' as const, content: 'Count from one to thirty in words, separated by spaces.' },
];
export const PROBE_MAX_TOKENS = 64;

export interface ProberOptions {
  readonly chain: ChainView;
  readonly market: Market;
  readonly registry: NodeRegistry;
  readonly ledger: DeliveryLedger;
  readonly logger: Logger;
  /** Interval between probe rounds, ms. */
  readonly intervalMs: number;
  /** Probe deadline, ms (default 30,000). */
  readonly timeoutMs?: number;
  /** Use the speed a `mock` backend reports instead of the measured one. */
  readonly trustMockSpeed: boolean;
  /** Sellers probed at the same time (default 4). */
  readonly concurrency?: number;
  readonly nowMs?: () => number;
}

export interface ProbeRound {
  readonly chainTime: bigint;
  readonly series: number;
  readonly sellers: number;
  readonly passed: number;
  readonly failed: number;
}

interface SellerProbe {
  readonly completed: boolean;
  readonly tokPerSec: number | null;
  readonly durationMs: number | null;
  readonly error: string | null;
  readonly node: NodeSession | undefined;
}

/** Speed used to judge a probe: the measured one, or the mock backend's report when trusted. */
export function probeSpeed(session: NodeSession, outcome: JobOutcome, trustMockSpeed: boolean): number {
  const reported = outcome.metrics?.tokPerSec;
  if (trustMockSpeed && session.backend === 'mock' && reported !== undefined) return reported;
  return outcome.measuredTokPerSec ?? 0;
}

export class Prober {
  private readonly o: ProberOptions;
  private readonly nowMs: () => number;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<ProbeRound | undefined> | undefined;
  private stopped = true;
  /** True while a round runs outside the loop (tick() called directly). */
  private manual = false;
  private readonly controller = new AbortController();

  constructor(options: ProberOptions) {
    this.o = options;
    this.nowMs = options.nowMs ?? Date.now;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    const loop = (): void => {
      if (this.stopped) return;
      const started = this.nowMs();
      void this.tick()
        .catch((error: unknown) => this.o.logger.warn('probe round failed', { error: errorMessage(error) }))
        .finally(() => {
          if (this.stopped) return;
          const wait = Math.max(0, this.o.intervalMs - (this.nowMs() - started));
          this.timer = setTimeout(loop, wait);
        });
    };
    loop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.controller.abort();
    await this.running?.catch(() => undefined);
  }

  /** One probe round (the loop calls it every interval; tests call it directly). Rounds never overlap. */
  tick(): Promise<ProbeRound | undefined> {
    if (this.running) return this.running.then(() => undefined);
    this.manual = this.stopped;
    this.running = this.round().finally(() => {
      this.running = undefined;
      this.manual = false;
    });
    return this.running;
  }

  private async round(): Promise<ProbeRound> {
    const { chain, market, ledger } = this.o;
    const now = await chain.now();
    const active = await market.activeSeries(now);
    const bySeller = new Map<string, { seller: Address; series: SeriesEntry[] }>();
    for (const entry of active) {
      ledger.markWatched(entry.id, now);
      for (const p of await market.positions(entry, now)) {
        const k = p.seller.toLowerCase();
        const item = bySeller.get(k) ?? { seller: p.seller, series: [] };
        item.series.push(entry);
        bySeller.set(k, item);
      }
    }
    let passed = 0;
    let failed = 0;
    const queue = [...bySeller.values()];
    const workers = Array.from({ length: Math.min(this.o.concurrency ?? 4, queue.length) }, async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        const probe = await this.probeSeller(item.seller);
        if (this.stopped && !this.manual) return; // shutting down: an interrupted probe is not evidence
        for (const entry of item.series) {
          const ok = this.record(entry, item.seller, probe, now);
          if (ok) passed++;
          else failed++;
        }
      }
    });
    await Promise.all(workers);
    return { chainTime: now, series: active.length, sellers: bySeller.size, passed, failed };
  }

  private async probeSeller(seller: Address): Promise<SellerProbe> {
    const node = this.o.registry.byProvider(seller)[0];
    if (!node) return { completed: false, tokPerSec: null, durationMs: null, error: 'no node connected', node: undefined };
    const model = node.models[0]?.id;
    if (!model) return { completed: false, tokPerSec: null, durationMs: null, error: 'node serves no model', node };
    const timeout = this.o.timeoutMs ?? 30_000;
    try {
      const outcome = await node.runJob(
        { model, messages: PROBE_MESSAGES, max_tokens: PROBE_MAX_TOKENS, temperature: 0, seed: 7 },
        { probe: true, signal: this.controller.signal, firstTokenTimeoutMs: timeout, idleTimeoutMs: timeout, maxDurationMs: timeout },
      );
      if (outcome.usage.completion_tokens === 0) {
        return { completed: false, tokPerSec: 0, durationMs: outcome.durationMs, error: 'probe produced no tokens', node };
      }
      const tokPerSec = probeSpeed(node, outcome, this.o.trustMockSpeed);
      node.lastTokPerSec = tokPerSec;
      return { completed: true, tokPerSec: Math.round(tokPerSec * 10) / 10, durationMs: outcome.durationMs, error: null, node };
    } catch (error) {
      const durationMs = error instanceof JobFailure ? error.durationMs : null;
      return { completed: false, tokPerSec: null, durationMs, error: errorMessage(error), node };
    }
  }

  /** Writes the probe outcome for one series; true when it passed. */
  private record(entry: SeriesEntry, seller: Address, probe: SellerProbe, now: bigint): boolean {
    const floor = speedFloor(entry.series.grade);
    const passed = probe.completed && probePasses(entry.series.grade, { completed: true, tokPerSec: probe.tokPerSec ?? 0 });
    const record: ProbeRecord = {
      kind: 'probe',
      id: `probe_${randomBytes(8).toString('hex')}`,
      at: new Date(this.nowMs()).toISOString(),
      chainTime: now.toString(),
      seller,
      passed,
      completed: probe.completed,
      tokPerSec: probe.tokPerSec,
      floorTokPerSec: floor,
      durationMs: probe.durationMs,
      error: probe.completed && !passed ? `below the ${floor} tok/s floor of the series grade` : probe.error,
      node: probe.node?.connectionId ?? null,
      backend: probe.node?.backend ?? null,
    };
    this.o.ledger.recordProbe(entry.id, record);
    if (!passed) this.o.logger.info('probe failed', { series: entry.id, seller, error: record.error });
    return passed;
  }
}
