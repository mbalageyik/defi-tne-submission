/**
 * Hourly candles of an index key's prints (docs/DESIGN.md §3.3 CandleChart, §4.3 Price chart). The prints
 * are ComputePriceIndex's PrintRecorded events of the key: the primary trades of every series of the key
 * that the index counted (resales and trades between related entities are not prints). Each event carries
 * its index period (block time / period length), so no block timestamps are read. Candles bucket the
 * prints by hour of chain time: open and close by print order, high, low, and volume in dTok.
 *
 * The chart offers a range only when it adds candles (the seeded chain prints for about nine hours, so
 * 3D and 1W often show what 24H shows); ranges filter the same read, they never ask the chain again.
 */
import { useQuery } from '@tanstack/react-query';
import type { Hex, PublicClient } from 'viem';
import { computePriceIndexAbi } from '@tne/sdk';
import type { Candle } from '../components/atlas/CandleChart.js';
import { readHead, type ChainHead } from './chainReads.js';
import { refreshMs, useClient } from './chainQueries.js';
import { readLogs } from './logs.js';
import type { DeployedProtocol } from './protocol.js';

const HOUR = 3_600;
const PRICE_SCALE = 1_000_000;

/** One PrintRecorded event of a key. */
export interface KeyPrint {
  readonly period: bigint;
  /** $/M dTok, 6 decimals. */
  readonly price: bigint;
  /** dTok (lots × lotDTok of the trade). */
  readonly volume: bigint;
  readonly blockNumber: bigint;
  readonly logIndex: number;
}

export interface KeyPrints {
  readonly head: ChainHead;
  /** Seconds per index period (ComputePriceIndex.periodLength). */
  readonly periodLength: bigint;
  /** Oldest first. */
  readonly prints: readonly KeyPrint[];
}

/** Every print of `key` so far (the index's PrintRecorded log, scanned incrementally). */
export async function loadKeyPrints(client: PublicClient, protocol: DeployedProtocol, key: Hex): Promise<KeyPrints> {
  const index = protocol.addresses.index;
  const head = await readHead(client);
  const [periodLength, logs] = await Promise.all([
    client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'periodLength' }),
    readLogs(client as never, {
      chainId: protocol.chainId,
      address: index,
      abi: computePriceIndexAbi,
      eventNames: ['PrintRecorded'],
      fromBlock: protocol.fromBlock,
      toBlock: head.number,
    }),
  ]);
  const own = key.toLowerCase();
  const prints = logs
    .filter((l) => String(l.args['key']).toLowerCase() === own)
    .map((l) => ({
      period: BigInt(l.args['period'] as bigint),
      price: BigInt(l.args['price'] as bigint),
      volume: BigInt(l.args['volume'] as bigint),
      blockNumber: l.blockNumber,
      logIndex: l.logIndex,
    }));
  return { head, periodLength: BigInt(periodLength), prints };
}

const byOrder = (a: KeyPrint, b: KeyPrint): number =>
  a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1;

/**
 * One candle per hour that has prints, oldest first: `t` the hour's start (chain time), prices in $/M dTok,
 * `v` the dTok printed in the hour. Prints are taken in chain order (block, then log index).
 */
export function hourlyCandles(prints: readonly KeyPrint[], periodLength: bigint): Candle[] {
  const hours = new Map<number, { o: number; h: number; l: number; c: number; v: number }>();
  for (const p of [...prints].sort(byOrder)) {
    const start = Number(p.period * periodLength);
    const t = Math.floor(start / HOUR) * HOUR;
    const price = Number(p.price) / PRICE_SCALE;
    const volume = Number(p.volume);
    const c = hours.get(t);
    if (!c) hours.set(t, { o: price, h: price, l: price, c: price, v: volume });
    else {
      c.h = Math.max(c.h, price);
      c.l = Math.min(c.l, price);
      c.c = price;
      c.v += volume;
    }
  }
  return [...hours.entries()].sort((a, b) => a[0] - b[0]).map(([t, c]) => ({ t, ...c }));
}

/** The chart's ranges: the last 24 hours, 3 days and a week of chain time. */
export const CANDLE_RANGES = [
  { id: '24H', hours: 24, words: 'the last 24 hours' },
  { id: '3D', hours: 72, words: 'the last 3 days' },
  { id: '1W', hours: 168, words: 'the last week' },
] as const;

export type CandleRange = (typeof CANDLE_RANGES)[number]['id'];

/** The candles of the last `hours` hours of chain time, the hour in progress included. */
export function candlesInRange(candles: readonly Candle[], now: number, hours: number): Candle[] {
  const from = Math.floor(now / HOUR) * HOUR - (hours - 1) * HOUR;
  return candles.filter((c) => c.t >= from && c.t <= now);
}

/**
 * The ranges worth offering: each one only when it shows more candles than the smaller ranges before
 * it (a range with none is never offered). Empty when the key has no prints in the last week.
 */
export function offeredRanges(candles: readonly Candle[], now: number): CandleRange[] {
  const out: CandleRange[] = [];
  let shown = 0;
  for (const r of CANDLE_RANGES) {
    const n = candlesInRange(candles, now, r.hours).length;
    if (n > shown) {
      out.push(r.id);
      shown = n;
    }
  }
  return out;
}

/** What a range covers, in words ("the last 24 hours"). */
export const rangeWords = (id: CandleRange): string => CANDLE_RANGES.find((r) => r.id === id)?.words ?? id;

/** Hours of a range. */
export const rangeHours = (id: CandleRange): number => CANDLE_RANGES.find((r) => r.id === id)?.hours ?? 24;

/** The prints of an index key (`key` is the bytes32 index key of a series). */
export function useKeyPrints(protocol: DeployedProtocol, key: Hex | undefined) {
  const client = useClient(protocol.chainId);
  return useQuery({
    queryKey: [protocol.chainId, 'key-prints', protocol.addresses.index, key],
    enabled: client !== undefined && key !== undefined,
    refetchInterval: refreshMs(protocol.chainId) * 2,
    queryFn: () => loadKeyPrints(client!, protocol, key!),
  });
}
