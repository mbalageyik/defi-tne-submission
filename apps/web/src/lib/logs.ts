/**
 * Event logs from the deployment block onwards, in block-range chunks (public RPCs cap eth_getLogs
 * ranges: Fuji's at 2,048 blocks), with an incremental per-chain cache: a refresh fetches only the
 * blocks after the last scan. The cache remembers the hash of the last scanned block and starts over
 * when it changed (a restarted local devnet, a reorg). Block timestamps are cached the same way.
 */
import type { Abi, AbiEvent, Address, Hex } from 'viem';
import { isDemoChain } from './snapshot.js';

/** A decoded log, as viem's getLogs with `events` and `strict: true` delivers it. */
export interface EventLog {
  readonly eventName: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly address: Address;
  readonly blockNumber: bigint;
  readonly blockHash: Hex;
  readonly logIndex: number;
  readonly transactionHash: Hex;
}

/** The RPC surface the scanner needs (a viem PublicClient satisfies it). */
export interface LogClient {
  getBlockNumber(args?: { cacheTime?: number }): Promise<bigint>;
  getBlock(args: { blockNumber: bigint }): Promise<{ hash: Hex | null; timestamp: bigint; number: bigint | null }>;
  getLogs(args: {
    address: Address | readonly Address[];
    events: readonly AbiEvent[];
    fromBlock: bigint;
    toBlock: bigint;
    strict: true;
  }): Promise<readonly unknown[]>;
}

/** Default chunk: local nodes (and the Demo snapshot's recording of one) answer any range; public RPCs cap it. */
export const chunkSizeFor = (chainId: number): bigint => (isDemoChain(chainId) ? 100_000n : 2_000n);

const RANGE_ERROR = /range|too many|too large|limit|exceed|10000|2048|query returned more/i;

/**
 * Runs `fetchRange` over [from, to] in chunks of `chunk` blocks, `concurrency` at a time, halving the
 * chunk when the RPC rejects a range as too large (down to `minChunk`). Results come back in block order.
 */
export async function scanChunked<T>(
  fetchRange: (from: bigint, to: bigint) => Promise<readonly T[]>,
  from: bigint,
  to: bigint,
  options: { readonly chunk: bigint; readonly minChunk?: bigint; readonly concurrency?: number },
): Promise<T[]> {
  if (to < from) return [];
  if (options.chunk < 1n) throw new RangeError('chunk must be at least 1 block');
  const minChunk = options.minChunk ?? 1n;
  const concurrency = Math.max(1, options.concurrency ?? 4);

  const fetchAdaptive = async (a: bigint, b: bigint): Promise<readonly T[]> => {
    try {
      return await fetchRange(a, b);
    } catch (error) {
      const size = b - a + 1n;
      const message = error instanceof Error ? error.message : String(error);
      if (size <= minChunk || !RANGE_ERROR.test(message)) throw error;
      const mid = a + size / 2n - 1n;
      const left = await fetchAdaptive(a, mid);
      const right = await fetchAdaptive(mid + 1n, b);
      return [...left, ...right];
    }
  };

  const ranges: (readonly [bigint, bigint])[] = [];
  for (let a = from; a <= to; a += options.chunk) {
    const b = a + options.chunk - 1n;
    ranges.push([a, b < to ? b : to]);
  }
  const results: (readonly T[])[] = new Array(ranges.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < ranges.length) {
      const i = next++;
      const [a, b] = ranges[i]!;
      results[i] = await fetchAdaptive(a, b);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, ranges.length) }, worker));
  return results.flat();
}

interface ScanState {
  scannedTo: bigint;
  scannedHash: Hex | null;
  logs: EventLog[];
}

interface ChainCache {
  readonly scans: Map<string, ScanState>;
  readonly inflight: Map<string, Promise<readonly EventLog[]>>;
  readonly blockTimes: Map<bigint, bigint>;
}

const caches = new Map<number, ChainCache>();

function chainCache(chainId: number): ChainCache {
  let c = caches.get(chainId);
  if (!c) {
    c = { scans: new Map(), inflight: new Map(), blockTimes: new Map() };
    caches.set(chainId, c);
  }
  return c;
}

/** Forgets everything cached for `chainId` (tests; a detected chain reset does it per scan). */
export function resetLogCache(chainId?: number): void {
  if (chainId === undefined) caches.clear();
  else caches.delete(chainId);
}

/** The ABI events named `names` (throws for a name the ABI does not have). */
export function eventsOf(abi: Abi, names: readonly string[]): AbiEvent[] {
  return names.map((name) => {
    const item = abi.find((x): x is AbiEvent => x.type === 'event' && x.name === name);
    if (!item) throw new RangeError(`the ABI has no event ${name}`);
    return item;
  });
}

const order = (a: EventLog, b: EventLog): number =>
  a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1;

export interface ReadLogsParams {
  readonly chainId: number;
  readonly address: Address;
  readonly abi: Abi;
  readonly eventNames: readonly string[];
  readonly fromBlock: bigint;
  /** Scan up to this block (normally the latest). */
  readonly toBlock: bigint;
  readonly chunk?: bigint;
}

/**
 * Decoded logs of `eventNames` emitted by `address` in [fromBlock, toBlock], oldest first. Repeated
 * calls fetch only the new blocks.
 */
export function readLogs(client: LogClient, params: ReadLogsParams): Promise<readonly EventLog[]> {
  const cache = chainCache(params.chainId);
  const key = `${params.address.toLowerCase()}|${[...params.eventNames].sort().join(',')}|${params.fromBlock}`;
  const running = cache.inflight.get(key);
  if (running) return running;

  const job = (async (): Promise<readonly EventLog[]> => {
    const events = eventsOf(params.abi, params.eventNames);
    let state = cache.scans.get(key);
    if (state) {
      // Start over when the chain no longer has the block we stopped at (restart, reorg) or is shorter.
      let same = state.scannedTo <= params.toBlock;
      if (same && state.scannedHash !== null) {
        const block = await client.getBlock({ blockNumber: state.scannedTo }).catch(() => undefined);
        same = block?.hash === state.scannedHash;
      }
      if (!same) {
        caches.delete(params.chainId);
        return readLogs(client, params);
      }
    }
    const start = state ? state.scannedTo + 1n : params.fromBlock;
    const fresh = await scanChunked<EventLog>(
      async (from, to) =>
        (await client.getLogs({ address: params.address, events, fromBlock: from, toBlock: to, strict: true })) as readonly EventLog[],
      start,
      params.toBlock,
      { chunk: params.chunk ?? chunkSizeFor(params.chainId), concurrency: isDemoChain(params.chainId) ? 4 : 2 },
    );
    const end = await client.getBlock({ blockNumber: params.toBlock });
    const logs = [...(state?.logs ?? []), ...fresh].sort(order);
    state = { scannedTo: params.toBlock, scannedHash: end.hash, logs };
    chainCache(params.chainId).scans.set(key, state);
    return logs;
  })();

  cache.inflight.set(key, job);
  const clear = (): void => {
    if (cache.inflight.get(key) === job) cache.inflight.delete(key);
  };
  job.then(clear, clear);
  return job;
}

/** Timestamps (unix seconds) of `blockNumbers`, cached per chain. */
export async function blockTimestamps(
  client: Pick<LogClient, 'getBlock'>,
  chainId: number,
  blockNumbers: readonly bigint[],
): Promise<ReadonlyMap<bigint, bigint>> {
  const cache = chainCache(chainId).blockTimes;
  const missing = [...new Set(blockNumbers)].filter((n) => !cache.has(n));
  await Promise.all(
    missing.map(async (n) => {
      const block = await client.getBlock({ blockNumber: n });
      cache.set(n, block.timestamp);
    }),
  );
  return new Map(blockNumbers.map((n) => [n, cache.get(n)!] as const));
}
