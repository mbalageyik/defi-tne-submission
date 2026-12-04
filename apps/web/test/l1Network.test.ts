/**
 * Our Avalanche L1 as a network of the app, from data alone: a deployment record that describes its chain
 * (`Deployment.chain`, written by the deploy-l1 workflow) adds the chain to the selector's list, names it,
 * labels it, gives it its RPC, explorer and test-token symbol, lets the build open on it, and batches its
 * reads into Multicall3 when the record says the genesis has it.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { avalancheFuji, localhost, parseDeployment, type Deployment } from '@tne/sdk';
import { appChains, CHAINS, DESCRIBED_CHAIN_IDS, networkInfo, offeredChains } from '../src/lib/chains.js';
import { readEnv } from '../src/lib/env.js';
import { resolveProtocol } from '../src/lib/protocol.js';
import { SNAPSHOT_CHAIN_ID } from '../src/lib/snapshot.js';
import { addChainParams } from '../src/lib/walletChain.js';
import { usesMulticall } from '../src/lib/wagmi.js';
import { CONTRACTS, deployment } from './fixtures.js';

const L1 = 20261205;
const RPC = 'https://managed-nodes.example/ext/bc/kC7edhDQ7cn5d4gEYkbUrMWeWQLGsCmrG6dLaYyNoVKf58ZTB/rpc';
const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';

/** The record the deploy-l1 workflow commits: a single-mode deployment plus the chain's description. */
function l1Record(patch: { readonly explorer?: string | null; readonly multicall3?: boolean; readonly settlementToken?: string; readonly chainId?: number } = {}): Deployment {
  const base = deployment(31337);
  return parseDeployment(
    {
      ...base,
      chainId: patch.chainId ?? L1,
      network: `chain-${patch.chainId ?? L1}`,
      explorer: patch.explorer ?? null,
      params: { ...base.params, settlementToken: patch.settlementToken ?? 'MockUSDC' },
      chain: {
        name: 'T&E Compute L1 (Fuji)',
        nativeCurrency: { name: 'T&E Gas', symbol: 'TNEG', decimals: 18 },
        rpcUrls: [RPC],
        testnet: true,
        ...(patch.multicall3 ? { multicall3: MULTICALL3 } : {}),
        avalanche: { network: 'fuji' },
      },
    },
    'test L1 record',
  );
}

const deployments = (): readonly Deployment[] => [deployment(31337), deployment(43113), l1Record()];

describe('our Avalanche L1 as a network', () => {
  it('this build has no L1 record yet, so the networks are the built-in ones', () => {
    assert.deepEqual(DESCRIBED_CHAIN_IDS, []);
    assert.deepEqual(
      CHAINS.map((c) => c.id),
      [31337, 43113, SNAPSHOT_CHAIN_ID, 202612],
    );
  });

  it('a record that describes its chain adds it after the built-in chains, with the RPC from the build environment', () => {
    const env = readEnv({ [`VITE_RPC_URL_${L1}`]: 'https://rpc.example/l1/' }, [L1]);
    const chains = appChains(env, deployments());
    assert.deepEqual(
      chains.map((c) => c.id),
      [31337, 43113, 202612, L1],
    );
    assert.equal(chains[3]?.rpcUrls.default.http[0], 'https://rpc.example/l1');
    assert.equal(appChains(readEnv({}), deployments())[3]?.rpcUrls.default.http[0], RPC, 'the recorded RPC without an override');
    assert.deepEqual(
      offeredChains(readEnv({}), deployments()).map((c) => c.id),
      [31337, 43113, SNAPSHOT_CHAIN_ID, 202612, L1],
      'the selector lists it last, after the T&E L1 (local)',
    );
    assert.deepEqual(
      appChains(readEnv({}), [deployment(31337), parseDeployment({ ...l1Record(), chain: null })]).map((c) => c.id),
      [31337, 43113, 202612],
      'a record without a description adds nothing',
    );
  });

  it('describes the network: its name, "L1 <id>", and test USDC when the deployment uses MockUSDC', () => {
    const chains = offeredChains(readEnv({}), deployments());
    const info = networkInfo(L1, chains, deployments());
    assert.deepEqual(info, { id: L1, name: 'T&E Compute L1 (Fuji)', short: `L1 ${L1}`, local: false, tokenSymbol: 'tUSDC' });
    assert.equal(networkInfo(L1, chains, [l1Record({ settlementToken: 'external' })]).tokenSymbol, 'USDC');
    assert.equal(networkInfo(43113, chains, deployments()).short, 'FUJI 43113');
    assert.equal(networkInfo(31337, chains, deployments()).tokenSymbol, 'tUSDC');
    assert.equal(networkInfo(777, chains, []).short, 'CHAIN 777');
  });

  it('resolves the market there, with the recorded explorer', () => {
    const p = resolveProtocol(L1, [l1Record({ explorer: 'https://explorer.example' })]);
    assert.equal(p.status, 'deployed');
    if (p.status !== 'deployed') return;
    assert.equal(p.addresses.exchange, CONTRACTS.CapacityExchange);
    assert.equal(p.explorer, 'https://explorer.example');
  });

  it('the wallet adds it with its own name, gas token, RPC and explorer', () => {
    const chain = appChains(readEnv({}), [l1Record({ explorer: 'https://explorer.example/' })]).find((c) => c.id === L1);
    assert.ok(chain);
    assert.deepEqual(addChainParams(chain), {
      chainId: `0x${L1.toString(16)}`,
      chainName: 'T&E Compute L1 (Fuji)',
      nativeCurrency: { name: 'T&E Gas', symbol: 'TNEG', decimals: 18 },
      rpcUrls: [RPC],
      blockExplorerUrls: ['https://explorer.example'],
    });
  });

  it('batches reads into Multicall3 where the chain has it: Fuji, and the L1 when its record says so', () => {
    const [withMc] = appChains(readEnv({}), [l1Record({ multicall3: true })]).filter((c) => c.id === L1);
    const [without] = appChains(readEnv({}), [l1Record()]).filter((c) => c.id === L1);
    assert.ok(withMc && without);
    assert.equal(usesMulticall(withMc), true);
    assert.equal(usesMulticall(without), false);
    assert.equal(usesMulticall(avalancheFuji), true);
    assert.equal(usesMulticall(localhost), false);
  });
});

describe('build settings for the L1', () => {
  it('VITE_DEFAULT_CHAIN_ID may name a chain a record describes, and only then', () => {
    assert.equal(readEnv({ VITE_DEFAULT_CHAIN_ID: String(L1) }, [L1]).defaultChainId, L1);
    assert.throws(() => readEnv({ VITE_DEFAULT_CHAIN_ID: String(L1) }, []), /VITE_DEFAULT_CHAIN_ID must be 31337, 43113, 202612 or/);
    assert.throws(() => readEnv({ VITE_DEFAULT_CHAIN_ID: '5' }, [L1]), /must be 31337, 43113, 202612, 20261205 or/);
  });

  it('VITE_RPC_URL_<chainId> sets the RPC of any chain, naming the variable when malformed', () => {
    assert.deepEqual(readEnv({ [`VITE_RPC_URL_${L1}`]: 'https://rpc.example/l1', VITE_RPC_URL_X: 'https://ignored.example' }, []).rpcUrls, { [L1]: 'https://rpc.example/l1' });
    assert.throws(() => readEnv({ [`VITE_RPC_URL_${L1}`]: 'rpc.example' }, []), new RegExp(`VITE_RPC_URL_${L1} must be an http\\(s\\) URL`));
    assert.deepEqual(readEnv({ [`VITE_RPC_URL_${L1}`]: '  ' }, []).rpcUrls, {}, 'blank means unset');
  });
});
