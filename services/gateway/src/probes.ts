/**
 * Availability probes (SPEC §5.1): every PROBE_INTERVAL, each seller with an open position in an
 * active series gets one short generation job. The probe passes for a series if it completes and its
 * speed meets the series grade's floor (G1 40 · G2 60 · G3 150 · G4 400 tok/s).
 *
 * A probe is an ordinary job (the protocol has no probe flag) with an unpredictable prompt (a counting
 * task from a random number) and length, so a node can neither answer probes from a cache nor serve
 * them ahead of buyers. Speed is measured by the gateway: visible tokens over the generation phase
 * (first chunk → done), the token count capped by what the streamed text can hold. An answer that was
 * not streamed (one chunk), is too short to time, or reports impossible usage fails. A `mock` backend
 * reports its configured speed and that report is used when TRUST_MOCK_SPEED is on (by default only on
 * the local Hardhat chain and local multichain devnets). A seller with no connected node fails.
 */
import { probePasses, speedFloor, type NodeJobRequest } from '@tne/sdk';
import { randomBytes, randomInt } from 'node:crypto';
import type { Address } from 'viem';
import { errorMessage, type Logger } from '../../shared/log.js';
import type { ChainView } from './chain.js';
import type { DeliveryLedger, ProbeRecord } from './delivery.js';
import type { Market, SeriesEntry } from './market.js';
import { boundUsage, usageLimits } from './metering.js';
import { JobFailure, type JobOutcome, type NodeSession } from './nodes.js';
import type { NodeRegistry } from './router.js';

/** Probe length bounds: max_tokens is drawn from [PROBE_MIN_MAX_TOKENS, PROBE_MAX_MAX_TOKENS]. */
export const PROBE_MIN_MAX_TOKENS = 64;
export const PROBE_MAX_MAX_TOKENS = 96;
/** Fewest visible tokens a probe answer needs before its speed is judged. */
export const PROBE_MIN_TOKENS = 32;

/** A probe job for `model`: count in words from a random number (an answer no node can prepare). */
export function probeRequest(model: string, random: (min: number, max: number) => number = randomInt): NodeJobRequest {
  const from = random(100, 10_000);
  return {
    model,
    messages: [{ role: 'user', content: `Write out every whole number from ${from} to ${from + 400} in words, separated by commas.` }],
    max_tokens: random(PROBE_MIN_MAX_TOKENS, PROBE_MAX_MAX_TOKENS + 1),
  };
}

export interface ProbeJudgement {
  /** The job completed. */
  readonly completed: boolean;
  /** Speed the probe is judged by, tok/s; null when it cannot be measured. */
  readonly tokPerSec: number | null;
  /** Why the probe cannot pass (whatever its speed), or null. */
  readonly error: string | null;
}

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

/**
 * Judges a completed probe job: the mock backend's reported speed when trusted, otherwise visible
 * tokens (bounded by the streamed text and max_tokens) over the generation phase as the gateway saw it.
 */
export function judgeProbe(session: NodeSession, outcome: JobOutcome, request: NodeJobRequest, trustMockSpeed: boolean): ProbeJudgement {
  if (outcome.usage.completion_tokens === 0) return { completed: false, tokPerSec: 0, error: 'probe produced no tokens' };
  const reported = outcome.metrics?.tokPerSec;
  if (trustMockSpeed && session.backend === 'mock' && reported !== undefined) return { completed: true, tokPerSec: reported, error: null };
  const bounded = boundUsage(outcome.usage, outcome.content, usageLimits(request.messages, request.max_tokens, request.stop));
  if (bounded.violation !== undefined) return { completed: true, tokPerSec: null, error: `impossible usage report: ${bounded.violation}` };
  const tokens = bounded.usage.completion_tokens - (bounded.usage.reasoning_tokens ?? 0);
  const genMs = outcome.ttftMs !== undefined ? outcome.durationMs - outcome.ttftMs : 0;
  if (outcome.chunks < 2 || genMs <= 0) return { completed: true, tokPerSec: null, error: 'the answer was not streamed, so its speed cannot be measured' };
  if (tokens < PROBE_MIN_TOKENS) return { completed: true, tokPerSec: null, error: `too little output to time (${tokens} tokens; at least ${PROBE_MIN_TOKENS})` };
  return { completed: true, tokPerSec: tokens / (genMs / 1000), error: null };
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
    const request = probeRequest(model);
    try {
      const outcome = await node.runJob(request, { signal: this.controller.signal, firstTokenTimeoutMs: timeout, idleTimeoutMs: timeout, maxDurationMs: timeout });
      const judged = judgeProbe(node, outcome, request, this.o.trustMockSpeed);
      if (judged.tokPerSec !== null && judged.completed) node.lastTokPerSec = judged.tokPerSec;
      return {
        completed: judged.completed,
        tokPerSec: judged.tokPerSec === null ? null : Math.round(judged.tokPerSec * 10) / 10,
        durationMs: outcome.durationMs,
        error: judged.error,
        node,
      };
    } catch (error) {
      const durationMs = error instanceof JobFailure ? error.durationMs : null;
      return { completed: false, tokPerSec: null, durationMs, error: errorMessage(error), node };
    }
  }

  /** Writes the probe outcome for one series; true when it passed. */
  private record(entry: SeriesEntry, seller: Address, probe: SellerProbe, now: bigint): boolean {
    const floor = speedFloor(entry.series.grade);
    const passed = probe.completed && probe.error === null && probePasses(entry.series.grade, { completed: true, tokPerSec: probe.tokPerSec ?? 0 });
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
      error: probe.error ?? (passed ? null : `below the ${floor} tok/s floor of the series grade`),
      node: probe.node?.connectionId ?? null,
      backend: probe.node?.backend ?? null,
    };
    this.o.ledger.recordProbe(entry.id, record);
    if (!passed) this.o.logger.info('probe failed', { series: entry.id, seller, error: record.error });
    return passed;
  }
}
