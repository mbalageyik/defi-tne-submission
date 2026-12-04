/**
 * Protocol upkeep shared by seed.ts and fuji-keeper.ts: index publication (strictly in sequence per key),
 * mirroring the newest points to C-Chain, and batch settlement through SettlementKeeper.performUpkeep.
 */
import { decodeErrorResult, encodeAbiParameters, parseEventLogs, type Abi, type Account, type Address, type Hex } from 'viem';
import { abiOf } from './artifacts.js';
import type { Protocol } from './protocol.js';
import { labelForIndexKey } from './sdk.js';

/** Human label of an index key: the index's own label, else the SDK's, else a short hex. */
export async function keyLabelOf(p: Protocol, key: Hex, sliceInstruments: readonly string[] = []): Promise<string> {
  const onChain = await p.read('ComputePriceIndex').read.label([key]);
  return onChain || labelForIndexKey(key, sliceInstruments) || `${key.slice(0, 10)}…`;
}

export interface PublishResult {
  readonly published: number;
  /** Ended periods left unpublished because `max` was reached. */
  readonly remaining: number;
}

/**
 * Publishes every ended period of every known key, in sequence per key (ComputePriceIndex accepts only
 * keyInfo(key).nextPeriod), sending at most `max` transactions; keys are served round-robin so a long
 * backlog on one key does not starve the others.
 */
export async function publishPending(
  p: Protocol,
  signer: Account,
  opts: { readonly max?: number; readonly label?: (key: Hex) => Promise<string> } = {},
): Promise<PublishResult> {
  const index = p.read('ComputePriceIndex');
  const writer = p.as('ComputePriceIndex', signer);
  const current = await index.read.currentPeriod();
  const queue: { key: Hex; next: bigint }[] = [];
  for (const key of await index.read.keys()) {
    const info = await index.read.keyInfo([key]);
    if (info.known && info.nextPeriod < current) queue.push({ key, next: info.nextPeriod });
  }
  const max = opts.max ?? Number.POSITIVE_INFINITY;
  let published = 0;
  while (published < max && queue.length > 0) {
    for (const q of [...queue]) {
      if (published >= max) break;
      const what = opts.label ? await opts.label(q.key) : q.key;
      await p.tx(`publish ${what} period ${q.next}`, () => writer.write.publish([q.key, q.next]));
      published++;
      q.next++;
      if (q.next >= current) queue.splice(queue.indexOf(q), 1);
    }
  }
  const remaining = queue.reduce((s, q) => s + Number(current - q.next), 0);
  return { published, remaining };
}

export interface BroadcastResult {
  readonly key: Hex;
  readonly period: bigint;
  readonly publishedAt: bigint;
  /** Receipt of the broadcast transaction, whose MessageSent the relayer delivers. */
  readonly receipt: Awaited<ReturnType<Protocol['tx']>>;
}

/** l1 modes: broadcasts every key's newest point that the current mirror has not been sent yet. */
export async function broadcastLatest(p: Protocol, signer: Account, label?: (key: Hex) => Promise<string>): Promise<BroadcastResult[]> {
  if (!p.has('IndexBroadcaster')) return [];
  const index = p.read('ComputePriceIndex');
  const broadcaster = p.read('IndexBroadcaster');
  const writer = p.as('IndexBroadcaster', signer);
  const out: BroadcastResult[] = [];
  for (const key of await index.read.keys()) {
    const latest = await index.read.latest([key]);
    if (latest.publishedAt === 0n) continue;
    if ((await broadcaster.read.lastBroadcast([key, latest.period])) >= latest.publishedAt) continue;
    const what = label ? await label(key) : key;
    const receipt = await p.tx(`broadcast ${what} period ${latest.period}`, () => writer.write.broadcast([key]));
    out.push({ key, period: latest.period, publishedAt: latest.publishedAt, receipt });
  }
  return out;
}

export interface SettlementFailure {
  readonly seriesId: bigint;
  readonly seller: Address;
  /** The custom error settleSeller reverted with, or the raw revert data. */
  readonly reason: string;
}

export interface SettleResult {
  readonly settled: number;
  readonly failures: readonly SettlementFailure[];
}

const SERIES_CHUNK = 200n;

const pairKey = (seriesId: bigint, seller: Address): string => `${seriesId}:${seller.toLowerCase()}`;

/**
 * Settles every position SettlementKeeper.settleable reports for series [from, to] (reported sellers,
 * and every seller once the report grace is over), at most `batch` per performUpkeep. A position whose
 * settlement fails is listed in the result and not retried in this call; the scan asks for `batch`
 * more pairs than it has seen fail, so failures never hide the positions behind them.
 */
export async function settleDue(p: Protocol, signer: Account, from: bigint, to: bigint, batch = 40n): Promise<SettleResult> {
  if (batch < 1n) throw new RangeError('batch must be at least 1');
  const keeper = p.read('SettlementKeeper');
  const writer = p.as('SettlementKeeper', signer);
  const keeperAbi = abiOf('SettlementKeeper');
  const exchangeAbi = abiOf('CapacityExchange') as Abi;
  let settled = 0;
  const failures: SettlementFailure[] = [];
  for (let a = from < 1n ? 1n : from; a <= to; a += SERIES_CHUNK) {
    const b = a + SERIES_CHUNK - 1n < to ? a + SERIES_CHUNK - 1n : to;
    const failed = new Set<string>();
    for (;;) {
      const requested = batch + BigInt(failed.size);
      const [ids, sellers] = await keeper.read.settleable([a, b, requested]);
      const pairs = ids.map((id, i) => ({ id, seller: sellers[i]! })).filter((x) => !failed.has(pairKey(x.id, x.seller)));
      if (pairs.length === 0) break;
      const data = encodeAbiParameters([{ type: 'uint256[]' }, { type: 'address[]' }], [pairs.map((x) => x.id), pairs.map((x) => x.seller)]);
      // performUpkeep catches each settlement's revert, so a tight gas estimate could starve the last
      // settlements of gas without failing the transaction: send with a margin
      const estimate = await keeper.estimateGas.performUpkeep([data], { account: signer });
      const receipt = await p.tx(`settle ${pairs.length} positions of series ${a}–${b}`, () =>
        writer.write.performUpkeep([data], { gas: (estimate * 13n) / 10n + 50_000n }),
      );
      const [performed] = parseEventLogs({ abi: keeperAbi, logs: receipt.logs, eventName: 'UpkeepPerformed' });
      settled += Number(performed?.args.settled ?? 0n);
      for (const f of parseEventLogs({ abi: keeperAbi, logs: receipt.logs, eventName: 'SettlementFailed' })) {
        let reason: string;
        try {
          reason = f.args.reason === '0x' ? 'reverted without data (out of gas?)' : decodeErrorResult({ abi: exchangeAbi, data: f.args.reason }).errorName;
        } catch {
          reason = f.args.reason;
        }
        failed.add(pairKey(f.args.seriesId, f.args.seller));
        failures.push({ seriesId: f.args.seriesId, seller: f.args.seller, reason });
      }
      if (BigInt(ids.length) < requested) break;
    }
  }
  return { settled, failures };
}
