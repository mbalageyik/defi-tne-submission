import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { network } from 'hardhat';
import { getAddress, parseEventLogs, sha256, stringToBytes, zeroHash, type Address, type LocalAccount } from 'viem';
import { configFromEnv } from '../scripts/deploy.js';
import { ACTIVITY_GAS_PER_RUN, runKeeper, spotFollowsRule, verifiedGatewayReport } from '../scripts/fuji-keeper.js';
import { IDX, demoAccounts } from '../scripts/lib/accounts.js';
import { ACTIVITY_MARKETS } from '../scripts/lib/activity.js';
import { FUJI_ACTIVITY_DEFAULTS, MarketActivity, SIM_ACTIVITY_DEFAULTS } from '../scripts/lib/activityRunner.js';
import { abiOf } from '../scripts/lib/artifacts.js';
import { chainNow, connectProvider, timeMachine, type ChainContext, type TimeMachine } from '../scripts/lib/chain.js';
import { INDEX_KEYS, SLICE_INSTRUMENT, deployAll, type DeployResult } from '../scripts/lib/deployAll.js';
import { networkName, readDeployment, toDocument, writeDeploymentFile } from '../scripts/lib/deployments.js';
import { loadDotEnv } from '../scripts/lib/env.js';
import { Protocol } from '../scripts/lib/protocol.js';
import { COMPLETED_SERIES, COVERED_DEFAULT, HISTORY_MARKETS, HISTORY_PERIODS, JUMP_PERIOD, PRINTED_SLICES, PROVIDERS, THIN_PERIOD, usd } from '../scripts/lib/seedPlan.js';
import { broadcastLatest, publishPending, settleDue } from '../scripts/lib/upkeep.js';
import { runSeed, type SeedReport } from '../scripts/seed.js';
import {
  DataClass,
  DeliveryWindow,
  Grade,
  IndexFlag,
  REPO_ROOT,
  Region,
  Roles,
  SLICE_MAIN_PATH,
  SaleMode,
  SliceState,
  Source,
  canonicalJson,
  commitmentDeskDomain,
  deliveryOracleDomain,
  deskCorridor,
  deskSettlement,
  devAccount,
  encodeProviderMetadata,
  evidenceHash,
  hasIndexFlag,
  instrumentId,
  modelDigest,
  orderSignaturesBySigner,
  previewSettlement,
  providerEntityId,
  quoteBuy,
  redeemPayout,
  seriesTicker,
  signConsent,
  signDeliveryReport,
  signExecution,
  sliceIndexKey,
  slicePricePerFace,
  type Deployment,
  type DeliveryReport,
} from '../scripts/lib/sdk.js';

/**
 * End-to-end checks of the contract scripts on Hardhat's in-process network: the deployAll wiring
 * (SPEC §4), a capacity series from purchase to redemption with exact balances, a Commitment Desk slice
 * from intake to Printed, settlement upkeep and index publication, fuji-keeper passes against a gateway
 * stub, the SPEC §9 seed (full, live and multichain-local) and the deploy configuration.
 */

const HOUR = 3_600n;
const ops = devAccount(IDX.ops);
const attestor = devAccount(IDX.attestor);
const consentAuthority = devAccount(IDX.consentAuthority);
const treasury = devAccount(IDX.treasury);

interface Fixture {
  readonly ctx: ChainContext;
  readonly p: Protocol;
  readonly result: DeployResult;
  readonly doc: Deployment;
  readonly clock: TimeMachine;
}

/** A fresh in-process Hardhat chain (31337 unless `chainId` is given). */
async function freshChain(chainId?: number): Promise<ChainContext> {
  const conn = await network.create(chainId === undefined ? undefined : { override: { chainId } });
  return connectProvider(conn.provider, `in-process Hardhat network ${chainId ?? 31337}`);
}

const deployAccounts = { attestors: [attestor.address], consentAuthority: consentAuthority.address, treasury: treasury.address };

/** deployAll in single mode on a fresh chain, as the deploy script runs it. */
async function deployFresh(): Promise<Fixture> {
  const ctx = await freshChain();
  const result = await deployAll({ core: { ctx, wallet: ctx.wallet(ops) } }, { mode: 'single', accounts: deployAccounts });
  const doc = toDocument(result, result.core, { network: networkName(ctx.chainId, true), deployedAt: new Date() });
  return { ctx, p: new Protocol(ctx, doc), result, doc, clock: await timeMachine(ctx) };
}

async function usdcOf(p: Protocol, a: Address): Promise<bigint> {
  return p.usdc().read.balanceOf([a]);
}

/** Mints test USDC (Ops holds MINTER_ROLE on MockUSDC). */
async function mint(p: Protocol, to: Address, amount: bigint): Promise<void> {
  await p.tx(`mint USDC to ${to}`, () => p.as('MockUSDC', ops).write.mint([to, amount]));
}

/** Registers SPEC §9 provider #index, qualifies it (attestor) and posts `collateral`. */
async function provider(p: Protocol, index: number, collateral: bigint): Promise<LocalAccount> {
  const spec = PROVIDERS.find((x) => x.index === index);
  if (!spec) throw new Error(`#${index} is not a seed provider`);
  const a = devAccount(index);
  const digest = modelDigest(spec.model);
  await p.tx('register', () =>
    p.as('ProviderRegistry', a).write.register([spec.kind, spec.region, providerEntityId(a.address), digest, encodeProviderMetadata(spec.metadata)]),
  );
  await p.tx('qualify', () => p.as('ProviderRegistry', attestor).write.qualify([a.address, spec.grade, spec.dataClass, spec.track, digest, zeroHash]));
  await mint(p, a.address, collateral);
  await p.approveMax(a, p.address('CapacityExchange'), 'exchange');
  await p.tx('collateral', () => p.as('CapacityExchange', a).write.depositCollateral([collateral]));
  return a;
}

/** A funded buyer with the exchange approved. */
async function buyer(p: Protocol, index: number, amount: bigint): Promise<LocalAccount> {
  const a = devAccount(index);
  await mint(p, a.address, amount);
  await p.approveMax(a, p.address('CapacityExchange'), 'exchange');
  return a;
}

/** Lists the H series of `grade.region.dataClass` starting at the first whole hour at least two minutes ahead. */
async function listHour(p: Protocol, grade: number, region: number, dataClass: number): Promise<bigint> {
  const start = ((await chainNow(p.ctx)) + 120n) / HOUR * HOUR + HOUR;
  await p.tx('list', () => p.as('CapacityToken', ops).write.createSeries([grade, region, dataClass, DeliveryWindow.H, start, start + HOUR]));
  return p.read('CapacityToken').read.seriesIdOf([grade, region, dataClass, DeliveryWindow.H, start]);
}

/** Seller ask + buyer purchase of `lots` at `price`; resolves to the ask id. */
async function trade(p: Protocol, seriesId: bigint, seller: LocalAccount, taker: LocalAccount, price: bigint, lots: bigint): Promise<bigint> {
  await p.tx('ask', () => p.as('CapacityExchange', seller).write.placeAsk([seriesId, price, lots, Source.Primary]));
  const askId = await p.read('CapacityExchange').read.orderCount();
  const [, , total] = await p.read('CapacityExchange').read.quoteBuy([askId, lots]);
  await p.tx('buy', () => p.as('CapacityExchange', taker).write.buy([askId, lots, total]));
  return askId;
}

/**
 * An evidence bundle in the gateway's format (services/gateway attestor), as canonical JSON. The spot's source
 * is the seller's VWAP by default: the keys of these fixtures have no index value.
 */
async function gatewayEvidence(p: Protocol, seriesId: bigint, seller: Address, deliveredBps: number, spot: bigint, source = 'sellerVwap'): Promise<string> {
  const series = await p.read('CapacityToken').read.getSeries([seriesId]);
  const position = await p.read('CapacityExchange').read.positionOf([seriesId, seller]);
  const contracted = position.lots * series.lotDTok;
  return canonicalJson({
    kind: 'tne.delivery-evidence',
    version: 1,
    chainId: p.chainId,
    deliveryOracle: p.address('DeliveryOracle'),
    series: { id: seriesId.toString(), ticker: seriesTicker(series), start: series.start.toString(), end: series.end.toString(), lotDTok: series.lotDTok.toString() },
    seller,
    position: { lots: position.lots.toString(), notional: position.notional.toString() },
    contractedDTok: contracted.toString(),
    deliveredBps,
    servedDTok: ((contracted * BigInt(deliveredBps)) / 10_000n).toString(),
    spot: { price: spot.toString(), source },
  });
}

function reportFromEvidence(text: string): DeliveryReport {
  const e = JSON.parse(text) as { series: { id: string }; seller: Address; deliveredBps: number; servedDTok: string; spot: { price: string } };
  return {
    seriesId: BigInt(e.series.id),
    seller: e.seller,
    deliveredBps: e.deliveredBps,
    spotPrice: BigInt(e.spot.price),
    servedDTok: BigInt(e.servedDTok),
    evidenceHash: evidenceHash(text),
  };
}

/** A gateway stub serving GET /v1/evidence/:seriesId/:seller[/report] from `files` (paths lower-cased). */
async function gatewayStub(files: Map<string, string>): Promise<{ url: string; requests: string[]; close(): Promise<void> }> {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    const path = (req.url ?? '').toLowerCase();
    requests.push(path);
    const body = files.get(path);
    if (body === undefined) {
      res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { code: 'not_found' } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

// ── deployAll + lifecycle ───────────────────────────────────────────────────────────────

describe('deployAll (single mode) and the capacity series lifecycle', async () => {
  const { p, clock, doc, result } = await deployFresh();
  const token = p.read('CapacityToken');
  const exchange = p.read('CapacityExchange');
  const index = p.read('ComputePriceIndex');
  const vault = p.read('AssuranceVault');
  const desk = p.read('CommitmentDesk');

  it('deploys every contract and wires the roles of SPEC §4', async () => {
    for (const name of ['USDC', 'ProviderRegistry', 'CapacityToken', 'DeliveryOracle', 'ComputePriceIndex', 'AssuranceVault', 'CapacityExchange', 'CommitmentDesk', 'SettlementKeeper']) {
      const code = await p.ctx.publicClient.getCode({ address: p.address(name) });
      assert.ok(code && code.length > 2, `${name} has code`);
    }
    assert.equal(result.params.settlementToken, 'MockUSDC');
    assert.deepEqual(doc.accounts, { ops: ops.address, treasury: treasury.address, attestors: [attestor.address], consentAuthority: consentAuthority.address });

    const ex = p.address('CapacityExchange');
    assert.equal(await token.read.hasRole([Roles.LISTER_ROLE, ops.address]), true);
    assert.equal(await token.read.hasRole([Roles.MINTER_ROLE, ex]), true);
    assert.equal(await index.read.hasRole([Roles.RECORDER_ROLE, ex]), true);
    assert.equal(await index.read.hasRole([Roles.RECORDER_ROLE, p.address('CommitmentDesk')]), true);
    assert.equal(await vault.read.hasRole([Roles.LEVY_ROLE, ex]), true);
    assert.equal(await vault.read.hasRole([Roles.COVER_ROLE, ex]), true);
    assert.equal(await p.read('ProviderRegistry').read.hasRole([Roles.ATTESTOR_ROLE, attestor.address]), true);
    assert.equal(await desk.read.hasRole([Roles.ATTESTOR_ROLE, attestor.address]), true);
    assert.equal(await desk.read.hasRole([Roles.OPERATOR_ROLE, ops.address]), true);
    assert.equal(await desk.read.hasRole([Roles.KYB_ROLE, ops.address]), true);
    assert.equal(await desk.read.consentAuthority([instrumentId(SLICE_INSTRUMENT)]), consentAuthority.address);
    assert.equal(await desk.read.treasury(), treasury.address);
    assert.equal(await exchange.read.treasury(), treasury.address);
    assert.deepEqual(await p.read('DeliveryOracle').read.attestors(), [attestor.address]);
    assert.equal(await p.read('DeliveryOracle').read.threshold(), 1);
    assert.equal(getAddress(await p.read('SettlementKeeper').read.exchange()), ex);
    assert.equal((await exchange.read.params()).reportGrace, 3_600n);
    assert.equal(await index.read.periodLength(), 3_600n);

    assert.equal(Object.keys(doc.feeds).length, INDEX_KEYS.length);
    for (const k of INDEX_KEYS) {
      assert.equal(await index.read.label([k.key]), k.label);
      assert.equal((await index.read.keyInfo([k.key])).known, true, `${k.label} is known from the deploy period`);
      const feed = doc.feeds[k.label];
      assert.ok(feed, `${k.label} has a feed`);
      assert.equal(await p.read('IndexFeed', feed).read.description(), k.description);
      assert.equal((await p.read('IndexFeed', feed).read.decimals()), 6);
    }
  });

  it('buy → report → settle → redeem moves exactly the SDK amounts', async () => {
    const seller = await provider(p, IDX.kestrel, usd(5_000));
    const taker = await buyer(p, IDX.atlas, usd(100));
    const seriesId = await listHour(p, Grade.G2, Region.EUW, DataClass.D2);
    const series = await token.read.getSeries([seriesId]);
    const params = await exchange.read.params();
    const price = 2_450_000n;
    const lots = 10n;
    const vaultAddress = p.address('AssuranceVault');

    // buy: notional $2.45/M dTok × 10 lots × 600,000 dTok = $14.70; 6% fee, 0.4% of notional to the vault
    await p.tx('ask', () => p.as('CapacityExchange', seller).write.placeAsk([seriesId, price, lots, Source.Primary]));
    const askId = await exchange.read.orderCount();
    const quote = quoteBuy(price, lots, series.lotDTok, Source.Primary, params);
    assert.deepEqual([quote.notional, quote.fee, quote.levy, quote.total], [14_700_000n, 882_000n, 58_800n, 15_582_000n]);
    assert.deepEqual(await exchange.read.quoteBuy([askId, lots]), [quote.notional, quote.fee, quote.total]);
    const b0 = { taker: await usdcOf(p, taker.address), treasury: await usdcOf(p, treasury.address), vault: await usdcOf(p, vaultAddress) };
    await p.tx('buy', () => p.as('CapacityExchange', taker).write.buy([askId, lots, quote.total]));
    assert.equal(b0.taker - (await usdcOf(p, taker.address)), quote.total);
    assert.equal((await usdcOf(p, treasury.address)) - b0.treasury, quote.treasury);
    assert.equal((await usdcOf(p, vaultAddress)) - b0.vault, quote.levy);
    assert.equal(await token.read.balanceOf([taker.address, seriesId]), lots);
    const position = await exchange.read.positionOf([seriesId, seller.address]);
    assert.equal(position.lots, lots);
    assert.equal(position.notional, quote.notional);
    assert.equal((await exchange.read.seriesBook([seriesId])).escrow, quote.notional);

    // report: 82% delivered, spot $2.50/M dTok, signed by the attestor
    await clock.mineAt(series.end);
    const contracted = lots * series.lotDTok;
    const report: DeliveryReport = {
      seriesId,
      seller: seller.address,
      deliveredBps: 8_200,
      spotPrice: 2_500_000n,
      servedDTok: (contracted * 8_200n) / 10_000n,
      evidenceHash: evidenceHash({ kind: 'tne.test-evidence', seriesId, seller: seller.address, deliveredBps: 8_200 }),
    };
    const signature = await signDeliveryReport(attestor, deliveryOracleDomain(p.chainId, p.address('DeliveryOracle')), report);
    await p.tx('report', () => p.as('DeliveryOracle', taker).write.submitReport([report, orderSignaturesBySigner([{ signer: attestor.address, signature }])]));
    assert.equal((await p.read('DeliveryOracle').read.getReport([seriesId, seller.address]))[0], true);

    // settle through SettlementKeeper.performUpkeep
    const [deposited] = await exchange.read.collateralOf([seller.address]);
    const expected = previewSettlement({
      notional: quote.notional,
      lots,
      lotDTok: series.lotDTok,
      deliveredBps: report.deliveredBps,
      spotPrice: report.spotPrice,
      collateralDeposited: deposited,
      vaultCoverAvailable: await vault.read.coverCap(),
      params,
    });
    // delivered $12.054, seller fee 3% (of which 0.4% levy); shortfall 1.08M dTok × ($0.05 + max(15% × $2.50, $0.25)) = $0.459
    assert.deepEqual(
      [expected.sellerPayout, expected.levy, expected.treasuryFee, expected.imbalance, expected.collateralSlashed, expected.vaultCovered, expected.buyerPoolIncrease],
      [11_692_380n, 48_216n, 313_404n, 459_000n, 459_000n, 0n, 3_105_000n],
    );
    const s0 = { seller: await usdcOf(p, seller.address), treasury: await usdcOf(p, treasury.address), vault: await usdcOf(p, vaultAddress) };
    const settled = await settleDue(p, ops, seriesId, seriesId);
    assert.deepEqual(settled, { settled: 1, failures: [] });
    assert.equal((await usdcOf(p, seller.address)) - s0.seller, expected.sellerPayout);
    assert.equal((await usdcOf(p, treasury.address)) - s0.treasury, expected.treasuryFee);
    assert.equal((await usdcOf(p, vaultAddress)) - s0.vault, expected.levy);
    assert.equal((await exchange.read.collateralOf([seller.address]))[0], deposited - expected.collateralSlashed);
    const settledPosition = await exchange.read.positionOf([seriesId, seller.address]);
    assert.equal(settledPosition.settled, true);
    assert.equal(settledPosition.defaulted, false);
    assert.equal(settledPosition.deliveredBps, 8_200);
    assert.equal(settledPosition.sellerPayout, expected.sellerPayout);
    assert.equal(settledPosition.refund, expected.refund);
    assert.equal(settledPosition.imbalance, expected.imbalance);
    assert.equal(settledPosition.collateralSlashed, expected.collateralSlashed);
    const book = await exchange.read.seriesBook([seriesId]);
    assert.equal(book.finalized, true);
    assert.equal(book.escrow, 0n);
    assert.equal(book.buyerPool, expected.buyerPoolIncrease);

    // redeem: the holder of every unit receives the whole buyer pool
    const payout = redeemPayout(book.buyerPool, lots, book.primaryLots);
    assert.equal(payout, 3_105_000n);
    const r0 = await usdcOf(p, taker.address);
    await p.tx('redeem', () => p.as('CapacityExchange', taker).write.redeem([seriesId, lots]));
    assert.equal((await usdcOf(p, taker.address)) - r0, payout);
    assert.equal(await token.read.balanceOf([taker.address, seriesId]), 0n);
    assert.equal((await exchange.read.seriesBook([seriesId])).redeemedLots, lots);
    // nothing is left in the exchange but the seller's remaining collateral
    assert.equal(await usdcOf(p, p.address('CapacityExchange')), deposited - expected.collateralSlashed);
  });

  it('takes a desk slice from intake to Printed', async () => {
    const seller = devAccount(IDX.corporate);
    const taker = devAccount(IDX.meridian);
    const deskAddress = p.address('CommitmentDesk');
    const mode = SaleMode.Posted;
    const values = { faceValue: usd(24_000), providerBilling: 0n, bestAlternative: usd(6_000) };
    const askPrice = usd(15_360);
    const cash = deskSettlement(askPrice, mode);
    const bond = await desk.read.listingBond();
    await mint(p, seller.address, bond);
    await mint(p, taker.address, cash.escrowed);
    await p.approveMax(seller, deskAddress, 'desk');
    await p.approveMax(taker, deskAddress, 'desk');
    const asSeller = p.as('CommitmentDesk', seller);
    const asOps = p.as('CommitmentDesk', ops);
    const receipts = [];

    const instrument = instrumentId(SLICE_INSTRUMENT);
    const intake = await p.tx('intake', () => asSeller.write.intake([instrument, Region.EUW, 'data:application/json,{"units":20,"note":"test slice"}']));
    receipts.push(intake);
    const [opened] = parseEventLogs({ abi: abiOf('CommitmentDesk'), logs: intake.logs, eventName: 'SliceIntake' });
    assert.ok(opened);
    const sliceId = opened.args.sliceId;
    receipts.push(
      await p.tx('attest', () =>
        p.as('CommitmentDesk', attestor).write.attest([sliceId, sha256(stringToBytes('order form')), values.faceValue, values.providerBilling, values.bestAlternative]),
      ),
    );
    receipts.push(await p.tx('kyb', () => asOps.write.clearKyb([sliceId])));
    receipts.push(await p.tx('precheck', () => asOps.write.precheckConsent([sliceId])));
    const corridor = deskCorridor(values, mode);
    assert.deepEqual(await desk.read.corridor([sliceId, mode]), [corridor.floor, corridor.ceiling, false]);
    assert.ok(askPrice >= corridor.floor && askPrice <= corridor.ceiling);

    const now = await chainNow(p.ctx);
    const seller0 = await usdcOf(p, seller.address);
    receipts.push(await p.tx('list', () => asSeller.write.list([sliceId, askPrice, mode, now + 60n * 86_400n])));
    assert.equal(seller0 - (await usdcOf(p, seller.address)), bond);

    receipts.push(await p.tx('buyer kyb', () => asOps.write.setKyb([taker.address, true])));
    const taker0 = await usdcOf(p, taker.address);
    receipts.push(await p.tx('match', () => p.as('CommitmentDesk', taker).write.matchSlice([sliceId])));
    assert.equal(taker0 - (await usdcOf(p, taker.address)), cash.escrowed);
    receipts.push(await p.tx('request consent', () => asOps.write.requestConsent([sliceId, sha256(stringToBytes('consent letter'))])));

    const domain = commitmentDeskDomain(p.chainId, deskAddress);
    const deadline = now + 7n * 86_400n;
    const consent = await signConsent(consentAuthority, domain, { sliceId, seller: seller.address, buyer: taker.address, approve: true, deadline });
    receipts.push(await p.tx('consent', () => asOps.write.submitConsent([sliceId, true, deadline, consent])));
    const executionHash = sha256(stringToBytes('assignment, re-billing, access'));
    const execution = await signExecution(consentAuthority, domain, { sliceId, executionHash });
    receipts.push(await p.tx('execution', () => asOps.write.confirmExecution([sliceId, executionHash, execution])));
    const treasury0 = await usdcOf(p, treasury.address);
    const settledReceipt = await p.tx('settle', () => asOps.write.settle([sliceId]));
    receipts.push(settledReceipt);

    const path = receipts
      .flatMap((r) => parseEventLogs({ abi: abiOf('CommitmentDesk'), logs: r.logs, eventName: 'SliceTransition' }))
      .filter((l) => l.args.sliceId === sliceId)
      .map((l) => l.args.to);
    assert.deepEqual(path, SLICE_MAIN_PATH);
    const slice = await desk.read.getSlice([sliceId]);
    assert.equal(slice.state, SliceState.Printed);
    assert.equal(await desk.read.ownerOf([sliceId]), taker.address);
    // seller: ask − 8% fee, the bond comes back; treasury: both fees; the desk keeps nothing
    assert.equal((await usdcOf(p, seller.address)) - seller0, cash.sellerProceeds);
    assert.equal((await usdcOf(p, treasury.address)) - treasury0, cash.sellerFee + cash.buyerFee);
    assert.equal(await usdcOf(p, deskAddress), 0n);
    const [printPrice, printedAt] = await index.read.lastPrint([sliceIndexKey(instrument)]);
    assert.equal(printPrice, slicePricePerFace(askPrice, values.faceValue));
    assert.equal(printPrice, 640_000n);
    assert.equal(printedAt, (await p.ctx.publicClient.getBlock({ blockNumber: settledReceipt.blockNumber })).timestamp);
  });
});

// ── settlement upkeep ───────────────────────────────────────────────────────────────────

describe('settlement upkeep (settleDue)', async () => {
  const { p, clock, ctx } = await deployFresh();
  const sellers = [
    await provider(p, IDX.brightwater, usd(5_000)),
    await provider(p, IDX.kestrel, usd(5_000)),
    await provider(p, IDX.calder, usd(5_000)),
  ];
  const taker = await buyer(p, IDX.indie, usd(100));
  const seriesId = await listHour(p, Grade.G2, Region.EUW, DataClass.D2);
  for (const seller of sellers) await trade(p, seriesId, seller, taker, 2_450_000n, 2n);
  const series = await p.read('CapacityToken').read.getSeries([seriesId]);
  const grace = (await p.read('CapacityExchange').read.params()).reportGrace;
  await clock.mineAt(series.end + grace);
  const vault = p.as('AssuranceVault', ops);
  const exchangeAddress = p.address('CapacityExchange');

  it('lists positions whose settlement reverts, without retrying them or hiding the ones behind', async () => {
    // without LEVY_ROLE the exchange cannot book the seller-fee levy, so every settlement reverts
    await p.tx('revoke levy role', () => vault.write.revokeRole([Roles.LEVY_ROLE, exchangeAddress]));
    const txs = ctx.stats.txs;
    const r = await settleDue(p, ops, seriesId, seriesId, 1n);
    assert.equal(r.settled, 0);
    assert.deepEqual(
      r.failures.map((f) => [f.seriesId, f.seller, f.reason]),
      sellers.map((s) => [seriesId, s.address, 'AccessControlUnauthorizedAccount']),
    );
    assert.equal(ctx.stats.txs - txs, 3, 'one performUpkeep per position');
  });

  it('settles them once the cause is fixed', async () => {
    await p.tx('grant levy role', () => vault.write.grantRole([Roles.LEVY_ROLE, exchangeAddress]));
    assert.deepEqual(await settleDue(p, ops, seriesId, seriesId, 1n), { settled: 3, failures: [] });
    for (const s of sellers) {
      const position = await p.read('CapacityExchange').read.positionOf([seriesId, s.address]);
      assert.equal(position.settled, true);
      assert.equal(position.defaulted, true, 'settled by grace expiry as full delivery');
    }
    assert.deepEqual(await settleDue(p, ops, seriesId, seriesId), { settled: 0, failures: [] });
  });

  it('publishes the index backlog in sequence, round-robin across keys, at most `max` per call', async () => {
    const index = p.read('ComputePriceIndex');
    const current = await index.read.currentPeriod();
    const next = async () => Promise.all(INDEX_KEYS.map(async (k) => (await index.read.keyInfo([k.key])).nextPeriod));
    const before = await next();
    const backlog = before.reduce((sum, n) => sum + Number(current - n), 0);
    assert.ok(before.every((n) => current - n >= 2n), 'every key has at least two ended periods');
    const max = INDEX_KEYS.length + 1;
    assert.deepEqual(await publishPending(p, ops, { max }), { published: max, remaining: backlog - max });
    const steps = (await next()).map((n, i) => Number(n - before[i]!));
    assert.deepEqual([...steps].sort(), [1, 1, 1, 1, 2], 'one period per key, then the first key again');
    assert.deepEqual(await publishPending(p, ops), { published: backlog - max, remaining: 0 });
    assert.ok((await next()).every((n) => n === current));
    assert.deepEqual(await broadcastLatest(p, ops), [], 'single mode has no broadcaster');
  });
});

// ── fuji-keeper ─────────────────────────────────────────────────────────────────────────

describe('fuji-keeper passes', async () => {
  const { p, clock, doc, ctx } = await deployFresh();
  const exchange = p.read('CapacityExchange');
  const oracle = p.read('DeliveryOracle');
  const token = p.read('CapacityToken');
  const [measured, cosigned, tampered] = [
    await provider(p, IDX.brightwater, usd(5_000)),
    await provider(p, IDX.kestrel, usd(5_000)),
    await provider(p, IDX.calder, usd(5_000)),
  ];
  const taker = await buyer(p, IDX.fjord, usd(100));
  const seriesId = await listHour(p, Grade.G2, Region.EUW, DataClass.D2);
  for (const seller of [measured, cosigned, tampered]) await trade(p, seriesId, seller, taker, 2_450_000n, 5n);
  const series = await token.read.getSeries([seriesId]);
  await clock.mineAt(series.end + 60n);

  // the gateway's files: a report signed by the attestor, one awaiting signatures, one whose evidence was altered
  const domain = deliveryOracleDomain(p.chainId, p.address('DeliveryOracle'));
  const files = new Map<string, string>();
  const publish = async (seller: Address, bps: number, signed: boolean, alter?: (text: string) => string) => {
    const text = await gatewayEvidence(p, seriesId, seller, bps, 2_450_000n);
    const report = reportFromEvidence(text);
    const signatures = signed ? [{ signer: attestor.address, signature: await signDeliveryReport(attestor, domain, report) }] : [];
    const state = {
      version: 1,
      chainId: p.chainId,
      oracle: p.address('DeliveryOracle'),
      report: { ...report, seriesId: report.seriesId.toString(), spotPrice: report.spotPrice.toString(), servedDTok: report.servedDTok.toString() },
      signatures,
      threshold: 1,
      status: signed ? 'signed' : 'awaiting_signatures',
    };
    const base = `/v1/evidence/${seriesId}/${seller.toLowerCase()}`;
    files.set(base, alter ? alter(text) : text);
    files.set(`${base}/report`, JSON.stringify(state));
    return report;
  };
  const measuredReport = await publish(measured.address, 10_000, true);
  const cosignedReport = await publish(cosigned.address, 9_000, false);
  await publish(tampered.address, 9_500, true, (text) => text.replace('"deliveredBps":9500', '"deliveredBps":9900'));
  const gateway = await gatewayStub(files);

  it('accepts only gateway reports that match their evidence, this deployment and the chain', async () => {
    const seller = tampered.address;
    const text = await gatewayEvidence(p, seriesId, seller, 9_500, 2_450_000n);
    const report = reportFromEvidence(text);
    const state = (over: Record<string, unknown>, signer: LocalAccount = attestor, r: DeliveryReport = report) =>
      (async () =>
        JSON.stringify({
          version: 1,
          chainId: p.chainId,
          oracle: p.address('DeliveryOracle'),
          report: { ...r, seriesId: r.seriesId.toString(), spotPrice: r.spotPrice.toString(), servedDTok: r.servedDTok.toString() },
          signatures: [{ signer: signer.address, signature: await signDeliveryReport(signer, domain, r) }],
          threshold: 1,
          status: 'signed',
          ...over,
        }))();
    const base = `/v1/evidence/${seriesId}/${seller.toLowerCase()}`;
    const check = async (evidence: string | undefined, reportState: string | undefined) => {
      const stubFiles = new Map<string, string>();
      if (evidence !== undefined) stubFiles.set(base, evidence);
      if (reportState !== undefined) stubFiles.set(`${base}/report`, reportState);
      const stub = await gatewayStub(stubFiles);
      try {
        return await verifiedGatewayReport(p, stub.url, seriesId, seller);
      } finally {
        await stub.close();
      }
    };

    assert.equal(await check(undefined, undefined), 'the gateway holds no report');
    assert.equal(await check(text, await state({ oracle: p.address('CapacityExchange') })), 'the gateway report belongs to another deployment');
    assert.equal(await check(text, await state({ chainId: 43113 })), 'the gateway report belongs to another deployment');
    assert.equal(await check(text, await state({}, attestor, { ...report, seriesId: seriesId + 1n })), 'the gateway report names another position');
    assert.equal(await check(undefined, await state({})), 'the gateway evidence request answered HTTP 404');
    // evidence that hashes correctly but claims another position size than the chain holds
    const wrongLots = text.replace(/"lots":"5"/, '"lots":"6"');
    assert.notEqual(wrongLots, text);
    assert.equal(
      await check(wrongLots, await state({}, attestor, { ...report, evidenceHash: evidenceHash(wrongLots) })),
      'the evidence bundle does not match the report or the chain',
    );
    // the spot follows the attestor rule: the key's index value, else the seller's VWAP, never anything else
    for (const [spot, source, reason] of [
      [2_450_000n, 'index', "the report's spot is not a recent index value of the key"],
      [2_500_000n, 'sellerVwap', "the report's spot is not the seller's VWAP"],
      [2_450_000n, 'lastPrint', "the report's spot is neither an index value nor the seller's VWAP"],
    ] as const) {
      const other = await gatewayEvidence(p, seriesId, seller, 9_500, spot, source);
      assert.equal(await check(other, await state({}, attestor, reportFromEvidence(other))), reason, `${source} at ${spot}`);
    }
    // a signature by a key that is not an oracle attestor is dropped
    const unsigned = await check(text, await state({}, ops));
    assert.ok(typeof unsigned !== 'string');
    assert.deepEqual(unsigned.signatures, []);
    assert.deepEqual(unsigned.report, report);
    const signed = await check(text, await state({}));
    assert.ok(typeof signed !== 'string');
    assert.deepEqual(signed.signatures.map((x) => x.signer), [attestor.address]);
  });

  it('a dry run reports what is due and sends nothing', async () => {
    const lines: string[] = [];
    const txs = ctx.stats.txs;
    const r = await runKeeper({ ctx, deployment: doc, ops, gatewayUrl: gateway.url, dryRun: true, log: (l) => lines.push(l) });
    assert.equal(ctx.stats.txs, txs);
    assert.deepEqual(r.failures, []);
    assert.equal(r.reports, 0);
    assert.equal(r.settleDue, 0, 'nothing is reported yet and the grace period is running');
    assert.ok(r.publishBacklog > 0);
    assert.equal(r.listed.length, 12, 'two hourly series and tomorrow’s daily series for each of the four DGT keys');
    const text = lines.join('\n');
    assert.match(text, new RegExp(`seller ${measured.address}: would submit 100\\.00% delivered`));
    assert.match(text, new RegExp(`seller ${cosigned.address}: 0 of 1 attestor signatures, waiting for more`));
    assert.match(text, new RegExp(`seller ${tampered.address}: the evidence bundle does not hash to the report evidenceHash`));
  });

  it('publishes, submits verified reports (co-signing with ATTESTOR_KEY), settles them and lists the next series', async () => {
    const r = await runKeeper({ ctx, deployment: doc, ops, attestor, gatewayUrl: gateway.url, log: () => undefined });
    assert.deepEqual(r.failures, []);
    assert.equal(r.reports, 2);
    assert.equal(r.settled, 2);
    assert.equal(r.publishBacklog, 0);
    assert.ok(r.published > 0);
    const index = p.read('ComputePriceIndex');
    const current = await index.read.currentPeriod();
    for (const k of INDEX_KEYS) assert.equal((await index.read.keyInfo([k.key])).nextPeriod, current, `${k.label} is published up to date`);

    for (const [seller, report] of [
      [measured, measuredReport],
      [cosigned, cosignedReport],
    ] as const) {
      const [exists, onChain] = await oracle.read.getReport([seriesId, seller.address]);
      assert.equal(exists, true);
      assert.equal(onChain.evidenceHash, report.evidenceHash);
      const position = await exchange.read.positionOf([seriesId, seller.address]);
      assert.equal(position.settled, true);
      assert.equal(position.deliveredBps, report.deliveredBps);
    }
    assert.equal((await oracle.read.getReport([seriesId, tampered.address]))[0], false);
    assert.equal((await exchange.read.positionOf([seriesId, tampered.address])).settled, false);

    assert.equal(r.listed.length, 12);
    for (const ticker of r.listed) assert.match(ticker, /^DGT\.G[1-4]\.(USE|EUW)\.D[0-3]\.(H\.\d{4}-\d{2}-\d{2}T\d{2}|D\.\d{4}-\d{2}-\d{2})$/);
    assert.equal(await token.read.seriesCount(), 13n);
  });

  it('a second pass has nothing to do', async () => {
    const txs = ctx.stats.txs;
    const r = await runKeeper({ ctx, deployment: doc, ops, attestor, gatewayUrl: gateway.url, log: () => undefined });
    assert.deepEqual([r.published, r.reports, r.settled, r.listed.length, r.failures.length], [0, 0, 0, 0, 0]);
    assert.equal(ctx.stats.txs, txs);
  });

  it('settles the unmeasured seller as full delivery once the report grace is over', async () => {
    await gateway.close();
    const grace = (await exchange.read.params()).reportGrace;
    await clock.mineAt(series.end + grace + 60n);
    const r = await runKeeper({ ctx, deployment: doc, ops, log: () => undefined });
    assert.deepEqual(r.failures, []);
    assert.equal(r.reports, 0);
    assert.equal(r.settled, 1);
    const position = await exchange.read.positionOf([seriesId, tampered.address]);
    assert.equal(position.settled, true);
    assert.equal(position.defaulted, true);
    assert.equal(position.deliveredBps, 10_000);
    assert.equal((await exchange.read.seriesBook([seriesId])).finalized, true);
  });

  it('reports a failure when Ops cannot list', async () => {
    const r = await runKeeper({ ctx, deployment: doc, ops: devAccount(IDX.lp), dryRun: true, log: () => undefined });
    assert.equal(r.failures.length, 1);
    assert.match(r.failures[0]!, /does not hold LISTER_ROLE/);
  });
});

// ── seed ────────────────────────────────────────────────────────────────────────────────

/** Points of `key` in publication order. */
async function points(p: Protocol, key: `0x${string}`) {
  const index = p.read('ComputePriceIndex');
  const periods = await index.read.publishedPeriods([key]);
  return Promise.all(periods.map((period) => index.read.pointAt([key, period])));
}

function assertSeedEndState(report: SeedReport): void {
  assert.deepEqual(report.ran, ['1 participants', '2 completed series', '2b assurance cover', '3 desk', '4 history', '5 open market']);
  assert.deepEqual(report.skipped, []);
  // 1 completed D series + the two hours of step 2b + 8 history periods × 4 markets, then H1–H3 + D for 4 markets
  assert.deepEqual(report.series, { total: 51, finalized: 35, upcoming: 16, activeOrders: 45 });
  assert.deepEqual(report.desk, { Printed: 5, Listed: 1, 'Consent requested': 1, Refused: 1, Intake: 1 });
  assert.ok(report.vault.totalLevies > 0n);
  // step 2b: the spot moved $0.23 above the reference of Ostrava's fill; its $40 collateral pays first, the fund the rest
  assert.equal(report.vault.totalCovered, 32_000_000n);
  assert.ok(report.vault.lpShares > 0n);
  // every key, the commitment-slice key included, ends the seed with an official value
  assert.equal(report.index.length, INDEX_KEYS.length);
  for (const line of report.index) {
    assert.ok(line.published > 0, `${line.label} has published points`);
    assert.ok(line.value > 0n, `${line.label} has an official value`);
  }
}

/** Every point of `key` from `first` for `count` periods. */
async function pointsFrom(p: Protocol, key: `0x${string}`, first: bigint, count: number) {
  const index = p.read('ComputePriceIndex');
  return Promise.all(Array.from({ length: count }, (_, k) => index.read.pointAt([key, first + BigInt(k)])));
}

/** Asserts the SPEC §9 index history: SUFFICIENT points for every DGT key, the thin period carried, the G2 jump released. */
async function assertSeedHistory(p: Protocol, report: SeedReport): Promise<void> {
  assert.ok(report.history, 'the local seed reports its history periods');
  for (const m of HISTORY_MARKETS) {
    const history = await pointsFrom(p, m.key, report.history.firstPeriod, HISTORY_PERIODS);
    const thin = history[THIN_PERIOD]!;
    assert.ok(hasIndexFlag(thin.flags, IndexFlag.CARRIED) && !hasIndexFlag(thin.flags, IndexFlag.SUFFICIENT), `${m.label}: the thin period is carried`);
    assert.equal(thin.value, history[THIN_PERIOD - 1]!.value);
    for (let i = 0; i < HISTORY_PERIODS; i++) {
      if (i === THIN_PERIOD) continue;
      assert.ok(hasIndexFlag(history[i]!.flags, IndexFlag.SUFFICIENT), `${m.label}: history period ${i} is SUFFICIENT`);
      assert.ok(history[i]!.n >= 5 && history[i]!.pairs >= 3);
    }
    const jump = history[JUMP_PERIOD]!;
    if (m.label === 'DGT.G2.EUW.D2') {
      // the +35% period is held, then released by the administrator
      assert.ok(hasIndexFlag(jump.flags, IndexFlag.RELEASED));
      assert.equal(jump.value, jump.vwap);
      assert.ok(jump.value * 10n > history[JUMP_PERIOD - 1]!.value * 13n);
    } else assert.ok(!hasIndexFlag(jump.flags, IndexFlag.RELEASED), `${m.label} moves within the band`);
  }
  // the five desk slices printed in one period: a SUFFICIENT commitment-slice point at 0.65 per 1.00 of face
  assert.ok(report.slicePeriod !== undefined);
  const slice = await p.read('ComputePriceIndex').read.pointAt([INDEX_KEYS[4]!.key, report.slicePeriod]);
  assert.equal(slice.flags, IndexFlag.SUFFICIENT);
  assert.deepEqual([slice.n, slice.pairs, slice.value], [PRINTED_SLICES.length, PRINTED_SLICES.length, 650_000n]);
}

describe('seed (SPEC §9) on a fresh deployment', async () => {
  const { p, ctx, doc } = await deployFresh();
  const report = await runSeed({ core: ctx, documents: { core: doc }, live: false, log: () => undefined, printSummary: false });

  it('runs every step and reaches the SPEC §9 end state', () => {
    assertSeedEndState(report);
    assert.equal(report.mirror, undefined, 'single mode has no C-Chain mirror');
    assert.ok(report.seconds < 90, `seeded in ${report.seconds} s`);
  });

  it('builds SUFFICIENT history for every key, with a carried thin period and a released outlier', async () => {
    await assertSeedHistory(p, report);
    // the history is the newest traded stretch of every DGT key: the demo starts right after it
    for (const m of HISTORY_MARKETS) {
      const traded = (await points(p, m.key)).filter((x) => x.n > 0);
      assert.equal(traded.at(-1)!.period, report.history!.firstPeriod + BigInt(HISTORY_PERIODS - 1), `${m.label} last traded in the last history period`);
    }
  });

  it('settles the completed D series at 100% / 82% / 40%, collateral paying both imbalances', async () => {
    const token = p.read('CapacityToken');
    const exchange = p.read('CapacityExchange');
    let completed: bigint | undefined;
    for (let id = 1n; id <= (await token.read.seriesCount()); id++) {
      const s = await token.read.getSeries([id]);
      if (s.window === DeliveryWindow.D && (await exchange.read.seriesBook([id])).finalized) completed = id;
    }
    assert.ok(completed !== undefined, 'one finalized D series');
    for (const sale of COMPLETED_SERIES.sales) {
      const seller = devAccount(sale.seller).address;
      const position = await exchange.read.positionOf([completed, seller]);
      assert.equal(position.settled, true);
      assert.equal(position.deliveredBps, sale.deliveredBps);
      if (sale.deliveredBps === 10_000) assert.equal(position.imbalance, 0n);
      else {
        // the key had no index value yet, so the shortfall is priced at the seller's VWAP, below the reference
        // price of the fill: the default exposure the fill added to the requirement pays it, the Fund nothing
        assert.ok(position.imbalance > 0n);
        assert.equal(position.collateralSlashed, position.imbalance);
        assert.equal(position.vaultCovered, 0n);
      }
    }
    // Lisbon's 40%: 0.6 × 33 lots × 14.4M dTok × A_floor $0.25/M dTok = $71.28 of its $150 collateral
    const lisbon = await exchange.read.positionOf([completed, devAccount(IDX.lisbon).address]);
    assert.equal(lisbon.imbalance, 71_280_000n);
    assert.ok(lisbon.collateralSlashed < PROVIDERS.find((x) => x.index === IDX.lisbon)!.collateral);
    for (const r of COMPLETED_SERIES.redeemers) assert.equal(await token.read.balanceOf([devAccount(r).address, completed]), 0n, `#${r} redeemed`);
  });

  it('step 2b: the spot moved above the reference of the fill, so the fund pays what the collateral cannot', async () => {
    const token = p.read('CapacityToken');
    const exchange = p.read('CapacityExchange');
    const vault = p.read('AssuranceVault');
    const seller = devAccount(COVERED_DEFAULT.seller).address;
    let sold: bigint | undefined;
    for (let id = 1n; id <= (await token.read.seriesCount()); id++) {
      if ((await exchange.read.sellersOf([id])).some((s) => getAddress(s) === seller) && (await token.read.getSeries([id])).indexKey === COVERED_DEFAULT.market.key) {
        sold = id;
        break;
      }
    }
    assert.ok(sold !== undefined, "Ostrava's hour of DGT.G3.EUW.D1");
    const position = await exchange.read.positionOf([sold, seller]);
    // 150,000,000 dTok × (($1.38 − $1.15) + max(15% × $1.38, $0.25)) = $72.00: $40.00 collateral, $32.00 fund
    assert.deepEqual(
      [position.settled, position.deliveredBps, position.notional, position.refund, position.imbalance, position.collateralSlashed, position.vaultCovered],
      [true, 0, 172_500_000n, 172_500_000n, 72_000_000n, 40_000_000n, 32_000_000n],
    );
    const [, report] = await p.read('DeliveryOracle').read.getReport([sold, seller]);
    assert.equal(report.spotPrice, COVERED_DEFAULT.moved.level, "the key's first index value, the next hour's VWAP");
    assert.deepEqual(await vault.read.claimOf([await exchange.read.claimIdOf([sold, seller])]), [true, 32_000_000n]);
    const book = await exchange.read.seriesBook([sold]);
    assert.deepEqual([book.finalized, book.buyerPool, book.primaryLots, book.redeemedLots, book.redeemedAmount], [true, 244_500_000n, 250n, 150n, 146_700_000n]);
    assert.equal(await token.read.balanceOf([devAccount(IDX.orbita).address, sold]), 100n, "Orbita's units stay redeemable");
  });

  it('the Fuji keeper co-signs a seeded key only at one of its recent index values', async () => {
    const m = HISTORY_MARKETS[1]!;
    const latest = (await p.read('ComputePriceIndex').read.latest([m.key])).value;
    const series = { indexKey: m.key, lotDTok: 600_000n };
    const position = { notional: 14_700_000n, lots: 10n }; // $2.45 VWAP
    assert.ok(latest > 0n);
    assert.equal(await spotFollowsRule(p, series, position, latest, 'index'), undefined);
    assert.equal(await spotFollowsRule(p, series, position, 3_310_500n, 'index'), undefined, 'the released jump is a published value');
    assert.equal(await spotFollowsRule(p, series, position, latest + 1n, 'index'), "the report's spot is not a recent index value of the key");
    assert.equal(await spotFollowsRule(p, series, position, 2_450_000n, 'sellerVwap'), undefined);
  });

  it('refuses to seed the same deployment twice', async () => {
    const again = await runSeed({ core: ctx, documents: { core: doc }, live: false, log: () => undefined, printSummary: false });
    assert.deepEqual(again.ran, []);
    assert.deepEqual(again.skipped, ['all: already seeded']);
    assert.equal(again.series.total, 51);
  });

  // ── the market-activity simulator and the Fuji keeper's activity step on the seeded chain ──

  const accounts = demoAccounts({ kind: 'mnemonic' });
  const clock = await timeMachine(ctx);
  const index = p.read('ComputePriceIndex');
  const simulated: bigint[] = [];

  it('the simulator makes every DGT key SUFFICIENT in each of four fast-forwarded periods, without a revert', async () => {
    const engine = new MarketActivity(p, accounts, { ...SIM_ACTIVITY_DEFAULTS, markets: ACTIVITY_MARKETS });
    for (let i = 0; i < 4; i++) {
      // the keeper's part: list the next hourly series, publish ended periods, settle ended series
      const kept = await runKeeper({ ctx, deployment: doc, ops: devAccount(IDX.ops), hoursAhead: 3, log: () => undefined });
      assert.deepEqual(kept.failures, []);
      const pass = await engine.pass();
      assert.deepEqual(pass.errors, [], `period ${pass.period}`);
      for (const k of pass.keys) {
        assert.equal(k.skipped, undefined, `${k.label} traded in period ${pass.period}`);
        assert.equal(k.reached, true);
        assert.ok(k.after && hasIndexFlag(k.after.flags, IndexFlag.SUFFICIENT), `${k.label} is provisionally SUFFICIENT in period ${pass.period}`);
        // prices follow the walk: within ±25% of the base level, on the tick
        const m = ACTIVITY_MARKETS.find((x) => x.label === k.label)!;
        assert.equal(k.level! % m.tick, 0n);
        assert.ok(k.level! * 4n >= m.base * 3n && k.level! * 4n <= m.base * 5n);
      }
      assert.ok(pass.keys.some((k) => k.depth > 0) || i > 0, 'resting asks and bids for depth');
      // idempotent within the period: another pass (a restart, a second simulator) trades nothing
      const again = await engine.pass();
      assert.equal(again.period, pass.period);
      assert.equal(again.txs, 0, 'a second pass in the same period sends nothing');
      simulated.push(pass.period);
      await clock.advance(3_600n);
    }
    await publishPending(p, devAccount(IDX.ops));
    for (const m of ACTIVITY_MARKETS) {
      const published = await Promise.all(simulated.map((period) => index.read.pointAt([m.key, period])));
      for (const point of published) {
        assert.equal(point.flags, IndexFlag.SUFFICIENT, `${m.label} period ${point.period} is published SUFFICIENT`);
        assert.ok(point.n >= 5 && point.pairs >= 3);
      }
    }
  });

  it('the Fuji keeper activity step keeps the next period SUFFICIENT within its gas budget, and skips when Ops is low', async () => {
    const activity = { accounts, config: { ...FUJI_ACTIVITY_DEFAULTS, markets: ACTIVITY_MARKETS }, minNative: 0n };
    const dry = await runKeeper({ ctx, deployment: doc, ops: devAccount(IDX.ops), activity, dryRun: true, log: () => undefined });
    assert.equal(dry.activity?.txs, 0);
    assert.ok((dry.activity?.trades ?? 0) >= 4 * 5, 'a dry run plans at least five trades per key');
    const lines: string[] = [];
    const r = await runKeeper({ ctx, deployment: doc, ops: devAccount(IDX.ops), activity, log: (l) => lines.push(l) });
    assert.deepEqual(r.failures, []);
    assert.deepEqual([...(r.activity?.sufficient ?? [])].sort(), ACTIVITY_MARKETS.map((m) => m.label).sort());
    assert.ok(r.activity!.gasUsed > 0n && r.activity!.gasUsed < ACTIVITY_GAS_PER_RUN, `the run used ${r.activity!.gasUsed} gas`);
    assert.ok(lines.some((l) => /activity: \d+ transactions, [\d,]+ gas/.test(l)), 'the run prints the gas it used');
    const period = (await chainNow(ctx)) / 3_600n;
    // a second run in the same period has nothing to do
    const again = await runKeeper({ ctx, deployment: doc, ops: devAccount(IDX.ops), activity, log: () => undefined });
    assert.equal(again.activity?.txs, 0);
    await clock.advance(3_600n);
    await publishPending(p, devAccount(IDX.ops));
    for (const m of ACTIVITY_MARKETS) assert.equal((await index.read.pointAt([m.key, period])).flags, IndexFlag.SUFFICIENT, `${m.label} period ${period}`);
    // budget-aware: below the reserve the step is skipped with a warning and sends nothing
    const low = await runKeeper({
      ctx,
      deployment: doc,
      ops: devAccount(IDX.ops),
      activity: { ...activity, minNative: 10n ** 30n },
      log: (l) => lines.push(l),
    });
    assert.match(low.activity?.skipped ?? '', /holds .* below the .* the activity step keeps in reserve/);
    assert.equal(low.activity?.txs, 0);
    assert.ok(lines.some((l) => l.includes('activity: WARNING skipped')));
  });
});

describe('seed --live on a fresh deployment', async () => {
  const { ctx, doc } = await deployFresh();
  const report = await runSeed({ core: ctx, documents: { core: doc }, live: true, log: () => undefined, printSummary: false });

  it('runs steps 1, 3 and 5 without moving the clock', async () => {
    assert.deepEqual(report.ran, ['1 participants', '3 desk', '5 open market']);
    assert.equal(report.skipped.length, 1);
    assert.deepEqual(report.series, { total: 16, finalized: 0, upcoming: 16, activeOrders: 45 });
    assert.deepEqual(report.desk, { Printed: 5, Listed: 1, 'Consent requested': 1, Refused: 1, Intake: 1 });
    const drift = report.chainTime > report.wallTime ? report.chainTime - report.wallTime : report.wallTime - report.chainTime;
    assert.ok(drift < 3_600n, `chain time stays near wall time (drift ${drift} s)`);
    // the five printed slices landed in one period: SUFFICIENT once the keeper publishes it
    assert.ok(report.slicePeriod !== undefined);
    const [n, pairs, , vwap, flags] = await new Protocol(ctx, doc).read('ComputePriceIndex').read.periodStats([INDEX_KEYS[4]!.key, report.slicePeriod]);
    assert.deepEqual([n, pairs, vwap, flags], [5, 5, 650_000n, IndexFlag.SUFFICIENT]);
  });

  it('is idempotent: a second live run lists and opens nothing new', async () => {
    const again = await runSeed({ core: ctx, documents: { core: doc }, live: true, log: () => undefined, printSummary: false });
    assert.deepEqual(again.ran, ['1 participants']);
    assert.ok(again.skipped.some((s) => s.startsWith('5 open market: series already exist')));
    assert.ok(again.skipped.some((s) => s.startsWith('3 desk: slices already exist')));
    assert.equal(again.series.total, 16);
    assert.equal(Object.values(again.desk).reduce((a, b) => a + b, 0), 9);
  });
});

describe('multichain-local deployment and seed', async () => {
  const cchain = await freshChain();
  const core = await freshChain(202612);
  const result = await deployAll(
    { core: { ctx: core, wallet: core.wallet(ops) }, cchain: { ctx: cchain, wallet: cchain.wallet(ops) } },
    { mode: 'multichain-local', accounts: { ...deployAccounts, relayers: [ops.address] } },
  );
  const coreDoc = toDocument(result, result.core, { network: networkName(core.chainId, true), deployedAt: new Date() });
  const cchainDoc = toDocument(result, result.cchain!, { network: networkName(cchain.chainId, true), deployedAt: new Date() });
  const report = await runSeed({ core, cchain, documents: { core: coreDoc, cchain: cchainDoc }, live: false, log: () => undefined, printSummary: false });
  const l1 = new Protocol(core, coreDoc);
  const c = new Protocol(cchain, cchainDoc);

  it('seeds the T&E L1 with USDC bridged from C-Chain', async () => {
    assertSeedEndState(report);
    await assertSeedHistory(l1, report);
    assert.equal(report.mode, 'multichain-local');
    assert.equal(result.params.settlementToken, 'SettlementTokenRemote');
    // every remote USDC on the L1 is backed by USDC locked in the home contract on C-Chain
    const remoteSupply = await l1.read('SettlementTokenRemote', l1.address('USDC')).read.totalSupply();
    assert.ok(remoteSupply > 0n);
    assert.equal(await c.usdc().read.balanceOf([c.address('SettlementTokenHome')]), remoteSupply);
  });

  it('mirrors the newest index points to C-Chain', async () => {
    assert.deepEqual(report.mirror, { chainId: cchain.chainId, keys: INDEX_KEYS.length, current: INDEX_KEYS.length });
    const index = l1.read('ComputePriceIndex');
    const mirror = c.read('IndexMirror');
    for (const k of INDEX_KEYS) {
      const latest = await index.read.latest([k.key]);
      const mirrored = await mirror.read.latest([k.key]);
      assert.equal(mirrored.period, latest.period, `${k.label} period`);
      assert.equal(mirrored.value, latest.value, `${k.label} value`);
      assert.equal(mirrored.flags, latest.flags, `${k.label} flags`);
      assert.equal(await mirror.read.label([k.key]), k.label);
    }
    // the two documents describe the same link from either end
    assert.equal(coreDoc.icm?.peer?.blockchainID, cchainDoc.icm?.blockchainID);
    assert.equal(cchainDoc.icm?.peer?.blockchainID, coreDoc.icm?.blockchainID);
    assert.equal(coreDoc.icm?.peer?.['IndexMirror'], c.address('IndexMirror'));
    assert.equal(cchainDoc.icm?.peer?.['IndexBroadcaster'], l1.address('IndexBroadcaster'));
  });

  it('the simulator trades on the T&E L1 with the bridged USDC (no faucet there)', async () => {
    const engine = new MarketActivity(l1, demoAccounts({ kind: 'mnemonic' }), { ...SIM_ACTIVITY_DEFAULTS, markets: ACTIVITY_MARKETS });
    const pass = await engine.pass();
    assert.deepEqual(pass.errors, []);
    assert.equal(pass.topUps.usdc, 0, 'buyers trade on what the seed bridged to them');
    for (const k of pass.keys) assert.ok(k.reached && k.after && hasIndexFlag(k.after.flags, IndexFlag.SUFFICIENT), `${k.label} on chain ${core.chainId}`);
  });
});

// ── deploy configuration ────────────────────────────────────────────────────────────────

describe('deploy configuration from the environment', () => {
  // a developer's .env is read once here, so the cases below see only the variables they set
  loadDotEnv();
  const NAMES = ['DEPLOY_MODE', 'RPC_URL', 'L1_RPC_URL', 'CCHAIN_RPC_URL', 'DEPLOYER_KEY', 'SETTLEMENT_TOKEN', 'INDEX_PERIOD', 'REPORT_GRACE', 'SEED', 'FORCE', 'TELEPORTER_MESSENGER', 'CCHAIN_BLOCKCHAIN_ID', 'L1_BLOCKCHAIN_ID', 'DEPLOYMENTS_OUT_DIR'];
  const withEnv = <T>(vars: Record<string, string>, fn: () => T): T => {
    const saved = new Map(NAMES.map((n) => [n, process.env[n]]));
    for (const n of NAMES) delete process.env[n];
    Object.assign(process.env, vars);
    try {
      return fn();
    } finally {
      for (const [n, v] of saved) {
        if (v === undefined) delete process.env[n];
        else process.env[n] = v;
      }
    }
  };

  it('defaults to single mode on the local node, seeding left to the chain', () => {
    const c = withEnv({}, () => configFromEnv([]));
    assert.equal(c.mode, 'single');
    assert.equal(c.rpcUrl, 'http://127.0.0.1:8545');
    assert.equal(c.l1RpcUrl, undefined);
    assert.equal(c.indexPeriod, 3_600n);
    assert.equal(c.reportGrace, 3_600n);
    assert.equal(c.force, false);
    assert.equal(c.seed, undefined);
  });

  it('reads multichain-local and l1 endpoints, flags and the Teleporter default', () => {
    const local = withEnv({ SEED: 'false', FORCE: '1', INDEX_PERIOD: '900' }, () => configFromEnv(['--mode', 'multichain-local']));
    assert.deepEqual([local.mode, local.rpcUrl, local.l1RpcUrl, local.seed, local.force, local.indexPeriod], ['multichain-local', 'http://127.0.0.1:8545', 'http://127.0.0.1:8546', false, true, 900n]);
    const l1 = withEnv({ DEPLOY_MODE: 'l1', CCHAIN_RPC_URL: 'https://c.example/rpc', L1_RPC_URL: 'https://l1.example/rpc' }, () => configFromEnv([]));
    assert.deepEqual([l1.rpcUrl, l1.l1RpcUrl, l1.teleporterMessenger], ['https://c.example/rpc', 'https://l1.example/rpc', '0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf']);
  });

  it('writes throwaway deployments to DEPLOYMENTS_OUT_DIR or --out-dir (relative to the repository root)', () => {
    assert.equal(withEnv({}, () => configFromEnv([])).outDir, undefined);
    assert.equal(withEnv({ DEPLOYMENTS_OUT_DIR: '.tne/deployments' }, () => configFromEnv([])).outDir, join(REPO_ROOT, '.tne', 'deployments'));
    const dir = mkdtempSync(join(tmpdir(), 'tne-deployments-'));
    try {
      assert.equal(withEnv({ DEPLOYMENTS_OUT_DIR: '.tne/elsewhere' }, () => configFromEnv(['--out-dir', dir])).outDir, dir);
      const committed = readFileSync(join(REPO_ROOT, 'packages', 'sdk', 'deployments', '31337.json'), 'utf8');
      const doc = readDeployment(31337);
      const file = writeDeploymentFile({ ...doc, deployedAt: '2026-12-01T00:00:00.000Z' }, dir);
      assert.equal(file, join(dir, '31337.json'));
      assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { ...doc, deployedAt: '2026-12-01T00:00:00.000Z' });
      assert.equal(readFileSync(join(REPO_ROOT, 'packages', 'sdk', 'deployments', '31337.json'), 'utf8'), committed);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects incomplete or malformed settings', () => {
    assert.throws(() => withEnv({ DEPLOY_MODE: 'l1', L1_RPC_URL: 'https://l1.example/rpc' }, () => configFromEnv([])), /CCHAIN_RPC_URL/);
    assert.throws(() => withEnv({}, () => configFromEnv(['--mode', 'mainnet'])), /unknown mode/);
    assert.throws(() => withEnv({ INDEX_PERIOD: '0' }, () => configFromEnv([])), /INDEX_PERIOD/);
    assert.throws(() => withEnv({ SEED: 'maybe' }, () => configFromEnv([])), /SEED must be true or false/);
    assert.throws(() => withEnv({ RPC_URL: 'localhost:8545' }, () => configFromEnv([])), /RPC_URL must be an http/);
    assert.throws(() => withEnv({ SETTLEMENT_TOKEN: '0x1234' }, () => configFromEnv([])), /SETTLEMENT_TOKEN/);
  });
});
