/**
 * In-memory chains for the keeper tests. `FakeCore` follows the contract rules the keeper depends on
 * (CapacityToken listing, ComputePriceIndex sequencing, CapacityExchange settlement, SettlementKeeper
 * checkUpkeep / performUpkeep, IndexBroadcaster) and throws TxError with the contracts' custom error
 * names. `FakeMessenger` is a MockTeleporterMessenger with a block counter and MessageSent log.
 */
import { encodeAbiParameters, encodeErrorResult, keccak256, toHex, type Address, type Hex } from 'viem';
import { TxError, abis, devAccount, indexKey, type KeyTerms } from '@tne/sdk';
import { decodePerformData, encodePerformData, type BookInfo, type CoreChain, type CreatedSeries, type MessengerEndpoint, type PublishedPoint, type SentMessage, type SeriesInfo, type SettledSeller, type SeriesSeller, type TxResult, type UpkeepCheck, type UpkeepResult } from '../src/chain.js';
import type { KeyProgress } from '../src/plan.js';

/** 2027-01-15T08:00:00Z, a whole hour. */
export const T0 = 1_800_000_000n - (1_800_000_000n % 3_600n);
export const HOUR = 3_600n;

export const OPS = devAccount(0).address;
export const SELLER_A = devAccount(4).address;
export const SELLER_B = devAccount(5).address;
export const SELLER_C = devAccount(6).address;

export const G2_EUW_D2: KeyTerms = { grade: 2, region: 1, dataClass: 2 };
export const G4_EUW_D0: KeyTerms = { grade: 4, region: 1, dataClass: 0 };
export const KEY_G2 = indexKey(2, 1, 2);
export const KEY_G4 = indexKey(4, 1, 0);

let txCounter = 0;
const txHash = (): Hex => keccak256(toHex(`tx-${++txCounter}`));

const revert = (action: string, errorName: string, args: readonly unknown[] = []): TxError =>
  new TxError(`${action} failed: ${errorName}${args.length ? `(${args.map(String).join(', ')})` : ''}`, { errorName });

interface FakeSeries extends SeriesInfo {
  readonly sellers: Address[];
  readonly settled: Set<string>;
}

interface FakeKey {
  readonly firstPeriod: bigint;
  published: bigint;
}

export class FakeCore implements CoreChain {
  readonly chainId: number;
  readonly keeperAddress: Address = OPS;
  listerAddress: Address | undefined = OPS;
  hasUpkeep = true;
  hasBroadcaster = true;

  /** Chain time (unix seconds). */
  time = T0 + 600n;
  block = 1n;
  periodSeconds = HOUR;
  grace = HOUR;
  listerRole = true;
  broadcasterAllowed = true;
  /** IndexBroadcaster has its mirror set (else broadcast reverts DestinationNotSet). */
  broadcastDestinationSet = true;
  /** Injected failures: method → error name (or Error) thrown on its next call. */
  readonly failNext = new Map<string, string | Error>();
  /** Pairs ("id:seller") whose settlement always reverts with this custom error. */
  readonly failingPairs = new Map<string, { readonly name: string; readonly args?: readonly unknown[] }>();
  /** Every write, in order (e.g. "publish:G2:42"). */
  readonly writes: string[] = [];
  readonly broadcasts: Hex[] = [];
  /** Reads that would hit the RPC, by method. */
  readonly reads = new Map<string, number>();
  onBroadcast: ((key: Hex) => void) | undefined;

  private readonly series = new Map<bigint, FakeSeries>();
  private readonly seriesByTerms = new Map<string, bigint>();
  private readonly keyState = new Map<Hex, FakeKey>();
  private readonly keyOrder: Hex[] = [];
  private readonly reports = new Set<string>();

  constructor(chainId = 31337) {
    this.chainId = chainId;
  }

  private read(method: string): void {
    this.reads.set(method, (this.reads.get(method) ?? 0) + 1);
    const injected = this.failNext.get(method);
    if (injected !== undefined) {
      this.failNext.delete(method);
      throw typeof injected === 'string' ? revert(method, injected) : injected;
    }
  }

  private tx(): TxResult {
    this.block++;
    return { hash: txHash(), blockNumber: this.block };
  }

  // ── setup helpers ──
  addSeries(terms: KeyTerms, start: bigint, window = 0, length = HOUR): bigint {
    const id = BigInt(this.series.size + 1);
    const s: FakeSeries = { ...terms, window, start, end: start + length, indexKey: indexKey(terms.grade, terms.region, terms.dataClass), sellers: [], settled: new Set() };
    this.series.set(id, s);
    this.seriesByTerms.set(`${terms.grade}.${terms.region}.${terms.dataClass}.${window}.${start}`, id);
    return id;
  }

  addSeller(seriesId: bigint, seller: Address): void {
    this.series.get(seriesId)!.sellers.push(seller);
  }

  addReport(seriesId: bigint, seller: Address): void {
    this.reports.add(`${seriesId}:${seller.toLowerCase()}`);
  }

  /** A key that became known (first print or label) during `firstPeriod`. */
  addKey(key: Hex, firstPeriod: bigint): void {
    this.keyState.set(key, { firstPeriod, published: 0n });
    this.keyOrder.push(key);
  }

  isSettled(seriesId: bigint, seller: Address): boolean {
    return this.series.get(seriesId)!.settled.has(seller.toLowerCase());
  }

  publishedThrough(key: Hex): bigint | undefined {
    const k = this.keyState.get(key)!;
    return k.published === 0n ? undefined : k.firstPeriod + k.published - 1n;
  }

  seriesTerms(id: bigint): SeriesInfo | undefined {
    return this.series.get(id);
  }

  get listedCount(): number {
    return this.series.size;
  }

  // ── CoreChain ──
  async now(): Promise<bigint> {
    this.read('now');
    return this.time;
  }

  observeTime(timestamp: bigint): void {
    if (timestamp > this.time) this.time = timestamp;
  }

  async listerAllowed(): Promise<boolean> {
    this.read('listerAllowed');
    return this.listerAddress !== undefined && this.listerRole;
  }

  async seriesIdOf(grade: number, region: number, dataClass: number, window: number, start: bigint): Promise<bigint> {
    this.read('seriesIdOf');
    return this.seriesByTerms.get(`${grade}.${region}.${dataClass}.${window}.${start}`) ?? 0n;
  }

  async createSeries(grade: number, region: number, dataClass: number, window: number, start: bigint, end: bigint): Promise<CreatedSeries> {
    this.read('createSeries');
    const action = `createSeries(${grade}, ${region}, ${dataClass}, ${window}, ${start})`;
    if (!this.listerRole) throw revert(action, 'AccessControlUnauthorizedAccount');
    if (end - start !== HOUR || window !== 0) throw revert(action, 'InvalidWindowLength');
    if (start <= this.time) throw revert(action, 'StartInPast', [start]);
    const existing = this.seriesByTerms.get(`${grade}.${region}.${dataClass}.${window}.${start}`);
    if (existing !== undefined) throw revert(action, 'DuplicateSeries', [existing]);
    const seriesId = this.addSeries({ grade, region, dataClass } as KeyTerms, start, window, end - start);
    this.writes.push(`createSeries:${grade}.${region}.${dataClass}:${start}`);
    return { ...this.tx(), seriesId };
  }

  async indexKeys(): Promise<readonly Hex[]> {
    this.read('indexKeys');
    return [...this.keyOrder];
  }

  async keyProgress(key: Hex): Promise<KeyProgress> {
    this.read('keyProgress');
    const k = this.keyState.get(key);
    return k ? { key, known: true, nextPeriod: k.firstPeriod + k.published } : { key, known: false, nextPeriod: 0n };
  }

  async periodLength(): Promise<bigint> {
    this.read('periodLength');
    return this.periodSeconds;
  }

  async publish(key: Hex, period: bigint): Promise<PublishedPoint> {
    this.read('publish');
    const action = `publish(${key}, ${period})`;
    const k = this.keyState.get(key);
    if (!k) throw revert(action, 'UnknownKey', [key]);
    const next = k.firstPeriod + k.published;
    if (period !== next) {
      if (period < next && period >= k.firstPeriod) throw revert(action, 'AlreadyPublished', [key, period]);
      throw revert(action, 'PeriodOutOfSequence', [key, period, next]);
    }
    if (period >= this.time / this.periodSeconds) throw revert(action, 'PeriodNotEnded', [period]);
    k.published++;
    this.writes.push(`publish:${key === KEY_G2 ? 'G2' : key === KEY_G4 ? 'G4' : key.slice(0, 8)}:${period}`);
    return { ...this.tx(), value: 2_450_000n, flags: 1, n: 6 };
  }

  /** Another publisher publishes `key`'s next period (a race). */
  publishElsewhere(key: Hex): void {
    this.keyState.get(key)!.published++;
  }

  async broadcast(key: Hex): Promise<TxResult> {
    this.read('broadcast');
    if (!this.hasBroadcaster) throw new TxError('broadcast failed: the deployment has no IndexBroadcaster');
    if (!this.broadcasterAllowed) throw revert(`broadcast(${key})`, 'AccessControlUnauthorizedAccount');
    if (!this.broadcastDestinationSet) throw revert(`broadcast(${key})`, 'DestinationNotSet');
    this.broadcasts.push(key);
    this.writes.push(`broadcast:${key === KEY_G2 ? 'G2' : key === KEY_G4 ? 'G4' : key.slice(0, 8)}`);
    this.onBroadcast?.(key);
    return this.tx();
  }

  async seriesCount(): Promise<bigint> {
    this.read('seriesCount');
    return BigInt(this.series.size);
  }

  async getSeries(seriesId: bigint): Promise<SeriesInfo> {
    this.read('getSeries');
    const s = this.series.get(seriesId);
    if (!s) throw revert(`getSeries(${seriesId})`, 'UnknownSeries', [seriesId]);
    return { grade: s.grade, region: s.region, dataClass: s.dataClass, window: s.window, start: s.start, end: s.end, indexKey: s.indexKey };
  }

  async seriesBook(seriesId: bigint): Promise<BookInfo> {
    this.read('seriesBook');
    const s = this.series.get(seriesId)!;
    return { sellerCount: s.sellers.length, settledSellers: s.settled.size };
  }

  async reportGrace(): Promise<bigint> {
    this.read('reportGrace');
    return this.grace;
  }

  async sellersOf(seriesId: bigint): Promise<readonly Address[]> {
    this.read('sellersOf');
    return [...this.series.get(seriesId)!.sellers];
  }

  async sellerSettled(seriesId: bigint, seller: Address): Promise<boolean> {
    this.read('sellerSettled');
    return this.isSettled(seriesId, seller);
  }

  async reportExists(seriesId: bigint, seller: Address): Promise<boolean> {
    this.read('reportExists');
    return this.reports.has(`${seriesId}:${seller.toLowerCase()}`);
  }

  /** The settleSeller rules; gives the custom error name instead of throwing. */
  private settleError(seriesId: bigint, seller: Address): { name: string; args: readonly unknown[] } | undefined {
    const s = this.series.get(seriesId);
    if (!s || !s.sellers.some((x) => x.toLowerCase() === seller.toLowerCase())) return { name: 'NoPosition', args: [seriesId, seller] };
    if (this.time < s.end) return { name: 'WindowNotEnded', args: [seriesId] };
    if (s.settled.has(seller.toLowerCase())) return { name: 'AlreadySettled', args: [seriesId, seller] };
    if (!this.reports.has(`${seriesId}:${seller.toLowerCase()}`) && this.time < s.end + this.grace) {
      return { name: 'ReportPending', args: [seriesId, seller, s.end + this.grace] };
    }
    const forced = this.failingPairs.get(`${seriesId}:${seller.toLowerCase()}`);
    if (forced) return { name: forced.name, args: forced.args ?? [] };
    return undefined;
  }

  async settleSeller(seriesId: bigint, seller: Address): Promise<SettledSeller> {
    this.read('settleSeller');
    const e = this.settleError(seriesId, seller);
    if (e) throw revert(`settleSeller(${seriesId}, ${seller})`, e.name, e.args);
    this.series.get(seriesId)!.settled.add(seller.toLowerCase());
    this.writes.push(`settle:${seriesId}:${seller}`);
    return { ...this.tx(), deliveredBps: 10_000, defaulted: false };
  }

  /** Another party settles a pair (a race). */
  settleElsewhere(seriesId: bigint, seller: Address): void {
    this.series.get(seriesId)!.settled.add(seller.toLowerCase());
  }

  /** SettlementKeeper.settleable over the in-memory state. */
  private settleable(from: bigint, to: bigint, maxItems: number): SeriesSeller[] {
    const last = BigInt(this.series.size);
    const lo = from === 0n ? 1n : from;
    const hi = to === 0n || to > last ? last : to;
    const max = maxItems === 0 ? 50 : maxItems;
    const out: SeriesSeller[] = [];
    for (let id = lo; id <= hi && out.length < max; id++) {
      const s = this.series.get(id)!;
      if (s.settled.size === s.sellers.length) continue;
      if (this.time < s.end) continue;
      const graceOver = this.time >= s.end + this.grace;
      for (const seller of s.sellers) {
        if (out.length >= max) break;
        if (s.settled.has(seller.toLowerCase())) continue;
        if (graceOver || this.reports.has(`${id}:${seller.toLowerCase()}`)) out.push({ seriesId: id, seller });
      }
    }
    return out;
  }

  /** The checkData arguments of each checkUpkeep call. */
  readonly upkeepChecks: { from: bigint; to: bigint; maxItems: number }[] = [];

  async checkUpkeep(fromSeriesId: bigint, toSeriesId: bigint, maxItems: number): Promise<UpkeepCheck> {
    this.read('checkUpkeep');
    this.upkeepChecks.push({ from: fromSeriesId, to: toSeriesId, maxItems });
    const pairs = this.settleable(fromSeriesId, toSeriesId, maxItems);
    return { needed: pairs.length > 0, performData: encodePerformData(pairs), pairs };
  }

  async performUpkeep(performData: Hex): Promise<UpkeepResult> {
    this.read('performUpkeep');
    const pairs = decodePerformData(performData);
    const settledPairs: SeriesSeller[] = [];
    const failures: (SeriesSeller & { reason: Hex })[] = [];
    for (const p of pairs) {
      if (this.isSettled(p.seriesId, p.seller)) continue;
      const e = this.settleError(p.seriesId, p.seller);
      if (e) {
        const known = abis.CapacityExchange.some((x) => x.type === 'error' && x.name === e.name);
        const reason = known
          ? encodeErrorResult({ abi: abis.CapacityExchange, errorName: e.name as never, args: e.args as never })
          : encodeErrorResult({ abi: [{ type: 'error', name: 'Error', inputs: [{ name: 'message', type: 'string' }] }], errorName: 'Error', args: [e.name] });
        failures.push({ ...p, reason });
        continue;
      }
      this.series.get(p.seriesId)!.settled.add(p.seller.toLowerCase());
      settledPairs.push(p);
      this.writes.push(`upkeep-settle:${p.seriesId}:${p.seller}`);
    }
    this.writes.push(`performUpkeep:${pairs.length}`);
    return { ...this.tx(), settled: settledPairs.length, failed: failures.length, settledPairs, failures };
  }
}

/** A MockTeleporterMessenger on one chain. */
export class FakeMessenger implements MessengerEndpoint {
  readonly chainId: number;
  readonly blockchainID: Hex;
  readonly messenger: Address;
  readonly startBlock: bigint;
  block: bigint;
  relayer = true;
  /** Duplicate deliveries revert with this error name (undefined: they are a silent no-op). */
  duplicateError: string | undefined = undefined;
  /** The next n deliveries fail with this error. */
  failDeliveries = 0;
  failWith = 'ReceiverReverted';
  readonly sent: SentMessage[] = [];
  readonly delivered = new Map<Hex, { sourceBlockchainID: Hex; originSender: Address; destination: Address; message: Hex }>();
  readonly deliverCalls: Hex[] = [];
  readonly queries: { fromBlock: bigint; toBlock: bigint }[] = [];
  private nonce = 0;

  constructor(chainId: number, blockchainID: Hex, messenger: Address, startBlock = 5n) {
    this.chainId = chainId;
    this.blockchainID = blockchainID;
    this.messenger = messenger;
    this.startBlock = startBlock;
    this.block = startBlock;
  }

  /** sendCrossChainMessage: one MessageSent in a new block; gives the message ID. */
  send(destinationBlockchainID: Hex, destination: Address, message: Hex, originSender: Address): Hex {
    this.block++;
    const messageID = keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], [this.blockchainID, BigInt(++this.nonce)]));
    this.sent.push({ messageID, destinationBlockchainID, destination, originSender, message, blockNumber: this.block, logIndex: 0 });
    return messageID;
  }

  /** Mines empty blocks. */
  mine(blocks: bigint): void {
    this.block += blocks;
  }

  async latestBlock(): Promise<bigint> {
    return this.block;
  }

  async messagesSent(fromBlock: bigint, toBlock: bigint): Promise<readonly SentMessage[]> {
    this.queries.push({ fromBlock, toBlock });
    return this.sent.filter((m) => m.blockNumber >= fromBlock && m.blockNumber <= toBlock);
  }

  async relayerAllowed(): Promise<boolean> {
    return this.relayer;
  }

  async deliver(sourceBlockchainID: Hex, messageID: Hex, originSender: Address, destination: Address, message: Hex): Promise<TxResult> {
    this.deliverCalls.push(messageID);
    const action = `deliver(${messageID})`;
    if (!this.relayer) throw revert(action, 'AccessControlUnauthorizedAccount');
    if (this.failDeliveries > 0) {
      this.failDeliveries--;
      throw revert(action, this.failWith);
    }
    if (this.delivered.has(messageID)) {
      if (this.duplicateError) throw revert(action, this.duplicateError, [messageID]);
      this.block++;
      return { hash: txHash(), blockNumber: this.block };
    }
    this.delivered.set(messageID, { sourceBlockchainID, originSender, destination, message });
    this.block++;
    return { hash: txHash(), blockNumber: this.block };
  }
}

/** A wall clock the test moves by hand. */
export class ManualClock {
  ms = 1_000_000;
  readonly now = (): number => this.ms;
  advance(ms: number): void {
    this.ms += ms;
  }
}
