/**
 * One pass of upkeep for a live testnet deployment, run hourly by .github/workflows/fuji-keeper.yml
 * (`pnpm --filter @tne/contracts keeper:fuji`), then exit:
 *
 *  1. index: publishes every ended period of every key, in sequence (at most KEEPER_MAX_PUBLISH per run);
 *     l1 deployments also broadcast the newest points to the C-Chain mirror (the ICM relayer delivers).
 *  2. reports: a seller of an ended series without an on-chain report gets one when the gateway
 *     (GATEWAY_URL) holds its delivery evidence and enough attestor signatures, counting ATTESTOR_KEY's.
 *     The keeper checks the evidence bytes against the report and the chain before it co-signs, including
 *     that the spot follows the attestor rule (SPEC §5.1: an index value of the key, else the seller's
 *     VWAP), and it never signs a window nobody measured: those sellers settle by the report grace.
 *  3. settlement: through SettlementKeeper, sellers with a report at once and the others once the report
 *     grace is over (as full delivery, recorded as settled without a report).
 *  4. listing: the next KEEPER_HOURS_AHEAD hourly series and tomorrow's daily series of every DGT key the
 *     deployment publishes, where missing; warns about a key without a reference price on the exchange
 *     (primary orders on it revert NoReferencePrice).
 *  5. activity (`--activity` or KEEPER_ACTIVITY=1): simulated trades between the SPEC §9 demo accounts
 *     (derived from DEPLOYER_KEY) so the current index period of every KEEPER_ACTIVITY_KEYS key ends
 *     SUFFICIENT; the same engine as the market simulator (lib/activityRunner.ts), with the fewest
 *     transactions that do it. Skipped with a warning while Ops holds less native gas than
 *     KEEPER_ACTIVITY_MIN_AVAX (and than five runs for those keys at the current gas price); prints the
 *     gas it used.
 *
 * A run with nothing due (the period already published, listed, settled and SUFFICIENT) sends no
 * transaction, so running twice an hour costs nothing extra. Measured on a local chain per hourly index
 * period: publishing the five keys and listing the next hourly series of the four DGT keys about 1.1
 * million gas (UPKEEP_GAS_PER_PERIOD), and each activity key about 4 to 4.6 million more: its trades and
 * the settlement of the positions they create (ACTIVITY_GAS_PER_KEY budgets 4.5 million). Each run prints
 * what it used and what a day costs at the current gas price, and in GitHub Actions writes it to the job
 * summary.
 *
 * Env: RPC_URL; DEPLOYER_KEY (Ops: lists series; pays gas unless KEEPER_KEY is set; on local devnets dev
 * account #0 stands in); optional KEEPER_KEY, ATTESTOR_KEY, GATEWAY_URL (gateway HTTP base URL),
 * KEEPER_HOURS_AHEAD (2), KEEPER_MAX_PUBLISH (120), KEEPER_SETTLE_BATCH (20), KEEPER_ACTIVITY (off),
 * KEEPER_ACTIVITY_KEYS (DGT.G1.USE.D2,DGT.G2.EUW.D2; `all` for the four DGT keys), KEEPER_ACTIVITY_LOTS (1),
 * KEEPER_ACTIVITY_MIN_AVAX (0.05), KEEPER_ACTIVITY_SEED (tne-fuji), KEEPER_DEPTH_ORDERS (0: resting demo asks
 * and bids kept on the next hourly series of each activity key), KEEPER_DEPTH_SERIES (2), DEPLOYMENTS_FILE (default
 * packages/sdk/deployments/<chainId>.json).
 * `--dry-run` reports what is due without sending transactions. Exits with code 1 when any action failed.
 */
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatEther, formatUnits, getAddress, isAddress, keccak256, parseEther, type Address, type Hex, type LocalAccount } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { accountSource, demoAccounts, parsePrivateKey, type DemoAccount } from './lib/accounts.js';
import { selectMarkets } from './lib/activity.js';
import { FUJI_ACTIVITY_DEFAULTS, MarketActivity, formatActivityPass, formatNative, type ActivityConfig } from './lib/activityRunner.js';
import { chainNow, connect, errorSummary, type ChainContext } from './lib/chain.js';
import { INDEX_KEYS } from './lib/deployAll.js';
import { explorerFor, readDeployment } from './lib/deployments.js';
import { envBool, envString, envUrl, hasFlag, loadDotEnv } from './lib/env.js';
import { Protocol } from './lib/protocol.js';
import { broadcastLatest, keyLabelOf, publishPending, settleDue } from './lib/upkeep.js';
import {
  DeliveryWindow,
  IndexFlag,
  Roles,
  devAccount,
  deliveryOracleDomain,
  nextWindow,
  orderSignaturesBySigner,
  parseKeyLabel,
  recoverDeliveryReportSigner,
  seriesTicker,
  signDeliveryReport,
  vwap,
  type DeliveryReport,
  type Deployment,
  type SignerSignature,
} from './lib/sdk.js';

const HOUR = 3_600n;
/** Minimum time between a listing transaction and the start of the series it lists. */
const LISTING_LEAD = 5n * 60n;
/** Newest series scanned for reports each run; older ones settle by the grace path. */
const REPORT_SCAN = 500n;
/** Series read per round trip while scanning (the HTTP transport batches concurrent calls). */
const SCAN_CHUNK = 100n;
const FETCH_TIMEOUT_MS = 15_000;
/** A spot taken from the index must be the value of one of the key's newest this many published points. */
const SPOT_LOOKBACK_PERIODS = 48n;
/** Below this native balance the keeper warns that it needs a top-up. */
const LOW_BALANCE = parseEther('0.2');
/**
 * The keys the activity step keeps SUFFICIENT unless KEEPER_ACTIVITY_KEYS says otherwise: the two the app
 * features most, DGT.G1.USE.D2 (the headline key, first on the Overview) and DGT.G2.EUW.D2 (the key the
 * Index page and the demo script show). Every key costs about the same, so two keys cost half of four.
 */
export const FUJI_ACTIVITY_KEYS: readonly string[] = ['DGT.G1.USE.D2', 'DGT.G2.EUW.D2'];
/** Below this native balance of Ops (KEEPER_ACTIVITY_MIN_AVAX unset) the activity step is skipped. */
export const DEFAULT_ACTIVITY_MIN_AVAX = '0.05';
/**
 * Gas one activity key costs per index period at most, with headroom: its five to seven trades (3.4 to 4.1
 * million measured on a local chain) and the settlement of the positions they create (about 0.6 million).
 */
export const ACTIVITY_GAS_PER_KEY = 4_500_000n;
/** Gas one activity run uses at most with all four DGT keys. */
export const ACTIVITY_GAS_PER_RUN = 4n * ACTIVITY_GAS_PER_KEY;
/** Gas the rest of a pass costs per index period: publishing five keys, listing four hourly series (measured). */
export const UPKEEP_GAS_PER_PERIOD = 1_100_000n;

/** Gas the keeper spends in a day (24 hourly index periods) with `activityKeys` keys kept SUFFICIENT. */
export const keeperGasPerDay = (activityKeys: number): bigint => 24n * (UPKEEP_GAS_PER_PERIOD + BigInt(activityKeys) * ACTIVITY_GAS_PER_KEY);

/** The activity step (5): simulated trades between the demo accounts. */
export interface KeeperActivityOptions {
  /** The SPEC §9 demo accounts (from DEPLOYER_KEY; Ops, #0, sends their gas). */
  readonly accounts: readonly DemoAccount[];
  readonly config: ActivityConfig;
  /** Skip the step while Ops holds less native gas than this (and than five runs at the current gas price). */
  readonly minNative: bigint;
}

export interface KeeperOptions {
  readonly ctx: ChainContext;
  /** The deployment document; read from packages/sdk/deployments when omitted. */
  readonly deployment?: Deployment;
  /** Ops: lists series (needs LISTER_ROLE on CapacityToken). */
  readonly ops: LocalAccount;
  /** Sends publication, report and settlement transactions (default: Ops). */
  readonly keeper?: LocalAccount;
  /** Co-signs verified gateway reports when it is an active oracle attestor. */
  readonly attestor?: LocalAccount;
  /** Gateway HTTP base URL, e.g. https://gateway.example/ */
  readonly gatewayUrl?: string;
  readonly hoursAhead?: number;
  readonly maxPublish?: number;
  readonly settleBatch?: number;
  /** Step 5, off when omitted. */
  readonly activity?: KeeperActivityOptions;
  readonly dryRun?: boolean;
  readonly log?: (line: string) => void;
}

/** What the activity step did (undefined when it is off). */
export interface KeeperActivityResult {
  /** Trades sent (planned, on a dry run) over all keys. */
  readonly trades: number;
  /** Keys whose current period is (or, on a dry run, would be) SUFFICIENT after the step. */
  readonly sufficient: readonly string[];
  readonly txs: number;
  readonly gasUsed: bigint;
  /** Native fees paid, wei. */
  readonly fees: bigint;
  /** Why the step did not run. */
  readonly skipped?: string;
}

export interface KeeperResult {
  readonly published: number;
  /** Ended periods still unpublished after this run (all of them on a dry run). */
  readonly publishBacklog: number;
  readonly broadcast: number;
  readonly reports: number;
  readonly settled: number;
  /** Positions due for settlement (dry run only). */
  readonly settleDue: number;
  /** Tickers listed (dry run: that would be listed). */
  readonly listed: readonly string[];
  readonly activity?: KeeperActivityResult;
  readonly failures: readonly string[];
}

/** A gateway report checked against its evidence and the chain, with the valid signatures it carries. */
export interface VerifiedReport {
  readonly report: DeliveryReport;
  readonly signatures: readonly SignerSignature[];
}

interface GatewayReportState {
  readonly version?: unknown;
  readonly chainId?: unknown;
  readonly oracle?: unknown;
  readonly report?: {
    readonly seriesId?: unknown;
    readonly seller?: unknown;
    readonly deliveredBps?: unknown;
    readonly spotPrice?: unknown;
    readonly servedDTok?: unknown;
    readonly evidenceHash?: unknown;
  };
  readonly signatures?: readonly { readonly signer?: unknown; readonly signature?: unknown }[];
}

interface GatewayEvidence {
  readonly kind?: unknown;
  readonly chainId?: unknown;
  readonly deliveryOracle?: unknown;
  readonly series?: { readonly id?: unknown; readonly end?: unknown };
  readonly seller?: unknown;
  readonly position?: { readonly lots?: unknown };
  readonly deliveredBps?: unknown;
  readonly servedDTok?: unknown;
  readonly spot?: { readonly price?: unknown; readonly source?: unknown };
}

const sameAddress = (a: unknown, b: Address): boolean => typeof a === 'string' && isAddress(a, { strict: false }) && getAddress(a) === b;
const isDecimal = (v: unknown): v is string => typeof v === 'string' && /^\d{1,78}$/.test(v);
const isHex32 = (v: unknown): v is Hex => typeof v === 'string' && /^0x[0-9a-fA-F]{64}$/.test(v);

async function fetchBytes(url: string): Promise<{ status: number; bytes: Uint8Array }> {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: 'application/json' } });
  return { status: res.status, bytes: new Uint8Array(await res.arrayBuffer()) };
}

function parseJson<T>(bytes: Uint8Array, what: string): T {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as T;
  } catch {
    throw new Error(`the gateway ${what} is not JSON`);
  }
}

/**
 * The gateway's report for (seriesId, seller), verified: the evidence bundle hashes to the report's
 * evidenceHash, evidence and report agree on deliveredBps, servedDTok and the spot price, and both name
 * this chain, this oracle, this series (and its end) and the seller's on-chain position; the spot follows
 * the attestor rule (spotFollowsRule). Only signatures of active oracle attestors over exactly this report
 * are kept. When nothing is usable, the result is the reason.
 */
export async function verifiedGatewayReport(p: Protocol, gatewayUrl: string, seriesId: bigint, seller: Address): Promise<VerifiedReport | string> {
  const base = gatewayUrl.replace(/\/+$/, '');
  const stateRes = await fetchBytes(`${base}/v1/evidence/${seriesId}/${seller}/report`);
  if (stateRes.status === 404) return 'the gateway holds no report';
  if (stateRes.status !== 200) return `the gateway report request answered HTTP ${stateRes.status}`;
  const state = parseJson<GatewayReportState>(stateRes.bytes, 'report');
  const oracle = p.address('DeliveryOracle');
  const r = state.report;
  if (state.version !== 1 || state.chainId !== p.chainId || !sameAddress(state.oracle, oracle)) return 'the gateway report belongs to another deployment';
  if (!r || !isDecimal(r.seriesId) || BigInt(r.seriesId) !== seriesId || !sameAddress(r.seller, seller)) return 'the gateway report names another position';
  if (typeof r.deliveredBps !== 'number' || !Number.isInteger(r.deliveredBps) || r.deliveredBps < 0 || r.deliveredBps > 10_000) return 'the gateway report has an invalid deliveredBps';
  if (!isDecimal(r.spotPrice) || !isDecimal(r.servedDTok) || !isHex32(r.evidenceHash)) return 'the gateway report is malformed';

  const evidenceRes = await fetchBytes(`${base}/v1/evidence/${seriesId}/${seller}`);
  if (evidenceRes.status !== 200) return `the gateway evidence request answered HTTP ${evidenceRes.status}`;
  if (keccak256(evidenceRes.bytes) !== r.evidenceHash.toLowerCase()) return 'the evidence bundle does not hash to the report evidenceHash';
  const e = parseJson<GatewayEvidence>(evidenceRes.bytes, 'evidence');
  const [series, position] = await Promise.all([
    p.read('CapacityToken').read.getSeries([seriesId]),
    p.read('CapacityExchange').read.positionOf([seriesId, seller]),
  ]);
  const agrees =
    e.kind === 'tne.delivery-evidence' &&
    e.chainId === p.chainId &&
    sameAddress(e.deliveryOracle, oracle) &&
    e.series?.id === seriesId.toString() &&
    e.series.end === series.end.toString() &&
    sameAddress(e.seller, seller) &&
    e.position?.lots === position.lots.toString() &&
    e.deliveredBps === r.deliveredBps &&
    e.servedDTok === r.servedDTok &&
    e.spot?.price === r.spotPrice;
  if (!agrees) return 'the evidence bundle does not match the report or the chain';
  const spotProblem = await spotFollowsRule(p, series, position, BigInt(r.spotPrice), e.spot?.source);
  if (spotProblem !== undefined) return spotProblem;

  const report: DeliveryReport = {
    seriesId,
    seller,
    deliveredBps: r.deliveredBps,
    spotPrice: BigInt(r.spotPrice),
    servedDTok: BigInt(r.servedDTok),
    evidenceHash: r.evidenceHash.toLowerCase() as Hex,
  };
  const domain = deliveryOracleDomain(p.chainId, oracle);
  const oracleRead = p.read('DeliveryOracle');
  const signatures: SignerSignature[] = [];
  for (const s of state.signatures ?? []) {
    if (typeof s.signer !== 'string' || !isAddress(s.signer, { strict: false }) || typeof s.signature !== 'string') continue;
    const signer = getAddress(s.signer);
    if (signatures.some((x) => x.signer === signer)) continue;
    const recovered = await recoverDeliveryReportSigner(domain, report, s.signature as Hex).catch(() => undefined);
    if (recovered !== signer || !(await oracleRead.read.isAttestor([signer]))) continue;
    signatures.push({ signer, signature: s.signature as Hex });
  }
  return { report, signatures };
}

/**
 * Whether a report's spot follows the attestor rule (SPEC §5.1, review S1): the key's index value, else the
 * seller's own VWAP; a single print never sets it. An index spot must be the value of one of the key's
 * newest SPOT_LOOKBACK_PERIODS published points (the gateway read `latest(key)` after the series ended), a
 * VWAP spot the seller's position VWAP. The chain cannot tell whether the key had an index value at the
 * moment the gateway priced the report, so a VWAP spot is not tested against that. Undefined when it holds,
 * else the reason.
 */
export async function spotFollowsRule(
  p: Protocol,
  series: { readonly indexKey: Hex; readonly lotDTok: bigint },
  position: { readonly notional: bigint; readonly lots: bigint },
  spot: bigint,
  source: unknown,
): Promise<string | undefined> {
  if (source === 'sellerVwap') {
    return spot === vwap(position.notional, BigInt(position.lots), series.lotDTok) ? undefined : "the report's spot is not the seller's VWAP";
  }
  if (source !== 'index') return "the report's spot is neither an index value nor the seller's VWAP";
  const index = p.read('ComputePriceIndex');
  const info = await index.read.keyInfo([series.indexKey]);
  const next = BigInt(info.firstPeriod) + BigInt(info.publishedCount);
  const first = next - BigInt(info.firstPeriod) > SPOT_LOOKBACK_PERIODS ? next - SPOT_LOOKBACK_PERIODS : BigInt(info.firstPeriod);
  if (info.publishedCount > 0n) {
    const periods = Array.from({ length: Number(next - first) }, (_, i) => first + BigInt(i));
    const points = await Promise.all(periods.map((period) => index.read.pointAt([series.indexKey, period])));
    if (spot > 0n && points.some((pt) => BigInt(pt.value) === spot)) return undefined;
  }
  return "the report's spot is not a recent index value of the key";
}

/** Series ids in [from, to] with their terms, read SCAN_CHUNK at a time. */
async function readSeries(p: Protocol, from: bigint, to: bigint) {
  const token = p.read('CapacityToken');
  const out: { id: bigint; series: Awaited<ReturnType<typeof token.read.getSeries>> }[] = [];
  for (let a = from; a <= to; a += SCAN_CHUNK) {
    const ids: bigint[] = [];
    for (let id = a; id <= to && id < a + SCAN_CHUNK; id++) ids.push(id);
    const series = await Promise.all(ids.map((id) => token.read.getSeries([id])));
    ids.forEach((id, i) => out.push({ id, series: series[i]! }));
  }
  return out;
}

/** Runs one keeper pass over the deployment of `o.ctx`'s chain. */
export async function runKeeper(o: KeeperOptions): Promise<KeeperResult> {
  const log = o.log ?? ((line: string) => console.log(line));
  const doc = o.deployment ?? readDeployment(o.ctx.chainId);
  const p = new Protocol(o.ctx, doc);
  if (!p.has('CapacityExchange')) throw new Error(`the chain ${o.ctx.chainId} deployment (${doc.network}) does not host the exchange`);
  const keeper = o.keeper ?? o.ops;
  const dry = o.dryRun ?? false;
  const failures: string[] = [];
  const label = (key: Hex): Promise<string> => keyLabelOf(p, key);
  const token = p.read('CapacityToken');
  const exchange = p.read('CapacityExchange');
  const oracle = p.read('DeliveryOracle');

  const now = await chainNow(o.ctx);
  log(`Keeper pass on chain ${o.ctx.chainId} (${doc.network}), chain time ${new Date(Number(now) * 1000).toISOString()}${dry ? ', dry run' : ''}`);
  const balance = await o.ctx.publicClient.getBalance({ address: keeper.address });
  const symbol = o.ctx.chain.nativeCurrency.symbol;
  log(`  sender ${keeper.address}: ${formatEther(balance)} ${symbol}${balance < LOW_BALANCE ? ` (low: top it up above ${formatEther(LOW_BALANCE)} ${symbol})` : ''}`);

  // 1. index
  let published = 0;
  let publishBacklog = 0;
  let broadcast = 0;
  try {
    if (dry) {
      const index = p.read('ComputePriceIndex');
      const current = await index.read.currentPeriod();
      for (const key of await index.read.keys()) {
        const info = await index.read.keyInfo([key]);
        if (info.known && info.nextPeriod < current) publishBacklog += Number(current - info.nextPeriod);
      }
      log(`  index: ${publishBacklog} ended periods to publish`);
    } else {
      const r = await publishPending(p, keeper, { max: o.maxPublish ?? 120, label });
      published = r.published;
      publishBacklog = r.remaining;
      broadcast = (await broadcastLatest(p, keeper, label)).length;
      log(
        `  index: ${published} periods published${r.remaining > 0 ? `, ${r.remaining} left for the next run` : ''}` +
          (p.has('IndexBroadcaster') ? `, ${broadcast} points sent to the C-Chain mirror` : ''),
      );
    }
  } catch (error) {
    failures.push(`index: ${errorSummary(error)}`);
  }

  // 2. reports from measured gateway evidence
  let reports = 0;
  const count = await token.read.seriesCount();
  if (o.gatewayUrl === undefined) {
    log('  reports: no GATEWAY_URL, so no measured evidence to report; sellers settle once the report grace is over');
  } else {
    try {
      const [threshold, grace] = await Promise.all([oracle.read.threshold(), exchange.read.params().then((x) => x.reportGrace)]);
      const domain = deliveryOracleDomain(p.chainId, p.address('DeliveryOracle'));
      const attestor = o.attestor && (await oracle.read.isAttestor([o.attestor.address])) ? o.attestor : undefined;
      if (o.attestor && !attestor) log(`  reports: ATTESTOR_KEY ${o.attestor.address} is not an active oracle attestor, so it does not sign`);
      const first = count > REPORT_SCAN ? count - REPORT_SCAN + 1n : 1n;
      const ended = (await readSeries(p, first, count)).filter(({ series }) => now >= series.end && now < series.end + grace);
      let waiting = 0;
      for (const { id, series } of ended) {
        const book = await exchange.read.seriesBook([id]);
        if (book.settledSellers === book.sellerCount) continue;
        for (const seller of await exchange.read.sellersOf([id])) {
          if ((await exchange.read.positionOf([id, seller])).settled) continue;
          if ((await oracle.read.getReport([id, seller]))[0]) continue;
          const what = `${seriesTicker(series)} seller ${seller}`;
          try {
            const v = await verifiedGatewayReport(p, o.gatewayUrl, id, seller);
            if (typeof v === 'string') {
              log(`  reports: ${what}: ${v}`);
              continue;
            }
            const signatures = [...v.signatures];
            if (attestor && !signatures.some((s) => s.signer === attestor.address)) {
              signatures.push({ signer: attestor.address, signature: await signDeliveryReport(attestor, domain, v.report) });
            }
            if (signatures.length < threshold) {
              waiting++;
              log(`  reports: ${what}: ${signatures.length} of ${threshold} attestor signatures, waiting for more`);
              continue;
            }
            if (dry) {
              log(`  reports: ${what}: would submit ${(v.report.deliveredBps / 100).toFixed(2)}% delivered`);
              continue;
            }
            await p.tx(`report ${what}`, () => p.as('DeliveryOracle', keeper).write.submitReport([v.report, orderSignaturesBySigner(signatures)]));
            reports++;
          } catch (error) {
            failures.push(`report ${what}: ${errorSummary(error)}`);
          }
        }
      }
      log(`  reports: ${reports} submitted${waiting > 0 ? `, ${waiting} waiting for attestor signatures` : ''}`);
    } catch (error) {
      failures.push(`reports: ${errorSummary(error)}`);
    }
  }

  // 3. settlement
  let settled = 0;
  let due = 0;
  if (count > 0n) {
    try {
      if (dry) {
        const settlement = p.read('SettlementKeeper');
        for (let a = 1n; a <= count; a += 200n) due += (await settlement.read.settleable([a, a + 199n, 1_000n]))[0].length;
        log(`  settlement: ${due} positions due`);
      } else {
        const r = await settleDue(p, keeper, 1n, count, BigInt(o.settleBatch ?? 20));
        settled = r.settled;
        for (const f of r.failures) failures.push(`settle series ${f.seriesId} seller ${f.seller}: ${f.reason}`);
        log(`  settlement: ${settled} positions settled${r.failures.length > 0 ? `, ${r.failures.length} failed` : ''}`);
      }
    } catch (error) {
      failures.push(`settlement: ${errorSummary(error)}`);
    }
  }

  // 4. listing
  const listed: string[] = [];
  try {
    if (!(await token.read.hasRole([Roles.LISTER_ROLE, o.ops.address]))) {
      throw new Error(`${o.ops.address} does not hold LISTER_ROLE on CapacityToken`);
    }
    const listNow = await chainNow(o.ctx);
    const firstHour = ((listNow + LISTING_LEAD) / HOUR + 1n) * HOUR;
    let day = nextWindow(DeliveryWindow.D, listNow);
    if (day.start < listNow + LISTING_LEAD) day = nextWindow(DeliveryWindow.D, day.start);
    const windows = [
      ...Array.from({ length: o.hoursAhead ?? 2 }, (_, i) => ({ window: DeliveryWindow.H, start: firstHour + BigInt(i) * HOUR, end: firstHour + BigInt(i + 1) * HOUR })),
      { window: DeliveryWindow.D, start: day.start, end: day.end },
    ];
    const lister = p.as('CapacityToken', o.ops);
    for (const k of INDEX_KEYS.filter((x) => x.label.startsWith('DGT.'))) {
      const t = parseKeyLabel(k.label);
      for (const w of windows) {
        const ticker = seriesTicker({ ...t, window: w.window, start: w.start });
        if ((await token.read.seriesIdOf([t.grade, t.region, t.dataClass, w.window, w.start])) !== 0n) continue;
        if (!dry) {
          try {
            await p.tx(`list ${ticker}`, () => lister.write.createSeries([t.grade, t.region, t.dataClass, w.window, w.start, w.end]));
          } catch (error) {
            failures.push(`list ${ticker}: ${errorSummary(error)}`);
            continue;
          }
        }
        listed.push(ticker);
      }
    }
    log(`  listing: ${listed.length > 0 ? `${dry ? 'would list ' : 'listed '}${listed.join(', ')}` : 'the next series are already listed'}`);
    // primary trading on a key needs the exchange's reference price: its index value, else a governance value
    for (const k of INDEX_KEYS.filter((x) => x.label.startsWith('DGT.'))) {
      if ((await exchange.read.referencePrice([k.key])) === 0n) {
        log(`  listing: WARNING ${k.label} has no reference price (no index value, none set with setReferencePrice), so its primary orders revert NoReferencePrice`);
      }
    }
  } catch (error) {
    failures.push(`listing: ${errorSummary(error)}`);
  }

  // 5. activity
  let activity: KeeperActivityResult | undefined;
  if (o.activity) {
    try {
      activity = await runActivity(p, o.activity, dry, log, failures);
    } catch (error) {
      failures.push(`activity: ${errorSummary(error)}`);
    }
  }

  for (const f of failures) log(`  FAILED ${f}`);
  log(`  ${o.ctx.stats.txs} transactions, ${o.ctx.stats.gasUsed.toLocaleString('en-US')} gas, ${formatNative(o.ctx.stats.fees)} ${symbol}`);
  return { published, publishBacklog, broadcast, reports, settled, settleDue: due, listed, ...(activity ? { activity } : {}), failures };
}

/**
 * Step 5: one pass of the demo market activity, unless Ops is low on gas. Action failures are added to
 * `failures`; a key whose period cannot be made SUFFICIENT (others' prints too large) is only reported.
 */
async function runActivity(
  p: Protocol,
  a: KeeperActivityOptions,
  dry: boolean,
  log: (line: string) => void,
  failures: string[],
): Promise<KeeperActivityResult> {
  const client = p.ctx.publicClient;
  const symbol = p.ctx.chain.nativeCurrency.symbol;
  const ops = a.accounts[0];
  if (!ops) throw new Error('no demo accounts');
  const fees = await client.estimateFeesPerGas().catch(async () => ({ maxFeePerGas: await client.getGasPrice() }));
  const unit = fees.maxFeePerGas ?? (await client.getGasPrice());
  const fiveRuns = BigInt(a.config.markets.length) * ACTIVITY_GAS_PER_KEY * unit * 5n;
  const needed = fiveRuns > a.minNative ? fiveRuns : a.minNative;
  const balance = await client.getBalance({ address: ops.address });
  if (balance < needed) {
    const skipped = `Ops ${ops.address} holds ${formatNative(balance)} ${symbol}, below the ${formatNative(needed)} ${symbol} the activity step keeps in reserve`;
    log(`  activity: WARNING skipped: ${skipped}; top it up to keep the index publishing SUFFICIENT points`);
    return { trades: 0, sufficient: [], txs: 0, gasUsed: 0n, fees: 0n, skipped };
  }
  const engine = new MarketActivity(p, a.accounts, { ...a.config, dryRun: dry }, (line) => log(`  activity: ${line}`));
  const pass = await engine.pass();
  log(`  activity: ${formatActivityPass(pass)}`);
  for (const e of pass.errors) failures.push(`activity: ${e}`);
  const sufficient = pass.keys.filter((k) => k.after !== undefined && (k.after.flags & IndexFlag.SUFFICIENT) !== 0).map((k) => k.label);
  if (!dry && pass.txs > 0) {
    log(
      `  activity: ${pass.txs} transactions, ${pass.gasUsed.toLocaleString('en-US')} gas, ${formatNative(pass.fees)} ${symbol} ` +
        `(about ${formatNative(pass.fees * 24n)} ${symbol} a day at one such run per hourly index period)`,
    );
  }
  return { trades: pass.keys.reduce((s, k) => s + k.trades, 0), sufficient, txs: pass.txs, gasUsed: pass.gasUsed, fees: pass.fees };
}

function accountFromEnv(name: string): LocalAccount | undefined {
  const raw = envString(name);
  return raw === undefined ? undefined : privateKeyToAccount(parsePrivateKey(raw, name));
}

function wholeNumber(name: string, fallback: number): number {
  const raw = envString(name);
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`${name} must be a whole number (0 or more), got ${JSON.stringify(raw)}`);
  return n;
}

function positiveInt(name: string, fallback: number): number {
  const raw = envString(name);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`${name} must be a positive whole number, got ${JSON.stringify(raw)}`);
  return n;
}

/** The activity step's options from the environment (KEEPER_ACTIVITY_*), undefined when it is off. */
export function activityFromEnv(argv: readonly string[], local: boolean): KeeperActivityOptions | undefined {
  if (!hasFlag(argv, 'activity') && !envBool('KEEPER_ACTIVITY', false)) return undefined;
  const raw = envString('KEEPER_ACTIVITY_KEYS');
  // unset: the featured keys; `all`: the four DGT keys (selectMarkets([]))
  const keys =
    raw === undefined
      ? [...FUJI_ACTIVITY_KEYS]
      : raw.toLowerCase() === 'all'
        ? []
        : raw
            .split(',')
            .map((k) => k.trim())
            .filter((k) => k !== '');
  // resting demo asks and bids on the next hourly series, so a visitor can buy on the live site
  const depthOrders = wholeNumber('KEEPER_DEPTH_ORDERS', FUJI_ACTIVITY_DEFAULTS.depthOrders);
  const minAvax = envString('KEEPER_ACTIVITY_MIN_AVAX') ?? DEFAULT_ACTIVITY_MIN_AVAX;
  if (!/^\d+(\.\d+)?$/.test(minAvax)) throw new Error(`KEEPER_ACTIVITY_MIN_AVAX must be an amount like 0.5, got ${JSON.stringify(minAvax)}`);
  return {
    accounts: demoAccounts(accountSource(local, envString('DEPLOYER_KEY'))),
    config: {
      ...FUJI_ACTIVITY_DEFAULTS,
      markets: selectMarkets(keys),
      lots: BigInt(positiveInt('KEEPER_ACTIVITY_LOTS', 1)),
      seed: envString('KEEPER_ACTIVITY_SEED') ?? FUJI_ACTIVITY_DEFAULTS.seed,
      depthOrders: depthOrders,
      depthSeries: depthOrders > 0 ? wholeNumber('KEEPER_DEPTH_SERIES', 2) : 0,
    },
    minNative: parseEther(minAvax),
  };
}

async function main(): Promise<void> {
  loadDotEnv();
  const argv = process.argv.slice(2).filter((a) => a !== '--');
  const unknown = argv.filter((a) => a !== '--dry-run' && a !== '--activity');
  if (unknown.length > 0) throw new Error(`unknown argument ${unknown[0]} (the options are --dry-run and --activity)`);
  const ctx = await connect(envUrl('RPC_URL', 'http://127.0.0.1:8545')!);
  const ops = accountFromEnv('DEPLOYER_KEY') ?? (ctx.local ? devAccount(0) : undefined);
  if (!ops) throw new Error(`set DEPLOYER_KEY: chain ${ctx.chainId} is not a local devnet`);
  const keeper = accountFromEnv('KEEPER_KEY');
  const attestor = accountFromEnv('ATTESTOR_KEY');
  const gatewayUrl = envUrl('GATEWAY_URL');
  const activity = activityFromEnv(argv, ctx.local);
  const deploymentsFile = envString('DEPLOYMENTS_FILE');
  const result = await runKeeper({
    ctx,
    ...(deploymentsFile !== undefined ? { deployment: readDeployment(ctx.chainId, deploymentsFile) } : {}),
    ops,
    ...(keeper ? { keeper } : {}),
    ...(attestor ? { attestor } : {}),
    ...(gatewayUrl !== undefined ? { gatewayUrl } : {}),
    hoursAhead: positiveInt('KEEPER_HOURS_AHEAD', 2),
    maxPublish: positiveInt('KEEPER_MAX_PUBLISH', 120),
    settleBatch: positiveInt('KEEPER_SETTLE_BATCH', 20),
    ...(activity ? { activity } : {}),
    dryRun: hasFlag(argv, 'dry-run'),
  });
  if (result.failures.length > 0) process.exitCode = 1;
  // a report only: an RPC hiccup here must not fail a pass that did its work
  await reportBudget(ctx, ops, activity, result, hasFlag(argv, 'dry-run')).catch((error: unknown) => console.log(`  budget: not read (${errorSummary(error)})`));
}

/** Logs what a day of keeper passes costs at the current gas price and how long Ops' balance lasts; adds the job summary in GitHub Actions. */
async function reportBudget(ctx: ChainContext, ops: LocalAccount, activity: KeeperActivityOptions | undefined, result: KeeperResult, dryRun: boolean): Promise<void> {
  const client = ctx.publicClient;
  const [balance, fees] = await Promise.all([client.getBalance({ address: ops.address }), client.estimateFeesPerGas().catch(() => undefined)]);
  const gasPrice = fees?.maxFeePerGas ?? (await client.getGasPrice());
  const keys = activity ? activity.config.markets.map((m) => m.label) : [];
  const budget = keeperBudget(balance, gasPrice, keys.length);
  const symbol = ctx.chain.nativeCurrency.symbol;
  const line =
    `  budget: about ${formatNative(budget.perDay)} ${symbol} a day at ${formatUnits(gasPrice, 9)} n${symbol} per gas ` +
    `(${keys.length > 0 ? `activity on ${keys.length} key${keys.length === 1 ? '' : 's'}` : 'activity off'}); ` +
    `${ops.address} holds ${formatNative(balance)} ${symbol}${budget.days !== undefined ? `, about ${budget.days.toFixed(1)} days` : ''}`;
  console.log(line);
  const summary = envString('GITHUB_STEP_SUMMARY');
  if (summary !== undefined) {
    const explorer = explorerFor(ctx.chainId);
    const who = explorer ? `[\`${ops.address}\`](${explorer}/address/${ops.address})` : `\`${ops.address}\``;
    appendFileSync(
      summary,
      [
        `### Keeper pass on chain ${ctx.chainId}${dryRun ? ' (dry run)' : ''}`,
        '',
        '| | |',
        '|---|---|',
        `| Deployer (Ops) | ${who} |`,
        `| Balance | ${formatNative(balance)} ${symbol} |`,
        `| This run | ${ctx.stats.txs} transactions, ${ctx.stats.gasUsed.toLocaleString('en-US')} gas, ${formatNative(ctx.stats.fees)} ${symbol} |`,
        `| Index | ${result.published} periods published, ${result.settled} positions settled, ${result.listed.length} series listed |`,
        `| Activity keys | ${keys.length > 0 ? keys.join(', ') : 'off'}${result.activity?.skipped ? ` (skipped: ${result.activity.skipped})` : ''} |`,
        `| A day at ${formatUnits(gasPrice, 9)} n${symbol} per gas | about ${formatNative(budget.perDay)} ${symbol} (${(Number(budget.gasPerDay) / 1e6).toFixed(0)} million gas) |`,
        `| Balance lasts | ${budget.days !== undefined ? `about ${budget.days.toFixed(1)} days` : 'indefinitely at this price'} |`,
        ...(result.failures.length > 0 ? [`| Failures | ${result.failures.length}: ${result.failures.slice(0, 3).join('; ').replace(/\|/g, '/')} |`] : []),
        '',
      ].join('\n'),
    );
  }
}

/** What the keeper costs a day at `gasPrice` with `activityKeys` keys, and how many days `balance` lasts. */
export function keeperBudget(balance: bigint, gasPrice: bigint, activityKeys: number): { gasPerDay: bigint; perDay: bigint; days: number | undefined } {
  const gasPerDay = keeperGasPerDay(activityKeys);
  const perDay = gasPerDay * gasPrice;
  return { gasPerDay, perDay, days: perDay === 0n ? undefined : Number((balance * 1000n) / perDay) / 1000 };
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().then(
    () => process.exit(process.exitCode ?? 0),
    (error: unknown) => {
      console.error(`fuji-keeper: ${errorSummary(error)}`);
      process.exit(1);
    },
  );
}
