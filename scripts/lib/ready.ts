/**
 * Readiness checks of the local stack: poll until a service answers, fail with an error that names the
 * service and quotes the last lines of its log when it exits first or does not answer in time.
 */
import type { Service } from './proc.js';
import { describeExit } from './proc.js';

/** A stack failure: which service, why, and the end of its log. */
export class StackError extends Error {
  readonly service: string | undefined;
  readonly tail: readonly string[];
  readonly logFile: string | undefined;

  constructor(message: string, details: { readonly service?: string; readonly tail?: readonly string[]; readonly logFile?: string } = {}) {
    super(message);
    this.name = 'StackError';
    this.service = details.service;
    this.tail = details.tail ?? [];
    this.logFile = details.logFile;
  }

  /** The message, then the log tail indented, then where the full log is. */
  report(): string {
    const lines = [this.message];
    if (this.tail.length > 0) {
      lines.push(`last lines of ${this.service ?? 'the log'}:`);
      for (const l of this.tail) lines.push(`  ${l}`);
    }
    if (this.logFile) lines.push(`full log: ${this.logFile}`);
    return lines.join('\n');
  }
}

/** A StackError about `service` with its log tail. */
export function serviceError(service: Service, message: string, tailLines = 20): StackError {
  return new StackError(message, { service: service.name, tail: service.tail(tailLines), logFile: service.logFile });
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export interface WaitOptions {
  readonly timeoutMs: number;
  readonly intervalMs?: number;
  /** The process that must stay up while waiting (its exit fails the wait at once). */
  readonly service?: Service;
  /** Checked before every attempt: an error ends the wait at once (another service died, an interrupt). */
  readonly abort?: () => Error | undefined;
}

/**
 * Calls `probe` until it returns a value other than undefined. Fails when `service` exits or the
 * timeout passes; `what` says what was awaited ("the gateway to answer /health").
 */
export async function waitFor<T>(what: string, probe: () => Promise<T | undefined>, options: WaitOptions): Promise<T> {
  const deadline = Date.now() + options.timeoutMs;
  const interval = options.intervalMs ?? 250;
  let lastError: unknown;
  for (;;) {
    const aborted = options.abort?.();
    if (aborted) throw aborted;
    const exit = options.service?.exitInfo;
    if (options.service && exit) throw serviceError(options.service, `${options.service.name} ${describeExit(exit)} before ${what}`);
    try {
      const value = await probe();
      if (value !== undefined) return value;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() > deadline) {
      const why = lastError instanceof Error ? ` (last error: ${lastError.message})` : '';
      const message = `timed out after ${Math.round(options.timeoutMs / 1000)} s waiting for ${what}${why}`;
      throw options.service ? serviceError(options.service, message) : new StackError(message);
    }
    await sleep(interval);
  }
}

/** The chain id an RPC answers with, or undefined while it is not up. */
export async function rpcChainId(url: string, timeoutMs = 2_000): Promise<number | undefined> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) return undefined;
  const body = (await res.json()) as { result?: string };
  return typeof body.result === 'string' ? Number.parseInt(body.result, 16) : undefined;
}

/** The parsed JSON of a GET that answers 2xx, or undefined otherwise. */
export async function getJson<T = unknown>(url: string, timeoutMs = 2_000): Promise<T | undefined> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) return undefined;
  return (await res.json()) as T;
}

/** True when a GET answers 2xx. */
export async function httpOk(url: string, timeoutMs = 2_000): Promise<true | undefined> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  await res.arrayBuffer();
  return res.ok ? true : undefined;
}
