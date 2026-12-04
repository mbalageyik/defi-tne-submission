/**
 * The Assurance and Network pages' rules and reads: ERC-4626 share previews with the fund's rounding,
 * claim ids, the cap in words, the fund's deposit, withdraw and redeem plans and its loader (levies by
 * source, the cover log traced back to series and sellers); the deployment's contracts and feeds with
 * explorer links, the L1 facts against l1/genesis.local.json, the add-network request, the live chain
 * and ICM reads; and the keeper dev server's /dev/time and /dev/status bodies.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { concat, keccak256, pad, stringToHex, toHex, type Address, type Hex } from 'viem';
import { avalancheFuji, localhost, seriesTicker, TNE_L1_CHAIN_ID, tneL1Local, type Deployment } from '@tne/sdk';
import {
  capText,
  claimIdOf,
  DECIMALS_OFFSET,
  exitStatus,
  exitText,
  LEVY_SOURCES,
  loadVault,
  planRequestExit,
  planVaultDeposit,
  planVaultRedeemAll,
  planVaultWithdraw,
  previewDepositShares,
  previewRedeemAssets,
  previewWithdrawShares,
  spanText,
} from '../src/lib/assurance.js';
import { parseKeeperStatus, parseKeeperTime } from '../src/lib/devtools.js';
import { timeText } from '../src/lib/format.js';
import { resetLogCache } from '../src/lib/logs.js';
import { addChainParams, addChainToWallet, CONTRACT_ROLES, contractRows, feedRows, injectedWallet, L1_FACTS, loadNetworkLive, MODE_TEXT, PRECOMPILES } from '../src/lib/networkInfo.js';
import type { TxPlan } from '../src/lib/tx.js';
import { ADDR, CONTRACTS, deployment, protocol, SERIES } from './fixtures.js';
import { eventLog, scriptedClient } from './scriptedChain.js';

const P = protocol(31337);
const VAULT = CONTRACTS.AssuranceVault;
const calls = (plan: TxPlan | null) => plan?.steps.map((s) => [s.request.address, s.request.functionName, s.request.args]);

describe('fund shares', () => {
  it('previews shares and assets as the fund rounds them (OpenZeppelin ERC-4626, offset 6)', () => {
    assert.equal(DECIMALS_OFFSET, 6);
    // An empty fund mints 10^6 shares per base unit.
    assert.equal(previewDepositShares(1_000_000n, 0n, 0n), 1_000_000_000_000n);
    assert.equal(previewDepositShares(100_000_000n, 1_000_000_000n, 1_000_000_000_000_000n), 100_000_000_000_000n);
    // Deposits round shares down, withdrawals round the shares burned up, redemptions round assets down.
    assert.equal(previewDepositShares(1n, 3_000_000n, 1_000_000_000_000n), 333_333n);
    assert.equal(previewWithdrawShares(1n, 3_000_000n, 1_000_000_000_000n), 333_334n);
    assert.equal(previewRedeemAssets(333_333n, 3_000_000n, 1_000_000_000_000n), 0n);
    // Cover paid out lowers what a share is worth: 1,000 shares backed by $900.
    assert.equal(previewRedeemAssets(1_000_000_000_000n, 900_000_000n, 1_000_000_000_000_000n), 900_000n);
  });

  it('derives the claim id of a settlement as CapacityExchange.claimIdOf does', () => {
    const expected = keccak256(concat([pad(toHex(7n)), pad(ADDR.brightwater)]));
    assert.equal(claimIdOf(7n, ADDR.brightwater), expected);
    assert.notEqual(claimIdOf(8n, ADDR.brightwater), expected);
  });

  it('states the cap rule with the figures of now', () => {
    assert.equal(capText({ capAbsolute: 250_000_000_000n, capBps: 1_500, totalAssets: 1_000_000_000n }), 'min($250,000.00, 15.00% of $1,000.00) = $150.00');
    assert.equal(capText({ capAbsolute: 100_000_000n, capBps: 1_500, totalAssets: 1_000_000_000_000n }), 'min($100.00, 15.00% of $1,000,000.00) = $100.00');
  });
});

describe('fund plans', () => {
  const account = { address: ADDR.atlas, balance: 500_000_000n, allowance: 0n, shares: 0n, assets: 0n, maxWithdraw: 200_000_000n, maxRedeem: 0n, exit: null };

  it('approves the fund before a deposit when the allowance is short', () => {
    assert.equal(planVaultDeposit(P, { amount: undefined, account, symbol: 'tUSDC' }).reason, 'Enter an amount');
    assert.equal(planVaultDeposit(P, { amount: 0n, account, symbol: 'tUSDC' }).reason, 'Enter an amount');
    assert.equal(planVaultDeposit(P, { amount: 1n, account: undefined, symbol: 'tUSDC' }).reason, 'Connect a wallet');
    assert.equal(planVaultDeposit(P, { amount: 600_000_000n, account, symbol: 'tUSDC' }).reason, 'Balance $500.00 tUSDC is below the amount');
    assert.deepEqual(calls(planVaultDeposit(P, { amount: 100_000_000n, account, symbol: 'tUSDC' }).plan), [
      [CONTRACTS.USDC, 'approve', [VAULT, 100_000_000n]],
      [VAULT, 'deposit', [100_000_000n, ADDR.atlas]],
    ]);
    assert.deepEqual(calls(planVaultDeposit(P, { amount: 100_000_000n, account: { ...account, allowance: 100_000_000n }, symbol: 'tUSDC' }).plan), [[VAULT, 'deposit', [100_000_000n, ADDR.atlas]]]);
  });

  it('withdraws up to what the fund holds idle, and redeems every share', () => {
    assert.equal(planVaultWithdraw(P, { amount: 300_000_000n, account, symbol: 'tUSDC' }).reason, 'At most $200.00 tUSDC can be withdrawn now');
    assert.equal(planVaultWithdraw(P, { amount: 1n, account: undefined, symbol: 'tUSDC' }).reason, 'Connect a wallet');
    assert.deepEqual(calls(planVaultWithdraw(P, { amount: 200_000_000n, account, symbol: 'tUSDC' }).plan), [[VAULT, 'withdraw', [200_000_000n, ADDR.atlas, ADDR.atlas]]]);
    assert.equal(planVaultRedeemAll(P, undefined, 'tUSDC').reason, 'Connect a wallet');
    assert.equal(planVaultRedeemAll(P, account, 'tUSDC').reason, 'This account holds no shares');
    const all = planVaultRedeemAll(P, { ...account, shares: 5n * 10n ** 12n, assets: 4_990_000n, maxRedeem: 5n * 10n ** 12n }, 'tUSDC');
    assert.deepEqual(calls(all.plan), [[VAULT, 'redeem', [5n * 10n ** 12n, ADDR.atlas, ADDR.atlas]]]);
    assert.equal(all.plan?.steps[0]?.label, 'Redeem all shares (about $4.99 tUSDC)');
  });
});

describe('fund exits (two steps)', () => {
  const RULES = { cooldown: 86_400n, window: 172_800n };
  const T = 1_900_000_000n;
  const SHARES = 5n * 10n ** 12n;
  const lp = (exit: { opensAt: bigint; closesAt: bigint; shares: bigint | null } | null, shares = SHARES) => ({
    address: ADDR.atlas,
    balance: 0n,
    allowance: 0n,
    shares,
    assets: 5_000_000n,
    maxWithdraw: 0n,
    maxRedeem: 0n,
    exit,
  });
  const requested = { opensAt: T + 86_400n, closesAt: T + 86_400n + 172_800n, shares: SHARES };

  it('tells where an exit stands: none, cooling down, open, closed, or not needed on a fund without exits', () => {
    const view = { exitRules: RULES };
    assert.deepEqual(exitStatus(view, lp(null), T), { phase: 'none', opensAt: null, closesAt: null, covered: 0n, uncovered: SHARES });
    assert.equal(exitStatus(view, lp(requested), T).phase, 'cooldown');
    assert.equal(exitStatus(view, lp(requested), requested.opensAt).phase, 'open', 'the window opens at opensAt');
    assert.equal(exitStatus(view, lp(requested), requested.closesAt - 1n).phase, 'open');
    assert.equal(exitStatus(view, lp(requested), requested.closesAt).phase, 'closed', 'and is closed at closesAt');
    assert.equal(exitStatus({ exitRules: null }, lp(null), T).phase, 'free');
    // shares deposited after the request are not covered by it
    const more = exitStatus(view, lp(requested, SHARES * 3n), requested.opensAt);
    assert.deepEqual([more.covered, more.uncovered], [SHARES, SHARES * 2n]);
  });

  it('writes the spans of the exit rules in one form, the number and its unit kept together', () => {
    assert.deepEqual(
      [86_400n, 172_800n, 3_600n, 21_600n, 90n, 120n].map(spanText),
      ['1\u00a0day', '2\u00a0days', '1\u00a0hour', '6\u00a0hours', '90\u00a0seconds', '2\u00a0minutes'],
    );
  });

  it('says each phase with its times and the next step', () => {
    const view = { exitRules: RULES };
    // one form for the rules' spans of time, the number and its unit kept together (U+00A0)
    assert.equal(exitText(exitStatus(view, lp(null), T), RULES, T), 'No exit requested. Request one: a cooldown of 1\u00a0day, then a window of 2\u00a0days in which you can withdraw.');
    const cooling = exitText(exitStatus(view, lp(requested), T), RULES, T);
    // dates and countdowns never break inside: the spaces in them are no-break spaces ([^ ]+), the ones around them plain
    assert.match(cooling, /^Exit requested: your window opens [^ ]+ \(in\u00a01\u00a0d\) and closes [^ ]+ \(in\u00a03\u00a0d\)\. Until then your shares keep bearing cover/);
    assert.ok(cooling.includes(timeText(requested.opensAt).replace(/ /g, '\u00a0')), cooling);
    assert.match(exitText(exitStatus(view, lp(requested), requested.opensAt + 3_600n), RULES, requested.opensAt + 3_600n), /^Your exit window is open until [^ ]+ \(in\u00a01\u00a0d\u00a023\u00a0h\): withdraw or redeem/);
    assert.match(exitText(exitStatus(view, lp(requested), requested.closesAt + 60n), RULES, requested.closesAt + 60n), /^Your exit window closed [^ ]+ \(1\u00a0min\u00a0ago\)\. Request a new exit to withdraw/);
    const spent = exitStatus(view, lp({ ...requested, shares: 0n }), requested.opensAt);
    assert.match(exitText(spent, RULES, requested.opensAt), /the shares it covered have left\. Request a new exit/);
  });

  it('requests an exit for the shares held now, warning that a new request replaces a pending one', () => {
    const view = { exitRules: RULES };
    const first = planRequestExit(P, lp(null), exitStatus(view, lp(null), T));
    assert.deepEqual(calls(first.plan), [[VAULT, 'requestExit', []]]);
    assert.equal(first.note, undefined);
    assert.equal(planRequestExit(P, lp(null, 0n), exitStatus(view, lp(null, 0n), T)).reason, 'This account holds no shares');
    assert.equal(planRequestExit(P, undefined, undefined).reason, 'Connect a wallet');
    assert.match(planRequestExit(P, lp(requested), exitStatus(view, lp(requested), T)).note ?? '', /restarts the cooldown/);
    assert.match(planRequestExit(P, lp(requested), exitStatus(view, lp(requested), requested.opensAt)).note ?? '', /closes your open window/);
    assert.equal(planRequestExit(P, lp(null), exitStatus({ exitRules: null }, lp(null), T)).reason, 'This fund lets shares out without a request');
  });

  it('withdraws and redeems only inside the window, at most the covered shares', () => {
    const view = { exitRules: RULES };
    const at = (now: bigint, account = lp(requested)) => ({ account, status: exitStatus(view, account, now) });
    const none = at(T, lp(null));
    assert.equal(planVaultWithdraw(P, { amount: 1n, account: none.account, symbol: 'tUSDC', status: none.status }).reason, 'Request an exit first: withdrawals open in its window after the cooldown');
    const cooling = at(T);
    assert.match(planVaultWithdraw(P, { amount: 1n, account: cooling.account, symbol: 'tUSDC', status: cooling.status }).reason ?? '', /^Your exit window opens /);
    const closed = at(requested.closesAt);
    assert.equal(planVaultWithdraw(P, { amount: 1n, account: closed.account, symbol: 'tUSDC', status: closed.status }).reason, 'Your exit window has closed: request a new exit');
    assert.equal(planVaultRedeemAll(P, closed.account, 'tUSDC', closed.status).reason, 'Your exit window has closed: request a new exit');
    const open = at(requested.opensAt, { ...lp(requested, SHARES * 2n), assets: 10_000_000n, maxWithdraw: 5_000_000n, maxRedeem: SHARES });
    assert.deepEqual(calls(planVaultWithdraw(P, { amount: 5_000_000n, account: open.account, symbol: 'tUSDC', status: open.status }).plan), [[VAULT, 'withdraw', [5_000_000n, ADDR.atlas, ADDR.atlas]]]);
    assert.equal(planVaultWithdraw(P, { amount: 5_000_001n, account: open.account, symbol: 'tUSDC', status: open.status }).reason, 'At most $5.00 tUSDC can be withdrawn now');
    const redeem = planVaultRedeemAll(P, open.account, 'tUSDC', open.status);
    assert.deepEqual(calls(redeem.plan), [[VAULT, 'redeem', [SHARES, ADDR.atlas, ADDR.atlas]]], 'only the covered shares');
    assert.equal(redeem.plan?.steps[0]?.label, 'Redeem the covered shares (about $5.00 tUSDC)');
  });
});

describe('loadVault', () => {
  beforeEach(() => resetLogCache());

  const TA = 900_000_000n;
  const TS = 1_000_000_000_000_000n;
  const claim = claimIdOf(1n, ADDR.brightwater);
  const levy = (block: bigint, source: Hex, amount: bigint) => eventLog(VAULT, 'LevyReceived', block, { source, amount });
  const script = (exits: Readonly<Record<string, unknown>> = { exitCooldown: 86_400n, exitWindow: 172_800n }) =>
    scriptedClient({
      head: { number: 50n, timestamp: 1_796_516_515n },
      reads: {
        AssuranceVault: {
          name: 'T&E Delivery Assurance Fund',
          symbol: 'tneDAF',
          decimals: 12,
          totalAssets: TA,
          totalSupply: TS,
          totalLevies: 60_000_000n,
          totalCovered: 160_000_000n,
          coverCap: 135_000_000n,
          capAbsolute: 250_000_000_000n,
          capBps: 1_500,
          convertToAssets: ([shares]: readonly unknown[]) => previewRedeemAssets(shares as bigint, TA, TS),
          balanceOf: 2_000_000_000_000n,
          maxWithdraw: 1_800n,
          maxRedeem: 2_000n,
          ...exits,
        },
        CapacityToken: { getSeries: SERIES },
        USDC: { balanceOf: 10_000_000n, allowance: 0n },
      },
      logs: [
        levy(10n, stringToHex('PRIMARY_BUYER_FEE', { size: 32 }), 20_000_000n),
        levy(11n, stringToHex('RESALE_FEE', { size: 32 }), 25_000_000n),
        levy(12n, stringToHex('PRIMARY_BUYER_FEE', { size: 32 }), 10_000_000n),
        levy(13n, `0x${'ee'.repeat(32)}`, 5_000_000n),
        eventLog(CONTRACTS.CapacityExchange, 'SellerSettled', 20n, { seriesId: 1n, seller: ADDR.brightwater }),
        eventLog(VAULT, 'Covered', 20n, { claimId: claim, to: CONTRACTS.CapacityExchange, requested: 150_000_000n, paid: 135_000_000n }),
        eventLog(VAULT, 'Covered', 30n, { claimId: `0x${'0c'.repeat(32)}`, to: CONTRACTS.CapacityExchange, requested: 25_000_000n, paid: 25_000_000n }),
      ],
    });

  it('reads the totals, levies by source and the cover log traced back to the series and seller', async () => {
    const { client } = script();
    const v = await loadVault(client, P, undefined);
    assert.deepEqual([v.name, v.symbol, v.decimals, v.totalAssets, v.totalSupply, v.coverCap, v.capBps], ['T&E Delivery Assurance Fund', 'tneDAF', 12, TA, TS, 135_000_000n, 1_500]);
    // One whole share (10^12 units) is worth $0.90 after cover was paid out.
    assert.equal(v.sharePrice, 900_000n);
    assert.equal(v.levyCount, 4);
    assert.deepEqual(
      v.levies.map((l) => [l.tag, l.label, l.count, l.amount]),
      [
        ['PRIMARY_BUYER_FEE', 'Primary buyer fee', 2, 30_000_000n],
        ['RESALE_FEE', 'Resale fee', 1, 25_000_000n],
        [`0x${'ee'.repeat(32)}`, `0x${'ee'.repeat(32)}`, 1, 5_000_000n],
      ],
    );
    assert.deepEqual(
      v.covers.map((c) => [c.blockNumber, c.requested, c.paid, c.shortfall, c.seriesId, c.seller, c.ticker]),
      [
        [30n, 25_000_000n, 25_000_000n, 0n, undefined, undefined, undefined],
        [20n, 150_000_000n, 135_000_000n, 15_000_000n, 1n, ADDR.brightwater, seriesTicker(SERIES)],
      ],
    );
    assert.equal(v.covers[1]?.timestamp, 1_796_516_515n - 60n);
    assert.equal(v.account, undefined);
    assert.equal(LEVY_SOURCES['PRIMARY_SELLER_FEE'], 'Primary seller fee');
  });

  it("adds the connected account's shares, their worth, what it can withdraw and its exit request", async () => {
    const { client } = script({
      exitCooldown: 86_400n,
      exitWindow: 172_800n,
      exitWindowOf: [1_796_600_000n, 1_796_772_800n],
      exitSharesOf: 1_500_000_000_000n,
    });
    const v = await loadVault(client, P, ADDR.atlas);
    assert.deepEqual(v.exitRules, { cooldown: 86_400n, window: 172_800n });
    assert.equal(v.now, 1_796_516_515n);
    assert.deepEqual(v.account, {
      address: ADDR.atlas,
      shares: 2_000_000_000_000n,
      assets: 1_800_000n,
      maxWithdraw: 1_800n,
      maxRedeem: 2_000n,
      exit: { opensAt: 1_796_600_000n, closesAt: 1_796_772_800n, shares: 1_500_000_000_000n },
      balance: 10_000_000n,
      allowance: 0n,
    });
    const none = await loadVault(script({ exitCooldown: 86_400n, exitWindow: 172_800n, exitWindowOf: [0n, 0n], exitSharesOf: 0n }).client, P, ADDR.atlas);
    assert.equal(none.account?.exit, null, 'no request');
  });

  it('fails the read when the exit rules or an exit request cannot be read, never showing a fund that lets shares out at any time', async () => {
    // every deployed fund has two-step exits: a failed read (an RPC error, a read the Demo snapshot lacks) is an error with Retry
    await assert.rejects(loadVault(script({}).client, P, undefined), /exitCooldown is not scripted/);
    await assert.rejects(loadVault(script({ exitWindow: 172_800n }).client, P, undefined), /exitCooldown is not scripted/);
    // nor does a failed read of the account's request say "no exit requested"
    await assert.rejects(loadVault(script({ exitCooldown: 86_400n, exitWindow: 172_800n, exitSharesOf: 0n }).client, P, ADDR.atlas), /exitWindowOf is not scripted/);
    const v = await loadVault(script().client, P, undefined);
    assert.deepEqual(v.exitRules, { cooldown: 86_400n, window: 172_800n });
  });
});

// ── Network ───────────────────────────────────────────────────────────────────────────────

describe('contracts and feeds', () => {
  it('lists core contracts first, then ICM, then others, each with its role and explorer link', () => {
    const fuji = { ...deployment(43113), contracts: { ...CONTRACTS, Extra: ADDR.ops, IndexMirror: ADDR.atlas } };
    const rows = contractRows(fuji, 'https://testnet.snowtrace.io');
    assert.deepEqual(
      rows.map((r) => r.name),
      ['USDC', 'ProviderRegistry', 'CapacityToken', 'DeliveryOracle', 'ComputePriceIndex', 'AssuranceVault', 'CapacityExchange', 'CommitmentDesk', 'SettlementKeeper', 'IndexMirror', 'Extra'],
    );
    assert.equal(rows[0]?.href, `https://testnet.snowtrace.io/address/${CONTRACTS.USDC}`);
    assert.equal(rows[0]?.role, CONTRACT_ROLES['USDC']);
    assert.equal(rows.at(-1)?.role, 'Deployed with the protocol');
    // Local chains have no explorer: no links.
    assert.ok(contractRows(deployment(31337), null).every((r) => r.href === null));
  });

  it('lists the IndexFeed adapters by key label', () => {
    const d = { ...deployment(43113), feeds: { 'DGT.G2.EUW.D2': ADDR.fjord, 'DGT.G1.USE.D2': ADDR.indie } };
    assert.deepEqual(
      feedRows(d, 'https://testnet.snowtrace.io').map((r) => [r.name, r.address, r.href]),
      [
        ['DGT.G1.USE.D2', ADDR.indie, `https://testnet.snowtrace.io/address/${ADDR.indie}`],
        ['DGT.G2.EUW.D2', ADDR.fjord, `https://testnet.snowtrace.io/address/${ADDR.fjord}`],
      ],
    );
    assert.deepEqual(feedRows(deployment(31337), null), []);
  });

  it('describes every deployment mode', () => {
    assert.deepEqual(Object.keys(MODE_TEXT).sort(), ['l1', 'multichain-local', 'single']);
  });
});

describe('the T&E Compute L1', () => {
  const genesis = JSON.parse(readFileSync(new URL('../../../l1/genesis.local.json', import.meta.url), 'utf8')) as { config: Record<string, unknown> };
  const config = genesis.config as Record<string, { adminAddresses?: string[]; enabledAddresses?: string[] } & Record<string, unknown>>;

  it('states the facts of l1/genesis.local.json', () => {
    assert.equal(genesis.config['chainId'], L1_FACTS.chainId);
    assert.equal(L1_FACTS.chainId, TNE_L1_CHAIN_ID);
    assert.deepEqual(genesis.config['feeConfig'], L1_FACTS.feeConfig);
    assert.equal(config['warpConfig']?.['quorumNumerator'], L1_FACTS.warp.quorumNumerator);
    assert.equal(config['warpConfig']?.['requirePrimaryNetworkSigners'], L1_FACTS.warp.requirePrimaryNetworkSigners);
    assert.equal(config['txAllowListConfig']?.enabledAddresses?.length, L1_FACTS.txAllowListEnabled);
    for (const p of PRECOMPILES) {
      assert.ok(config[p.configKey], `${p.configKey} is enabled in the genesis`);
      if (p.configKey !== 'warpConfig') assert.deepEqual(config[p.configKey]?.adminAddresses, [L1_FACTS.admin], p.configKey);
    }
    assert.equal(new Set(PRECOMPILES.map((p) => p.address)).size, PRECOMPILES.length);
  });

  it('asks a wallet to add a network with its RPC, currency and explorer', async () => {
    assert.deepEqual(addChainParams(tneL1Local), {
      chainId: '0x31774',
      chainName: 'T&E Compute L1 (local)',
      nativeCurrency: { name: 'T&E Gas', symbol: 'TNEG', decimals: 18 },
      rpcUrls: ['http://127.0.0.1:8546'],
    });
    assert.deepEqual(addChainParams(avalancheFuji).blockExplorerUrls, [avalancheFuji.blockExplorers.default.url]);
    const requests: { method: string; params?: readonly unknown[] }[] = [];
    await addChainToWallet({ request: async (r) => void requests.push(r) }, localhost);
    assert.deepEqual(requests, [{ method: 'wallet_addEthereumChain', params: [addChainParams(localhost)] }]);
    await assert.rejects(
      addChainToWallet({ request: async () => Promise.reject(new Error('User rejected the request.')) }, localhost),
      /User rejected/,
    );
  });

  it('finds an injected wallet only when it can take requests', () => {
    const g = globalThis as { ethereum?: unknown };
    const before = g.ethereum;
    try {
      g.ethereum = undefined;
      assert.equal(injectedWallet(), undefined);
      g.ethereum = { request: 'no' };
      assert.equal(injectedWallet(), undefined);
      const wallet = { request: async () => null };
      g.ethereum = wallet;
      assert.equal(injectedWallet(), wallet);
    } finally {
      g.ethereum = before;
    }
  });
});

describe('loadNetworkLive', () => {
  const MESSENGER = '0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf' as Address;
  const BROADCASTER = '0x4A679253410272dd5232B3Ff7cF5dbB88f295319' as Address;
  const REMOTE = '0x7a2088a1bFc9d81c55368AE168C2C02570cB814F' as Address;
  const L1_ID = `0x${'11'.repeat(32)}` as Hex;
  const C_ID = `0x${'22'.repeat(32)}` as Hex;
  const l1: Deployment = {
    ...deployment(TNE_L1_CHAIN_ID),
    mode: 'l1',
    contracts: { ...CONTRACTS, IndexBroadcaster: BROADCASTER, SettlementTokenRemote: REMOTE },
    icm: { messenger: MESSENGER, blockchainID: L1_ID, peer: { chainId: 43113 } },
  };

  it('reads the head, the RPC chain id and which contracts have code', async () => {
    const { client } = scriptedClient({
      head: { number: 12n, timestamp: 1_000n },
      chainId: 31337,
      reads: {},
      code: { USDC: '0x6080', ProviderRegistry: '0x6080', CapacityToken: '0x' },
    });
    const live = await loadNetworkLive(client, deployment(31337));
    assert.deepEqual([live.head, live.rpcChainId, live.icm], [{ number: 12n, timestamp: 1_000n }, 31337, null]);
    assert.equal(live.code['USDC'], true);
    assert.equal(live.code['CapacityToken'], false, 'empty code is no code');
    assert.equal(live.code['CommitmentDesk'], false);
    assert.equal(Object.keys(live.code).length, Object.keys(CONTRACTS).length);
    const { client: bare } = scriptedClient({ head: { number: 1n, timestamp: 1n }, chainId: 43113, reads: {} });
    assert.deepEqual(await loadNetworkLive(bare, undefined), { head: { number: 1n, timestamp: 1n }, rpcChainId: 43113, code: {}, icm: null });
  });

  it('reads the ICM link of an L1 deployment, skipping contracts without code', async () => {
    const { client, calls: reads } = scriptedClient({
      head: { number: 12n, timestamp: 1_000n },
      chainId: TNE_L1_CHAIN_ID,
      names: { Messenger: MESSENGER, IndexBroadcaster: BROADCASTER, SettlementTokenRemote: REMOTE },
      code: { Messenger: '0x6080', IndexBroadcaster: '0x6080' },
      reads: { IndexBroadcaster: { destinationBlockchainID: C_ID, mirror: ADDR.atlas, destinationEpoch: 3n } },
    });
    const live = await loadNetworkLive(client, l1);
    assert.deepEqual(live.icm, {
      messenger: MESSENGER,
      blockchainID: L1_ID,
      messengerHasCode: true,
      peerChainId: 43113,
      broadcaster: { address: BROADCASTER, destinationBlockchainID: C_ID, mirror: ADDR.atlas, destinationEpoch: 3n },
      mirror: null,
      home: null,
      remote: null,
    });
    assert.ok(!reads.some((r) => r.startsWith('SettlementTokenRemote.')), 'a remote without code is not read');
  });
});

describe('keeper dev server', () => {
  it('reads /dev/time', () => {
    const t = parseKeeperTime({ chainId: 31337, timestamp: 1796516024, now: '1796516514', wallClock: 1796305372, aheadOfWallClockSeconds: 211142, chains: [{ chainId: 31337, timestamp: 1796516024 }] });
    assert.deepEqual(t, { chainId: 31337, timestamp: 1_796_516_024n, now: 1_796_516_514n, aheadOfWallClockSeconds: 211_142, chains: [{ chainId: 31337, timestamp: 1_796_516_024n }] });
    assert.throws(() => parseKeeperTime({ chainId: 31337, timestamp: 1, now: 1, aheadOfWallClockSeconds: 0 }), /chains is not an array/);
    assert.throws(() => parseKeeperTime({ chainId: 31337, timestamp: 1.5, now: 1, aheadOfWallClockSeconds: 0, chains: [] }), /timestamp is not an integer/);
  });

  it('reads /dev/status: ticks, totals, how it lists, broadcasts and settles, and the last tick', () => {
    const body = {
      ticks: 60,
      running: false,
      lastTick: { startedAtMs: 1796305363818, durationMs: 33, chainTime: '1796516505', listed: [], published: [], broadcasts: 0, settled: [], errors: [{ stage: 'publish', message: 'x' }] },
      totals: { listed: 12, published: 120, broadcasts: 0, settled: 4, relayed: 0, errors: 1 },
      listing: 'enabled',
      broadcast: 'not-deployed',
      settleVia: 'upkeep',
      settleCursor: '21',
    };
    assert.deepEqual(parseKeeperStatus(body), {
      ticks: 60,
      running: false,
      totals: { listed: 12, published: 120, broadcasts: 0, settled: 4, relayed: 0, errors: 1 },
      listing: 'enabled',
      broadcast: 'not-deployed',
      settleVia: 'upkeep',
      lastTick: { chainTime: 1_796_516_505n, durationMs: 33, errors: 1 },
    });
    assert.equal(parseKeeperStatus({ ...body, lastTick: null, running: true }).lastTick, null);
    assert.equal(parseKeeperStatus({ ...body, running: 'yes' }).running, false);
    assert.throws(() => parseKeeperStatus({ ...body, listing: '' }), /listing is not a string/);
    assert.throws(() => parseKeeperStatus({ ...body, totals: { ...body.totals, settled: 'four' } }), /totals\.settled is not an integer/);
    assert.throws(() => parseKeeperStatus({ ...body, lastTick: { ...body.lastTick, errors: 0 } }), /lastTick\.errors is not an array/);
  });
});
