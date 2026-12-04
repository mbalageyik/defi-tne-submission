/**
 * The node agent's gateway connection (SPEC §5.1/§5.2): logs in with the provider key (personal_sign
 * of the login message naming the origin of the gateway URL it dialed, the gateway's chain and nonce,
 * so the signature is worthless at any other gateway), answers every job (availability probes are
 * ordinary jobs) by streaming chunks from the backend, and reconnects with exponential backoff (1 s
 * doubling to 30 s, ±20% jitter) after any disconnect. A silent connection is dropped after the
 * heartbeat timeout. A job the backend refused (HTTP 400, 413 or 422) is reported with reason
 * `rejected`. A gateway off this machine is dialed over wss:// only, unless allowed otherwise.
 */
import { WebSocket, type RawData } from 'ws';
import {
  NODE_CONNECT_PATH,
  NODE_MAX_MESSAGE_BYTES,
  NODE_PROTOCOL_VERSION,
  NodeCloseCode,
  NodeProtocolError,
  encodeNodeMessage,
  gatewayOrigin,
  isLoopbackOrigin,
  nodeLoginMessage,
  parseGatewayToNodeMessage,
  type ChallengeMessage,
  type GatewayToNodeMessage,
  type JobMessage,
  type NodeModel,
  type NodeToGatewayMessage,
  type WelcomeMessage,
} from '@tne/sdk';
import type { LocalAccount } from 'viem';
import { errorMessage, type Logger } from '../../shared/log.js';
import { BackendError, type Backend } from './backends/types.js';

export interface NodeClientOptions {
  /** Gateway WebSocket URL; `/v1/nodes/connect` is appended when the URL has no path. */
  readonly url: string;
  readonly account: LocalAccount;
  readonly backend: Backend;
  /** Models announced in hello (from backend.listModels()). */
  readonly models: readonly NodeModel[];
  readonly version: string;
  readonly logger: Logger;
  /** Jobs run at the same time; more wait in a queue (default 4). */
  readonly maxConcurrency?: number;
  readonly initialBackoffMs?: number;
  readonly maxBackoffMs?: number;
  /** Interval of the node's own pings (default 20 s). */
  readonly pingIntervalMs?: number;
  /** Silence after which the connection is dropped and re-opened (default 60 s). */
  readonly heartbeatTimeoutMs?: number;
  /** Refuse to log in unless the gateway serves one of these chain ids (e.g. local chains for a dev key). */
  readonly allowedChainIds?: readonly number[];
  /** Allow plain ws:// to a gateway that is not on this machine (default: wss:// only). */
  readonly allowInsecure?: boolean;
  readonly onWelcome?: (welcome: WelcomeMessage) => void;
  readonly onDisconnect?: (code: number, reason: string) => void;
}

export type ClientState = 'idle' | 'connecting' | 'ready' | 'backoff' | 'stopped';

/**
 * `ws://host:port` → `ws://host:port/v1/nodes/connect`; http(s) schemes become ws(s). A gateway that
 * is not on this machine must be wss:// unless `allowInsecure` (plain ws:// would let anyone on the
 * path read buyers' prompts and the jobs' answers).
 */
export function gatewayUrl(url: string, options: { readonly allowInsecure?: boolean } = {}): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new TypeError(`not a gateway URL: ${url}`);
  }
  if (u.protocol === 'http:') u.protocol = 'ws:';
  else if (u.protocol === 'https:') u.protocol = 'wss:';
  if (u.protocol !== 'ws:' && u.protocol !== 'wss:') throw new TypeError(`gateway URL must be ws:// or wss://, got ${url}`);
  if (u.protocol === 'ws:' && !options.allowInsecure && !isLoopbackOrigin(`ws://${u.host}`)) {
    throw new TypeError(`a gateway on another machine is reached over wss:// (got ${url}); for a private network, allow plain ws:// explicitly`);
  }
  if (u.pathname === '/' || u.pathname === '') u.pathname = NODE_CONNECT_PATH;
  return u.toString();
}

/** Backoff before reconnect attempt `n` (0-based): initial × 2^n, capped, ±20% jitter. */
export function backoffDelay(attempt: number, initialMs: number, maxMs: number, random: () => number = Math.random): number {
  const base = Math.min(maxMs, initialMs * 2 ** Math.min(attempt, 30));
  return Math.round(base * (0.8 + 0.4 * random()));
}

const rawToText = (data: RawData): string => {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return data.toString('utf8');
};

export class NodeClient {
  private readonly o: NodeClientOptions;
  private readonly url: string;
  /** Origin of the dialed URL: what the login signature names. */
  private readonly origin: string;
  private ws: WebSocket | undefined;
  private stateValue: ClientState = 'idle';
  private attempt = 0;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private heartbeat: NodeJS.Timeout | undefined;
  private lastSeen = 0;
  private readonly jobs = new Map<string, AbortController>();
  private readonly queue: JobMessage[] = [];
  private running = 0;
  private readyWaiters: { resolve: (w: WelcomeMessage) => void; reject: (e: Error) => void }[] = [];
  private welcome: WelcomeMessage | undefined;
  /** Jobs finished since start (done or error). */
  jobsDone = 0;
  jobsFailed = 0;

  constructor(options: NodeClientOptions) {
    this.o = options;
    this.url = gatewayUrl(options.url, { allowInsecure: options.allowInsecure === true });
    this.origin = gatewayOrigin(this.url);
  }

  get state(): ClientState {
    return this.stateValue;
  }

  /** The current connection's welcome, while connected. */
  get session(): WelcomeMessage | undefined {
    return this.stateValue === 'ready' ? this.welcome : undefined;
  }

  start(): void {
    if (this.stateValue !== 'idle' && this.stateValue !== 'stopped') return;
    this.stateValue = 'connecting';
    this.connect();
  }

  /** Resolves with the next welcome (immediately when connected). */
  ready(timeoutMs = 10_000): Promise<WelcomeMessage> {
    if (this.stateValue === 'ready' && this.welcome) return Promise.resolve(this.welcome);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.readyWaiters = this.readyWaiters.filter((w) => w.resolve !== done);
        reject(new Error(`not connected to ${this.url} within ${timeoutMs} ms`));
      }, timeoutMs);
      const done = (w: WelcomeMessage): void => {
        clearTimeout(timer);
        resolve(w);
      };
      this.readyWaiters.push({
        resolve: done,
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
    });
  }

  /** Closes the connection, cancels running jobs and stops reconnecting. */
  async stop(): Promise<void> {
    this.stateValue = 'stopped';
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.stopHeartbeat();
    for (const c of this.jobs.values()) c.abort();
    this.queue.length = 0;
    for (const w of this.readyWaiters) w.reject(new Error('node client stopped'));
    this.readyWaiters = [];
    const ws = this.ws;
    if (ws && ws.readyState !== ws.CLOSED) {
      await new Promise<void>((resolve) => {
        ws.once('close', () => resolve());
        ws.close(1000, 'node stopping');
        setTimeout(() => {
          ws.terminate();
          resolve();
        }, 2_000).unref();
      });
    }
  }

  private connect(): void {
    if (this.stateValue === 'stopped') return;
    this.stateValue = 'connecting';
    const ws = new WebSocket(this.url, { maxPayload: NODE_MAX_MESSAGE_BYTES, handshakeTimeout: 10_000 });
    this.ws = ws;
    ws.on('message', (data: RawData, isBinary: boolean) => {
      this.lastSeen = Date.now();
      if (isBinary) {
        ws.close(NodeCloseCode.ProtocolError, 'binary frames are not part of the protocol');
        return;
      }
      let message: GatewayToNodeMessage;
      try {
        message = parseGatewayToNodeMessage(rawToText(data));
      } catch (error) {
        const reason = error instanceof NodeProtocolError ? error.message : 'malformed message';
        this.o.logger.warn('gateway sent an invalid message', { reason });
        ws.close(NodeCloseCode.ProtocolError, reason.slice(0, 120));
        return;
      }
      void this.handle(ws, message);
    });
    ws.on('close', (code: number, reasonBuf: Buffer) => {
      const reason = reasonBuf.toString('utf8');
      if (this.ws !== ws) return;
      this.ws = undefined;
      this.welcome = undefined;
      this.stopHeartbeat();
      for (const c of this.jobs.values()) c.abort();
      this.queue.length = 0;
      this.o.onDisconnect?.(code, reason);
      if (this.stateValue === 'stopped') return;
      const authFailed = code === NodeCloseCode.AuthFailed;
      const delay = authFailed
        ? backoffDelay(30, this.o.initialBackoffMs ?? 1_000, this.o.maxBackoffMs ?? 30_000)
        : backoffDelay(this.attempt, this.o.initialBackoffMs ?? 1_000, this.o.maxBackoffMs ?? 30_000);
      this.attempt++;
      const log = authFailed ? this.o.logger.error : this.o.logger.warn;
      log(`disconnected from the gateway${authFailed ? ' (login refused)' : ''}; reconnecting`, { code, reason: reason || undefined, inMs: delay });
      this.stateValue = 'backoff';
      this.reconnectTimer = setTimeout(() => this.connect(), delay);
    });
    ws.on('error', (error: Error) => {
      this.o.logger.debug('socket error', { error: error.message });
    });
  }

  private send(ws: WebSocket, message: NodeToGatewayMessage): void {
    if (ws.readyState === ws.OPEN) ws.send(encodeNodeMessage(message));
  }

  private async handle(ws: WebSocket, message: GatewayToNodeMessage): Promise<void> {
    switch (message.type) {
      case 'challenge':
        await this.login(ws, message);
        return;
      case 'welcome': {
        if (message.provider.toLowerCase() !== this.o.account.address.toLowerCase()) {
          ws.close(NodeCloseCode.ProtocolError, 'welcome for another provider');
          return;
        }
        this.welcome = message;
        this.stateValue = 'ready';
        this.attempt = 0;
        this.startHeartbeat(ws);
        this.o.logger.info('connected to the gateway', {
          url: this.url,
          provider: message.provider,
          connection: message.connectionId,
          models: this.o.models.map((m) => m.id).join(','),
        });
        this.o.onWelcome?.(message);
        for (const w of this.readyWaiters) w.resolve(message);
        this.readyWaiters = [];
        return;
      }
      case 'job':
        if (this.stateValue !== 'ready') return;
        this.queue.push(message);
        this.drain(ws);
        return;
      case 'cancel': {
        this.jobs.get(message.jobId)?.abort();
        const queued = this.queue.findIndex((j) => j.jobId === message.jobId);
        if (queued >= 0) this.queue.splice(queued, 1);
        return;
      }
      case 'ping':
        this.send(ws, { type: 'pong', t: message.t });
        return;
      case 'pong':
        return;
    }
  }

  private async login(ws: WebSocket, challenge: ChallengeMessage): Promise<void> {
    if (challenge.protocol !== NODE_PROTOCOL_VERSION) {
      this.o.logger.error('the gateway speaks another protocol version', { gateway: challenge.protocol, node: NODE_PROTOCOL_VERSION });
      ws.close(NodeCloseCode.ProtocolError, `protocol ${NODE_PROTOCOL_VERSION} required`);
      return;
    }
    const allowed = this.o.allowedChainIds;
    if (allowed && (challenge.chainId === undefined || !allowed.includes(challenge.chainId))) {
      this.o.logger.error('refusing to log in: this key is only for local development chains', { gatewayChainId: challenge.chainId });
      await this.stop();
      return;
    }
    if (challenge.chainId === undefined) {
      this.o.logger.error('the gateway did not name its chain; not logging in');
      ws.close(NodeCloseCode.ProtocolError, 'challenge without chainId');
      return;
    }
    // the signature names the gateway this node dialed and its chain: it cannot be used anywhere else
    const signature = await this.o.account.signMessage({ message: nodeLoginMessage({ gateway: this.origin, chainId: challenge.chainId, nonce: challenge.nonce }) });
    this.send(ws, {
      type: 'hello',
      provider: this.o.account.address,
      gateway: this.origin,
      signature,
      models: this.o.models,
      backend: this.o.backend.name,
      version: this.o.version,
    });
  }

  private startHeartbeat(ws: WebSocket): void {
    this.stopHeartbeat();
    this.lastSeen = Date.now();
    const timeout = this.o.heartbeatTimeoutMs ?? 60_000;
    this.heartbeat = setInterval(() => {
      if (Date.now() - this.lastSeen > timeout) {
        this.o.logger.warn('gateway silent; reconnecting', { silentMs: Date.now() - this.lastSeen });
        ws.terminate();
        return;
      }
      this.send(ws, { type: 'ping', t: Date.now() });
    }, this.o.pingIntervalMs ?? 20_000);
  }

  private stopHeartbeat(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
  }

  private drain(ws: WebSocket): void {
    const max = this.o.maxConcurrency ?? 4;
    while (this.running < max && this.queue.length > 0) {
      const job = this.queue.shift()!;
      this.running++;
      void this.run(ws, job).finally(() => {
        this.running--;
        if (this.ws === ws) this.drain(ws);
      });
    }
  }

  private async run(ws: WebSocket, job: JobMessage): Promise<void> {
    const controller = new AbortController();
    this.jobs.set(job.jobId, controller);
    try {
      const result = await this.o.backend.chat(job.request, (delta) => this.send(ws, { type: 'chunk', jobId: job.jobId, delta }), controller.signal);
      if (controller.signal.aborted) return; // cancelled: the gateway has dropped the job
      this.send(ws, {
        type: 'done',
        jobId: job.jobId,
        usage: result.usage,
        finish_reason: result.finishReason,
        ...(result.metrics ? { metrics: result.metrics } : {}),
      });
      this.jobsDone++;
    } catch (error) {
      if (controller.signal.aborted) return;
      this.jobsFailed++;
      const message = errorMessage(error).slice(0, 500);
      const rejected = error instanceof BackendError && error.rejected;
      this.o.logger.warn(rejected ? 'job refused by the backend' : 'job failed', { jobId: job.jobId, model: job.request.model, error: message });
      this.send(ws, { type: 'error', jobId: job.jobId, message, ...(rejected ? { reason: 'rejected' as const } : {}) });
    } finally {
      this.jobs.delete(job.jobId);
    }
  }
}
