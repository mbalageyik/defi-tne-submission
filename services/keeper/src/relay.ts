/**
 * ICM relay of `multichain-local` mode: the keeper plays the Teleporter relayer between the two
 * MockTeleporterMessengers (SPEC §4.7). Each tick, for each direction A → B whose messenger B grants
 * the keeper RELAYER_ROLE:
 *
 *  1. scan A's MessageSent logs after the saved cursor (ranges of at most 2,000 blocks, at most
 *     20,000 blocks per tick), keep the messages addressed to B's blockchain ID and queue them;
 *  2. deliver queued messages on B, oldest first:
 *     `deliver(sourceBlockchainID = A, messageID, originSender, destination, message)`.
 *     A failed delivery is retried with backoff; after `maxAttempts` it moves to the failed list,
 *     which stays in the state file for an operator to look at.
 *
 * Cursors, queue and failures live in one JSON file, rewritten atomically after every change, so a
 * restart neither skips nor rescans messages. The messenger delivers each message ID at most once,
 * so a crash between a delivery and the state write at worst repeats a delivery that is then a no-op.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { isAddress, isHex, type Address, type Hex } from 'viem';
import { TxError } from '@tne/sdk';
import { errorMessage, type Logger } from '../../shared/log.js';
import type { MessengerEndpoint } from './chain.js';
import { scanRanges } from './plan.js';

/** A message waiting for delivery (or given up on). */
export interface QueuedMessage {
  readonly messageID: Hex;
  readonly sourceChainId: number;
  readonly destinationChainId: number;
  readonly sourceBlockchainID: Hex;
  readonly originSender: Address;
  readonly destination: Address;
  readonly message: Hex;
  /** Block and log index of the MessageSent event (delivery order). */
  readonly blockNumber: string;
  readonly logIndex: number;
  readonly attempts: number;
  /** Wall time (ms) before which no new attempt is made. */
  readonly nextAttemptAtMs: number;
  readonly lastError?: string;
}

export interface FailedMessage extends QueuedMessage {
  readonly failedAt: string;
}

export interface RelayState {
  readonly version: 1;
  /** Last scanned block per source chain id (decimal strings). */
  readonly cursors: Readonly<Record<string, string>>;
  readonly queue: readonly QueuedMessage[];
  /** Messages given up on, newest last (at most FAILED_KEPT). */
  readonly failed: readonly FailedMessage[];
  /** Messages delivered since the state file was created. */
  readonly delivered: number;
}

const FAILED_KEPT = 200;

const emptyState = (): RelayState => ({ version: 1, cursors: {}, queue: [], failed: [], delivered: 0 });

function isQueuedMessage(v: unknown): v is QueuedMessage {
  if (typeof v !== 'object' || v === null) return false;
  const m = v as Record<string, unknown>;
  return (
    typeof m['messageID'] === 'string' &&
    isHex(m['messageID']) &&
    typeof m['sourceChainId'] === 'number' &&
    typeof m['destinationChainId'] === 'number' &&
    typeof m['sourceBlockchainID'] === 'string' &&
    isHex(m['sourceBlockchainID']) &&
    typeof m['originSender'] === 'string' &&
    isAddress(m['originSender'], { strict: false }) &&
    typeof m['destination'] === 'string' &&
    isAddress(m['destination'], { strict: false }) &&
    typeof m['message'] === 'string' &&
    isHex(m['message']) &&
    typeof m['blockNumber'] === 'string' &&
    /^\d+$/.test(m['blockNumber']) &&
    typeof m['logIndex'] === 'number' &&
    typeof m['attempts'] === 'number' &&
    typeof m['nextAttemptAtMs'] === 'number'
  );
}

/** Parses a state document; throws on anything that is not one. */
export function parseRelayState(input: unknown): RelayState {
  if (typeof input !== 'object' || input === null) throw new Error('not a JSON object');
  const d = input as Record<string, unknown>;
  if (d['version'] !== 1) throw new Error(`unsupported version ${JSON.stringify(d['version'])}`);
  const cursors = d['cursors'];
  if (typeof cursors !== 'object' || cursors === null || Array.isArray(cursors)) throw new Error('cursors is not an object');
  for (const [k, v] of Object.entries(cursors)) {
    if (!/^\d+$/.test(k) || typeof v !== 'string' || !/^\d+$/.test(v)) throw new Error(`invalid cursor ${k}`);
  }
  const queue = d['queue'];
  const failed = d['failed'];
  if (!Array.isArray(queue) || !queue.every(isQueuedMessage)) throw new Error('invalid queue');
  if (!Array.isArray(failed) || !failed.every((f) => isQueuedMessage(f) && typeof (f as { failedAt?: unknown }).failedAt === 'string')) {
    throw new Error('invalid failed list');
  }
  const delivered = d['delivered'];
  if (typeof delivered !== 'number' || !Number.isSafeInteger(delivered) || delivered < 0) throw new Error('invalid delivered count');
  return { version: 1, cursors: cursors as Record<string, string>, queue, failed: failed as FailedMessage[], delivered };
}

/** The relay's state file. */
export class RelayStore {
  readonly file: string;
  private state: RelayState;

  /** Loads `file`; an unreadable file is moved aside (`<file>.corrupt-<time>`) and the relay starts over. */
  constructor(file: string, logger?: Logger) {
    this.file = file;
    this.state = emptyState();
    if (!existsSync(file)) return;
    try {
      this.state = parseRelayState(JSON.parse(readFileSync(file, 'utf8')) as unknown);
    } catch (error) {
      const aside = `${file}.corrupt-${Date.now()}`;
      renameSync(file, aside);
      logger?.warn('relay state file unreadable; moved aside and starting from the deployment blocks', { file, aside, error: errorMessage(error) });
    }
  }

  get snapshot(): RelayState {
    return this.state;
  }

  cursor(chainId: number): bigint | undefined {
    const v = this.state.cursors[String(chainId)];
    return v === undefined ? undefined : BigInt(v);
  }

  setCursor(chainId: number, block: bigint): void {
    this.state = { ...this.state, cursors: { ...this.state.cursors, [String(chainId)]: block.toString() } };
    this.save();
  }

  /** Queues messages not already queued (by message ID and destination chain); gives how many were new. */
  enqueue(messages: readonly QueuedMessage[]): number {
    const seen = new Set(this.state.queue.map((m) => `${m.destinationChainId}:${m.messageID}`));
    const fresh = messages.filter((m) => {
      const k = `${m.destinationChainId}:${m.messageID}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    if (fresh.length > 0) {
      this.state = { ...this.state, queue: [...this.state.queue, ...fresh] };
      this.save();
    }
    return fresh.length;
  }

  delivered(message: QueuedMessage): void {
    this.state = { ...this.state, queue: this.without(message), delivered: this.state.delivered + 1 };
    this.save();
  }

  /** Records a failed attempt: retry at `nextAttemptAtMs`, or give up when `giveUp`. */
  attemptFailed(message: QueuedMessage, error: string, nextAttemptAtMs: number, giveUp: boolean, nowIso: string): void {
    const updated: QueuedMessage = { ...message, attempts: message.attempts + 1, nextAttemptAtMs, lastError: error };
    if (giveUp) {
      const failed = [...this.state.failed, { ...updated, failedAt: nowIso }].slice(-FAILED_KEPT);
      this.state = { ...this.state, queue: this.without(message), failed };
    } else {
      this.state = { ...this.state, queue: this.state.queue.map((m) => (same(m, message) ? updated : m)) };
    }
    this.save();
  }

  private without(message: QueuedMessage): QueuedMessage[] {
    return this.state.queue.filter((m) => !same(m, message));
  }

  private save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(this.state, null, 2)}\n`);
    renameSync(tmp, this.file);
  }
}

const same = (a: QueuedMessage, b: QueuedMessage): boolean => a.messageID === b.messageID && a.destinationChainId === b.destinationChainId;

const byEventOrder = (a: QueuedMessage, b: QueuedMessage): number => {
  const d = BigInt(a.blockNumber) - BigInt(b.blockNumber);
  return d < 0n ? -1 : d > 0n ? 1 : a.logIndex - b.logIndex;
};

export interface RelayOptions {
  /** The two messengers; messages flow both ways. */
  readonly endpoints: readonly [MessengerEndpoint, MessengerEndpoint];
  readonly store: RelayStore;
  readonly logger: Logger;
  /** Blocks per eth_getLogs query, default 2,000. */
  readonly blockSpan?: bigint;
  /** Blocks scanned per chain per tick, default 20,000. */
  readonly blocksPerTick?: bigint;
  /** Deliveries per tick, default 100. */
  readonly maxDeliveriesPerTick?: number;
  /** Attempts before a message is given up on, default 5. */
  readonly maxAttempts?: number;
  /** First retry delay, doubled per attempt, default 5 s. */
  readonly retryBaseMs?: number;
  readonly wallNowMs?: () => number;
}

export interface RelayedMessage {
  readonly messageID: Hex;
  readonly fromChainId: number;
  readonly toChainId: number;
  readonly destination: Address;
  readonly hash: Hex;
}

export interface RelayTickSummary {
  /** Messages found in this tick's scans and queued. */
  readonly queued: number;
  readonly delivered: readonly RelayedMessage[];
  /** Failed attempts this tick (the message stays queued unless `gaveUp`). */
  readonly failures: readonly { readonly messageID: Hex; readonly toChainId: number; readonly error: string; readonly gaveUp: boolean }[];
  /** Messages still queued. */
  readonly pending: number;
  /** A scan or the deliveries stopped at their per-tick limit. */
  readonly more: boolean;
}

interface Direction {
  readonly src: MessengerEndpoint;
  readonly dst: MessengerEndpoint;
}

export class Relay {
  private readonly endpoints: readonly [MessengerEndpoint, MessengerEndpoint];
  private readonly store: RelayStore;
  private readonly logger: Logger;
  private readonly blockSpan: bigint;
  private readonly blocksPerTick: bigint;
  private readonly maxDeliveries: number;
  private readonly maxAttempts: number;
  private readonly retryBaseMs: number;
  private readonly wallNowMs: () => number;
  private directions: Direction[] | undefined;

  constructor(options: RelayOptions) {
    const [a, b] = options.endpoints;
    if (a.chainId === b.chainId) throw new RangeError('the relay needs two different chains');
    if (a.blockchainID.toLowerCase() === b.blockchainID.toLowerCase()) throw new RangeError('the two messengers have the same blockchain ID');
    this.endpoints = options.endpoints;
    this.store = options.store;
    this.logger = options.logger;
    this.blockSpan = options.blockSpan ?? 2_000n;
    this.blocksPerTick = options.blocksPerTick ?? 20_000n;
    this.maxDeliveries = options.maxDeliveriesPerTick ?? 100;
    this.maxAttempts = options.maxAttempts ?? 5;
    this.retryBaseMs = options.retryBaseMs ?? 5_000;
    this.wallNowMs = options.wallNowMs ?? Date.now;
  }

  /** Checks RELAYER_ROLE on both messengers; a direction whose destination refuses the keeper is skipped. */
  async init(): Promise<{ readonly fromChainId: number; readonly toChainId: number }[]> {
    const [a, b] = this.endpoints;
    const directions: Direction[] = [];
    for (const [src, dst] of [
      [a, b],
      [b, a],
    ] as const) {
      if (await dst.relayerAllowed()) directions.push({ src, dst });
      else {
        this.logger.error('the keeper account lacks RELAYER_ROLE on a messenger: messages to that chain are not relayed', {
          chainId: dst.chainId,
          messenger: dst.messenger,
        });
      }
    }
    this.directions = directions;
    return directions.map((d) => ({ fromChainId: d.src.chainId, toChainId: d.dst.chainId }));
  }

  /** Messages waiting for delivery. */
  get pending(): number {
    return this.store.snapshot.queue.length;
  }

  async tick(): Promise<RelayTickSummary> {
    if (!this.directions) await this.init();
    const directions = this.directions ?? [];
    let queued = 0;
    let more = false;
    for (const d of directions) {
      const scan = await this.scan(d);
      queued += scan.queued;
      more ||= scan.more;
    }
    const delivered: RelayedMessage[] = [];
    const failures: { messageID: Hex; toChainId: number; error: string; gaveUp: boolean }[] = [];
    const now = this.wallNowMs();
    const due = this.store.snapshot.queue.filter((m) => m.nextAttemptAtMs <= now && directions.some((d) => d.dst.chainId === m.destinationChainId)).sort(byEventOrder);
    if (due.length > this.maxDeliveries) more = true;
    for (const m of due.slice(0, this.maxDeliveries)) {
      const dst = directions.find((d) => d.dst.chainId === m.destinationChainId)!.dst;
      try {
        const tx = await dst.deliver(m.sourceBlockchainID, m.messageID, m.originSender, m.destination, m.message);
        this.store.delivered(m);
        delivered.push({ messageID: m.messageID, fromChainId: m.sourceChainId, toChainId: m.destinationChainId, destination: m.destination, hash: tx.hash });
        this.logger.info('relayed ICM message', { messageID: m.messageID, from: m.sourceChainId, to: m.destinationChainId, destination: m.destination, tx: tx.hash });
      } catch (error) {
        if (error instanceof TxError && error.errorName !== undefined && /already/i.test(error.errorName)) {
          // delivered before (by us before a restart, or by another relayer)
          this.store.delivered(m);
          this.logger.debug('ICM message was already delivered', { messageID: m.messageID, to: m.destinationChainId });
          continue;
        }
        const message = errorMessage(error);
        const attempts = m.attempts + 1;
        const giveUp = attempts >= this.maxAttempts;
        const delay = this.retryBaseMs * 2 ** Math.min(attempts - 1, 20);
        this.store.attemptFailed(m, message, now + delay, giveUp, new Date(now).toISOString());
        failures.push({ messageID: m.messageID, toChainId: m.destinationChainId, error: message, gaveUp: giveUp });
        if (giveUp) {
          this.logger.error('giving up on an ICM message after repeated failures', { messageID: m.messageID, to: m.destinationChainId, attempts, error: message });
        } else {
          this.logger.warn('ICM delivery failed; will retry', { messageID: m.messageID, to: m.destinationChainId, attempts, retryInMs: delay, error: message });
        }
      }
    }
    return { queued, delivered, failures, pending: this.pending, more };
  }

  private async scan(d: Direction): Promise<{ queued: number; more: boolean }> {
    const { src, dst } = d;
    const latest = await src.latestBlock();
    let cursor = this.store.cursor(src.chainId) ?? src.startBlock - 1n;
    if (cursor > latest) {
      this.logger.warn('the relay cursor is ahead of the chain (was it restarted?); scanning again from the deployment block', {
        chainId: src.chainId,
        cursor,
        latest,
      });
      cursor = src.startBlock - 1n;
    }
    if (cursor >= latest) return { queued: 0, more: false };
    const ranges = scanRanges(cursor + 1n, latest, this.blockSpan, this.blocksPerTick);
    let queued = 0;
    for (const r of ranges) {
      const sent = await src.messagesSent(r.fromBlock, r.toBlock);
      const mine = sent.filter((m) => m.destinationBlockchainID.toLowerCase() === dst.blockchainID.toLowerCase());
      if (mine.length < sent.length) {
        this.logger.debug('ignoring ICM messages for other chains', { chainId: src.chainId, count: sent.length - mine.length });
      }
      queued += this.store.enqueue(
        mine.map((m) => ({
          messageID: m.messageID,
          sourceChainId: src.chainId,
          destinationChainId: dst.chainId,
          sourceBlockchainID: src.blockchainID,
          originSender: m.originSender,
          destination: m.destination,
          message: m.message,
          blockNumber: m.blockNumber.toString(),
          logIndex: m.logIndex,
          attempts: 0,
          nextAttemptAtMs: 0,
        })),
      );
      this.store.setCursor(src.chainId, r.toBlock);
    }
    const last = ranges.at(-1)?.toBlock ?? cursor;
    return { queued, more: last < latest };
  }
}
