/**
 * The Index page's reads (docs/DESIGN.md §9.7): every key the ComputePriceIndex knows with its latest
 * published point, the running period's provisional statistics, one key's history with the prints the
 * related-entity rule kept out, and the IndexFeed adapter (Chainlink AggregatorV3Interface) that other
 * contracts read a key through. The methodology thresholds are read from the contract itself, so the
 * page states what the chain enforces.
 */
import type { Address, Hex, PublicClient } from 'viem';
import {
  computePriceIndexAbi,
  indexFeedAbi,
  IndexFlag,
  INDEX_THRESHOLDS,
  instrumentId,
  labelForIndexKey,
  parseKeyLabel,
  indexKey,
  formatDTok,
  periodBounds,
  REGION_INFO,
  revertErrorName,
  sliceIndexKey,
} from '@tne/sdk';
import { bytes32Text } from './bytes.js';
import { KNOWN_INSTRUMENTS } from './desk.js';
import { bpsText, countText, dataClassText, durationText, gradeText, moneyText, priceText, sliceValueText } from './format.js';
import { blockTimestamps, readLogs } from './logs.js';
import { optionalRead } from './chainReads.js';
import { readHead, readOfficial, toPoint, type ChainHead, type IndexPointData, type OfficialValue } from './market.js';
import type { DeployedProtocol } from './protocol.js';

export type IndexKeyKind = 'dgt' | 'slice' | 'other';

/** DGT keys price compute ($/M dTok); SLICE keys value commitments per $1 of face. */
export const keyKindOf = (label: string): IndexKeyKind => (label.startsWith('DGT.') ? 'dgt' : label.startsWith('SLICE.') ? 'slice' : 'other');

/** What a key's value counts, for captions and the feed snippet (docs/DESIGN.md §6.8: "$/M dTok", "per $1 face"). */
export function valueUnitOf(kind: IndexKeyKind): string {
  return kind === 'slice' ? 'per $1 face' : '$/M dTok';
}

/** The unit written right after a value that indexValueText formatted ("$2.460 /M dTok", "0.6500 per $1 face"). */
export function valueSuffixOf(kind: IndexKeyKind): string {
  return kind === 'slice' ? 'per $1 face' : '/M dTok';
}

/**
 * The key of a label: DGT labels and SLICE labels are computed (DGT.indexKey, DGT.sliceIndexKey of the
 * instrument name); anything else is undefined (look it up among the contract's labels instead).
 */
export function keyOfLabel(label: string): Hex | undefined {
  if (label.startsWith('DGT.')) {
    try {
      const t = parseKeyLabel(label);
      return indexKey(t.grade, t.region, t.dataClass);
    } catch {
      return undefined;
    }
  }
  if (label.startsWith('SLICE.') && label.length > 'SLICE.'.length) return sliceIndexKey(instrumentId(label.slice('SLICE.'.length)));
  return undefined;
}

/** Display label of a key: the contract's label, else a known DGT or slice family, else the short key. */
export function labelOfKey(key: Hex, onChain: string): string {
  if (onChain.trim() !== '') return onChain;
  return labelForIndexKey(key, KNOWN_INSTRUMENTS) ?? `${key.slice(0, 10)}…`;
}

/** A key's value in its unit: DGT prices with 3 decimals, slice values per $1 of face with 4. */
export const indexValueText = (kind: IndexKeyKind, value: bigint): string => (kind === 'slice' ? sliceValueText(value) : priceText(value));

/** A period's volume: dTok for DGT keys (compact), face value for SLICE keys. */
export const indexVolumeText = (kind: IndexKeyKind, volume: bigint): string =>
  kind === 'slice' ? `${moneyText(volume)} face` : formatDTok(volume, { compact: true });

/** A period's volume for a narrow column: compact dTok ("12M dTok"), compact face value in whole dollars ("$120k face"). */
export const indexVolumeShort = (kind: IndexKeyKind, volume: bigint): string =>
  kind === 'slice' ? `$${formatDTok(volume / 1_000_000n, { compact: true, unit: false })} face` : formatDTok(volume, { compact: true });

/**
 * A label that claims to be a DGT key but does not decode (DGT.G1.USE.D9: no such data class): it can never
 * name a key on chain, so the page says so instead of waiting for a first print.
 */
export const isMalformedKeyLabel = (label: string): boolean => keyKindOf(label) === 'dgt' && keyOfLabel(label) === undefined;

/**
 * A key in words, for the line under it: "G2 Workhorse · EU West · D2 ZDR" for a DGT key, "Commitment
 * slices · Desk" for a slice key (as the Overview's board names it), "Index key" for anything else.
 */
export function keyName(label: string): string {
  const kind = keyKindOf(label);
  if (kind === 'dgt') {
    try {
      const k = parseKeyLabel(label);
      return `${gradeText(k.grade)} · ${REGION_INFO[k.region].name} · ${dataClassText(k.dataClass)}`;
    } catch {
      return 'Graded throughput';
    }
  }
  return kind === 'slice' ? 'Commitment slices · Desk' : 'Index key';
}

// ── Methodology ───────────────────────────────────────────────────────────────────────────

export interface IndexThresholds {
  readonly minTransactions: number;
  readonly minPairs: number;
  readonly maxPairShareBps: number;
  readonly maxSellerShareBps: number;
  readonly maxBuyerShareBps: number;
  readonly outlierBandBps: number;
  /** The drift hold (review C16): band (bps) and lookback (periods); undefined on an index without it. */
  readonly driftBandBps?: number | undefined;
  readonly driftLookbackPeriods?: number | undefined;
}

/** The thresholds of SPEC §4.4 as @tne/sdk states them, with the drift hold (shown until the contract's own are read). */
export const SDK_THRESHOLDS: IndexThresholds = { ...INDEX_THRESHOLDS, driftBandBps: 5_000, driftLookbackPeriods: 24 };

const pct = (b: number): string => bpsText(b).replace(/\.00%$/, '%');

export interface MethodologyRule {
  readonly title: string;
  readonly text: string;
}

/**
 * The index rules as the contract enforces them (IOSCO Principles 7, data sufficiency, and 9, the
 * disclosure of each determination's data), with the thresholds read from the chain and the period
 * length of this deployment.
 */
export function methodologyRules(t: IndexThresholds, periodLength: bigint): MethodologyRule[] {
  return [
    {
      title: 'Prints',
      text:
        'Every primary trade of a series records a print under its DGT key (price in $/M dTok, volume in dTok); resales do not. Every settled desk slice records one under its instrument\'s SLICE key (value per $1 face, volume in face value).',
    },
    {
      title: 'Related entities',
      text:
        'A print between two wallets of one entity (the same entity id in the provider registry) is excluded: it is logged as PrintExcluded and never counts toward n, pairs, volume or the VWAP.',
    },
    {
      title: 'Sufficiency',
      text: `A period's value is its VWAP only when it has at least ${t.minTransactions} arm's-length transactions and ${t.minPairs} distinct unrelated buyer–seller pairs, no pair above ${pct(
        t.maxPairShareBps,
      )} of volume, no seller entity above ${pct(t.maxSellerShareBps)} and no buyer entity above ${pct(t.maxBuyerShareBps)}. Each failed test sets its flag.`,
    },
    {
      title: 'Carry-forward',
      text: 'An insufficient period publishes the last official value, flagged Carried with the reasons; before a key has any official value it publishes 0, shown as no value.',
    },
    {
      title: 'Outlier hold',
      text: `A sufficient VWAP more than ${pct(
        t.outlierBandBps,
      )} away from the last official value is held: the official value stays, flagged Outlier hold, until the index administrator releases it (Released). A key's first sufficient point has no outlier test.`,
    },
    ...(t.driftBandBps !== undefined && t.driftLookbackPeriods !== undefined
      ? [
          {
            title: 'Drift hold',
            text: `A sufficient VWAP inside that band is also held when it is more than ${pct(t.driftBandBps)} away from the value published ${
              t.driftLookbackPeriods
            } periods earlier (or from the last release, if later), so a value cannot be walked a little each period; it carries the same flag, shown as Drift hold. A release confirms the new level and moves that reference.`,
          },
        ]
      : []),
    {
      title: 'Release',
      text: 'The index administrator releases a held point: its VWAP becomes its value, flagged Released, with a new publication time. A release in the same second the point was published is refused (ReleaseTooSoon), so every released version is newer than the one it replaces and mirrors on other chains pick it up.',
    },
    {
      title: 'Publication',
      text: `Periods are ${durationText(periodLength)} long (period = floor(time / length)). Anyone may publish a period once it has ended, even one without prints (No trades); the keeper publishes each key as its period closes.`,
    },
    {
      title: 'Disclosure',
      text: 'Every point carries its n, pairs, volume, raw VWAP and flags, so a reader can see how much data stands behind a value before using it.',
    },
  ];
}

export interface ThresholdRow {
  /** What is measured, with its direction ("Arm's-length transactions, at least"). */
  readonly label: string;
  /** The figure ("5", "40%", "1 h"). */
  readonly value: string;
  /** What the figure is measured against, when it needs saying. */
  readonly note?: string | undefined;
}

/** The thresholds as a ruled list of figures (the methodology's legend), read from the contract. */
export function thresholdRows(t: IndexThresholds, periodLength: bigint): ThresholdRow[] {
  return [
    { label: "Arm's-length transactions, at least", value: countText(t.minTransactions), note: 'per period' },
    { label: 'Distinct unrelated pairs, at least', value: countText(t.minPairs), note: 'buyer and seller entities' },
    { label: 'One pair, at most', value: pct(t.maxPairShareBps), note: "of the period's volume" },
    { label: 'One seller entity, at most', value: pct(t.maxSellerShareBps), note: "of the period's volume" },
    { label: 'One buyer entity, at most', value: pct(t.maxBuyerShareBps), note: "of the period's volume" },
    { label: 'Outlier band', value: pct(t.outlierBandBps), note: 'from the last official value' },
    ...(t.driftBandBps !== undefined && t.driftLookbackPeriods !== undefined
      ? [{ label: 'Drift band', value: pct(t.driftBandBps), note: `from the value ${countText(t.driftLookbackPeriods)} periods back` }]
      : []),
    { label: 'Period length', value: durationText(periodLength), note: 'period = floor(time / length)' },
  ];
}

async function readThresholds(client: PublicClient, index: Address): Promise<IndexThresholds> {
  const read = (functionName: 'MIN_TRANSACTIONS' | 'MIN_PAIRS' | 'MAX_PAIR_SHARE_BPS' | 'MAX_SELLER_SHARE_BPS' | 'MAX_BUYER_SHARE_BPS' | 'OUTLIER_BAND_BPS' | 'DRIFT_BAND_BPS' | 'DRIFT_LOOKBACK_PERIODS') =>
    client.readContract({ address: index, abi: computePriceIndexAbi, functionName }).then(Number);
  const [minTransactions, minPairs, maxPairShareBps, maxSellerShareBps, maxBuyerShareBps, outlierBandBps, driftBandBps, driftLookbackPeriods] = await Promise.all([
    read('MIN_TRANSACTIONS'),
    read('MIN_PAIRS'),
    read('MAX_PAIR_SHARE_BPS'),
    read('MAX_SELLER_SHARE_BPS'),
    read('MAX_BUYER_SHARE_BPS'),
    read('OUTLIER_BAND_BPS'),
    // the drift hold came with the security review: an older index has neither constant
    optionalRead(read('DRIFT_BAND_BPS')),
    optionalRead(read('DRIFT_LOOKBACK_PERIODS')),
  ]);
  return { minTransactions, minPairs, maxPairShareBps, maxSellerShareBps, maxBuyerShareBps, outlierBandBps, driftBandBps, driftLookbackPeriods };
}

// ── Keys ──────────────────────────────────────────────────────────────────────────────────

export interface ProvisionalStats {
  readonly period: bigint;
  readonly n: number;
  readonly pairs: number;
  readonly volume: bigint;
  /** 0 when the period has no arm's-length print yet. */
  readonly vwap: bigint;
  /** The flags the period would carry if it were published now. */
  readonly flags: number;
}

export interface IndexKeyRow {
  readonly key: Hex;
  readonly label: string;
  readonly kind: IndexKeyKind;
  /** Latest published point, or null when the key has none. */
  readonly latest: IndexPointData | null;
  /** End of the latest point's period (unix seconds), or null. */
  readonly periodEnd: bigint | null;
  /** The official value with the point of its period; null before the key's first sufficient period. */
  readonly official: OfficialValue | null;
  readonly publishedCount: number;
  /** The running period so far. */
  readonly provisional: ProvisionalStats;
  /** Most recent arm's-length print; null before the first. */
  readonly lastPrint: { readonly price: bigint; readonly timestamp: bigint } | null;
  /** IndexFeed adapter of this key in the deployment, when there is one. */
  readonly feed: Address | undefined;
}

export interface IndexKeysView {
  readonly head: ChainHead;
  readonly index: Address;
  readonly periodLength: bigint;
  readonly currentPeriod: bigint;
  readonly thresholds: IndexThresholds;
  /** DGT keys first, then slice keys, then others; each group by label. */
  readonly rows: readonly IndexKeyRow[];
}

const KIND_ORDER: Readonly<Record<IndexKeyKind, number>> = { dgt: 0, slice: 1, other: 2 };

/** The key the feed snippet shows: the first with a feed and an official value, else the first with a feed. */
export function snippetRow(rows: readonly IndexKeyRow[]): (IndexKeyRow & { readonly feed: Address }) | undefined {
  const withFeed = rows.filter((r): r is IndexKeyRow & { readonly feed: Address } => r.feed !== undefined);
  return withFeed.find((r) => r.official !== null || (r.latest !== null && r.latest.value > 0n)) ?? withFeed[0];
}

const toStats = (period: bigint, s: readonly [number, number, bigint, bigint, number]): ProvisionalStats => ({
  period,
  n: Number(s[0]),
  pairs: Number(s[1]),
  volume: BigInt(s[2]),
  vwap: BigInt(s[3]),
  flags: Number(s[4]),
});

/** Every key of the index with its latest point, the running period so far and its feed. */
export async function loadIndexKeys(client: PublicClient, protocol: DeployedProtocol): Promise<IndexKeysView> {
  const index = protocol.addresses.index;
  const head = await readHead(client);
  const [keys, periodLength, currentPeriod, thresholds] = await Promise.all([
    client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'keys' }),
    client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'periodLength' }),
    client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'currentPeriod' }),
    readThresholds(client, index),
  ]);
  const len = BigInt(periodLength);
  const current = BigInt(currentPeriod);
  const rows = await Promise.all(
    keys.map(async (key): Promise<IndexKeyRow> => {
      const [onChainLabel, info, stats, [lastPrice, lastAt]] = await Promise.all([
        client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'label', args: [key] }),
        client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'keyInfo', args: [key] }),
        client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'periodStats', args: [key, current] }),
        client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'lastPrint', args: [key] }),
      ]);
      const publishedCount = Number(info.publishedCount);
      const latest = publishedCount > 0 ? toPoint(await client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'latest', args: [key] })) : null;
      const official = await readOfficial(client, index, key, info, [latest]);
      const label = labelOfKey(key, onChainLabel);
      return {
        key,
        label,
        kind: keyKindOf(label),
        latest,
        periodEnd: latest ? periodBounds(latest.period, len).end : null,
        official,
        publishedCount,
        provisional: toStats(current, stats),
        lastPrint: BigInt(lastAt) > 0n ? { price: BigInt(lastPrice), timestamp: BigInt(lastAt) } : null,
        feed: protocol.deployment.feeds[label],
      };
    }),
  );
  rows.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.label.localeCompare(b.label));
  return { head, index, periodLength: len, currentPeriod: current, thresholds, rows };
}

// ── Recent history of every key (the keys board's step lines and changes) ────────────────────

/** How many of a key's latest published points the keys board draws. */
export const BOARD_HISTORY = 24;

/**
 * The last `length` published points of each key, oldest first: the same reads as a key page's history
 * (publishedPeriods, then pointAt for each period), only fewer of them.
 */
export async function loadKeyHistories(
  client: PublicClient,
  protocol: DeployedProtocol,
  keys: readonly Hex[],
  length: number = BOARD_HISTORY,
): Promise<ReadonlyMap<Hex, readonly IndexPointData[]>> {
  const index = protocol.addresses.index;
  const entries = await Promise.all(
    keys.map(async (key) => {
      const periods = await client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'publishedPeriods', args: [key] });
      const points = await Promise.all(
        periods.slice(-length).map(async (p) => toPoint(await client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'pointAt', args: [key, p] }))),
      );
      return [key, points] as const;
    }),
  );
  return new Map(entries);
}

/** One step of a key's history for a step line: the start of its period, its value (null: none), carried or not. */
export interface HistoryStep {
  readonly t: number;
  readonly value: number | null;
  readonly carried: boolean;
}

/** Periods a history may span before its gaps are left out of the steps (a key published once a month). */
const MAX_STEPS = 2_000;

/**
 * A key's published points as the steps of a step line, from its first to its last period: a period that
 * published a value holds it (carried when the period was insufficient); a period that published no value
 * (0 before the key's first official value), or nothing at all, is a gap.
 */
export function historySteps(points: readonly IndexPointData[], periodLength: bigint): HistoryStep[] {
  if (points.length === 0) return [];
  const sorted = [...points].sort((a, b) => (a.period < b.period ? -1 : a.period > b.period ? 1 : 0));
  const step = (p: IndexPointData): HistoryStep => ({
    t: Number(p.period * periodLength),
    value: p.value > 0n ? Number(p.value) : null,
    carried: p.value > 0n && (p.flags & IndexFlag.CARRIED) !== 0,
  });
  const first = sorted[0]!.period;
  const last = sorted[sorted.length - 1]!.period;
  if (last - first >= BigInt(MAX_STEPS)) return sorted.map(step);
  const byPeriod = new Map(sorted.map((p) => [p.period, p]));
  const out: HistoryStep[] = [];
  for (let p = first; p <= last; p += 1n) {
    const point = byPeriod.get(p);
    out.push(point ? step(point) : { t: Number(p * periodLength), value: null, carried: false });
  }
  return out;
}

/**
 * The change of a key's official value against the value before it (percent): the latest earlier point
 * with a value, which is the official value that held until the official period. Null without an official
 * value or without an earlier value among `points`.
 */
export function officialChange(official: OfficialValue | null, points: readonly IndexPointData[]): number | null {
  if (!official) return null;
  let before: IndexPointData | undefined;
  for (const p of points) {
    if (p.period < official.period && p.value > 0n && (!before || p.period > before.period)) before = p;
  }
  if (!before) return null;
  return (Number(official.value - before.value) / Number(before.value)) * 100;
}

// ── One key ───────────────────────────────────────────────────────────────────────────────

export interface ExcludedPrint {
  readonly period: bigint;
  readonly price: bigint;
  readonly buyer: Address;
  readonly seller: Address;
  /** The contract's reason code ("RELATED" for a related-entity print). */
  readonly reason: string;
  readonly blockNumber: bigint;
  readonly timestamp: bigint;
  readonly transactionHash: Hex;
}

export interface FeedRound {
  readonly roundId: bigint;
  readonly answer: bigint;
  readonly updatedAt: bigint;
}

export interface FeedView {
  readonly address: Address;
  readonly description: string;
  readonly decimals: number;
  /** The newest round, or null while the feed has no official value (latestRoundData reverts NoData). */
  readonly latest: FeedRound | null;
}

export interface KeyDetail {
  readonly head: ChainHead;
  readonly key: Hex;
  readonly label: string;
  readonly kind: IndexKeyKind;
  readonly periodLength: bigint;
  readonly currentPeriod: bigint;
  /** Published points, oldest first (at most `historyLength`). */
  readonly history: readonly IndexPointData[];
  readonly publishedCount: number;
  /** The official value and the period it comes from (0 before the first sufficient period). */
  readonly officialValue: bigint;
  readonly officialPeriod: bigint;
  /** The same with the published point of the official period; null before the first sufficient period. */
  readonly official: OfficialValue | null;
  readonly provisional: ProvisionalStats;
  /** Prints excluded from the key, newest first. */
  readonly excluded: readonly ExcludedPrint[];
  readonly feed: FeedView | null;
}

export class IndexKeyNotFoundError extends Error {
  constructor(readonly label: string) {
    super(`the index has no key labelled ${label}`);
    this.name = 'IndexKeyNotFoundError';
  }
}

/** Reads the feed at `address`; a feed with no official value yet answers latest = null. */
export async function readFeed(client: PublicClient, address: Address): Promise<FeedView> {
  const [description, decimals, latest] = await Promise.all([
    client.readContract({ address, abi: indexFeedAbi, functionName: 'description' }),
    client.readContract({ address, abi: indexFeedAbi, functionName: 'decimals' }),
    client
      .readContract({ address, abi: indexFeedAbi, functionName: 'latestRoundData' })
      .then(([roundId, answer, , updatedAt]): FeedRound => ({ roundId: BigInt(roundId), answer: BigInt(answer), updatedAt: BigInt(updatedAt) }))
      .catch((error: unknown) => {
        if ((revertErrorName(error) ?? (error as { errorName?: unknown } | null)?.errorName) === 'NoData') return null;
        throw error;
      }),
  ]);
  return { address, description, decimals: Number(decimals), latest };
}

/** One key by label: up to `historyLength` published points, the running period, exclusions and its feed. */
export async function loadKeyDetail(client: PublicClient, protocol: DeployedProtocol, label: string, historyLength = 168): Promise<KeyDetail> {
  const index = protocol.addresses.index;
  const head = await readHead(client);
  const [keys, periodLength, currentPeriod] = await Promise.all([
    client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'keys' }),
    client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'periodLength' }),
    client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'currentPeriod' }),
  ]);
  const computed = keyOfLabel(label)?.toLowerCase();
  let key = keys.find((k) => k.toLowerCase() === computed);
  if (!key) {
    // A key outside the DGT and slice families: match on the contract's own labels.
    const labels = await Promise.all(keys.map((k) => client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'label', args: [k] })));
    key = keys[labels.findIndex((l) => l === label)];
  }
  if (!key) throw new IndexKeyNotFoundError(label);
  const current = BigInt(currentPeriod);
  const [info, periods, stats, logs, feed] = await Promise.all([
    client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'keyInfo', args: [key] }),
    client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'publishedPeriods', args: [key] }),
    client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'periodStats', args: [key, current] }),
    readLogs(client as never, {
      chainId: protocol.chainId,
      address: index,
      abi: computePriceIndexAbi,
      eventNames: ['PrintExcluded'],
      fromBlock: protocol.fromBlock,
      toBlock: head.number,
    }),
    protocol.deployment.feeds[label] ? readFeed(client, protocol.deployment.feeds[label]) : Promise.resolve(null),
  ]);
  const recent = periods.slice(-historyLength);
  const history = await Promise.all(
    recent.map(async (p) => toPoint(await client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'pointAt', args: [key, p] }))),
  );
  const official = await readOfficial(client, index, key, info, history);
  const own = logs.filter((l) => String(l.args['key']).toLowerCase() === key.toLowerCase());
  const times = await blockTimestamps(client as never, protocol.chainId, own.map((l) => l.blockNumber));
  const excluded = own
    .map((l) => ({
      period: BigInt(l.args['period'] as bigint),
      price: BigInt(l.args['price'] as bigint),
      buyer: l.args['buyer'] as Address,
      seller: l.args['seller'] as Address,
      reason: bytes32Text(l.args['reason'] as Hex) ?? String(l.args['reason']),
      blockNumber: l.blockNumber,
      timestamp: times.get(l.blockNumber) ?? 0n,
      transactionHash: l.transactionHash,
    }))
    .reverse();
  const onChainLabel = await client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'label', args: [key] });
  const shown = labelOfKey(key, onChainLabel);
  return {
    head,
    key,
    label: shown,
    kind: keyKindOf(shown),
    periodLength: BigInt(periodLength),
    currentPeriod: current,
    history,
    publishedCount: Number(info.publishedCount),
    officialValue: BigInt(info.officialValue),
    officialPeriod: BigInt(info.officialPeriod),
    official,
    provisional: toStats(current, stats),
    excluded,
    feed,
  };
}

// ── Feed snippet ──────────────────────────────────────────────────────────────────────────

/**
 * A Solidity consumer of the key's IndexFeed: it reads latestRoundData, refuses a stale or empty
 * answer and keeps the value. `maxAgeSeconds` is how old an answer may be (two index periods is a
 * sensible default: a period is published after it ends).
 */
export function aggregatorSnippet(feed: Address, label: string, kind: IndexKeyKind, maxAgeSeconds: bigint): string {
  const unit = kind === 'slice' ? 'per 1.000000 of face value' : 'settlement-token units (6 decimals) per 1,000,000 dTok';
  return [
    '// SPDX-License-Identifier: MIT',
    'pragma solidity ^0.8.24;',
    '',
    'import {AggregatorV3Interface} from "@chainlink/contracts/src/v0.8/shared/interfaces/AggregatorV3Interface.sol";',
    '',
    `/// Keeps the official ${label} value, read through its IndexFeed.`,
    'contract ComputePriceReader {',
    `    AggregatorV3Interface public constant FEED = AggregatorV3Interface(${feed});`,
    `    uint256 public constant MAX_AGE = ${maxAgeSeconds}; // seconds`,
    '',
    `    int256 public value;      // ${unit}`,
    '    uint256 public updatedAt; // publication time of the point',
    '    uint80 public period;     // roundId = index period',
    '',
    '    function refresh() external {',
    '        // latestRoundData reverts NoData() until the key has an official value.',
    '        (uint80 roundId, int256 answer, , uint256 at, ) = FEED.latestRoundData();',
    '        require(answer > 0, "no official value");',
    '        require(block.timestamp - at <= MAX_AGE, "stale index value");',
    '        (period, value, updatedAt) = (roundId, answer, at);',
    '    }',
    '}',
  ].join('\n');
}
