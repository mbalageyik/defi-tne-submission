/**
 * Provider node connections (SPEC §5.1, WebSocket `GET /v1/nodes/connect`):
 *
 *   gateway → challenge{nonce, chainId}   node → hello{provider, gateway, signature, models, backend, version}
 *   gateway → welcome{connectionId}       (signature = personal_sign of the login message naming the gateway
 *                                          origin the node dialed, the chain and the nonce)
 *   gateway → job{jobId, request}         node → chunk{jobId, delta}* then done{jobId, usage, …} | error{jobId, message, reason?}
 *   gateway → cancel{jobId}               either side → ping{t} / pong{t}
 *
 * A NodeSession wraps one authenticated connection and turns jobs into promises with first-token,
 * idle and total deadlines. Closing the connection fails every job it was running. Probes are sent
 * exactly like buyer jobs. A failure says what happened (`kind`, `detail`), so the gateway can tell a
 * seller's failure from a request the seller could not be expected to serve.
 */
import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { RawData, WebSocket } from 'ws';
import {
  NODE_PROTOCOL_VERSION,
  NodeCloseCode,
  NodeProtocolError,
  encodeNodeMessage,
  newNodeLoginNonce,
  parseNodeToGatewayMessage,
  verifyNodeLogin,
  type GatewayToNodeMessage,
  type NodeJobMetrics,
  type NodeJobRequest,
  type NodeModel,
  type NodeToGatewayMessage,
  type NodeUsage,
} from '@tne/sdk';
import { getAddress, type Address } from 'viem';
import { errorMessage, type Logger } from '../../shared/log.js';
import { OUTPUT_TOKENS_SLACK, tokenAllowance } from './metering.js';

/**
 * `rejected`: the node's backend refused the request itself (HTTP 400, 413 or 422). `protocol`: the node
 * broke the protocol (an impossible usage report, output beyond the per-job limit, an invalid frame).
 */
export type JobFailureKind = 'node_error' | 'rejected' | 'disconnected' | 'timeout' | 'cancelled' | 'protocol';

/** Which deadline a timeout missed, or which protocol limit a node broke. */
export type JobFailureDetail = 'first_token' | 'idle' | 'job_limit' | 'output_limit' | 'usage';

/** A job that did not complete; `partial` is the text the node streamed before it stopped. */
export class JobFailure extends Error {
  readonly kind: JobFailureKind;
  readonly partial: string;
  readonly ttftMs: number | undefined;
  readonly durationMs: number;
  readonly detail: JobFailureDetail | undefined;

  constructor(kind: JobFailureKind, message: string, partial = '', ttftMs?: number, durationMs = 0, detail?: JobFailureDetail) {
    super(message);
    this.name = 'JobFailure';
    this.kind = kind;
    this.partial = partial;
    this.ttftMs = ttftMs;
    this.durationMs = durationMs;
    this.detail = detail;
  }
}

export interface JobOutcome {
  readonly content: string;
  /** Usage as the node reported it (the gateway bounds it before billing). */
  readonly usage: NodeUsage;
  readonly finishReason: string;
  /** What the node reported about the job. */
  readonly metrics: NodeJobMetrics | undefined;
  /** Milliseconds from dispatch to the first non-empty chunk. */
  readonly ttftMs: number | undefined;
  readonly durationMs: number;
  /** Non-empty chunks the node streamed. */
  readonly chunks: number;
  /** Visible tokens per second of generation, measured by the gateway (token count bounded by the streamed text). */
  readonly measuredTokPerSec: number | undefined;
}

export interface RunJobOptions {
  readonly signal?: AbortSignal;
  readonly onDelta?: (delta: string) => void;
  /** Deadline for the first chunk (default 60 s). */
  readonly firstTokenTimeoutMs?: number;
  /** Deadline between chunks (default 60 s). */
  readonly idleTimeoutMs?: number;
  /** Deadline for the whole job (default 10 min). */
  readonly maxDurationMs?: number;
}

/** Most text one job may stream (a node that never stops is cut off). */
const MAX_JOB_OUTPUT_CHARS = 4_000_000;

interface PendingJob {
  readonly jobId: string;
  readonly startedMs: number;
  readonly onDelta: ((delta: string) => void) | undefined;
  readonly resolve: (outcome: JobOutcome) => void;
  readonly reject: (failure: JobFailure) => void;
  readonly cleanup: () => void;
  text: string;
  chunks: number;
  firstMs: number | undefined;
  lastMs: number;
}

/** Visible output tokens of a report, at most what the streamed text can hold. */
export function visibleTokens(usage: NodeUsage, text: string): number {
  return Math.min(usage.completion_tokens - (usage.reasoning_tokens ?? 0), tokenAllowance(text) + OUTPUT_TOKENS_SLACK);
}

/** Gateway-side measurement: completion tokens over the generation phase (first chunk → done). */
export function measureTokPerSec(completionTokens: number, ttftMs: number | undefined, durationMs: number): number | undefined {
  if (completionTokens <= 0) return undefined;
  const genMs = ttftMs !== undefined ? durationMs - ttftMs : undefined;
  if (genMs !== undefined && genMs >= 100) return completionTokens / (genMs / 1000);
  return durationMs > 0 ? completionTokens / (durationMs / 1000) : undefined;
}

const truncateReason = (reason: string): string => {
  // WebSocket close reasons are limited to 123 bytes.
  let r = reason;
  while (Buffer.byteLength(r) > 123) r = r.slice(0, -1);
  return r;
};

export class NodeSession {
  readonly connectionId: string;
  readonly provider: Address;
  readonly models: readonly NodeModel[];
  readonly backend: string;
  readonly version: string;
  readonly connectedAt: Date;
  readonly remoteAddress: string | undefined;
  /** Wall time (ms) of the last message from the node. */
  lastSeenMs: number;
  jobsCompleted = 0;
  jobsFailed = 0;
  /** Latest generation speed observed on this connection (job or probe), tok/s. */
  lastTokPerSec: number | undefined;

  private readonly ws: WebSocket;
  private readonly log: Logger;
  private readonly now: () => number;
  private readonly jobs = new Map<string, PendingJob>();
  private open = true;

  constructor(args: {
    ws: WebSocket;
    connectionId: string;
    provider: Address;
    models: readonly NodeModel[];
    backend: string;
    version: string;
    remoteAddress: string | undefined;
    logger: Logger;
    now: () => number;
  }) {
    this.ws = args.ws;
    this.connectionId = args.connectionId;
    this.provider = args.provider;
    this.models = args.models;
    this.backend = args.backend;
    this.version = args.version;
    this.remoteAddress = args.remoteAddress;
    this.log = args.logger;
    this.now = args.now;
    this.connectedAt = new Date(args.now());
    this.lastSeenMs = args.now();
  }

  get isOpen(): boolean {
    return this.open;
  }

  /** Jobs running on this connection. */
  get inflight(): number {
    return this.jobs.size;
  }

  send(message: GatewayToNodeMessage): boolean {
    if (!this.open || this.ws.readyState !== this.ws.OPEN) return false;
    this.ws.send(encodeNodeMessage(message));
    return true;
  }

  close(code: number, reason: string): void {
    if (this.ws.readyState === this.ws.OPEN || this.ws.readyState === this.ws.CONNECTING) this.ws.close(code, truncateReason(reason));
  }

  /** Sends a job and resolves with its outcome, or rejects with a JobFailure. */
  runJob(request: NodeJobRequest, options: RunJobOptions = {}): Promise<JobOutcome> {
    if (!this.open) return Promise.reject(new JobFailure('disconnected', 'node is not connected'));
    if (options.signal?.aborted) return Promise.reject(new JobFailure('cancelled', 'request cancelled'));
    const jobId = `job_${randomBytes(12).toString('hex')}`;
    const firstTokenTimeoutMs = options.firstTokenTimeoutMs ?? 60_000;
    const idleTimeoutMs = options.idleTimeoutMs ?? 60_000;
    const maxDurationMs = options.maxDurationMs ?? 600_000;

    return new Promise<JobOutcome>((resolve, reject) => {
      const startedMs = this.now();
      let timer: NodeJS.Timeout | undefined;
      const onAbort = (): void => {
        const job = this.jobs.get(jobId);
        if (!job) return;
        this.send({ type: 'cancel', jobId });
        this.fail(job, 'cancelled', 'request cancelled');
      };
      const cleanup = (): void => {
        if (timer) clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
      };
      const job: PendingJob = { jobId, startedMs, onDelta: options.onDelta, resolve, reject, cleanup, text: '', chunks: 0, firstMs: undefined, lastMs: startedMs };
      const check = (): void => {
        if (!this.jobs.has(jobId)) return;
        const now = this.now();
        const deadline = Math.min(
          job.startedMs + maxDurationMs,
          job.firstMs === undefined ? job.startedMs + firstTokenTimeoutMs : job.lastMs + idleTimeoutMs,
        );
        if (now >= deadline) {
          this.send({ type: 'cancel', jobId });
          const detail: JobFailureDetail = now >= job.startedMs + maxDurationMs ? 'job_limit' : job.firstMs === undefined ? 'first_token' : 'idle';
          const what = { job_limit: 'the job time limit', first_token: 'the first-token deadline', idle: 'the idle deadline' }[detail as 'job_limit' | 'first_token' | 'idle'];
          this.fail(job, 'timeout', `node missed ${what}`, detail);
        } else timer = setTimeout(check, deadline - now);
      };
      this.jobs.set(jobId, job);
      options.signal?.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(check, Math.min(firstTokenTimeoutMs, maxDurationMs));
      if (!this.send({ type: 'job', jobId, request })) {
        this.fail(job, 'disconnected', 'node is not connected');
      }
    });
  }

  /** Routes one message from the node. */
  handle(message: NodeToGatewayMessage): void {
    this.lastSeenMs = this.now();
    switch (message.type) {
      case 'ping':
        this.send({ type: 'pong', t: message.t });
        return;
      case 'pong':
        return;
      case 'hello':
        this.close(NodeCloseCode.ProtocolError, 'already logged in');
        return;
      case 'chunk': {
        const job = this.jobs.get(message.jobId);
        if (!job) return; // late chunk of a cancelled or timed-out job
        if (message.delta.length === 0) return;
        const now = this.now();
        if (job.firstMs === undefined) job.firstMs = now;
        job.lastMs = now;
        job.text += message.delta;
        job.chunks++;
        if (job.text.length > MAX_JOB_OUTPUT_CHARS) {
          this.send({ type: 'cancel', jobId: job.jobId });
          this.fail(job, 'protocol', 'node output exceeded the per-job limit', 'output_limit');
          return;
        }
        try {
          job.onDelta?.(message.delta);
        } catch (error) {
          this.log.warn('delta consumer failed', { jobId: job.jobId, error: errorMessage(error) });
        }
        return;
      }
      case 'done': {
        const job = this.jobs.get(message.jobId);
        if (!job) return;
        this.finish(job);
        const end = this.now();
        const ttftMs = job.firstMs !== undefined ? job.firstMs - job.startedMs : undefined;
        const durationMs = end - job.startedMs;
        const measured = measureTokPerSec(visibleTokens(message.usage, job.text), ttftMs, durationMs);
        this.jobsCompleted++;
        if (measured !== undefined) this.lastTokPerSec = measured;
        job.resolve({
          content: job.text,
          usage: message.usage,
          finishReason: message.finish_reason,
          metrics: message.metrics,
          ttftMs,
          durationMs,
          chunks: job.chunks,
          measuredTokPerSec: measured,
        });
        return;
      }
      case 'error': {
        const job = this.jobs.get(message.jobId);
        if (!job) return;
        if (message.reason === 'rejected') this.fail(job, 'rejected', `node backend refused the request: ${message.message}`);
        else this.fail(job, 'node_error', `node error: ${message.message}`);
        return;
      }
    }
  }

  /** The connection closed: every running job fails. */
  closed(code: number, reason: string): void {
    if (!this.open) return;
    this.open = false;
    const why = `node disconnected (${code}${reason ? `: ${reason}` : ''})`;
    for (const job of [...this.jobs.values()]) this.fail(job, 'disconnected', why);
  }

  private finish(job: PendingJob): void {
    this.jobs.delete(job.jobId);
    job.cleanup();
  }

  private fail(job: PendingJob, kind: JobFailureKind, message: string, detail?: JobFailureDetail): void {
    if (!this.jobs.has(job.jobId)) return;
    this.finish(job);
    if (kind !== 'cancelled') this.jobsFailed++;
    const ttftMs = job.firstMs !== undefined ? job.firstMs - job.startedMs : undefined;
    job.reject(new JobFailure(kind, message, job.text, ttftMs, this.now() - job.startedMs, detail));
  }
}

export interface NodeServerOptions {
  readonly chainId: number;
  /**
   * Whether a login signed for this gateway origin (`ws(s)://host[:port]`, the URL the node dialed) is
   * a login to this gateway. A signature for any other origin was made for another server.
   */
  readonly acceptsGateway: (origin: string) => boolean;
  readonly logger: Logger;
  /** Called for a provider that proved its key; resolves to a reason to refuse it, or null to admit it. */
  readonly admit: (provider: Address) => Promise<string | null>;
  readonly onSession: (session: NodeSession) => void;
  readonly onClose: (session: NodeSession, code: number, reason: string) => void;
  /** Login deadline (default 10 s). */
  readonly helloTimeoutMs?: number;
  /** Gateway ping interval (default 15 s). */
  readonly pingIntervalMs?: number;
  /** Silence after which the connection is closed (default 45 s). */
  readonly heartbeatTimeoutMs?: number;
  readonly now?: () => number;
}

const rawToText = (data: RawData): string => {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return data.toString('utf8');
};

/** Runs the login handshake on a fresh connection, then hands the session to `onSession`. */
export function acceptNodeConnection(ws: WebSocket, request: IncomingMessage, options: NodeServerOptions): void {
  const now = options.now ?? Date.now;
  const log = options.logger;
  const remoteAddress = request.socket.remoteAddress;
  const nonce = newNodeLoginNonce();
  let state: 'hello' | 'auth' | 'ready' | 'closed' = 'hello';
  let session: NodeSession | undefined;
  let heartbeat: NodeJS.Timeout | undefined;
  let lastSeen = now();

  const close = (code: number, reason: string): void => {
    if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.close(code, truncateReason(reason));
  };
  const helloTimer = setTimeout(() => {
    if (state === 'hello' || state === 'auth') close(NodeCloseCode.HelloTimeout, 'no hello before the login deadline');
  }, options.helloTimeoutMs ?? 10_000);

  const send = (message: GatewayToNodeMessage): void => {
    if (ws.readyState === ws.OPEN) ws.send(encodeNodeMessage(message));
  };

  const login = async (provider: Address, gateway: string, signature: `0x${string}`, models: readonly NodeModel[], backend: string, version: string): Promise<void> => {
    if (!options.acceptsGateway(gateway)) {
      close(NodeCloseCode.AuthFailed, `login signed for another gateway (${gateway})`);
      return;
    }
    if (!(await verifyNodeLogin(provider, { gateway, chainId: options.chainId, nonce }, signature))) {
      close(NodeCloseCode.AuthFailed, 'login signature does not recover to the provider');
      return;
    }
    let refusal: string | null;
    try {
      refusal = await options.admit(provider);
    } catch (error) {
      log.warn('provider lookup failed', { provider, error: errorMessage(error) });
      close(1011, 'provider lookup failed; retry');
      return;
    }
    if (refusal) {
      close(NodeCloseCode.AuthFailed, refusal);
      return;
    }
    if (state !== 'auth') return; // closed meanwhile
    clearTimeout(helloTimer);
    const connectionId = `node_${randomBytes(8).toString('hex')}`;
    session = new NodeSession({ ws, connectionId, provider, models, backend, version, remoteAddress, logger: log.child(connectionId), now });
    state = 'ready';
    send({ type: 'welcome', provider, connectionId, protocol: NODE_PROTOCOL_VERSION });
    options.onSession(session);
    const pingEvery = options.pingIntervalMs ?? 15_000;
    const timeout = options.heartbeatTimeoutMs ?? 45_000;
    heartbeat = setInterval(() => {
      if (now() - lastSeen > timeout) {
        close(NodeCloseCode.HeartbeatTimeout, 'missed heartbeats');
        return;
      }
      session?.send({ type: 'ping', t: now() });
    }, pingEvery);
  };

  ws.on('message', (data: RawData, isBinary: boolean) => {
    lastSeen = now();
    if (isBinary) {
      close(NodeCloseCode.ProtocolError, 'binary frames are not part of the protocol');
      return;
    }
    let message: NodeToGatewayMessage;
    try {
      message = parseNodeToGatewayMessage(rawToText(data));
    } catch (error) {
      const reason = error instanceof NodeProtocolError ? error.message : 'malformed message';
      log.warn('protocol error', { remoteAddress, reason });
      close(NodeCloseCode.ProtocolError, reason);
      return;
    }
    if (state === 'ready') {
      session?.handle(message);
      return;
    }
    if (message.type === 'ping') {
      send({ type: 'pong', t: message.t });
      return;
    }
    if (message.type === 'pong') return;
    if (state !== 'hello' || message.type !== 'hello') {
      close(NodeCloseCode.ProtocolError, state === 'hello' ? `expected hello, got ${message.type}` : 'message before welcome');
      return;
    }
    state = 'auth';
    void login(getAddress(message.provider), message.gateway, message.signature, message.models, message.backend, message.version);
  });

  ws.on('close', (code: number, reasonBuf: Buffer) => {
    const reason = reasonBuf.toString('utf8');
    clearTimeout(helloTimer);
    if (heartbeat) clearInterval(heartbeat);
    const was = state;
    state = 'closed';
    if (was === 'ready' && session) {
      session.closed(code, reason);
      options.onClose(session, code, reason);
    }
  });

  ws.on('error', (error: Error) => {
    log.debug('node socket error', { remoteAddress, error: error.message });
  });

  send({ type: 'challenge', nonce, protocol: NODE_PROTOCOL_VERSION, chainId: options.chainId });
}
