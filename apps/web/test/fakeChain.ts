/**
 * An in-memory stand-in for the viem PublicClient the loaders use: readContract dispatches on the
 * contract and function name over plain state, getLogs serves Trade and ReportFinalized logs, getBlock
 * serves the head and numbered blocks. Counts calls so tests can check what was read.
 */
import type { Address, Hex, PublicClient } from 'viem';
import type { EventLog } from '../src/lib/logs.js';
import { CONTRACTS } from './fixtures.js';

export interface RawSeries {
  grade: number;
  region: number;
  dataClass: number;
  window: number;
  start: bigint;
  end: bigint;
  lotDTPM: number;
  minLots: number;
  tick: bigint;
  lotDTok: bigint;
  indexKey: Hex;
}

export interface RawBook {
  primaryLots: bigint;
  settledLots: bigint;
  redeemedLots: bigint;
  sellerCount: number;
  settledSellers: number;
  escrow: bigint;
  buyerPool: bigint;
  redeemedAmount: bigint;
  finalized: boolean;
}

export interface RawOrder {
  seriesId: bigint;
  maker: Address;
  side: number;
  source: number;
  price: bigint;
  lots: bigint;
  remaining: bigint;
  createdAt: bigint;
  active: boolean;
}

export interface RawPosition {
  lots: bigint;
  notional: bigint;
  settled: boolean;
  defaulted: boolean;
  deliveredBps: number;
  sellerPayout: bigint;
  refund: bigint;
  imbalance: bigint;
  collateralSlashed: bigint;
  vaultCovered: bigint;
}

export interface RawPoint {
  period: bigint;
  value: bigint;
  vwap: bigint;
  publishedAt: bigint;
  n: number;
  pairs: number;
  flags: number;
  volume: bigint;
}

export interface RawProvider {
  kind: number;
  status: number;
  track: number;
  grade: number;
  region: number;
  dataClass: number;
  registeredAt: bigint;
  metadataURI: string;
}

export interface ChainState {
  head: { number: bigint; timestamp: bigint };
  /** Block timestamps for numbered blocks (default: head timestamp − (head − n) × 2). */
  blockTimes?: Map<bigint, bigint>;
  series: Map<bigint, { series: RawSeries; book: RawBook; orderIds: bigint[]; sellers: Address[] }>;
  orders: Map<bigint, RawOrder>;
  /** `${seriesId}:${seller lowercase}`. */
  positions: Map<string, RawPosition>;
  reports: Map<string, { deliveredBps: number; spotPrice: bigint; servedDTok: bigint; evidenceHash: Hex }>;
  params: Record<string, bigint | number>;
  paused: boolean;
  logs: EventLog[];
  index: { periodLength: bigint; published: Map<Hex, bigint[]>; points: Map<string, RawPoint>; official: Map<Hex, { value: bigint; period: bigint }> };
  providers: { address: Address; record: RawProvider; eligible: boolean }[];
  fund: { totalAssets: bigint; totalLevies: bigint; totalCovered: bigint };
  token: { symbol: string; decimals: number; faucetLimit: bigint | null };
  usdcBalances: Map<string, bigint>;
  allowances: Map<string, bigint>;
  units: Map<string, bigint>;
  approvals: Set<string>;
  collateral: Map<string, [bigint, bigint, bigint]>;
  /** Open default exposure by seller (lowercase); 0 when absent. */
  exposure: Map<string, bigint>;
  /** CapacityExchange.referencePrice by index key; 0 when absent. */
  references: Map<Hex, bigint>;
  /** A deployment from before the security review fixes: the views they added revert. */
  legacy?: boolean;
}

export const blockHash = (n: bigint): Hex => `0x${n.toString(16).padStart(64, '0')}` as Hex;

export function emptyState(head: { number: bigint; timestamp: bigint }): ChainState {
  return {
    head,
    series: new Map(),
    orders: new Map(),
    positions: new Map(),
    reports: new Map(),
    params: {
      primaryBuyerFeeBps: 600,
      primarySellerFeeBps: 300,
      resaleFeeBps: 50,
      levyBps: 40,
      collateralBpsLocal: 2_000,
      collateralBpsDataCenter: 1_000,
      adderAlphaBps: 1_500,
      adderFloor: 250_000n,
      reportGrace: 3_600n,
      minCollateralLocal: 25_000_000n,
      minCollateralDataCenter: 5_000_000_000n,
    },
    paused: false,
    logs: [],
    index: { periodLength: 3_600n, published: new Map(), points: new Map(), official: new Map() },
    providers: [],
    fund: { totalAssets: 0n, totalLevies: 0n, totalCovered: 0n },
    token: { symbol: 'tUSDC', decimals: 6, faucetLimit: 10_000_000_000n },
    usdcBalances: new Map(),
    allowances: new Map(),
    units: new Map(),
    approvals: new Set(),
    collateral: new Map(),
    exposure: new Map(),
    references: new Map(),
  };
}

const key = (...parts: readonly unknown[]): string => parts.map((p) => String(p).toLowerCase()).join(':');

/** The fixture contract name at `address`, in any letter case. */
const contractName = (address: string): string | undefined =>
  Object.entries(CONTRACTS).find(([, a]) => a.toLowerCase() === address.toLowerCase())?.[0];

export function fakeClient(state: ChainState): { client: PublicClient; calls: Map<string, number> } {
  const calls = new Map<string, number>();
  const count = (name: string): void => {
    calls.set(name, (calls.get(name) ?? 0) + 1);
  };
  const timeOf = (n: bigint): bigint => state.blockTimes?.get(n) ?? state.head.timestamp - (state.head.number - n) * 2n;
  const series = (id: bigint) => {
    const s = state.series.get(id);
    if (!s) throw new Error(`UnknownSeries(${id})`);
    return s;
  };

  const readContract = async ({ address, functionName, args = [] }: { address: Address; functionName: string; args?: readonly unknown[] }): Promise<unknown> => {
    count(functionName);
    // Arguments as the ABI types them; `never` lets each fit the parameter it is passed to.
    const a0 = args[0] as never;
    const a1 = args[1] as never;
    switch (contractName(address)) {
      case 'CapacityToken':
        switch (functionName) {
          case 'seriesCount':
            return BigInt(state.series.size);
          case 'exists':
            return state.series.has(a0);
          case 'getSeries':
            return series(a0).series;
          case 'balanceOf':
            return state.units.get(key(a0, a1)) ?? 0n;
          case 'isApprovedForAll':
            return state.approvals.has(key(a0, a1));
        }
        break;
      case 'CapacityExchange':
        switch (functionName) {
          case 'params':
            return state.params;
          case 'paused':
            return state.paused;
          case 'seriesBook':
            return series(a0).book;
          case 'activeOrderIds':
            return series(a0).orderIds;
          case 'activeOrderCount':
            if (state.legacy) throw new Error('execution reverted: no activeOrderCount');
            return BigInt(series(a0).orderIds.length);
          case 'activeOrderIdsPage': {
            if (state.legacy) throw new Error('execution reverted: no activeOrderIdsPage');
            const [, offset, limit] = args as [bigint, bigint, bigint];
            return series(a0).orderIds.slice(Number(offset), Number(offset + limit));
          }
          case 'exposureOf':
            if (state.legacy) throw new Error('execution reverted: no exposureOf');
            return state.exposure.get(key(a0)) ?? 0n;
          case 'referencePrice':
            if (state.legacy) throw new Error('execution reverted: no referencePrice');
            return state.references.get(a0) ?? 0n;
          case 'PRIMARY_PRICE_FLOOR_BPS':
            if (state.legacy) throw new Error('execution reverted: no PRIMARY_PRICE_FLOOR_BPS');
            return 7_000;
          case 'getOrder': {
            const o = state.orders.get(a0);
            if (!o) throw new Error(`UnknownOrder(${a0})`);
            return o;
          }
          case 'sellersOf':
            return series(a0).sellers;
          case 'positionOf':
            return state.positions.get(key(a0, a1));
          case 'collateralOf':
            return state.collateral.get(key(a0)) ?? [0n, 0n, 0n];
        }
        break;
      case 'DeliveryOracle':
        if (functionName === 'getReport') {
          const r = state.reports.get(key(a0, a1));
          return r ? [true, r] : [false, { deliveredBps: 0, spotPrice: 0n, servedDTok: 0n, evidenceHash: blockHash(0n) }];
        }
        break;
      case 'ComputePriceIndex':
        switch (functionName) {
          case 'periodLength':
            return state.index.periodLength;
          case 'keyInfo': {
            const published = state.index.published.get(a0) ?? [];
            const official = state.index.official.get(a0);
            return {
              known: published.length > 0,
              firstPeriod: published[0] ?? 0n,
              nextPeriod: (published[0] ?? 0n) + BigInt(published.length),
              publishedCount: BigInt(published.length),
              officialValue: official?.value ?? 0n,
              officialPeriod: official?.period ?? 0n,
            };
          }
          case 'publishedPeriods':
            return state.index.published.get(a0) ?? [];
          case 'latest': {
            const official = state.index.official.get(a0);
            return { period: official?.period ?? 0n, value: official?.value ?? 0n, vwap: official?.value ?? 0n, publishedAt: 0n, n: 0, pairs: 0, flags: 0, volume: 0n };
          }
          case 'pointAt': {
            const p = state.index.points.get(key(a0, a1));
            if (!p) throw new Error(`no point ${a1}`);
            return p;
          }
        }
        break;
      case 'ProviderRegistry':
        switch (functionName) {
          case 'providerCount':
            return BigInt(state.providers.length);
          case 'providerAt':
            return state.providers[Number(a0)]!.address;
          case 'getProvider': {
            const p = state.providers.find((x) => x.address.toLowerCase() === String(a0).toLowerCase());
            return p?.record ?? { kind: 0, status: 0, track: 0, grade: 0, region: 0, dataClass: 0, registeredAt: 0n, metadataURI: '' };
          }
          case 'isEligible': {
            const p = state.providers.find((x) => x.address.toLowerCase() === String(a0).toLowerCase());
            return p?.eligible ?? false;
          }
        }
        break;
      case 'AssuranceVault':
        if (functionName in state.fund) return state.fund[functionName as keyof ChainState['fund']];
        break;
      case 'USDC':
        switch (functionName) {
          case 'symbol':
            return state.token.symbol;
          case 'decimals':
            return state.token.decimals;
          case 'FAUCET_LIMIT':
            if (state.token.faucetLimit === null) throw new Error('execution reverted: no FAUCET_LIMIT');
            return state.token.faucetLimit;
          case 'balanceOf':
            return state.usdcBalances.get(key(a0)) ?? 0n;
          case 'allowance':
            return state.allowances.get(key(a0, a1)) ?? 0n;
        }
        break;
    }
    throw new Error(`fake chain: no ${functionName} on ${address}`);
  };

  const client = {
    readContract,
    async getBlock(args: { blockTag?: string; blockNumber?: bigint }) {
      count('getBlock');
      const n = args.blockNumber ?? state.head.number;
      if (n > state.head.number) throw new Error(`no block ${n}`);
      return { number: n, hash: blockHash(n), timestamp: n === state.head.number ? state.head.timestamp : timeOf(n) };
    },
    async getBlockNumber() {
      return state.head.number;
    },
    async getLogs({ address, events, fromBlock, toBlock }: { address: Address; events: readonly { name: string }[]; fromBlock: bigint; toBlock: bigint }) {
      count('getLogs');
      const names = new Set(events.map((e) => e.name));
      return state.logs.filter(
        (l) => l.address.toLowerCase() === address.toLowerCase() && names.has(l.eventName) && l.blockNumber >= fromBlock && l.blockNumber <= toBlock,
      );
    },
  };
  return { client: client as unknown as PublicClient, calls };
}

let logIndex = 0;
export function tradeLog(blockNumber: bigint, args: { seriesId: bigint; orderId: bigint; buyer: Address; seller: Address; source: number; price: bigint; lots: bigint; notional: bigint }): EventLog {
  return {
    eventName: 'Trade',
    args: { ...args, buyerFee: (args.notional * 600n) / 10_000n, sellerFee: 0n },
    address: CONTRACTS.CapacityExchange,
    blockNumber,
    blockHash: blockHash(blockNumber),
    logIndex: logIndex++,
    transactionHash: `0x${'ab'.repeat(31)}${blockNumber.toString(16).padStart(2, '0')}` as Hex,
  };
}

export function reportLog(blockNumber: bigint, seriesId: bigint, seller: Address): EventLog {
  return {
    eventName: 'ReportFinalized',
    args: { seriesId, seller },
    address: CONTRACTS.DeliveryOracle,
    blockNumber,
    blockHash: blockHash(blockNumber),
    logIndex: logIndex++,
    transactionHash: `0x${'cd'.repeat(31)}${blockNumber.toString(16).padStart(2, '0')}` as Hex,
  };
}

export const positionKey = key;
