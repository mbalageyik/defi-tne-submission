import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { network } from 'hardhat';
import { parseEther, toHex, type Address, type Hash, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  DEPLOY_CONTRACTS,
  DEPLOY_GAS,
  LIVE_SEED_GAS,
  PREFLIGHT_MARGIN_PERCENT,
  deployJournal,
  native,
  preflight,
  preflightLines,
  preflightMarkdown,
  type DeployConfig,
} from '../scripts/deploy.js';
import {
  ACTIVITY_GAS_PER_KEY,
  DEFAULT_ACTIVITY_MIN_AVAX,
  FUJI_ACTIVITY_KEYS,
  UPKEEP_GAS_PER_PERIOD,
  activityFromEnv,
  keeperBudget,
  keeperGasPerDay,
} from '../scripts/fuji-keeper.js';
import { IDX } from '../scripts/lib/accounts.js';
import { connectProvider, waitReceipt, type ChainContext, type Wallet } from '../scripts/lib/chain.js';
import { MemoryDeployJournal, deployAll, journalStep, type DeployAccounts, type DeployJournal, type DeployResult } from '../scripts/lib/deployAll.js';
import { FileDeployJournal, journalFile } from '../scripts/lib/deployments.js';
import { Roles, devAccount } from '../scripts/lib/sdk.js';

/**
 * Fuji go-live: a deployment that stopped half-way resumes from its journal without sending a step twice,
 * the preflight reads what a deploy and the live seed need before anything is sent, RPC hiccups while
 * waiting for a receipt on a live network do not end a run, and the Fuji keeper's frugal defaults.
 */

const ops = devAccount(IDX.ops);
const accounts: DeployAccounts = {
  attestors: [devAccount(IDX.attestor).address],
  attestorThreshold: 1,
  consentAuthority: devAccount(IDX.consentAuthority).address,
  treasury: devAccount(IDX.treasury).address,
  relayers: [ops.address],
};
/** Transactions of a single-mode deployment (14 contracts, 22 settings). */
const DEPLOY_TXS = 36;

async function freshChain(chainId = 31337): Promise<{ ctx: ChainContext; request: (method: string, params: unknown[]) => Promise<unknown> }> {
  const conn = await network.create({ override: { chainId } });
  const ctx = await connectProvider(conn.provider, `in-process Hardhat network ${chainId}`);
  return { ctx, request: (method, params) => conn.provider.request({ method, params }) };
}

/** The deployer's wallet, made to fail every deployment or write after the first `ok` of them (as an RPC outage would). */
function failingAfter(wallet: Wallet, ok: number): Wallet {
  let sent = 0;
  const guard =
    <F extends (...args: never[]) => Promise<Hash>>(f: F): F =>
    ((...args: Parameters<F>) => {
      sent += 1;
      if (sent > ok) return Promise.reject(new Error('HTTP request failed (simulated outage)'));
      return f(...args);
    }) as F;
  return new Proxy(wallet, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (prop === 'deployContract' || prop === 'writeContract') return guard((value as (...args: never[]) => Promise<Hash>).bind(target));
      return value;
    },
  });
}

const deploy = (ctx: ChainContext, wallet: Wallet, journal?: DeployJournal): Promise<DeployResult> =>
  deployAll({ core: { ctx, wallet } }, { mode: 'single', accounts, ...(journal ? { journal } : {}) });

describe('a deployment that stopped half-way resumes from its journal', () => {
  it('reuses every contract and setting of the first run and ends wired exactly like a deployment in one go', async () => {
    const { ctx } = await freshChain();
    const journal = new MemoryDeployJournal();
    await assert.rejects(deploy(ctx, failingAfter(ctx.wallet(ops), 20), journal), /simulated outage/);
    assert.equal(await ctx.publicClient.getTransactionCount({ address: ops.address }), 20, 'the first run sent 20 transactions');
    assert.equal(journal.steps.size, 20, 'and journaled each of them');
    const firstRun = [...journal.steps.values()].filter((v) => v !== true);
    assert.equal(firstRun.length, 9, 'nine contracts, then eleven settings');

    const resumed = await deploy(ctx, ctx.wallet(ops), journal);
    assert.equal(await ctx.publicClient.getTransactionCount({ address: ops.address }), DEPLOY_TXS, 'the second run sent only the remaining 16');
    assert.equal(journal.steps.size, DEPLOY_TXS);
    for (const c of firstRun) assert.ok(Object.values(resumed.core.contracts).includes((c as { address: Address }).address));
    // the same deployer and nonces on a fresh chain: one uninterrupted run must give the identical result
    const { ctx: other } = await freshChain();
    const inOneGo = await deploy(other, other.wallet(ops));
    assert.deepEqual(resumed, inOneGo);
    const token = resumed.core.contracts['CapacityToken']!;
    const exchange = resumed.core.contracts['CapacityExchange']!;
    const read = (c: ChainContext, role: Hex, who: Address) =>
      c.publicClient.readContract({
        address: token,
        abi: [{ type: 'function', name: 'hasRole', stateMutability: 'view', inputs: [{ type: 'bytes32' }, { type: 'address' }], outputs: [{ type: 'bool' }] }],
        functionName: 'hasRole',
        args: [role, who],
      });
    assert.equal(await read(ctx, Roles.MINTER_ROLE, exchange), true, 'a setting of the second run');
    assert.equal(await read(ctx, Roles.LISTER_ROLE, ops.address), true, 'a setting of the first run');
  });

  it('a run with a complete journal sends nothing; a write lost from the journal is sent again harmlessly', async () => {
    const { ctx } = await freshChain();
    const journal = new MemoryDeployJournal();
    const first = await deploy(ctx, ctx.wallet(ops), journal);
    assert.deepEqual(await deploy(ctx, failingAfter(ctx.wallet(ops), 0), journal), first, 'every step comes from the journal');
    // a crash between a receipt and its journal entry: the step runs again (every setting is idempotent)
    const lastWrite = [...journal.steps.entries()].filter(([, v]) => v === true).at(-1)![0];
    journal.steps.delete(lastWrite);
    assert.deepEqual(await deploy(ctx, failingAfter(ctx.wallet(ops), 1), journal), first);
    assert.equal(await ctx.publicClient.getTransactionCount({ address: ops.address }), DEPLOY_TXS + 1);
  });

  it('refuses a journal whose contracts are not on this chain', async () => {
    const { ctx } = await freshChain();
    const journal = new MemoryDeployJournal();
    await deploy(ctx, ctx.wallet(ops), journal);
    const { ctx: reset } = await freshChain();
    await assert.rejects(deploy(reset, reset.wallet(ops), journal), /has no code on chain 31337: it does not belong to this chain/);
    assert.equal(await reset.publicClient.getTransactionCount({ address: ops.address }), 0, 'nothing was sent');
  });

  it('names steps by chain, code and arguments', () => {
    const a = journalStep(43113, 'deploy IndexFeed', '0xaa', ['0x01', 'x', 1n]);
    assert.match(a, /^43113 deploy IndexFeed 0x[0-9a-f]{16}$/);
    assert.notEqual(a, journalStep(43113, 'deploy IndexFeed', '0xaa', ['0x01', 'y', 1n]));
    assert.notEqual(a, journalStep(43113, 'deploy IndexFeed', '0xab', ['0x01', 'x', 1n]), 'changed bytecode');
    assert.notEqual(a, journalStep(43114, 'deploy IndexFeed', '0xaa', ['0x01', 'x', 1n]));
  });
});

describe('FileDeployJournal', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tne-journal-'));
  const plan = { mode: 'single', chainIds: [43113], deployer: ops.address };

  it('writes every step, reopens with the same settings and is deleted with the record', () => {
    const file = journalFile('fuji', dir);
    assert.equal(file, join(dir, 'fuji.journal.json'));
    const j = new FileDeployJournal(file, plan);
    assert.equal(j.size, 0);
    j.record('43113 deploy MockUSDC 0x1', { address: ops.address, blockNumber: 7 });
    j.record('43113 CapacityToken.grantRole 0x2');
    const again = new FileDeployJournal(file, plan);
    assert.equal(again.size, 2);
    assert.equal(again.contracts, 1);
    assert.deepEqual(again.deployed('43113 deploy MockUSDC 0x1'), { address: ops.address, blockNumber: 7 });
    assert.equal(again.wrote('43113 CapacityToken.grantRole 0x2'), true);
    assert.equal(again.wrote('43113 deploy MockUSDC 0x1'), false);
    again.remove();
    assert.equal(existsSync(file), false);
  });

  it('refuses the journal of a deployment with other settings, or a file that is not a journal', () => {
    const file = journalFile('other', dir);
    new FileDeployJournal(file, plan).record('step');
    assert.throws(() => new FileDeployJournal(file, { ...plan, deployer: devAccount(1).address }), /stopped half-way with other settings.*delete the file to start over/);
    writeFileSync(file, '{ not json');
    assert.throws(() => new FileDeployJournal(file, plan), /not a deployment journal/);
    writeFileSync(file, JSON.stringify({ kind: 'something else' }));
    assert.throws(() => new FileDeployJournal(file, plan), /not a deployment journal/);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('deploy --preflight', async () => {
  // Fuji's chain id: the scripts take their live-network paths (derived demo accounts, records kept)
  const { ctx, request } = await freshChain(43113);
  const key = generatePrivateKey();
  const deployer = privateKeyToAccount(key).address;
  const dir = mkdtempSync(join(tmpdir(), 'tne-preflight-'));
  const config: DeployConfig = { mode: 'single', rpcUrl: 'in-process', deployerKey: key, indexPeriod: 3_600n, reportGrace: 3_600n, force: false, outDir: dir };
  const setBalance = (wei: bigint) => request('hardhat_setBalance', [deployer, toHex(wei)]);

  it('stops an unfunded deployer with what is needed, what it holds and where to send it', async () => {
    const r = await preflight(config, true, ctx);
    assert.equal(r.chainId, 43113);
    assert.equal(r.network, 'fuji');
    assert.equal(r.deployer, deployer);
    assert.equal(r.deploy, true);
    assert.equal(r.seed, true);
    assert.deepEqual(r.gas, { deploy: DEPLOY_GAS, seed: LIVE_SEED_GAS });
    assert.equal(r.needed, ((DEPLOY_GAS + LIVE_SEED_GAS) * r.gasPrice * PREFLIGHT_MARGIN_PERCENT) / 100n);
    assert.equal(r.ok, false);
    assert.equal(r.short, r.needed);
    const text = preflightLines(r).join('\n');
    assert.match(text, new RegExp(`deployer {3}${deployer} holds 0 AVAX`));
    assert.match(text, new RegExp(`SHORT by ${native(r.needed).replace('.', '\\.')} AVAX: send at least that to ${deployer}`));
    assert.match(preflightMarkdown(r), /\| Result \| \*\*Short by .* AVAX\*\*/);
  });

  it('passes once the deployer holds the estimate', async () => {
    const first = await preflight(config, true, ctx);
    await setBalance(first.needed * 2n);
    const r = await preflight(config, true, ctx);
    assert.equal(r.ok, true);
    assert.equal(r.short, 0n);
    assert.match(preflightLines(r).at(-1)!, /result {5}enough/);
    assert.match(preflightMarkdown(r), /\| Deployer \| \[`0x[0-9a-fA-F]{40}`\]\(https:\/\/testnet\.snowtrace\.io\/address\/0x/);
  });

  it('budgets only what is left of a deployment that stopped half-way, and refuses a journal of other settings', async () => {
    const r0 = await preflight(config, false, ctx);
    assert.equal(r0.resumed, undefined);
    assert.equal(r0.gas.deploy, DEPLOY_GAS);
    // the journal deploy.ts keeps for this deployment, after a run that stopped with three contracts and a setting done
    const journal = deployJournal(config, ctx)!;
    assert.equal(journal.file, journalFile('fuji', dir));
    for (const n of [1, 2, 3]) journal.record(`43113 deploy C${n} 0x${n}`, { address: deployer, blockNumber: n });
    journal.record('43113 CapacityToken.grantRole 0x4');
    const r = await preflight(config, false, ctx);
    assert.deepEqual(r.resumed, { contracts: 3, steps: 4, file: r.resumed!.file });
    assert.equal(r.gas.deploy, (DEPLOY_GAS * BigInt(DEPLOY_CONTRACTS - 3)) / BigInt(DEPLOY_CONTRACTS));
    assert.match(preflightLines(r).join('\n'), /resume {5}3 contracts and 1 settings of an earlier run/);
    // other settings (another index period) must not resume it: stopped before anything is sent
    await assert.rejects(preflight({ ...config, indexPeriod: 600n }, false, ctx), /stopped half-way with other settings/);
    assert.equal(deployJournal(config, { ...ctx, local: true }), undefined, 'no journal on local devnets');
    journal.remove();
  });

  it('skips the deploy once a record exists (the seed checks its own needs, so only a warning)', async () => {
    writeFileSync(join(dir, '43113.json'), '{}');
    await setBalance(0n);
    const r = await preflight(config, true, ctx);
    assert.equal(r.deploy, false);
    assert.equal(r.gas.deploy, 0n);
    assert.equal(r.ok, true, 'a seed-only run is not stopped');
    assert.ok(r.short > 0n);
    assert.match(preflightLines(r).join('\n'), /deploy {5}no: .*43113\.json records it/);
    const forced = await preflight({ ...config, force: true }, true, ctx);
    assert.equal(forced.deploy, true);
    assert.equal(forced.ok, false);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('waitReceipt', () => {
  const fake = (local: boolean, failures: number): ChainContext => {
    let calls = 0;
    return {
      local,
      publicClient: {
        getTransactionReceipt: async () => {
          calls += 1;
          if (calls <= failures) throw new Error('HTTP request failed: 429 Too Many Requests');
          return { status: 'success', gasUsed: 21_000n } as never;
        },
      },
    } as unknown as ChainContext;
  };
  const hash = `0x${'ab'.repeat(32)}` as Hash;

  it('keeps waiting through RPC errors on a live network', async () => {
    const r = await waitReceipt(fake(false, 2), hash, 10_000);
    assert.equal(r.status, 'success');
  });

  it('names the last RPC error when it gives up, and fails at once on a local devnet', async () => {
    await assert.rejects(waitReceipt(fake(false, 99), hash, 1_500), /no receipt for 0xabab.* after 2 s \(last RPC error: HTTP request failed: 429/);
    await assert.rejects(waitReceipt(fake(true, 1), hash), /429 Too Many Requests/);
  });
});

describe('Fuji keeper defaults', () => {
  const withEnv = <T>(vars: Record<string, string | undefined>, f: () => T): T => {
    const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
    for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
    try {
      return f();
    } finally {
      for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  const base = { KEEPER_ACTIVITY: '1', KEEPER_ACTIVITY_KEYS: undefined, KEEPER_ACTIVITY_MIN_AVAX: undefined, KEEPER_DEPTH_ORDERS: undefined, KEEPER_DEPTH_SERIES: undefined, DEPLOYER_KEY: undefined };

  it('keeps the two featured keys SUFFICIENT and stops trading below 0.05 AVAX', () => {
    const a = withEnv(base, () => activityFromEnv([], true))!;
    assert.deepEqual(a.config.markets.map((m) => m.label), ['DGT.G1.USE.D2', 'DGT.G2.EUW.D2']);
    assert.deepEqual(FUJI_ACTIVITY_KEYS, ['DGT.G1.USE.D2', 'DGT.G2.EUW.D2']);
    assert.equal(a.minNative, parseEther(DEFAULT_ACTIVITY_MIN_AVAX));
    assert.equal(a.minNative, parseEther('0.05'));
  });

  it('takes `all`, a list of keys, or no activity at all', () => {
    assert.equal(withEnv({ ...base, KEEPER_ACTIVITY_KEYS: 'all' }, () => activityFromEnv([], true))!.config.markets.length, 4);
    assert.deepEqual(withEnv({ ...base, KEEPER_ACTIVITY_KEYS: ' DGT.G4.EUW.D0 ' }, () => activityFromEnv([], true))!.config.markets.map((m) => m.label), ['DGT.G4.EUW.D0']);
    assert.throws(() => withEnv({ ...base, KEEPER_ACTIVITY_KEYS: 'DGT.G9.XXX.D9' }, () => activityFromEnv([], true)), /is not one of/);
    assert.equal(withEnv({ ...base, KEEPER_ACTIVITY: '0' }, () => activityFromEnv([], true)), undefined);
    assert.equal(withEnv({ ...base, KEEPER_ACTIVITY_MIN_AVAX: '0.2' }, () => activityFromEnv([], true))!.minNative, parseEther('0.2'));
  });

  it('keeps no resting orders unless KEEPER_DEPTH_ORDERS asks for them', () => {
    const none = withEnv(base, () => activityFromEnv([], true))!;
    assert.equal(none.config.depthOrders, 0);
    assert.equal(none.config.depthSeries, 0);
    const two = withEnv({ ...base, KEEPER_DEPTH_ORDERS: '2' }, () => activityFromEnv([], true))!;
    assert.equal(two.config.depthOrders, 2);
    assert.equal(two.config.depthSeries, 2);
    assert.equal(withEnv({ ...base, KEEPER_DEPTH_ORDERS: '1', KEEPER_DEPTH_SERIES: '1' }, () => activityFromEnv([], true))!.config.depthSeries, 1);
    assert.equal(withEnv({ ...base, KEEPER_DEPTH_ORDERS: '0', KEEPER_DEPTH_SERIES: '3' }, () => activityFromEnv([], true))!.config.depthSeries, 0);
    assert.throws(() => withEnv({ ...base, KEEPER_DEPTH_ORDERS: '-1' }, () => activityFromEnv([], true)), /KEEPER_DEPTH_ORDERS/);
  });

  it('budgets a day from the measured gas per index period', () => {
    assert.equal(keeperGasPerDay(0), 24n * UPKEEP_GAS_PER_PERIOD);
    assert.equal(keeperGasPerDay(2), 24n * (UPKEEP_GAS_PER_PERIOD + 2n * ACTIVITY_GAS_PER_KEY));
    // two keys at 1 nAVAX per gas: about 0.24 AVAX a day, so 1 AVAX lasts about four days
    const b = keeperBudget(parseEther('1'), 1_000_000_000n, 2);
    assert.equal(b.perDay, keeperGasPerDay(2) * 1_000_000_000n);
    assert.ok(b.days! > 4 && b.days! < 4.2, `${b.days} days`);
    assert.equal(keeperBudget(parseEther('1'), 0n, 2).days, undefined, 'a free chain lasts indefinitely');
  });
});
