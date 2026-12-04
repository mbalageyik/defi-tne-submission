/**
 * The deterministic demo seed of SPEC §9.
 *
 *   pnpm --filter @tne/contracts seed               local devnet: steps 1–5 and 2b, history built with time travel
 *   pnpm --filter @tne/contracts seed -- --live     any network: only the steps marked † (1, 4, 5)
 *
 * Chains come from the same variables as the deploy script (DEPLOY_MODE, RPC_URL, L1_RPC_URL,
 * CCHAIN_RPC_URL) and the deployment documents in packages/sdk/deployments. Accounts are the SPEC §9
 * demo accounts: the public test mnemonic on local devnets, or keys derived from DEPLOYER_KEY.
 *
 * Steps (in this order; history comes after the completed series so it ends where the demo starts):
 *  1. † fund every account with the settlement token (bridged over ICM in l1 modes), LP deposits into the
 *     AssuranceVault, providers register, the attestor qualifies them, providers post collateral.
 *  2. a completed D series with mixed delivery: 100%, 82% and 40%; both imbalances are paid from the sellers'
 *     collateral, which holds each sale's default exposure at the key's reference price (the AssuranceVault
 *     only covers a spot above it); two buyers redeem.
 * 2b. the AssuranceVault pays: Ostrava sells an hour of DGT.G3.EUW.D1 at the reference price, the next hour
 *     trades 20% higher (the key's first index value), Ostrava delivers nothing; its collateral pays the
 *     imbalance up to what it holds and the vault the rest; one buyer redeems.
 *  3. † commitment desk: five slices printed in one index period (five sellers, five buyers: a SUFFICIENT
 *     SLICE.PTU.AZURE-OPENAI point), and one slice each in Listed, ConsentRequested, Refused and Intake.
 *  4. history: 8 hourly index periods of trading in all four DGT keys; one thin period (CARRIED), one 35%
 *     jump of G2.EUW.D2 (OUTLIER_HOLD, released by Ops); every period published; every seller reported
 *     and settled.
 *  5. † open market: H series for the next 3 hours and tomorrow's D series for each key, resting asks and
 *     bids, a few fills, one resale ask.
 *
 * Index periods after the seed are kept SUFFICIENT by the market-activity simulator
 * (`pnpm --filter @tne/keeper sim`) on local devnets and by the Fuji keeper's activity step on Fuji: both
 * trade as these demo accounts, and the activity is disclosed as simulated.
 *
 * Delivery reports written by the seed are simulated outcomes, signed by the demo attestor, and their
 * evidence says so. Re-running locally is a no-op once providers exist; --live re-runs skip finished steps.
 */
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import {
  formatEther,
  formatUnits,
  getAddress,
  parseEventLogs,
  sha256,
  stringToBytes,
  zeroHash,
  type Address,
  type Hex,
  type TransactionReceipt,
  zeroAddress,
} from 'viem';
import { accountSource, at, demoAccounts, IDX, type DemoAccount } from './lib/accounts.js';
import { abiOf } from './lib/artifacts.js';
import { chainNow, connect, errorSummary, timeMachine, type ChainContext, type TimeMachine } from './lib/chain.js';
import { readDeployment } from './lib/deployments.js';
import { argValue, envString, envUrl, hasFlag, loadDotEnv } from './lib/env.js';
import { Protocol } from './lib/protocol.js';
import { broadcastLatest, keyLabelOf, publishPending, settleDue } from './lib/upkeep.js';
import {
  BUYERS,
  COMPLETED_SERIES,
  CORPORATE_SELLERS,
  COVERED_DEFAULT,
  DESK_DAYS,
  FUNDING,
  HISTORY_MARKETS,
  HISTORY_PERIODS,
  JUMP_PERIOD,
  LISTING_LEAD,
  LP_DEPOSIT,
  OPEN_FILLS,
  OPEN_MARKETS,
  OPEN_ORDERS,
  OPEN_SLICES,
  PRINTED_SLICES,
  SLICES,
  PROVIDERS,
  RESALE,
  SIMULATED_EVIDENCE_NOTE,
  SLICE_INSTRUMENT_NAME,
  historyPeriod,
  sliceTermsURI,
  type MarketKey,
  type OpenSlot,
  type SlicePlan,
} from './lib/seedPlan.js';
import {
  DEPLOYMENT_MODES,
  DeliveryWindow,
  IndexFlag,
  ProviderStatus,
  REGION_INFO,
  Region,
  Roles,
  SALE_MODE_LABELS,
  SLICE_STATE_LABELS,
  SaleMode,
  SliceState,
  Source,
  commitmentDeskDomain,
  decodeIndexFlags,
  deliveryOracleDomain,
  encodeProviderMetadata,
  evidenceHash,
  instrumentId,
  keyLabel,
  modelDigest,
  nextWindow,
  orderSignaturesBySigner,
  providerEntityId,
  seriesTicker,
  signConsent,
  signDeliveryReport,
  signExecution,
  vwap,
  type Deployment,
  type DeploymentMode,
  type DevAccountRole,
} from './lib/sdk.js';

// ── options and report ──────────────────────────────────────────────────────────────────

export interface SeedOptions {
  /** The chain of the exchange (the single chain, or the T&E L1). */
  readonly core: ChainContext;
  /** C-Chain in l1 / multichain-local mode. */
  readonly cchain?: ChainContext;
  /** Deployment documents; read from packages/sdk/deployments when omitted. */
  readonly documents?: { readonly core: Deployment; readonly cchain?: Deployment };
  /** DEPLOYER_KEY: demo accounts are derived from it (required off local devnets). */
  readonly deployerKey?: string;
  /** Steps 1, 4 and 5 only, no time travel. */
  readonly live: boolean;
  readonly log?: (line: string) => void;
  /** Print the summary tables (default true). */
  readonly printSummary?: boolean;
}

export interface AccountLine {
  readonly index: number;
  readonly name: string;
  readonly address: Address;
  readonly usdc: bigint;
  readonly collateral?: { readonly deposited: bigint; readonly required: bigint };
}

export interface IndexLine {
  readonly label: string;
  readonly published: number;
  readonly latestPeriod: bigint;
  readonly value: bigint;
  readonly flags: readonly string[];
}

export interface SeedReport {
  readonly chainId: number;
  readonly mode: DeploymentMode;
  readonly live: boolean;
  /** Steps that ran, and steps skipped with the reason. */
  readonly ran: readonly string[];
  readonly skipped: readonly string[];
  readonly accounts: readonly AccountLine[];
  readonly series: { readonly total: number; readonly finalized: number; readonly upcoming: number; readonly activeOrders: number };
  readonly index: readonly IndexLine[];
  readonly vault: { readonly totalAssets: bigint; readonly totalLevies: bigint; readonly totalCovered: bigint; readonly lpShares: bigint };
  readonly desk: Readonly<Record<string, number>>;
  /** Local seed: the index periods of step 4 (history) and the period the step-3 slices printed in. */
  readonly history?: { readonly firstPeriod: bigint; readonly periods: number };
  readonly slicePeriod?: bigint;
  /** l1 modes: how many index keys the C-Chain IndexMirror holds at the L1's newest point. */
  readonly mirror?: { readonly chainId: number; readonly keys: number; readonly current: number };
  readonly chainTime: bigint;
  readonly wallTime: bigint;
  readonly txs: number;
  readonly gasUsed: bigint;
  readonly seconds: number;
}

// ── helpers ─────────────────────────────────────────────────────────────────────────────

const HOUR = 3_600n;
const DAY = 86_400n;

const money = (v: bigint): string => {
  const s = formatUnits(v, 6);
  const [whole, frac = ''] = s.split('.');
  const grouped = whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `$${grouped}.${frac.padEnd(2, '0').slice(0, 2)}`;
};
const price = (v: bigint): string => `$${formatUnits(v, 6)}/M dTok`;
const iso = (ts: bigint): string => new Date(Number(ts) * 1000).toISOString().replace('.000Z', 'Z');
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Gas each demo role spends in the live steps, with headroom (units of gas). */
const LIVE_GAS_BUDGET: Readonly<Record<DevAccountRole, bigint>> = {
  ops: 0n,
  attestor: 1_500_000n,
  consentAuthority: 0n,
  treasury: 0n,
  provider: 2_500_000n,
  buyer: 3_000_000n,
  liquidityProvider: 600_000n,
  corporateSeller: 1_500_000n,
};

/** Live gas budget of one account: its role's, and more for #17, which takes five slices through the desk. */
const liveGasBudget = (a: DemoAccount): bigint => (a.index === IDX.corporate ? 4_000_000n : LIVE_GAS_BUDGET[a.role]);

function table(headers: readonly string[], rows: readonly (readonly string[])[], right: readonly number[] = []): string[] {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
  const line = (cells: readonly string[]): string =>
    cells.map((c, i) => (right.includes(i) ? c.padStart(widths[i]!) : c.padEnd(widths[i]!))).join('  ').trimEnd();
  return [line(headers), widths.map((w) => '─'.repeat(w)).join('  '), ...rows.map(line)];
}

interface IcmLink {
  /** multichain-local: MockTeleporterMessengers relayed by Ops; l1: Teleporter with an external relayer. */
  readonly mock: boolean;
  readonly coreMessenger: Address;
  readonly cchainMessenger: Address;
  readonly coreID: Hex;
  readonly cchainID: Hex;
}

// ── the seeder ──────────────────────────────────────────────────────────────────────────

class Seeder {
  private time: TimeMachine | undefined;
  private cchainTime: TimeMachine | undefined;
  readonly ran: string[] = [];
  readonly skipped: string[] = [];
  /** Step 4: the first history period and how many there are. */
  history: { firstPeriod: bigint; periods: number } | undefined;
  /** Step 3: the index period the printed slices settled in. */
  slicePeriod: bigint | undefined;
  private readonly labels = new Map<string, string>();

  readonly core: Protocol;
  readonly cchain: Protocol | undefined;
  readonly icm: IcmLink | undefined;
  readonly accounts: readonly DemoAccount[];
  readonly live: boolean;
  readonly log: (line: string) => void;

  constructor(
    core: Protocol,
    cchain: Protocol | undefined,
    icm: IcmLink | undefined,
    accounts: readonly DemoAccount[],
    live: boolean,
    log: (line: string) => void,
  ) {
    this.core = core;
    this.cchain = cchain;
    this.icm = icm;
    this.accounts = accounts;
    this.live = live;
    this.log = log;
  }

  acct(index: number): DemoAccount {
    return at(this.accounts, index);
  }

  get ops(): DemoAccount {
    return this.acct(IDX.ops);
  }

  heading(title: string): void {
    this.log('');
    this.log(title);
  }

  // ── time ──

  async enableTimeTravel(): Promise<void> {
    this.time = await timeMachine(this.core.ctx);
    if (this.cchain) this.cchainTime = await timeMachine(this.cchain.ctx);
  }

  now(): Promise<bigint> {
    return chainNow(this.core.ctx);
  }

  /** Mines a block at `ts` on the exchange's chain (and keeps C-Chain's clock level with it). */
  async warp(ts: bigint): Promise<void> {
    if (!this.time) throw new Error('time travel is only used on local devnets');
    if (ts > (await this.now())) await this.time.mineAt(ts);
    if (this.cchain && this.cchainTime) {
      const c = await chainNow(this.cchain.ctx);
      const target = await this.now();
      if (target > c) await this.cchainTime.mineAt(target);
    }
  }

  // ── reads ──

  async label(key: Hex): Promise<string> {
    let l = this.labels.get(key);
    if (!l) {
      l = await keyLabelOf(this.core, key, [SLICE_INSTRUMENT_NAME]);
      this.labels.set(key, l);
    }
    return l;
  }

  async usdcOf(address: Address): Promise<bigint> {
    return this.core.usdc().read.balanceOf([address]);
  }

  // ── ICM ──

  /** Delivers the MockTeleporterMessenger messages a receipt on `from` sent, on the other chain. */
  async relay(receipt: TransactionReceipt, from: Protocol, what: string): Promise<number> {
    const icm = this.icm;
    const cchain = this.cchain;
    if (!icm || !cchain) return 0;
    const fromCore = from === this.core;
    const source = fromCore ? icm.coreMessenger : icm.cchainMessenger;
    const to = fromCore ? cchain : this.core;
    const destMessenger = fromCore ? icm.cchainMessenger : icm.coreMessenger;
    const sourceID = fromCore ? icm.coreID : icm.cchainID;
    const sent = parseEventLogs({ abi: abiOf('MockTeleporterMessenger'), logs: receipt.logs, eventName: 'MessageSent' }).filter(
      (l) => getAddress(l.address) === getAddress(source),
    );
    if (!icm.mock) return sent.length; // an external relayer delivers on l1 deployments
    const messenger = to.as('MockTeleporterMessenger', this.ops.account, destMessenger);
    for (const m of sent) {
      await to.tx(`relay ${what} to chain ${to.chainId}`, () =>
        messenger.write.deliver([sourceID, m.args.messageID, m.args.originSender, m.args.destinationAddress, m.args.message]),
      );
    }
    return sent.length;
  }

  /** Polls `check` until it holds (an external ICM relayer is delivering), at most `timeoutMs`. */
  async awaitDelivery(what: string, check: () => Promise<boolean>, timeoutMs = 15 * 60_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!(await check())) {
      if (Date.now() > deadline) throw new Error(`${what}: not delivered over ICM within ${timeoutMs / 60_000} min; is the relayer running?`);
      await sleep(5_000);
    }
  }

  // ── step 1 ──

  /**
   * Tops up each demo account's gas from the deployer: on live networks what its live steps need, on a
   * local devnet 10 ETH for the accounts the node does not fund (#20 and up).
   */
  async fundGas(ctx: ChainContext): Promise<void> {
    const client = ctx.publicClient;
    const fees = await client.estimateFeesPerGas().catch(async () => ({ maxFeePerGas: await client.getGasPrice() }));
    const unit = fees.maxFeePerGas ?? (await client.getGasPrice());
    const plan: { account: DemoAccount; amount: bigint }[] = [];
    for (const a of this.accounts) {
      if (a.index === IDX.ops) continue;
      const budget = ctx.local ? 10n * 10n ** 18n : liveGasBudget(a) * unit * 2n;
      if (budget === 0n) continue;
      const balance = await client.getBalance({ address: a.address });
      if (balance * 2n >= budget) continue;
      plan.push({ account: a, amount: budget - balance });
    }
    if (plan.length === 0) return;
    const total = plan.reduce((s, p) => s + p.amount, 0n);
    const own = await client.getBalance({ address: this.ops.address });
    const reserve = 15_000_000n * unit; // the deployer's own transactions in the live steps
    const symbol = ctx.chain.nativeCurrency.symbol;
    if (own < total + reserve) {
      throw new Error(
        `the deployer ${this.ops.address} holds ${formatEther(own)} ${symbol} on chain ${ctx.chainId}; ` +
          `the live seed needs about ${formatEther(total + reserve)} ${symbol} (gas for ${plan.length} demo accounts and its own transactions)`,
      );
    }
    const wallet = ctx.wallet(this.ops.account);
    for (const p of plan) {
      await this.core.tx(`send ${formatEther(p.amount)} ${symbol} gas to #${p.account.index} ${p.account.name}`, () =>
        wallet.sendTransaction({ to: p.account.address, value: p.amount }),
      );
    }
    this.log(`  gas: ${plan.length} demo accounts topped up with ${formatEther(total)} ${symbol} in total`);
  }

  /** Whether `account` may mint the token at `token` (MockUSDC's MINTER_ROLE). */
  async canMint(p: Protocol, token: Address, account: Address): Promise<boolean> {
    try {
      return await p.read('MockUSDC', token).read.hasRole([Roles.MINTER_ROLE, account]);
    } catch {
      return false;
    }
  }

  /** Tops every demo account up to its FUNDING amount of the settlement token. */
  async fundUsdc(): Promise<void> {
    const needs: { account: DemoAccount; amount: bigint }[] = [];
    for (const [index, target] of FUNDING) {
      const a = this.acct(index);
      const balance = await this.usdcOf(a.address);
      if (balance < target) needs.push({ account: a, amount: target - balance });
    }
    if (needs.length === 0) {
      this.log('  settlement token: every account already holds its demo balance');
      return;
    }
    const total = needs.reduce((s, n) => s + n.amount, 0n);
    if (!this.cchain || !this.icm) {
      await this.payOut(this.core, needs, total);
    } else {
      await this.bridgeOut(needs, total);
    }
    this.log(`  settlement token: ${needs.length} accounts topped up, ${money(total)} in total`);
  }

  /** Single mode: mint (MockUSDC) or transfer from the deployer. */
  private async payOut(p: Protocol, needs: readonly { account: DemoAccount; amount: bigint }[], total: bigint): Promise<void> {
    const token = p.address('USDC');
    if (await this.canMint(p, token, this.ops.address)) {
      const usdc = p.as('MockUSDC', this.ops.account, token);
      for (const n of needs) await p.tx(`mint ${money(n.amount)} to #${n.account.index}`, () => usdc.write.mint([n.account.address, n.amount]));
      return;
    }
    const own = await p.usdc().read.balanceOf([this.ops.address]);
    if (own < total) {
      throw new Error(`the settlement token is not mintable by the deployer and it holds ${money(own)}; the demo accounts need ${money(total)}`);
    }
    const usdc = p.usdcAs(this.ops.account);
    for (const n of needs) await p.tx(`transfer ${money(n.amount)} to #${n.account.index}`, () => usdc.write.transfer([n.account.address, n.amount]));
  }

  /** l1 modes: USDC on C-Chain is locked in SettlementTokenHome and minted to each account on the L1. */
  private async bridgeOut(needs: readonly { account: DemoAccount; amount: bigint }[], total: bigint): Promise<void> {
    const c = this.cchain!;
    const token = c.address('USDC');
    const home = c.address('SettlementTokenHome');
    const own = await c.usdc().read.balanceOf([this.ops.address]);
    if (own < total) {
      if (!(await this.canMint(c, token, this.ops.address))) {
        throw new Error(`C-Chain USDC is not mintable by the deployer and it holds ${money(own)}; bridging the demo balances needs ${money(total)}`);
      }
      await c.tx(`mint ${money(total - own)} on C-Chain`, () => c.as('MockUSDC', this.ops.account, token).write.mint([this.ops.address, total - own]));
    }
    await c.approveMax(this.ops.account, home, 'SettlementTokenHome on C-Chain');
    const sender = c.as('SettlementTokenHome', this.ops.account);
    for (const n of needs) {
      const before = await this.usdcOf(n.account.address);
      const receipt = await c.tx(`bridge ${money(n.amount)} to #${n.account.index}`, () => sender.write.send([n.account.address, n.amount]));
      await this.relay(receipt, c, `USDC for #${n.account.index}`);
      if (!this.icm!.mock) {
        await this.awaitDelivery(`USDC for #${n.account.index}`, async () => (await this.usdcOf(n.account.address)) >= before + n.amount);
      }
    }
  }

  async approvals(): Promise<void> {
    const exchange = this.core.address('CapacityExchange');
    const vault = this.core.address('AssuranceVault');
    const desk = this.core.address('CommitmentDesk');
    let n = 0;
    for (const p of PROVIDERS) if (await this.core.approveMax(this.acct(p.index).account, exchange, `exchange for #${p.index}`)) n++;
    for (const b of BUYERS) {
      if (await this.core.approveMax(this.acct(b).account, exchange, `exchange for #${b}`)) n++;
      if (await this.core.approveMax(this.acct(b).account, desk, `desk for #${b}`)) n++;
    }
    if (await this.core.approveMax(this.acct(IDX.lp).account, vault, 'vault for the LP')) n++;
    for (const c of CORPORATE_SELLERS) if (await this.core.approveMax(this.acct(c).account, desk, `desk for #${c}`)) n++;
    this.log(`  approvals: ${n} set`);
  }

  async lpDeposit(): Promise<void> {
    const lp = this.acct(IDX.lp);
    const vault = this.core.as('AssuranceVault', lp.account);
    if ((await vault.read.balanceOf([lp.address])) > 0n) {
      this.log('  assurance fund: the LP already holds shares');
      return;
    }
    await this.core.tx(`LP deposits ${money(LP_DEPOSIT)}`, () => vault.write.deposit([LP_DEPOSIT, lp.address]));
    this.log(`  assurance fund: ${lp.name} deposited ${money(LP_DEPOSIT)}`);
  }

  async registerProviders(): Promise<void> {
    const registry = this.core.read('ProviderRegistry');
    const attestor = this.core.as('ProviderRegistry', this.acct(IDX.attestor).account);
    for (const spec of PROVIDERS) {
      const a = this.acct(spec.index);
      const digest = modelDigest(spec.model);
      let p = await registry.read.getProvider([a.address]);
      if (p.status === ProviderStatus.None) {
        const asProvider = this.core.as('ProviderRegistry', a.account);
        await this.core.tx(`register ${a.name}`, () =>
          asProvider.write.register([spec.kind, spec.region, providerEntityId(a.address), digest, encodeProviderMetadata(spec.metadata)]),
        );
        p = await registry.read.getProvider([a.address]);
      }
      if (p.status !== ProviderStatus.Qualified) {
        await this.core.tx(`qualify ${a.name}`, () => attestor.write.qualify([a.address, spec.grade, spec.dataClass, spec.track, digest, zeroHash]));
      }
    }
    this.log(`  providers: ${PROVIDERS.length} registered and qualified`);
  }

  /** Each provider tops its collateral up to its SPEC §9 level. */
  async topUpCollateral(): Promise<number> {
    const exchange = this.core.read('CapacityExchange');
    let n = 0;
    for (const spec of PROVIDERS) {
      const a = this.acct(spec.index);
      const [deposited] = await exchange.read.collateralOf([a.address]);
      if (deposited >= spec.collateral) continue;
      const amount = spec.collateral - deposited;
      await this.core.tx(`${a.name} posts ${money(amount)} collateral`, () =>
        this.core.as('CapacityExchange', a.account).write.depositCollateral([amount]),
      );
      n++;
    }
    return n;
  }

  async step1(): Promise<void> {
    this.heading('Step 1 · participants: funding, assurance fund, providers, collateral');
    await this.fundGas(this.core.ctx);
    await this.fundUsdc();
    await this.approvals();
    await this.lpDeposit();
    await this.registerProviders();
    const n = await this.topUpCollateral();
    this.log(`  collateral: ${n} providers posted (DataCenter $6,000–$10,000, Local $150)`);
    this.ran.push('1 participants');
  }

  // ── trading primitives ──

  /** The series with these terms, created by Ops when it does not exist yet. */
  async series(m: MarketKey, window: number, start: bigint, end: bigint): Promise<bigint> {
    const token = this.core.read('CapacityToken');
    const existing = await token.read.seriesIdOf([m.grade, m.region, m.dataClass, window, start]);
    if (existing !== 0n) return existing;
    const ticker = seriesTicker({ grade: m.grade, region: m.region, dataClass: m.dataClass, window, start });
    const receipt = await this.core.tx(`list ${ticker}`, () =>
      this.core.as('CapacityToken', this.ops.account).write.createSeries([m.grade, m.region, m.dataClass, window, start, end]),
    );
    const [log] = parseEventLogs({ abi: abiOf('CapacityToken'), logs: receipt.logs, eventName: 'SeriesCreated' });
    if (!log) throw new Error(`list ${ticker}: no SeriesCreated event`);
    return log.args.seriesId;
  }

  private orderIdOf(receipt: TransactionReceipt, action: string): bigint {
    const [log] = parseEventLogs({ abi: abiOf('CapacityExchange'), logs: receipt.logs, eventName: 'OrderPlaced' });
    if (!log) throw new Error(`${action}: no OrderPlaced event`);
    return log.args.orderId;
  }

  async ask(maker: number, seriesId: bigint, p: bigint, lots: bigint, source: Source = Source.Primary): Promise<bigint> {
    const a = this.acct(maker);
    const action = `${a.name} asks ${lots} lots of series ${seriesId} at ${price(p)}${source === Source.Resale ? ' (resale)' : ''}`;
    const receipt = await this.core.tx(action, () => this.core.as('CapacityExchange', a.account).write.placeAsk([seriesId, p, lots, source]));
    return this.orderIdOf(receipt, action);
  }

  async bid(buyer: number, seriesId: bigint, p: bigint, lots: bigint): Promise<bigint> {
    const a = this.acct(buyer);
    const action = `${a.name} bids ${lots} lots of series ${seriesId} at ${price(p)}`;
    const receipt = await this.core.tx(action, () => this.core.as('CapacityExchange', a.account).write.placeBid([seriesId, p, lots]));
    return this.orderIdOf(receipt, action);
  }

  async buy(buyer: number, askId: bigint, lots: bigint): Promise<void> {
    const a = this.acct(buyer);
    const [, , total] = await this.core.read('CapacityExchange').read.quoteBuy([askId, lots]);
    await this.core.tx(`${a.name} buys ${lots} lots of order ${askId}`, () =>
      this.core.as('CapacityExchange', a.account).write.buy([askId, lots, total]),
    );
  }

  // ── index ──

  /** Publishes every ended period of every known key, in sequence. */
  async publishAll(): Promise<number> {
    return (await publishPending(this.core, this.ops.account, { label: (k) => this.label(k) })).published;
  }

  /** l1 modes: sends every key's newest point to the C-Chain mirror (once per version) and relays it. */
  async broadcastAll(): Promise<number> {
    const icm = this.icm;
    const cchain = this.cchain;
    if (!icm || !cchain) return 0;
    const sent = await broadcastLatest(this.core, this.ops.account, (k) => this.label(k));
    const mirror = cchain.read('IndexMirror');
    for (const b of sent) {
      const what = `${await this.label(b.key)} period ${b.period}`;
      await this.relay(b.receipt, this.core, what);
      if (!icm.mock) {
        await this.awaitDelivery(what, async () => (await mirror.read.pointAt([b.key, b.period])).publishedAt >= b.publishedAt);
      }
    }
    return sent.length;
  }

  /** Releases a held point of `key` in `period` (index administrator review, SPEC §9 step 2). */
  async releaseHold(key: Hex, period: bigint): Promise<boolean> {
    const point = await this.core.read('ComputePriceIndex').read.pointAt([key, period]);
    if ((point.flags & IndexFlag.OUTLIER_HOLD) === 0) return false;
    await this.core.tx(`release the ${await this.label(key)} hold of period ${period}`, () =>
      this.core.as('ComputePriceIndex', this.ops.account).write.releaseHold([key, period]),
    );
    return true;
  }

  // ── delivery reports and settlement ──

  /**
   * Signs (demo attestor) and submits a simulated delivery report for one seller of one series. The spot
   * follows the gateway attestor's rule (SPEC §5.1): the key's index value, else the seller's own VWAP.
   */
  async report(seriesId: bigint, seller: Address, deliveredBps: number): Promise<boolean> {
    const oracle = this.core.read('DeliveryOracle');
    const [exists] = await oracle.read.getReport([seriesId, seller]);
    if (exists) return false;
    const threshold = await oracle.read.threshold();
    const attestor = this.acct(IDX.attestor);
    if (threshold > 1 || !(await oracle.read.isAttestor([attestor.address]))) {
      throw new Error(`the oracle needs ${threshold} signature(s) from its committee; the seed holds only the demo attestor ${attestor.address}`);
    }
    const series = await this.core.read('CapacityToken').read.getSeries([seriesId]);
    const position = await this.core.read('CapacityExchange').read.positionOf([seriesId, seller]);
    const contracted = BigInt(position.lots) * series.lotDTok;
    const served = (contracted * BigInt(deliveredBps)) / 10_000n;
    const official = (await this.core.read('ComputePriceIndex').read.latest([series.indexKey])).value;
    const spot = official > 0n ? official : vwap(position.notional, position.lots, series.lotDTok);
    const oracleAddress = this.core.address('DeliveryOracle');
    const evidence = {
      kind: 'tne.seed-evidence',
      version: 1,
      note: SIMULATED_EVIDENCE_NOTE,
      chainId: this.core.chainId,
      deliveryOracle: oracleAddress,
      series: { id: seriesId, ticker: seriesTicker(series) },
      seller,
      position: { lots: BigInt(position.lots), notional: position.notional },
      contractedDTok: contracted,
      deliveredBps,
      servedDTok: served,
      spot: { price: spot, source: official > 0n ? 'index' : 'sellerVwap' },
    };
    const report = { seriesId, seller, deliveredBps, spotPrice: spot, servedDTok: served, evidenceHash: evidenceHash(evidence) };
    const signature = await signDeliveryReport(attestor.account, deliveryOracleDomain(this.core.chainId, oracleAddress), report);
    const signatures = orderSignaturesBySigner([{ signer: attestor.address, signature }]);
    await this.core.tx(`report ${deliveredBps / 100}% delivery for series ${seriesId} seller ${seller}`, () =>
      this.core.as('DeliveryOracle', this.ops.account).write.submitReport([report, signatures]),
    );
    return true;
  }

  /** Settles every due position of series [from, to] through SettlementKeeper.performUpkeep. */
  async settleAll(from: bigint, to: bigint): Promise<number> {
    const r = await settleDue(this.core, this.ops.account, from, to);
    const f = r.failures[0];
    if (f) throw new Error(`settlement of series ${f.seriesId} seller ${f.seller} failed: ${f.reason}`);
    return r.settled;
  }

  // ── step 2 ──

  /**
   * A completed D series with mixed delivery (100 / 82 / 40%), settled and partly redeemed. The key has no
   * index value yet, so the reports price the shortfall at each seller's VWAP and the sellers' collateral
   * (sized at the fill for a total default at the reference price) pays every imbalance.
   */
  async stepCompletedSeries(): Promise<void> {
    const plan = COMPLETED_SERIES;
    const m = plan.market;
    this.heading(`Step 2 · a completed ${keyLabel(m.grade, m.region, m.dataClass)} D series with mixed delivery`);
    const now = await this.now();
    let w = nextWindow(DeliveryWindow.D, now);
    if (w.start < now + LISTING_LEAD.local) w = nextWindow(DeliveryWindow.D, w.start);
    const id = await this.series(m, plan.window, w.start, w.end);
    for (const s of plan.sales) {
      const askId = await this.ask(s.seller, id, s.price, s.lots);
      await this.buy(s.buyer, askId, s.lots);
    }
    await this.warp(w.end + 60n);
    await this.publishAll();
    await this.broadcastAll();
    for (const s of plan.sales) await this.report(id, this.acct(s.seller).address, s.deliveredBps);
    await this.settleAll(id, id);
    const exchange = this.core.read('CapacityExchange');
    for (const s of plan.sales) {
      const pos = await exchange.read.positionOf([id, this.acct(s.seller).address]);
      this.log(
        `  ${this.acct(s.seller).name}: ${pos.deliveredBps / 100}% delivered, paid ${money(pos.sellerPayout)}, imbalance ${money(pos.imbalance)} ` +
          `(collateral ${money(pos.collateralSlashed)}, AssuranceVault ${money(pos.vaultCovered)})`,
      );
    }
    const token = this.core.read('CapacityToken');
    for (const r of plan.redeemers) {
      const a = this.acct(r);
      const units = await token.read.balanceOf([a.address, id]);
      if (units === 0n) continue;
      const before = await this.usdcOf(a.address);
      await this.core.tx(`${a.name} redeems ${units} units of series ${id}`, () =>
        this.core.as('CapacityExchange', a.account).write.redeem([id, units]),
      );
      this.log(`  ${a.name} redeemed ${units} units for ${money((await this.usdcOf(a.address)) - before)}`);
    }
    this.ran.push('2 completed series');
  }

  // ── step 2b ──

  /**
   * The Assurance Fund pays (SPEC §9 step 2b): a seller sells an hour of capacity at the key's reference
   * price, keeping only a little more collateral posted than the sale's default exposure; while that hour
   * delivers, the next hour trades 20% higher and becomes the key's first index value; the seller delivers
   * nothing, so the imbalance is priced at that spot, above the reference of its fill: the collateral pays
   * first and the AssuranceVault the rest. The series is settled and one buyer redeems; the next hour's
   * sellers deliver in full. Every outcome here is simulated.
   */
  async stepCoveredDefault(): Promise<void> {
    const plan = COVERED_DEFAULT;
    const m = plan.market;
    this.heading(`Step 2b · the Assurance Fund pays: ${m.label} trades higher after a sale`);
    const L = await this.core.read('ComputePriceIndex').read.periodLength();
    if (L > HOUR) {
      this.skipped.push(`2b assurance cover: needs index periods of at most an hour (this index publishes every ${L} s)`);
      this.log(`  skipped: the index publishes every ${L} s, so the next hour's trades would not be an index value before the report`);
      return;
    }
    const exchange = this.core.read('CapacityExchange');
    const seller = this.acct(plan.seller);
    const asSeller = this.core.as('CapacityExchange', seller.account);

    // the seller keeps `plan.collateral` posted (nothing of its own is open after step 2)
    const [deposited] = await exchange.read.collateralOf([seller.address]);
    if (deposited > plan.collateral) {
      await this.core.tx(`${seller.name} withdraws ${money(deposited - plan.collateral)} collateral`, () => asSeller.write.withdrawCollateral([deposited - plan.collateral]));
    } else if (deposited < plan.collateral) {
      await this.core.tx(`${seller.name} posts ${money(plan.collateral - deposited)} collateral`, () => asSeller.write.depositCollateral([plan.collateral - deposited]));
    }
    this.log(`  ${seller.name} keeps ${money(plan.collateral)} collateral posted`);

    // its hour and the next one
    const now = await this.now();
    let start = (now / HOUR + 1n) * HOUR;
    if (start < now + LISTING_LEAD.local) start += HOUR;
    const sold = await this.series(m, DeliveryWindow.H, start, start + HOUR);
    const next = await this.series(m, DeliveryWindow.H, start + HOUR, start + 2n * HOUR);
    const reference = await exchange.read.referencePrice([m.key]);
    const lots = plan.sales.reduce((s, x) => s + x.lots, 0n);
    const askId = await this.ask(plan.seller, sold, plan.price, lots);
    for (const s of plan.sales) await this.buy(s.buyer, askId, s.lots);
    const position = await exchange.read.positionOf([sold, seller.address]);
    this.log(
      `  ${seller.name} sold ${lots} lots of series ${sold} at ${price(plan.price)} (reference ${price(reference)}): ${money(position.notional)}, ` +
        `default exposure ${money(await exchange.read.exposureOf([seller.address]))}`,
    );

    // while it delivers, the next hour trades higher, in the next index period (simulated activity)
    const marketAt = (now / L + 1n) * L + 60n;
    await this.warp(marketAt);
    const askIds = new Map<number, bigint>();
    for (const a of plan.moved.asks) askIds.set(a.seller, await this.ask(a.seller, next, a.price, a.lots));
    for (const t of plan.moved.trades) await this.buy(t.buyer, askIds.get(t.seller)!, t.lots);

    // the hour ends: the index publishes the move, the attestor reports, the seller is settled
    const marketEnd = (marketAt / L + 1n) * L;
    await this.warp((start + HOUR > marketEnd ? start + HOUR : marketEnd) + 60n);
    await this.publishAll();
    await this.broadcastAll();
    const spot = (await this.core.read('ComputePriceIndex').read.latest([m.key])).value;
    this.log(`  the next hour traded at ${price(plan.moved.level)} (${plan.moved.trades.length} fills, simulated): ${m.label} index value ${price(spot)}`);
    await this.report(sold, seller.address, plan.deliveredBps);
    await this.settleAll(sold, sold);
    const settled = await exchange.read.positionOf([sold, seller.address]);
    this.log(
      `  ${seller.name}: ${settled.deliveredBps / 100}% delivered, imbalance ${money(settled.imbalance)} at ${price(spot)} ` +
        `(collateral ${money(settled.collateralSlashed)}, AssuranceVault ${money(settled.vaultCovered)})`,
    );
    const token = this.core.read('CapacityToken');
    for (const r of plan.redeemers) {
      const a = this.acct(r);
      const units = await token.read.balanceOf([a.address, sold]);
      if (units === 0n) continue;
      const before = await this.usdcOf(a.address);
      await this.core.tx(`${a.name} redeems ${units} units of series ${sold}`, () => this.core.as('CapacityExchange', a.account).write.redeem([sold, units]));
      this.log(`  ${a.name} redeemed ${units} units for ${money((await this.usdcOf(a.address)) - before)}`);
    }

    // the next hour ends: its sellers delivered in full (simulated)
    await this.warp(start + 2n * HOUR + 60n);
    await this.publishAll();
    await this.broadcastAll();
    const sellers = await exchange.read.sellersOf([next]);
    for (const s of sellers) await this.report(next, s, 10_000);
    await this.settleAll(next, next);
    this.log(`  series ${next}: ${sellers.length} sellers reported at 100% (simulated) and settled`);
    this.ran.push('2b assurance cover');
  }

  // ── step 3 ──

  /** Commitment desk: the printed set (one SUFFICIENT slice point), then one slice per open state. */
  async stepDesk(): Promise<void> {
    this.heading(`Step 3 · commitment desk: ${SLICE_INSTRUMENT_NAME} slices`);
    const deskR = this.core.read('CommitmentDesk');
    if (this.live) {
      // a finished earlier run leaves a whole set of slices past Intake: skip; an interrupted run leaves
      // fewer, so a re-run seeds a complete set (the interrupted run's slices stay as they are)
      const count = await deskR.read.sliceCount();
      let pastIntake = 0;
      for (let id = 1n; id <= count; id++) if ((await deskR.read.getSlice([id])).state !== SliceState.Intake) pastIntake++;
      // a complete set leaves every slice whose target is past Intake there (the Intake slice stays put)
      const expectedPastIntake = SLICES.filter((plan) => plan.target !== 'Intake').length;
      if (pastIntake >= expectedPastIntake) {
        this.skipped.push('3 desk: slices already exist on this deployment');
        this.log('  skipped: slices already exist on this deployment');
        return;
      }
    }
    const instrument = instrumentId(SLICE_INSTRUMENT_NAME);
    const authority = this.acct(IDX.consentAuthority);
    const configured = await deskR.read.consentAuthority([instrument]);
    if (getAddress(configured) !== authority.address) {
      throw new Error(`the desk's consent authority for ${SLICE_INSTRUMENT_NAME} is ${configured}, not the demo key ${authority.address}`);
    }
    const domain = commitmentDeskDomain(this.core.chainId, this.core.address('CommitmentDesk'));
    const describe = async (id: bigint): Promise<void> => {
      const s = await deskR.read.getSlice([id]);
      const buyer = s.buyer !== zeroAddress ? ` (buyer ${this.nameOf(s.buyer)})` : '';
      this.log(`  slice ${id}: ${SLICE_STATE_LABELS[s.state as SliceState]}, ${SALE_MODE_LABELS[s.mode as SaleMode]} mode, seller ${this.nameOf(s.seller)}${buyer}`);
    };
    // the printed set: every slice executed first, then all settled inside one index period, so their
    // five prints make one SUFFICIENT point (five sellers and five buyers, 20% of the volume each)
    const executed: bigint[] = [];
    for (const plan of PRINTED_SLICES) executed.push(await this.slice(plan, authority, domain, false));
    this.slicePeriod = await this.samePeriod(executed.length);
    const asOps = this.core.as('CommitmentDesk', this.ops.account);
    for (const id of executed) {
      await this.core.tx(`settle slice ${id}`, () => asOps.write.settle([id]));
      await describe(id);
    }
    for (const plan of OPEN_SLICES) await describe(await this.slice(plan, authority, domain, true));
    this.ran.push('3 desk');
  }

  /**
   * Makes sure the next `txs` transactions land in the current index period: when it is about to end,
   * moves the clock (local devnets, live seed included) or waits (live networks) to the start of the next
   * one. Resolves to the period they will land in.
   */
  private async samePeriod(txs: number): Promise<bigint> {
    const L = await this.core.read('ComputePriceIndex').read.periodLength();
    const local = this.core.ctx.local;
    const margin = BigInt((local ? 60 : 180) + txs * 20);
    let now = await this.now();
    const end = (now / L + 1n) * L;
    if (end - now >= margin) return now / L;
    if (local && (this.cchain?.ctx.local ?? true)) {
      if (!this.time) await this.enableTimeTravel();
      await this.warp(end + 15n);
      return (await this.now()) / L;
    }
    this.log(`  waiting ${end + 15n - now} s for the next index period, so the ${txs} printed slices land in the same one`);
    while (now < end + 15n) {
      await sleep(Math.min(15_000, Number(end + 15n - now) * 1000));
      now = await this.now();
    }
    return now / L;
  }

  private nameOf(address: Address): string {
    return this.accounts.find((a) => a.address === getAddress(address))?.name ?? address;
  }

  /** Takes one slice from intake to `plan.target` (a printed one only to Executed when `settle` is false). */
  private async slice(plan: SlicePlan, authority: DemoAccount, domain: ReturnType<typeof commitmentDeskDomain>, settle: boolean): Promise<bigint> {
    const seller = this.acct(plan.seller);
    const asSeller = this.core.as('CommitmentDesk', seller.account);
    const asOps = this.core.as('CommitmentDesk', this.ops.account);
    const region = Region.EUW;
    const terms = sliceTermsURI(plan, REGION_INFO[region].code);
    const instrument = instrumentId(SLICE_INSTRUMENT_NAME);
    const receipt = await this.core.tx(`${seller.name} opens a ${plan.units} PTU slice`, () => asSeller.write.intake([instrument, region, terms]));
    const [log] = parseEventLogs({ abi: abiOf('CommitmentDesk'), logs: receipt.logs, eventName: 'SliceIntake' });
    if (!log) throw new Error('intake: no SliceIntake event');
    const id = log.args.sliceId;
    if (plan.target === 'Intake') return id;

    const docsHash = sha256(stringToBytes(`Demo seed order form (fictional) for slice ${id}: ${terms}`));
    await this.core.tx(`attest slice ${id}`, () =>
      this.core
        .as('CommitmentDesk', this.acct(IDX.attestor).account)
        .write.attest([id, docsHash, plan.faceValue, plan.providerBilling, plan.bestAlternative]),
    );
    await this.core.tx(`clear KYB for slice ${id}`, () => asOps.write.clearKyb([id]));
    await this.core.tx(`consent precheck for slice ${id}`, () => asOps.write.precheckConsent([id]));
    const now = await this.now();
    const transferBy = now + DESK_DAYS.transferBy * DAY;
    await this.core.tx(`list slice ${id} at ${money(plan.askPrice)}`, () => asSeller.write.list([id, plan.askPrice, plan.mode, transferBy]));
    if (plan.target === 'Listed') return id;

    const buyer = this.acct(plan.buyer!);
    if (!(await this.core.read('CommitmentDesk').read.kybCleared([buyer.address]))) {
      await this.core.tx(`clear KYB for ${buyer.name}`, () => asOps.write.setKyb([buyer.address, true]));
    }
    await this.core.tx(`${buyer.name} matches slice ${id}`, () => this.core.as('CommitmentDesk', buyer.account).write.matchSlice([id]));
    const letter = sha256(stringToBytes(`Demo seed consent request (fictional) for slice ${id}`));
    await this.core.tx(`request consent for slice ${id}`, () => asOps.write.requestConsent([id, letter]));
    if (plan.target === 'ConsentRequested') return id;

    const approve = plan.target !== 'Refused';
    const deadline = now + DESK_DAYS.consentDeadline * DAY;
    const consent = await signConsent(authority.account, domain, { sliceId: id, seller: seller.address, buyer: buyer.address, approve, deadline });
    await this.core.tx(`${approve ? 'consent to' : 'refuse'} slice ${id}`, () => asOps.write.submitConsent([id, approve, deadline, consent]));
    if (!approve) return id;

    const executionHash = sha256(stringToBytes(`Demo seed execution confirmation (fictional) for slice ${id}: assignment, re-billing, access`));
    const execution = await signExecution(authority.account, domain, { sliceId: id, executionHash });
    await this.core.tx(`confirm execution of slice ${id}`, () => asOps.write.confirmExecution([id, executionHash, execution]));
    if (settle) await this.core.tx(`settle slice ${id}`, () => asOps.write.settle([id]));
    return id;
  }

  // ── step 4 ──

  /** History: HISTORY_PERIODS index periods of every DGT key, published, reported and settled. */
  async stepHistory(): Promise<void> {
    this.heading(`Step 4 · history: ${HISTORY_PERIODS} index periods of ${HISTORY_MARKETS.map((m) => m.label).join(', ')}`);
    const topped = await this.topUpCollateral();
    if (topped > 0) this.log(`  collateral: ${topped} providers topped up after steps 2 and 2b`);
    const index = this.core.read('ComputePriceIndex');
    const L = await index.read.periodLength();
    const P0 = (await this.now()) / L + 1n;
    this.history = { firstPeriod: P0, periods: HISTORY_PERIODS };
    const firstSeries = (await this.core.read('CapacityToken').read.seriesCount()) + 1n;
    let lastEnd = 0n;
    let released = 0;
    for (let k = 0; k < HISTORY_PERIODS; k++) {
      const periodStart = (P0 + BigInt(k)) * L;
      await this.warp(periodStart + 60n);
      await this.publishAll();
      if (k === JUMP_PERIOD + 1) for (const m of HISTORY_MARKETS) if (await this.releaseHold(m.key, P0 + BigInt(JUMP_PERIOD))) released++;
      await this.broadcastAll();
      const start = (periodStart / HOUR + 1n) * HOUR;
      const end = start + HOUR;
      lastEnd = end;
      let trades = 0;
      for (const m of HISTORY_MARKETS) {
        const plan = historyPeriod(m, k);
        const id = await this.series(m, DeliveryWindow.H, start, end);
        const askIds = new Map<number, bigint>();
        for (const a of plan.asks) askIds.set(a.seller, await this.ask(a.seller, id, a.price, a.lots));
        for (const t of plan.trades) await this.buy(t.buyer, askIds.get(t.seller)!, t.lots);
        trades += plan.trades.length;
      }
      this.log(`  period ${P0 + BigInt(k)} (${iso(periodStart)}): ${trades} trades`);
    }
    const after = lastEnd > (P0 + BigInt(HISTORY_PERIODS)) * L ? lastEnd : (P0 + BigInt(HISTORY_PERIODS)) * L;
    await this.warp(after + 60n);
    await this.publishAll();
    for (const m of HISTORY_MARKETS) if (await this.releaseHold(m.key, P0 + BigInt(JUMP_PERIOD))) released++;
    await this.broadcastAll();
    for (const m of HISTORY_MARKETS) {
      const points = await Promise.all(
        Array.from({ length: HISTORY_PERIODS }, (_, k) => index.read.pointAt([m.key, P0 + BigInt(k)])),
      );
      this.log(`  ${m.label}: ${points.map((p) => `${formatUnits(p.value, 6)}${p.flags & IndexFlag.SUFFICIENT ? '' : '*'}`).join(' · ')}`);
    }
    this.log(`  (* = not the period's own VWAP: carried or held); outlier holds released by Ops: ${released}`);

    const lastSeries = await this.core.read('CapacityToken').read.seriesCount();
    let reports = 0;
    for (let id = firstSeries; id <= lastSeries; id++) {
      for (const seller of await this.core.read('CapacityExchange').read.sellersOf([id])) if (await this.report(id, seller, 10_000)) reports++;
    }
    const settled = await this.settleAll(firstSeries, lastSeries);
    this.log(`  delivery: ${reports} reports at 100% (simulated), ${settled} positions settled`);
    this.ran.push('4 history');
  }

  // ── step 5 ──

  async stepOpenMarket(): Promise<void> {
    this.heading('Step 5 · open market: the next 3 hourly series and tomorrow for each key');
    const token = this.core.read('CapacityToken');
    if (this.live && (await token.read.seriesCount()) > 0n) {
      this.skipped.push('5 open market: series already exist on this deployment');
      this.log('  skipped: series already exist on this deployment');
      return;
    }
    const topped = await this.topUpCollateral();
    if (topped > 0) this.log(`  collateral: ${topped} providers topped up`);
    const now = await this.now();
    const lead = this.live ? LISTING_LEAD.live : LISTING_LEAD.local;
    const h1 = ((now + lead) / HOUR + 1n) * HOUR;
    let d = nextWindow(DeliveryWindow.D, now);
    if (d.start < now + lead) d = nextWindow(DeliveryWindow.D, d.start);
    const windows: Record<OpenSlot, { window: number; start: bigint; end: bigint }> = {
      H1: { window: DeliveryWindow.H, start: h1, end: h1 + HOUR },
      H2: { window: DeliveryWindow.H, start: h1 + HOUR, end: h1 + 2n * HOUR },
      H3: { window: DeliveryWindow.H, start: h1 + 2n * HOUR, end: h1 + 3n * HOUR },
      D: { window: DeliveryWindow.D, start: d.start, end: d.end },
    };
    for (const m of OPEN_MARKETS) {
      const ids = {} as Record<OpenSlot, bigint>;
      for (const slot of ['H1', 'H2', 'H3', 'D'] as const) ids[slot] = await this.series(m, windows[slot].window, windows[slot].start, windows[slot].end);
      const orderIds: bigint[] = [];
      for (const o of OPEN_ORDERS) {
        const p = m.level + o.ticks * m.tick;
        orderIds.push(
          o.side === 'ask'
            ? await this.ask(m.makers[o.who % m.makers.length]!, ids[o.slot], p, o.lots)
            : await this.bid(m.buyers[o.who % m.buyers.length]!, ids[o.slot], p, o.lots),
        );
      }
      for (const f of OPEN_FILLS) await this.buy(m.buyers[f.buyer]!, orderIds[f.order]!, f.lots);
      let resale = '';
      if (m.label === RESALE.market) {
        const fill = OPEN_FILLS.find((f) => f.slot === RESALE.slot)!;
        const holder = this.acct(m.buyers[fill.buyer]!);
        const tokenW = this.core.as('CapacityToken', holder.account);
        const exchange = this.core.address('CapacityExchange');
        if (!(await token.read.isApprovedForAll([holder.address, exchange]))) {
          await this.core.tx(`${holder.name} approves the exchange for its units`, () => tokenW.write.setApprovalForAll([exchange, true]));
        }
        await this.ask(holder.index, ids[RESALE.slot], m.level + RESALE.ticks * m.tick, RESALE.lots, Source.Resale);
        resale = `, resale ask by ${holder.name}`;
      }
      this.log(
        `  ${m.label}: series ${ids.H1}–${ids.H3} (${iso(windows.H1.start)} on) and ${ids.D} (${iso(windows.D.start)}), ` +
          `${OPEN_ORDERS.length} orders, ${OPEN_FILLS.length} fills${resale}`,
      );
    }
    this.ran.push('5 open market');
  }

  // ── summary ──

  async summarize(started: number): Promise<SeedReport> {
    const exchange = this.core.read('CapacityExchange');
    const token = this.core.read('CapacityToken');
    const index = this.core.read('ComputePriceIndex');
    const vault = this.core.read('AssuranceVault');
    const desk = this.core.read('CommitmentDesk');
    const accounts: AccountLine[] = [];
    for (const a of this.accounts) {
      const line: AccountLine = { index: a.index, name: a.name, address: a.address, usdc: await this.usdcOf(a.address) };
      if (PROVIDERS.some((p) => p.index === a.index)) {
        const [deposited, required] = await exchange.read.collateralOf([a.address]);
        accounts.push({ ...line, collateral: { deposited, required } });
      } else accounts.push(line);
    }
    const now = await this.now();
    const count = await token.read.seriesCount();
    let finalized = 0;
    let upcoming = 0;
    let activeOrders = 0;
    for (let id = 1n; id <= count; id++) {
      const [book, series, active] = await Promise.all([exchange.read.seriesBook([id]), token.read.getSeries([id]), exchange.read.activeOrderCount([id])]);
      if (book.finalized) finalized++;
      if (series.start > now) upcoming++;
      activeOrders += Number(active);
    }
    const indexLines: IndexLine[] = [];
    for (const key of await index.read.keys()) {
      const info = await index.read.keyInfo([key]);
      const latest = await index.read.latest([key]);
      indexLines.push({
        label: await this.label(key),
        published: Number(info.publishedCount),
        latestPeriod: latest.period,
        value: latest.value,
        flags: decodeIndexFlags(latest.flags).map((f) => f.name),
      });
    }
    const deskStates: Record<string, number> = {};
    const slices = await desk.read.sliceCount();
    for (let id = 1n; id <= slices; id++) {
      const s = await desk.read.getSlice([id]);
      const label = SLICE_STATE_LABELS[s.state as SliceState];
      deskStates[label] = (deskStates[label] ?? 0) + 1;
    }
    let mirror: SeedReport['mirror'];
    if (this.cchain?.has('IndexMirror')) {
      const m = this.cchain.read('IndexMirror');
      const keys = await index.read.keys();
      let current = 0;
      for (const key of keys) {
        const [l1, c] = await Promise.all([index.read.latest([key]), m.read.latest([key])]);
        if (c.period === l1.period && c.publishedAt === l1.publishedAt) current++;
      }
      mirror = { chainId: this.cchain.chainId, keys: keys.length, current };
    }
    const stats = [this.core.ctx.stats, ...(this.cchain ? [this.cchain.ctx.stats] : [])];
    return {
      chainId: this.core.chainId,
      mode: this.core.doc.mode,
      live: this.live,
      ran: [...this.ran],
      skipped: [...this.skipped],
      accounts,
      series: { total: Number(count), finalized, upcoming, activeOrders },
      index: indexLines,
      vault: {
        totalAssets: await vault.read.totalAssets(),
        totalLevies: await vault.read.totalLevies(),
        totalCovered: await vault.read.totalCovered(),
        lpShares: await vault.read.balanceOf([this.acct(IDX.lp).address]),
      },
      desk: deskStates,
      ...(this.history ? { history: { ...this.history } } : {}),
      ...(this.slicePeriod !== undefined ? { slicePeriod: this.slicePeriod } : {}),
      ...(mirror ? { mirror } : {}),
      chainTime: now,
      wallTime: BigInt(Math.floor(Date.now() / 1000)),
      txs: stats.reduce((s, x) => s + x.txs, 0),
      gasUsed: stats.reduce((s, x) => s + x.gasUsed, 0n),
      seconds: (Date.now() - started) / 1000,
    };
  }
}

/** Prints the end-of-seed summary tables. */
export function printSeedReport(r: SeedReport, log: (line: string) => void = (l) => console.log(l)): void {
  log('');
  log(`Seed summary · chain ${r.chainId} (${r.mode}${r.live ? ', live' : ''})`);
  log(`  steps run: ${r.ran.length > 0 ? r.ran.join(', ') : 'none'}${r.skipped.length > 0 ? ` · skipped: ${r.skipped.join('; ')}` : ''}`);
  log('');
  for (const line of table(
    ['#', 'Account', 'Address', 'USDC', 'Collateral', 'Required'],
    r.accounts.map((a) => [
      String(a.index),
      a.name,
      a.address,
      money(a.usdc),
      a.collateral ? money(a.collateral.deposited) : '',
      a.collateral ? money(a.collateral.required) : '',
    ]),
    [0, 3, 4, 5],
  ))
    log(`  ${line}`);
  log('');
  for (const line of table(
    ['Index key', 'Points', 'Latest period', 'Value', 'Flags'],
    r.index.map((i) => [i.label, String(i.published), String(i.latestPeriod), i.value > 0n ? formatUnits(i.value, 6) : '—', i.flags.join(' | ') || '—']),
    [1, 2, 3],
  ))
    log(`  ${line}`);
  log('');
  log(`  Series: ${r.series.total} listed, ${r.series.finalized} finalized, ${r.series.upcoming} not started; ${r.series.activeOrders} resting orders`);
  log(
    `  AssuranceVault: ${money(r.vault.totalAssets)} assets, ${money(r.vault.totalLevies)} levies, ${money(r.vault.totalCovered)} covered; ` +
      `LP shares ${formatUnits(r.vault.lpShares, 12)}`,
  );
  log(`  Desk slices: ${Object.entries(r.desk).map(([s, n]) => `${s} ${n}`).join(' · ') || 'none'}`);
  if (r.mirror) log(`  IndexMirror on chain ${r.mirror.chainId}: ${r.mirror.current} of ${r.mirror.keys} keys hold the T&E L1's newest point`);
  const drift = Number(r.chainTime - r.wallTime);
  log(
    `  Chain time ${iso(r.chainTime)} · wall clock ${iso(r.wallTime)}` +
      (Math.abs(drift) >= 60 ? ` (chain ${drift > 0 ? 'ahead' : 'behind'} by ${(Math.abs(drift) / 3600).toFixed(1)} h)` : ''),
  );
  log(`  ${r.txs} transactions, ${r.gasUsed.toLocaleString('en-US')} gas, ${r.seconds.toFixed(1)} s`);
}

function icmLink(core: Deployment, cchain: Deployment): IcmLink {
  if (!core.icm || !cchain.icm) throw new Error('l1 deployments must record icm on both chains');
  return {
    mock: core.mode === 'multichain-local',
    coreMessenger: core.icm.messenger,
    cchainMessenger: cchain.icm.messenger,
    coreID: core.icm.blockchainID,
    cchainID: cchain.icm.blockchainID,
  };
}

/** Runs the seed against deployed contracts. */
export async function runSeed(opts: SeedOptions): Promise<SeedReport> {
  const started = Date.now();
  const log = opts.log ?? ((line: string) => console.log(line));
  const coreDoc = opts.documents?.core ?? readDeployment(opts.core.chainId);
  const core = new Protocol(opts.core, coreDoc);
  if (!core.has('CapacityExchange')) throw new Error(`chain ${opts.core.chainId} does not host the exchange; point the seed at the T&E L1 / single chain`);
  let cchain: Protocol | undefined;
  let icm: IcmLink | undefined;
  if (coreDoc.mode !== 'single') {
    if (!opts.cchain) throw new Error(`a ${coreDoc.mode} deployment needs the C-Chain RPC as well`);
    const cDoc = opts.documents?.cchain ?? readDeployment(opts.cchain.chainId);
    cchain = new Protocol(opts.cchain, cDoc);
    icm = icmLink(coreDoc, cDoc);
  }
  const local = core.ctx.local && (cchain?.ctx.local ?? true);
  if (!opts.live && !local) {
    throw new Error(`chain ${core.chainId} is not a local devnet: the full seed builds history with time travel; run with --live for steps 1, 4 and 5`);
  }
  const accounts = demoAccounts(accountSource(local, opts.deployerKey));
  const ops = at(accounts, IDX.ops);
  if (coreDoc.accounts.ops && getAddress(coreDoc.accounts.ops) !== ops.address) {
    throw new Error(`the deployment's Ops account is ${coreDoc.accounts.ops}, but the seed's deployer is ${ops.address}; use the deployer key of this deployment`);
  }
  const seeder = new Seeder(core, cchain, icm, accounts, opts.live, log);
  log(`Seeding chain ${core.chainId} (${coreDoc.network}, ${coreDoc.mode}${opts.live ? ', live' : ''}) as ${ops.address}`);

  if (!opts.live && (await core.read('ProviderRegistry').read.providerCount()) > 0n) {
    log('Providers are already registered: this deployment is seeded. Restart the node and deploy again for a fresh seed.');
    seeder.skipped.push('all: already seeded');
  } else {
    if (!opts.live) await seeder.enableTimeTravel();
    await seeder.step1();
    if (!opts.live) {
      await seeder.stepCompletedSeries();
      await seeder.stepCoveredDefault();
    }
    await seeder.stepDesk();
    if (!opts.live) await seeder.stepHistory();
    else seeder.skipped.push('2 completed series, 2b assurance cover and 4 history: local devnets only (time travel)');
    await seeder.stepOpenMarket();
    const published = await seeder.publishAll();
    const broadcast = await seeder.broadcastAll();
    if (published + broadcast > 0) log(`\nIndex: ${published} periods published${icm ? `, ${broadcast} points mirrored to C-Chain` : ''}`);
  }
  const report = await seeder.summarize(started);
  if (opts.printSummary ?? true) printSeedReport(report, log);
  return report;
}

// ── CLI ─────────────────────────────────────────────────────────────────────────────────

/** Connects to the chains of DEPLOY_MODE as the deploy script does (RPC_URL, L1_RPC_URL, CCHAIN_RPC_URL). */
export async function seedTargetsFromEnv(argv: readonly string[]): Promise<{ core: ChainContext; cchain?: ChainContext }> {
  loadDotEnv();
  const modeRaw = argValue(argv, 'mode') ?? envString('DEPLOY_MODE') ?? 'single';
  if (!DEPLOYMENT_MODES.includes(modeRaw as DeploymentMode)) throw new Error(`unknown mode ${JSON.stringify(modeRaw)}`);
  const mode = modeRaw as DeploymentMode;
  if (mode === 'single') return { core: await connect(envUrl('RPC_URL', 'http://127.0.0.1:8545')!) };
  if (mode === 'multichain-local') {
    return { cchain: await connect(envUrl('RPC_URL', 'http://127.0.0.1:8545')!), core: await connect(envUrl('L1_RPC_URL', 'http://127.0.0.1:8546')!) };
  }
  const c = envUrl('CCHAIN_RPC_URL');
  const l1 = envUrl('L1_RPC_URL');
  if (!c || !l1) throw new Error('l1 mode needs CCHAIN_RPC_URL and L1_RPC_URL');
  return { cchain: await connect(c), core: await connect(l1) };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2).filter((a) => a !== '--');
  const unknown = argv.filter((a, i) => !['--live', '--mode'].includes(a.split('=')[0]!) && argv[i - 1] !== '--mode');
  if (unknown.length > 0) throw new Error(`unknown argument ${unknown[0]} (use --live, --mode <single|l1|multichain-local>)`);
  const targets = await seedTargetsFromEnv(argv);
  const deployerKey = envString('DEPLOYER_KEY');
  await runSeed({ ...targets, live: hasFlag(argv, 'live'), ...(deployerKey !== undefined ? { deployerKey } : {}) });
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().then(
    () => process.exit(0),
    (error: unknown) => {
      console.error(`seed: ${error instanceof Error && error.name === 'ScriptTxError' ? error.message : errorSummary(error)}`);
      process.exit(1);
    },
  );
}
