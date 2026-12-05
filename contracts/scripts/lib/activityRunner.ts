/**
 * The chain side of the demo market activity (lib/activity.ts). One pass:
 *
 *  1. for every configured DGT key: finds the next hourly series it can still trade, reads every print
 *     the current index period already holds (PrintRecorded logs, anyone's), plans the trades that make
 *     the period SUFFICIENT and sends them: an ask from each chosen demo seller at the period's level
 *     (reusing its resting ask at that price), then each demo buyer's purchase;
 *  2. keeps resting asks and bids from the demo accounts on the next hourly series (depth);
 *  3. cancels the demo accounts' orders that can no longer fill (primary asks of started series, bids of
 *     ended ones), once per period;
 *
 * topping up, just before an account needs them, its settlement token (MockUSDC faucet), its seller
 * collateral (for its asks and for the default exposure its fills add, at the key's reference price) and
 * its gas (sent by the Ops account, demo #0). Used by the keeper's market simulator
 * (`pnpm --filter @tne/keeper sim`, every period) and by scripts/fuji-keeper.ts (`--activity`, each
 * run). What a pass does is decided from the chain alone, never from memory, so a restart, a second
 * simulator or a fast-forward never makes a period trade twice for the same need.
 */
import { formatEther, formatUnits, getAddress, maxUint256, parseEther, parseEventLogs, type Address, type Hash, type Hex, type TransactionReceipt } from 'viem';
import { IDX, at, type DemoAccount } from './accounts.js';
import {
  ACTIVITY_BUYERS,
  collateralDeposit,
  driftReferencePeriod,
  faucetDraws,
  fillExposure,
  gasTopUp,
  periodLevel,
  planTrades,
  primaryPriceFloor,
  seededIndex,
  seededOrder,
  sellerPrice,
  type ActivityMarket,
  type PrintVolume,
  type Sufficiency,
  type Trader,
} from './activity.js';
import { errorSummary, revertName } from './chain.js';
import type { Protocol } from './protocol.js';
import { DeliveryWindow, IndexFlag, Side, Source, decodeIndexFlags, lotDTok as seriesLotDTok, type ExchangeParams } from './sdk.js';

const HOUR = 3_600n;
/** Hourly windows looked at for the series to trade and to rest orders on. */
const LOOKAHEAD_HOURS = 6;
/** A demo seller's resting ask is reused for a trade when its price is this many ticks from the plan's. */
const REUSE_TICKS = 2n;
/** Depth orders rest this many ticks (and more) away from the level, so trades never reuse them by accident. */
const DEPTH_GAP_TICKS = 3n;
/** Series scanned for stale demo orders (newest first). */
const CLEANUP_SCAN = 400n;
/** Cancels per pass at most. */
const CLEANUP_MAX = 60;
/** Largest block range of one eth_getLogs call on live networks (public RPCs refuse more). */
const LOG_CHUNK = 2_000n;
const NONCE_RACE = /nonce too low|nonce has already been used|replacement transaction underpriced|already known|nonce.*(?:lower|higher)/i;

export interface ActivityConfig {
  /** Seed of the price walk, lot sizes and participant order (SIM_SEED). */
  readonly seed: string;
  /** The DGT keys kept SUFFICIENT (SIM_KEYS / KEEPER_ACTIVITY_KEYS). */
  readonly markets: readonly ActivityMarket[];
  /** Lots per trade (SIM_LOTS / KEEPER_ACTIVITY_LOTS). */
  readonly lots: bigint;
  /** Vary lots per trade and trades per period (more plausible, a few more transactions). */
  readonly jitter: boolean;
  /** Prints per key and period at least (sufficiency needs 5). */
  readonly minTrades: number;
  /** New trades per key and pass at most. */
  readonly maxTrades: number;
  /** Trade only series starting at least this many seconds after the chain's now. */
  readonly leadSeconds: bigint;
  /** Resting demo asks and bids kept on each of the next `depthSeries` hourly series (0 = none). */
  readonly depthOrders: number;
  readonly depthSeries: number;
  /** Cancel the demo accounts' orders that can no longer fill. */
  readonly cleanup: boolean;
  /** Settlement token a demo account keeps above this when it tops up (faucet). */
  readonly usdcFloor: bigint;
  /** Plan and report only. */
  readonly dryRun?: boolean;
}

/** The simulator's defaults (local devnet): plausible variety, depth and cleanup. */
export const SIM_ACTIVITY_DEFAULTS: Omit<ActivityConfig, 'markets'> = {
  seed: 'tne-demo',
  lots: 2n,
  jitter: true,
  minTrades: 5,
  maxTrades: 16,
  leadSeconds: 120n,
  depthOrders: 2,
  depthSeries: 2,
  cleanup: true,
  usdcFloor: 1_000_000_000n,
};

/** The Fuji keeper's defaults: the fewest transactions that keep every key SUFFICIENT. */
export const FUJI_ACTIVITY_DEFAULTS: Omit<ActivityConfig, 'markets'> = {
  seed: 'tne-fuji',
  lots: 1n,
  jitter: false,
  minTrades: 5,
  maxTrades: 12,
  leadSeconds: 600n,
  depthOrders: 0,
  depthSeries: 0,
  cleanup: true,
  usdcFloor: 500_000_000n,
};

export interface KeyActivity {
  readonly label: string;
  readonly period: bigint;
  /** The hourly series traded. */
  readonly seriesId?: bigint;
  /** The period's price level ($/M dTok). */
  readonly level?: bigint;
  /** The period before this pass, and as published now (provisional). */
  readonly before?: Sufficiency;
  readonly after?: { readonly n: number; readonly pairs: number; readonly vwap: bigint; readonly flags: number };
  /** Trades sent (planned, on a dry run), their lots, and asks placed for them. */
  readonly trades: number;
  readonly lots: bigint;
  readonly asks: number;
  /** Depth orders placed. */
  readonly depth: number;
  /** The period is SUFFICIENT with the target number of prints after the pass (dry run: would be). */
  readonly reached: boolean;
  /** Why the key was not traded this pass. */
  readonly skipped?: string;
  readonly errors: readonly string[];
}

export interface ActivityPass {
  readonly chainTime: bigint;
  readonly period: bigint;
  readonly periodLength: bigint;
  readonly keys: readonly KeyActivity[];
  readonly cancelled: number;
  readonly topUps: { readonly usdc: number; readonly collateral: number; readonly gas: number };
  readonly txs: number;
  readonly gasUsed: bigint;
  /** Native fees paid by this pass, wei, and the chain's native currency symbol. */
  readonly fees: bigint;
  readonly nativeSymbol: string;
  readonly errors: readonly string[];
  readonly dryRun: boolean;
}

interface PeriodPrint extends PrintVolume {
  readonly buyer: Address;
  readonly seller: Address;
  readonly price: bigint;
}

interface HourlySeries {
  readonly id: bigint;
  readonly start: bigint;
  readonly end: bigint;
  readonly lotDTok: bigint;
}

interface OrderView {
  readonly id: bigint;
  readonly maker: Address;
  readonly side: number;
  readonly source: number;
  readonly price: bigint;
  readonly remaining: bigint;
  readonly active: boolean;
}

/** The best resting prices of a book: the highest bid and the lowest ask (any maker, any source). */
export function restingTouch(book: readonly Pick<OrderView, 'side' | 'price' | 'remaining'>[]): { highestBid: bigint | null; lowestAsk: bigint | null } {
  let highestBid: bigint | null = null;
  let lowestAsk: bigint | null = null;
  for (const o of book) {
    if (o.remaining <= 0n) continue;
    if (o.side === Side.Bid && (highestBid === null || o.price > highestBid)) highestBid = o.price;
    if (o.side === Side.Ask && (lowestAsk === null || o.price < lowestAsk)) lowestAsk = o.price;
  }
  return { highestBid, lowestAsk };
}

/**
 * The price of the `i`-th depth ask: DEPTH_GAP_TICKS + i ticks above the level, and always at least
 * DEPTH_GAP_TICKS + i ticks above the highest resting bid, so it never crosses the book.
 */
export function depthAskPrice(level: bigint, tick: bigint, i: bigint, highestBid: bigint | null): bigint {
  const gap = (DEPTH_GAP_TICKS + i) * tick;
  const p = level + gap;
  return highestBid !== null && p <= highestBid ? highestBid + gap : p;
}

/**
 * The price of the `i`-th depth bid: DEPTH_GAP_TICKS + i ticks below the level, and always at least
 * DEPTH_GAP_TICKS + i ticks below the lowest resting ask, so it never crosses the book (it may fall
 * under one tick: the caller then places none).
 */
export function depthBidPrice(level: bigint, tick: bigint, i: bigint, lowestAsk: bigint | null): bigint {
  const gap = (DEPTH_GAP_TICKS + i) * tick;
  const p = level - gap;
  return lowestAsk !== null && p >= lowestAsk ? lowestAsk - gap : p;
}

const money = (v: bigint): string => {
  const [whole, frac = ''] = formatUnits(v, 6).split('.');
  return `$${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac.padEnd(2, '0').slice(0, 2)}`;
};
const price = (v: bigint): string => formatUnits(v, 6);
const short = (label: string): string => label.replace(/^DGT\./, '');

/** A native amount with at most six decimals ("0.022183"), for logs. */
export function formatNative(wei: bigint): string {
  const [whole, frac = ''] = formatEther(wei).split('.');
  const trimmed = frac.slice(0, 6).replace(/0+$/, '');
  return trimmed ? `${whole}.${trimmed}` : whole!;
}

/** One line per pass: what each key holds now, what was traded and what it cost. */
export function formatActivityPass(pass: ActivityPass): string {
  const when = new Date(Number(pass.period * pass.periodLength) * 1000).toISOString().slice(0, 16);
  const keys = pass.keys.map((k) => {
    if (k.skipped) return `${short(k.label)} skipped (${k.skipped})`;
    const flags = k.after ? decodeIndexFlags(k.after.flags).map((f) => f.name).join('|') || '—' : '—';
    const n = k.after?.n ?? k.before?.n ?? 0;
    const traded = pass.dryRun ? `would trade ${k.trades}` : `+${k.trades} trades`;
    return `${short(k.label)} ${traded} n ${n} ${flags}${k.level !== undefined ? ` @ ${price(k.level)}` : ''}${k.errors.length > 0 ? ` (${k.errors.length} errors)` : ''}`;
  });
  const extra = [
    pass.keys.some((k) => k.depth > 0) ? `${pass.keys.reduce((s, k) => s + k.depth, 0)} depth orders` : '',
    pass.cancelled > 0 ? `${pass.cancelled} stale orders cancelled` : '',
    pass.topUps.usdc + pass.topUps.collateral + pass.topUps.gas > 0
      ? `top-ups: ${pass.topUps.usdc} tUSDC, ${pass.topUps.collateral} collateral, ${pass.topUps.gas} gas`
      : '',
  ].filter((x) => x !== '');
  return [
    `period ${pass.period} (${when}Z, simulated demo activity)`,
    ...keys,
    ...extra,
    `${pass.txs} tx, ${pass.gasUsed.toLocaleString('en-US')} gas, ${formatNative(pass.fees)} ${pass.nativeSymbol}`,
  ].join(' · ');
}

/** Drives the demo accounts on one deployment. Keep one instance per process (it caches block lookups). */
export class MarketActivity {
  readonly p: Protocol;
  readonly accounts: readonly DemoAccount[];
  readonly config: ActivityConfig;
  private readonly log: (line: string) => void;
  private periodLengthValue: bigint | undefined;
  private pendingTag: boolean | undefined;
  /** Block number of the first block at or after a timestamp (immutable facts, so safe to keep). */
  private readonly firstBlocks = new Map<bigint, bigint>();
  private readonly warned = new Set<string>();
  private lastCleanupPeriod: bigint | undefined;

  constructor(p: Protocol, accounts: readonly DemoAccount[], config: ActivityConfig, log: (line: string) => void = () => undefined) {
    if (config.lots < 1n) throw new RangeError('lots must be at least 1');
    if (config.minTrades < 1 || config.maxTrades < 1) throw new RangeError('minTrades and maxTrades must be at least 1');
    if (config.markets.length === 0) throw new RangeError('no index key to keep active');
    this.p = p;
    this.accounts = accounts;
    this.config = config;
    this.log = log;
  }

  get ops(): DemoAccount {
    return at(this.accounts, IDX.ops);
  }

  /** Chain time as the next block will carry it (the pending block where the node has one). */
  async now(): Promise<bigint> {
    const client = this.p.ctx.publicClient;
    if (this.pendingTag !== false) {
      try {
        const pending = await client.getBlock({ blockTag: 'pending' });
        if (pending?.timestamp) {
          this.pendingTag = true;
          return pending.timestamp;
        }
      } catch {
        this.pendingTag = false;
      }
    }
    return (await client.getBlock({ blockTag: 'latest' })).timestamp;
  }

  async periodLength(): Promise<bigint> {
    this.periodLengthValue ??= BigInt(await this.p.read('ComputePriceIndex').read.periodLength());
    return this.periodLengthValue;
  }

  private warnOnce(key: string, line: string): void {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    this.log(line);
  }

  // ── one pass ──────────────────────────────────────────────────────────────────────────

  async pass(): Promise<ActivityPass> {
    const stats0 = { ...this.p.ctx.stats };
    const now = await this.now();
    const L = await this.periodLength();
    const period = now / L;
    const run = new PassRun(this, now, period);
    const keys: KeyActivity[] = [];
    for (const m of this.config.markets) keys.push(await run.market(m));
    let cancelled = 0;
    if (this.config.cleanup && !this.config.dryRun && this.lastCleanupPeriod !== period) {
      try {
        cancelled = await run.cleanup();
        this.lastCleanupPeriod = period;
      } catch (error) {
        run.errors.push(`cleanup: ${errorSummary(error)}`);
      }
    }
    const stats = this.p.ctx.stats;
    return {
      chainTime: now,
      period,
      periodLength: L,
      keys,
      cancelled,
      topUps: { ...run.topUps },
      txs: stats.txs - stats0.txs,
      gasUsed: stats.gasUsed - stats0.gasUsed,
      fees: stats.fees - stats0.fees,
      nativeSymbol: this.p.ctx.chain.nativeCurrency.symbol,
      errors: [...run.errors, ...keys.flatMap((k) => k.errors.map((e) => `${k.label}: ${e}`))],
      dryRun: this.config.dryRun ?? false,
    };
  }

  // ── chain reads shared by passes ─────────────────────────────────────────────────────

  /** The first block whose timestamp is ≥ `ts`, or undefined when the chain has not reached it. */
  async firstBlockAtOrAfter(ts: bigint): Promise<bigint | undefined> {
    const hit = this.firstBlocks.get(ts);
    if (hit !== undefined) return hit;
    const client = this.p.ctx.publicClient;
    const latest = await client.getBlock({ blockTag: 'latest' });
    if (latest.timestamp < ts) return undefined;
    let lo = BigInt(this.p.doc.blockNumber > 0 ? this.p.doc.blockNumber : 0);
    let hi = latest.number;
    if ((await client.getBlock({ blockNumber: lo })).timestamp >= ts) hi = lo;
    while (lo < hi) {
      const mid = (lo + hi) / 2n;
      if ((await client.getBlock({ blockNumber: mid })).timestamp >= ts) hi = mid;
      else lo = mid + 1n;
    }
    this.firstBlocks.set(ts, hi);
    if (this.firstBlocks.size > 512) this.firstBlocks.delete(this.firstBlocks.keys().next().value!);
    return hi;
  }

  /** Every arm's-length print of `key` in `period` (PrintRecorded), oldest first. */
  async periodPrints(key: Hex, period: bigint): Promise<Omit<PeriodPrint, 'buyerEntity' | 'sellerEntity'>[]> {
    const L = await this.periodLength();
    const from = await this.firstBlockAtOrAfter(period * L);
    if (from === undefined) return [];
    const client = this.p.ctx.publicClient;
    const latest = await client.getBlockNumber({ cacheTime: 0 });
    const chunk = this.p.ctx.local ? latest + 1n : LOG_CHUNK;
    const out: Omit<PeriodPrint, 'buyerEntity' | 'sellerEntity'>[] = [];
    for (let a = from; a <= latest; a += chunk) {
      const b = a + chunk - 1n < latest ? a + chunk - 1n : latest;
      const logs = await client.getContractEvents({
        address: this.p.address('ComputePriceIndex'),
        abi: this.p.abi('ComputePriceIndex'),
        eventName: 'PrintRecorded',
        args: { key, period },
        fromBlock: a,
        toBlock: b,
        strict: true,
      });
      for (const l of logs) out.push({ buyer: l.args.buyer, seller: l.args.seller, price: BigInt(l.args.price), volume: BigInt(l.args.volume) });
    }
    return out;
  }

  warn(key: string, line: string): void {
    this.warnOnce(key, line);
  }

  logLine(line: string): void {
    this.log(line);
  }
}

/** The state of one pass: caches that are only valid within it, top-up counters, errors. */
class PassRun {
  readonly a: MarketActivity;
  readonly now: bigint;
  readonly period: bigint;
  readonly topUps = { usdc: 0, collateral: 0, gas: 0 };
  readonly errors: string[] = [];
  private readonly entities = new Map<string, Hex>();
  private readonly references = new Map<string, bigint>();
  private readonly gasChecked = new Set<number>();
  private readonly allowanceOk = new Set<number>();
  private params: ExchangeParams | undefined;
  private gasPolicyValue: { floor: bigint; target: bigint } | undefined;
  private readonly byAddress: Map<string, DemoAccount>;

  constructor(a: MarketActivity, now: bigint, period: bigint) {
    this.a = a;
    this.now = now;
    this.period = period;
    this.byAddress = new Map(a.accounts.map((x) => [x.address.toLowerCase(), x]));
  }

  private get p(): Protocol {
    return this.a.p;
  }

  private get cfg(): ActivityConfig {
    return this.a.config;
  }

  private acct(index: number): DemoAccount {
    return at(this.a.accounts, index);
  }

  // ── reads ──

  private async entityOf(address: Address): Promise<Hex> {
    const k = address.toLowerCase();
    let e = this.entities.get(k);
    if (!e) {
      e = (await this.p.read('ProviderRegistry').read.entityOf([address])) as Hex;
      this.entities.set(k, e);
    }
    return e;
  }

  private async exchangeParams(): Promise<ExchangeParams> {
    if (!this.params) {
      const raw = await this.p.read('CapacityExchange').read.params();
      this.params = {
        primaryBuyerFeeBps: Number(raw.primaryBuyerFeeBps),
        primarySellerFeeBps: Number(raw.primarySellerFeeBps),
        resaleFeeBps: Number(raw.resaleFeeBps),
        levyBps: Number(raw.levyBps),
        collateralBpsLocal: Number(raw.collateralBpsLocal),
        collateralBpsDataCenter: Number(raw.collateralBpsDataCenter),
        adderAlphaBps: Number(raw.adderAlphaBps),
        adderFloor: BigInt(raw.adderFloor),
        reportGrace: BigInt(raw.reportGrace),
        minCollateralLocal: BigInt(raw.minCollateralLocal),
        minCollateralDataCenter: BigInt(raw.minCollateralDataCenter),
      };
    }
    return this.params;
  }

  /** The next `count` listed hourly series of `m` starting at least leadSeconds after now. */
  private async upcoming(m: ActivityMarket, count: number): Promise<HourlySeries[]> {
    if (count <= 0) return [];
    const token = this.p.read('CapacityToken');
    const first = ((this.now + this.cfg.leadSeconds + HOUR - 1n) / HOUR) * HOUR;
    const starts = Array.from({ length: LOOKAHEAD_HOURS }, (_, k) => first + BigInt(k) * HOUR);
    const ids = await Promise.all(starts.map((start) => token.read.seriesIdOf([m.grade, m.region, m.dataClass, DeliveryWindow.H, start])));
    const out: HourlySeries[] = [];
    ids.forEach((id, k) => {
      if (id !== 0n && out.length < count) out.push({ id, start: starts[k]!, end: starts[k]! + HOUR, lotDTok: seriesLotDTok(starts[k]!, starts[k]! + HOUR) });
    });
    return out;
  }

  private async orders(seriesId: bigint): Promise<OrderView[]> {
    const exchange = this.p.read('CapacityExchange');
    const ids = await exchange.read.activeOrderIds([seriesId]);
    const orders = await Promise.all(ids.map((id) => exchange.read.getOrder([id])));
    return orders.map((o, i) => ({
      id: ids[i]!,
      maker: getAddress(o.maker),
      side: Number(o.side),
      source: Number(o.source),
      price: BigInt(o.price),
      remaining: BigInt(o.remaining),
      active: o.active,
    }));
  }

  /**
   * CapacityExchange.referencePrice(key): the R primary prices are banded against and fills' default
   * exposure is sized at (the index value, else the governance value), read once per pass.
   */
  private async exchangeReference(key: Hex): Promise<bigint> {
    let r = this.references.get(key);
    if (r === undefined) {
      r = BigInt(await this.p.read('CapacityExchange').read.referencePrice([key]));
      this.references.set(key, r);
    }
    return r;
  }

  /** The reference the period's VWAP is outlier-tested against (see periodLevel). */
  private async reference(key: Hex): Promise<bigint | undefined> {
    const index = this.p.read('ComputePriceIndex');
    const [, , , vwap, flags] = await index.read.periodStats([key, this.period - 1n]);
    if ((Number(flags) & IndexFlag.SUFFICIENT) !== 0 && BigInt(vwap) > 0n) return BigInt(vwap);
    const official = BigInt((await index.read.keyInfo([key])).officialValue);
    return official > 0n ? official : undefined;
  }

  /** The value the drift hold will test the period's VWAP against (isDrifted), 0 without one. */
  private async driftReference(key: Hex): Promise<bigint> {
    const index = this.p.read('ComputePriceIndex');
    const anchor = BigInt(await index.read.driftAnchorPeriod([key]));
    return BigInt((await index.read.pointAt([key, driftReferencePeriod(this.period, anchor)])).value);
  }

  private async stillInPeriod(): Promise<boolean> {
    return (await this.a.now()) / (await this.a.periodLength()) === this.period;
  }

  // ── top-ups ──

  private async gasPolicy(): Promise<{ floor: bigint; target: bigint }> {
    if (!this.gasPolicyValue) {
      if (this.p.ctx.local) this.gasPolicyValue = { floor: parseEther('1'), target: parseEther('10') };
      else {
        const client = this.p.ctx.publicClient;
        const fees = await client.estimateFeesPerGas().catch(async () => ({ maxFeePerGas: await client.getGasPrice() }));
        const unit = fees.maxFeePerGas ?? (await client.getGasPrice());
        this.gasPolicyValue = { floor: unit * 1_500_000n, target: unit * 6_000_000n };
      }
    }
    return this.gasPolicyValue;
  }

  /** Sends gas from Ops to `who` when it is below the floor (once per account and pass). */
  private async ensureGas(who: DemoAccount): Promise<void> {
    if (this.gasChecked.has(who.index) || who.index === IDX.ops) return;
    const client = this.p.ctx.publicClient;
    const { floor, target } = await this.gasPolicy();
    const amount = gasTopUp(await client.getBalance({ address: who.address }), floor, target);
    if (amount > 0n) {
      const ops = this.a.ops;
      const own = await client.getBalance({ address: ops.address });
      const symbol = this.p.ctx.chain.nativeCurrency.symbol;
      if (own < amount + floor) {
        throw new Error(`Ops ${ops.address} holds ${formatEther(own)} ${symbol}: too little to send #${who.index} ${who.name} its gas (${formatEther(amount)} ${symbol})`);
      }
      await this.send(ops, `send ${formatEther(amount)} ${symbol} gas to #${who.index} ${who.name}`, () =>
        this.p.ctx.wallet(ops.account).sendTransaction({ to: who.address, value: amount }),
      );
      this.topUps.gas++;
    }
    this.gasChecked.add(who.index);
  }

  /** Draws from the MockUSDC faucet until `who` holds `need` plus the floor. */
  private async ensureUsdc(who: DemoAccount, need: bigint): Promise<void> {
    const balance = await this.p.usdc().read.balanceOf([who.address]);
    const draws = faucetDraws(balance, need, this.cfg.usdcFloor);
    if (draws.length === 0) return;
    if (this.p.doc.params['settlementToken'] !== 'MockUSDC') {
      if (balance >= need) return;
      throw new Error(`#${who.index} ${who.name} holds ${money(balance)} of the settlement token, needs ${money(need)}, and this deployment has no faucet: fund it`);
    }
    const usdc = this.p.as('MockUSDC', who.account, this.p.address('USDC'));
    for (const d of draws) {
      await this.send(who, `#${who.index} ${who.name} draws ${money(d)} tUSDC from the faucet`, () => usdc.write.faucet([d]));
      this.topUps.usdc++;
    }
  }

  private async ensureAllowance(who: DemoAccount, need: bigint): Promise<void> {
    if (this.allowanceOk.has(who.index)) return;
    const exchange = this.p.address('CapacityExchange');
    const allowance = await this.p.usdc().read.allowance([who.address, exchange]);
    if (allowance < need) {
      await this.send(who, `#${who.index} ${who.name} approves the exchange`, () => this.p.usdcAs(who.account).write.approve([exchange, maxUint256]));
    }
    this.allowanceOk.add(who.index);
  }

  /**
   * Deposits seller collateral when asks adding `addNotional`, filled for `addExposure` of default exposure
   * (CapacityExchange checks it at every fill), would need more than it holds.
   */
  private async ensureCollateral(seller: DemoAccount, addNotional: bigint, addExposure: bigint): Promise<void> {
    const exchange = this.p.read('CapacityExchange');
    const [[deposited, , open], exposure] = await Promise.all([exchange.read.collateralOf([seller.address]), exchange.read.exposureOf([seller.address])]);
    const kind = Number((await this.p.read('ProviderRegistry').read.getProvider([seller.address])).kind);
    const deposit = collateralDeposit(deposited, open, addNotional, kind, await this.exchangeParams(), exposure, addExposure);
    if (deposit === 0n) return;
    await this.ensureUsdc(seller, deposit);
    await this.ensureAllowance(seller, deposit);
    await this.send(seller, `#${seller.index} ${seller.name} posts ${money(deposit)} collateral`, () =>
      this.p.as('CapacityExchange', seller.account).write.depositCollateral([deposit]),
    );
    this.topUps.collateral++;
  }

  // ── writes ──

  /** Sends one transaction as `who` (gas first); a nonce race with another sender is retried once. */
  private async send(who: DemoAccount, action: string, submit: () => Promise<Hash>): Promise<TransactionReceipt> {
    await this.ensureGas(who);
    try {
      return await this.p.tx(action, submit);
    } catch (error) {
      if (!NONCE_RACE.test(String((error as Error)?.message ?? ''))) throw error;
      await new Promise((r) => setTimeout(r, this.p.ctx.local ? 100 : 2_000));
      return this.p.tx(action, submit);
    }
  }

  /** A primary ask; the seller's collateral first covers it and the default exposure of its fills. */
  private async placeAsk(seller: DemoAccount, m: ActivityMarket, seriesId: bigint, p: bigint, lots: bigint): Promise<bigint> {
    const lotDTok = await this.lotDTokOf(seriesId);
    const exposure = fillExposure(lots, lotDTok, p, await this.exchangeReference(m.key), await this.exchangeParams());
    await this.ensureCollateral(seller, (p * lots * lotDTok) / 1_000_000n, exposure);
    const action = `${seller.name} asks ${lots} lots of series ${seriesId} at ${price(p)}`;
    const receipt = await this.send(seller, action, () =>
      this.p.as('CapacityExchange', seller.account).write.placeAsk([seriesId, p, lots, Source.Primary]),
    );
    return this.orderIdOf(receipt, action);
  }

  private async placeBid(buyer: DemoAccount, seriesId: bigint, p: bigint, lots: bigint): Promise<bigint> {
    const params = await this.exchangeParams();
    const notional = (p * lots * (await this.lotDTokOf(seriesId))) / 1_000_000n;
    const lock = notional + (notional * BigInt(params.primaryBuyerFeeBps)) / 10_000n;
    await this.ensureUsdc(buyer, lock);
    await this.ensureAllowance(buyer, lock);
    const action = `${buyer.name} bids ${lots} lots of series ${seriesId} at ${price(p)}`;
    const receipt = await this.send(buyer, action, () => this.p.as('CapacityExchange', buyer.account).write.placeBid([seriesId, p, lots]));
    return this.orderIdOf(receipt, action);
  }

  private async buy(buyer: DemoAccount, askId: bigint, lots: bigint): Promise<void> {
    const [, , total] = await this.p.read('CapacityExchange').read.quoteBuy([askId, lots]);
    await this.ensureUsdc(buyer, total);
    await this.ensureAllowance(buyer, total);
    await this.send(buyer, `${buyer.name} buys ${lots} lots of order ${askId}`, () =>
      this.p.as('CapacityExchange', buyer.account).write.buy([askId, lots, total]),
    );
  }

  private orderIdOf(receipt: TransactionReceipt, action: string): bigint {
    const [log] = parseEventLogs({ abi: this.p.abi('CapacityExchange'), logs: receipt.logs, eventName: 'OrderPlaced' });
    if (!log) throw new Error(`${action}: no OrderPlaced event`);
    return log.args.orderId;
  }

  private readonly lotDTokCache = new Map<bigint, bigint>();

  private async lotDTokOf(seriesId: bigint): Promise<bigint> {
    let v = this.lotDTokCache.get(seriesId);
    if (v === undefined) {
      v = BigInt((await this.p.read('CapacityToken').read.getSeries([seriesId])).lotDTok);
      this.lotDTokCache.set(seriesId, v);
    }
    return v;
  }

  // ── one key ──

  async market(m: ActivityMarket): Promise<KeyActivity> {
    const errors: string[] = [];
    const base = { label: m.label, period: this.period, trades: 0, lots: 0n, asks: 0, depth: 0, reached: false, errors };
    try {
      const series = await this.upcoming(m, Math.max(1, this.cfg.depthSeries));
      const target = series[0];
      if (!target) return { ...base, skipped: `no hourly series listed from ${new Date(Number(this.now + this.cfg.leadSeconds) * 1000).toISOString().slice(11, 16)}Z on` };
      // primary trading needs the exchange's reference price for the key (the index value, else governance's)
      const exchangeReference = await this.exchangeReference(m.key);
      if (exchangeReference === 0n) {
        const skipped = 'no reference price on the exchange (no index value and none set by governance with setReferencePrice)';
        this.a.warn(`noreference:${m.label}`, `activity: ${m.label}: ${skipped}; primary trades would revert NoReferencePrice`);
        return { ...base, skipped };
      }
      const floor = primaryPriceFloor(exchangeReference, m.tick);

      // participants: eligible demo sellers and the demo buyers, in a seeded order per period
      const registry = this.p.read('ProviderRegistry');
      const eligible: DemoAccount[] = [];
      for (const index of m.sellers) {
        const s = this.acct(index);
        if (await registry.read.isEligible([s.address, m.grade, m.region, m.dataClass])) eligible.push(s);
        else this.a.warn(`ineligible:${index}:${m.label}`, `activity: #${index} ${s.name} is not eligible to sell ${m.label} on this deployment (not registered or not qualified); trading without it`);
      }
      const sellers = seededOrder(eligible, this.cfg.seed, 'sellers', m.label, this.period);
      const buyers = seededOrder(ACTIVITY_BUYERS.map((i) => this.acct(i)), this.cfg.seed, 'buyers', m.label, this.period);
      const traders = async (xs: readonly DemoAccount[]): Promise<Trader[]> => Promise.all(xs.map(async (x) => ({ index: x.index, entity: await this.entityOf(x.address) })));

      // what the period holds now
      const raw = await this.a.periodPrints(m.key, this.period);
      const existing: PrintVolume[] = await Promise.all(
        raw.map(async (r) => ({ buyerEntity: await this.entityOf(r.buyer), sellerEntity: await this.entityOf(r.seller), volume: r.volume })),
      );
      const reference = await this.reference(m.key);
      const driftReference = await this.driftReference(m.key);
      const walked = periodLevel({ seed: this.cfg.seed, label: m.label, base: m.base, tick: m.tick, period: this.period, reference, driftReference });
      // never below the exchange's primary price floor (70% of its reference price)
      const level = walked < floor ? floor : walked;
      const jitter = this.cfg.jitter;
      const minTrades = this.cfg.minTrades + (jitter ? seededIndex(3, this.cfg.seed, 'trades', m.label, this.period) : 0);
      const plan = planTrades({
        existing,
        buyers: await traders(buyers),
        sellers: await traders(sellers),
        lotDTok: target.lotDTok,
        lots: this.cfg.lots,
        minTrades,
        maxTrades: this.cfg.maxTrades,
        ...(jitter
          ? {
              lotsFor: (ordinal: number, lotBase: bigint) => {
                const step = lotBase / 2n > 0n ? lotBase / 2n : 1n;
                const v = lotBase + BigInt(seededIndex(3, this.cfg.seed, 'lots', m.label, this.period, ordinal) - 1) * step;
                return v < 1n ? 1n : v;
              },
            }
          : {}),
      });
      let trades = 0;
      let lots = 0n;
      let asks = 0;
      let skipped: string | undefined;
      if (!plan.reached) {
        // trading would not make the period SUFFICIENT: spend nothing on it (it publishes with its flags)
        skipped =
          `SUFFICIENT is out of reach within ${this.cfg.maxTrades} trades of up to ${plan.lotsPerTrade} lots ` +
          `(${decodeIndexFlags(plan.after.flags).map((f) => f.name).join('|')}): prints of others are too large to dilute`;
        this.a.warn(`unreachable:${m.label}:${this.period}`, `activity: ${m.label} period ${this.period}: ${skipped}; not trading it`);
      } else if (this.cfg.dryRun) {
        trades = plan.trades.length;
        lots = plan.trades.reduce((s, t) => s + t.lots, 0n);
      } else if (plan.trades.length > 0) {
        // asks: reuse each seller's resting ask at its price, else place one for what it sells; a seller
        // whose ask fails sits this pass out (the next pass plans again from the chain)
        const book = await this.orders(target.id);
        const need = new Map<number, bigint>();
        for (const t of plan.trades) need.set(t.seller, (need.get(t.seller) ?? 0n) + t.lots);
        const asksOf = new Map<number, { id: bigint; remaining: bigint }[]>();
        const params = await this.exchangeParams();
        for (const [index, total] of need) {
          const s = this.acct(index);
          const offered = sellerPrice(this.cfg.seed, m.label, this.period, index, level, m.tick);
          const p = offered < floor ? floor : offered;
          const resting = book
            .filter((o) => o.maker === s.address && o.side === Side.Ask && o.source === Source.Primary && o.remaining > 0n)
            .filter((o) => o.price >= floor && (o.price > p ? o.price - p : p - o.price) <= REUSE_TICKS * m.tick)
            .map((o) => ({ id: o.id, remaining: o.remaining, price: o.price }));
          const have = resting.reduce((x, o) => x + o.remaining, 0n);
          try {
            // every fill adds its default exposure (at the lowest price it can fill at) to the requirement
            const lowest = resting.reduce((x, o) => (o.price < x ? o.price : x), p);
            const add = have < total ? total - have : 0n;
            await this.ensureCollateral(s, (p * add * target.lotDTok) / 1_000_000n, fillExposure(total, target.lotDTok, lowest, exchangeReference, params));
            if (add > 0n) {
              resting.push({ id: await this.placeAsk(s, m, target.id, p, add), remaining: add, price: p });
              asks++;
            }
          } catch (error) {
            errors.push(errorSummary(error));
          }
          asksOf.set(index, resting);
        }
        // buys, in plan order, while the period lasts
        let interrupted = false;
        for (const t of plan.trades) {
          if (!(await this.stillInPeriod())) {
            // a fast-forward or the hour moved on: the next pass plans the new period
            this.a.logLine(`activity: ${m.label}: period ${this.period} ended during the pass; trades left for it are dropped`);
            interrupted = true;
            break;
          }
          const buyer = this.acct(t.buyer);
          let left = t.lots;
          for (const o of asksOf.get(t.seller) ?? []) {
            if (left === 0n || interrupted) break;
            const take = o.remaining < left ? o.remaining : left;
            if (take === 0n) continue;
            try {
              await this.buy(buyer, o.id, take);
              o.remaining -= take;
              left -= take;
            } catch (error) {
              const name = revertName(error);
              // someone else took from this ask meanwhile: the next pass plans from the chain again
              if (name !== 'InsufficientRemaining' && name !== 'OrderInactive') {
                errors.push(errorSummary(error));
                interrupted = name === 'TradingClosed';
              }
              o.remaining = 0n;
            }
          }
          if (left < t.lots) {
            trades++;
            lots += t.lots - left;
          }
          if (interrupted) break;
        }
      }

      // depth: resting demo asks above and bids below the level on the next hourly series
      let depth = 0;
      if (!this.cfg.dryRun && this.cfg.depthOrders > 0) {
        for (const s of series.slice(0, this.cfg.depthSeries)) {
          try {
            depth += await this.depth(m, s, level, sellers, buyers);
          } catch (error) {
            errors.push(`depth on series ${s.id}: ${errorSummary(error)}`);
          }
        }
      }

      const [n, pairs, , vwap, flags] = await this.p.read('ComputePriceIndex').read.periodStats([m.key, this.period]);
      return {
        ...base,
        seriesId: target.id,
        level,
        before: plan.before,
        after: this.cfg.dryRun
          ? { n: plan.after.n, pairs: plan.after.pairs, vwap: 0n, flags: plan.after.flags === 0 ? IndexFlag.SUFFICIENT : plan.after.flags }
          : { n: Number(n), pairs: Number(pairs), vwap: BigInt(vwap), flags: Number(flags) },
        trades,
        lots,
        asks,
        depth,
        // what the chain holds now (dry run: what the plan would reach)
        reached: this.cfg.dryRun ? plan.reached : (Number(flags) & IndexFlag.SUFFICIENT) !== 0 && Number(n) >= minTrades,
        ...(skipped !== undefined ? { skipped } : {}),
      };
    } catch (error) {
      errors.push(errorSummary(error));
      return base;
    }
  }

  /** Tops the demo asks and bids resting on `s` up to depthOrders each; resolves to the orders placed. */
  private async depth(m: ActivityMarket, s: HourlySeries, level: bigint, sellers: readonly DemoAccount[], buyers: readonly DemoAccount[]): Promise<number> {
    const book = await this.orders(s.id);
    const isSeller = new Set(sellers.map((x) => x.address));
    const isBuyer = new Set(buyers.map((x) => x.address));
    const askers = new Set(book.filter((o) => o.side === Side.Ask && o.source === Source.Primary && isSeller.has(o.maker)).map((o) => o.maker));
    const bidders = new Set(book.filter((o) => o.side === Side.Bid && isBuyer.has(o.maker)).map((o) => o.maker));
    // the level walks from period to period while older orders keep resting: a new order never crosses
    // the resting other side (a bid at or above an ask would show a crossed book that nobody fills)
    const touch = restingTouch(book);
    let placed = 0;
    let i = 0n;
    for (const seller of sellers) {
      if (askers.size >= this.cfg.depthOrders) break;
      if (askers.has(seller.address)) continue;
      const askPrice = depthAskPrice(level, m.tick, i, touch.highestBid);
      await this.placeAsk(seller, m, s.id, askPrice, this.cfg.lots * (2n + i));
      if (touch.lowestAsk === null || askPrice < touch.lowestAsk) touch.lowestAsk = askPrice;
      askers.add(seller.address);
      placed++;
      i++;
    }
    i = 0n;
    for (const buyer of [...buyers].reverse()) {
      if (bidders.size >= this.cfg.depthOrders) break;
      if (bidders.has(buyer.address)) continue;
      const p = depthBidPrice(level, m.tick, i, touch.lowestAsk);
      if (p < m.tick) break;
      await this.placeBid(buyer, s.id, p, this.cfg.lots * (2n + i));
      bidders.add(buyer.address);
      placed++;
      i++;
    }
    return placed;
  }

  // ── cleanup ──

  /** Cancels demo orders that can no longer fill: primary asks of started series, bids and resale asks of ended ones. */
  async cleanup(): Promise<number> {
    const token = this.p.read('CapacityToken');
    const exchange = this.p.read('CapacityExchange');
    const count = await token.read.seriesCount();
    const first = count > CLEANUP_SCAN ? count - CLEANUP_SCAN + 1n : 1n;
    const ids: bigint[] = [];
    for (let id = count; id >= first; id--) ids.push(id);
    const active = await Promise.all(ids.map((id) => exchange.read.activeOrderIds([id])));
    let cancelled = 0;
    for (let i = 0; i < ids.length && cancelled < CLEANUP_MAX; i++) {
      if (active[i]!.length === 0) continue;
      const seriesId = ids[i]!;
      const s = await token.read.getSeries([seriesId]);
      if (this.now < s.start) continue;
      for (const o of await this.orders(seriesId)) {
        if (cancelled >= CLEANUP_MAX) break;
        const maker = this.byAddress.get(o.maker.toLowerCase());
        if (!maker) continue;
        const stale = o.side === Side.Ask && o.source === Source.Primary ? this.now >= s.start : this.now >= s.end;
        if (!stale) continue;
        try {
          await this.send(maker, `${maker.name} cancels stale order ${o.id} of series ${seriesId}`, () =>
            this.p.as('CapacityExchange', maker.account).write.cancel([o.id]),
          );
          cancelled++;
        } catch (error) {
          this.errors.push(`cancel order ${o.id}: ${errorSummary(error)}`);
        }
      }
    }
    return cancelled;
  }
}
