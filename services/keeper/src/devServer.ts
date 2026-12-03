/**
 * Local-only time travel for the web app's "Fast-forward" button and the demo script (keeper
 * `--time-travel`). Listens on 127.0.0.1 and refuses to run unless every chain is a local devnet.
 *
 *   POST /dev/advance  {"seconds": n, "wait"?: true}
 *        evm_increaseTime(n) + evm_mine on every chain the keeper drives (both chains in
 *        multichain-local mode, so their clocks stay together), then a keeper tick: in the
 *        background, or before answering with `"wait": true`.
 *   GET  /dev/time     chain time: latest block timestamp per chain and the keeper's estimate
 *   GET  /dev/status   what the keeper has done (ticks, totals, last tick)
 *   GET  /health       {"ok": true}
 *
 * Every answer allows any origin (CORS), as the web app runs on another port.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { isLocalChain } from '@tne/sdk';
import { ConfigError } from '../../shared/env.js';
import { errorMessage, type Logger } from '../../shared/log.js';
import type { TimeMachine } from './chain.js';
import type { KeeperStatus, TickSummary } from './keeper.js';

/** Longest single advance: 365 days. */
export const MAX_ADVANCE_SECONDS = 365 * 86_400;
const MAX_BODY_BYTES = 4_096;

/** What the dev server needs from the keeper. */
export interface DevKeeper {
  runTick(): Promise<TickSummary>;
  status(): KeeperStatus;
}

export interface DevServerOptions {
  /** The chains to move; the first is the exchange's chain. */
  readonly machines: readonly TimeMachine[];
  readonly keeper?: DevKeeper | undefined;
  /** The keeper's chain-time estimate (core chain). */
  readonly chainNow?: (() => Promise<bigint>) | undefined;
  /** Told the new latest block time of each chain after an advance, before the keeper ticks. */
  readonly onAdvanced?: ((chains: readonly { readonly chainId: number; readonly timestamp: bigint }[]) => void) | undefined;
  readonly logger: Logger;
  readonly wallNowMs?: () => number;
}

export interface DevServer {
  listen(port: number, host?: string): Promise<{ readonly port: number; readonly url: string }>;
  close(): Promise<void>;
}

/** The after-advance hook for a keeper: its clock follows the exchange chain's new block at once. */
export function followChainClock(core: { readonly chainId: number; observeTime(timestamp: bigint): void }): NonNullable<DevServerOptions['onAdvanced']> {
  return (chains) => {
    const moved = chains.find((c) => c.chainId === core.chainId);
    if (moved) core.observeTime(moved.timestamp);
  };
}

/** Throws unless time travel is safe on every chain (local devnets only). */
export function assertTimeTravelAllowed(chainIds: readonly number[]): void {
  const remote = chainIds.filter((id) => !isLocalChain(id));
  if (chainIds.length === 0) throw new ConfigError('--time-travel needs at least one chain');
  if (remote.length > 0) {
    throw new ConfigError(`--time-travel is for local devnets only (chains 31337 and 202612); chain ${remote.join(', ')} is not one`);
  }
}

/** The `seconds` of an advance request: a whole number in [1, MAX_ADVANCE_SECONDS]. */
export function parseAdvanceBody(body: unknown): { readonly seconds: number; readonly wait: boolean } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new RangeError('the body must be a JSON object like {"seconds": 3600}');
  const b = body as Record<string, unknown>;
  const seconds = b['seconds'];
  if (typeof seconds !== 'number' || !Number.isSafeInteger(seconds) || seconds < 1 || seconds > MAX_ADVANCE_SECONDS) {
    throw new RangeError(`seconds must be a whole number from 1 to ${MAX_ADVANCE_SECONDS} (365 days)`);
  }
  const wait = b['wait'];
  if (wait !== undefined && typeof wait !== 'boolean') throw new RangeError('wait must be true or false');
  return { seconds, wait: wait === true };
}

/** JSON with bigints as decimal strings. */
const toJson = (value: unknown): string => JSON.stringify(value, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));

function send(res: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}): void {
  const text = toJson(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    ...extraHeaders,
  });
  res.end(text);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > MAX_BODY_BYTES) throw new RangeError(`the body is larger than ${MAX_BODY_BYTES} bytes`);
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim() === '') throw new RangeError('the body must be a JSON object like {"seconds": 3600}');
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new RangeError('the body is not valid JSON');
  }
}

export function createDevServer(options: DevServerOptions): DevServer {
  const { machines, keeper, logger } = options;
  assertTimeTravelAllowed(machines.map((m) => m.chainId));
  const wallNowMs = options.wallNowMs ?? Date.now;
  let advancing: Promise<unknown> = Promise.resolve();

  const chainTimes = async (): Promise<{ chainId: number; timestamp: number }[]> =>
    Promise.all(machines.map(async (m) => ({ chainId: m.chainId, timestamp: Number(await m.latestTimestamp()) })));

  const timeBody = async (): Promise<Record<string, unknown>> => {
    const chains = await chainTimes();
    const wall = Math.floor(wallNowMs() / 1000);
    const core = chains[0]!;
    const now = options.chainNow ? Number(await options.chainNow()) : core.timestamp;
    return { chainId: core.chainId, timestamp: core.timestamp, now, wallClock: wall, aheadOfWallClockSeconds: now - wall, chains };
  };

  const advance = async (seconds: number, wait: boolean): Promise<Record<string, unknown>> => {
    const chains: { chainId: number; timestamp: number }[] = [];
    const moved: { chainId: number; timestamp: bigint }[] = [];
    for (const m of machines) {
      try {
        const timestamp = await m.advance(seconds);
        moved.push({ chainId: m.chainId, timestamp });
        chains.push({ chainId: m.chainId, timestamp: Number(timestamp) });
      } catch (error) {
        if (moved.length > 0) options.onAdvanced?.(moved);
        const done = chains.map((c) => c.chainId);
        throw new Error(
          `advancing chain ${m.chainId} failed: ${errorMessage(error)}` + (done.length > 0 ? ` (chain ${done.join(', ')} already moved ${seconds} s)` : ''),
        );
      }
    }
    options.onAdvanced?.(moved);
    logger.info('advanced chain time', { seconds, chains: chains.map((c) => `${c.chainId}@${c.timestamp}`).join(',') });
    let tick: TickSummary | 'scheduled' | 'none' = 'none';
    if (keeper) {
      if (wait) tick = await keeper.runTick();
      else {
        tick = 'scheduled';
        keeper.runTick().catch((error: unknown) => logger.warn('tick after advance failed', { error: errorMessage(error) }));
      }
    }
    return { advancedSeconds: seconds, chainId: chains[0]!.chainId, timestamp: chains[0]!.timestamp, chains, tick };
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    const method = req.method ?? 'GET';
    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'content-type',
        'access-control-max-age': '600',
      });
      res.end();
      return;
    }
    const routes: Record<string, string> = { '/dev/advance': 'POST', '/dev/time': 'GET', '/dev/status': 'GET', '/health': 'GET' };
    const allowed = routes[path];
    if (!allowed) return send(res, 404, { error: { code: 'not_found', message: `no route ${method} ${path}` } });
    if (method !== allowed) return send(res, 405, { error: { code: 'method_not_allowed', message: `use ${allowed} ${path}` } }, { allow: `${allowed}, OPTIONS` });

    switch (path) {
      case '/health':
        return send(res, 200, { ok: true });
      case '/dev/status':
        if (!keeper) return send(res, 404, { error: { code: 'not_found', message: 'no keeper attached' } });
        return send(res, 200, keeper.status());
      case '/dev/time':
        try {
          return send(res, 200, await timeBody());
        } catch (error) {
          return send(res, 502, { error: { code: 'chain_error', message: errorMessage(error) } });
        }
      default: {
        let request: { seconds: number; wait: boolean };
        try {
          request = parseAdvanceBody(await readJson(req));
        } catch (error) {
          return send(res, 400, { error: { code: 'invalid_request', message: errorMessage(error) } });
        }
        // one advance at a time: two quick clicks move the chains twice, in order
        const result = advancing.then(() => advance(request.seconds, request.wait));
        advancing = result.catch(() => undefined);
        try {
          return send(res, 200, await result);
        } catch (error) {
          logger.error('time travel failed', { error: errorMessage(error) });
          return send(res, 502, { error: { code: 'chain_error', message: errorMessage(error) } });
        }
      }
    }
  };

  let server: Server | undefined;
  return {
    listen(port, host = '127.0.0.1') {
      server = createServer((req, res) => {
        handle(req, res).catch((error: unknown) => {
          logger.error('dev server error', { error: errorMessage(error) });
          if (!res.headersSent) send(res, 500, { error: { code: 'internal_error', message: errorMessage(error) } });
          else res.destroy();
        });
      });
      const s = server;
      return new Promise((resolve, reject) => {
        s.once('error', reject);
        s.listen(port, host, () => {
          s.off('error', reject);
          const actual = (s.address() as AddressInfo).port;
          resolve({ port: actual, url: `http://${host}:${actual}` });
        });
      });
    },
    close() {
      const s = server;
      if (!s) return Promise.resolve();
      return new Promise((resolve) => {
        s.close(() => resolve());
        s.closeAllConnections();
      });
    },
  };
}
