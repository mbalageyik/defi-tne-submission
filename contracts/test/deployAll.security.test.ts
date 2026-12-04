import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { network } from 'hardhat';
import { keccak256, stringToBytes, type Address, type Hex } from 'viem';
import { IDX } from '../scripts/lib/accounts.js';
import { abiOf } from '../scripts/lib/artifacts.js';
import { connectProvider, type ChainContext } from '../scripts/lib/chain.js';
import { WARP_PRECOMPILE, deployAll, type DeployAccounts, type DeployTarget } from '../scripts/lib/deployAll.js';
import { Roles, devAccount } from '../scripts/lib/sdk.js';

/**
 * Security regressions of the deploy library (audit findings of 3 Dec 2026): in l1 mode the ICM
 * blockchain IDs, which become immutable in the bridge and the index mirror, are read from the chains
 * and an operator-supplied ID that differs is refused before anything is deployed; an existing
 * settlement token must have 6 decimals; and the oracle attestors can be kept apart from the registry
 * and desk attestors.
 */

const ops = devAccount(IDX.ops);
const attestor = devAccount(IDX.attestor);
const registryAttestor = devAccount(IDX.calder).address;
const deskAttestor = devAccount(IDX.lisbon).address;
const accounts: DeployAccounts = { attestors: [attestor.address], consentAuthority: devAccount(IDX.consentAuthority).address, treasury: devAccount(IDX.treasury).address };

const MESSENGER: Address = '0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf';
const CCHAIN_ID = keccak256(stringToBytes('test C-Chain blockchain ID'));
const L1_ID = keccak256(stringToBytes('test T&E L1 blockchain ID'));

/** Runtime code that answers every call with the 32-byte word `word` (PUSH32 word, MSTORE, RETURN). */
const answering = (word: Hex): Hex => `0x7f${word.slice(2)}60005260206000f3`;
const uint = (n: number): Hex => `0x${n.toString(16).padStart(64, '0')}`;

interface TestChain {
  readonly ctx: ChainContext;
  readonly target: DeployTarget;
  setCode(address: Address, code: Hex): Promise<void>;
  /** Transactions the deployer has sent on this chain. */
  nonce(): Promise<number>;
}

/** A fresh in-process chain whose Warp precompile names `blockchainID`, with code at the TeleporterMessenger address. */
async function chain(chainId: number, blockchainID: Hex): Promise<TestChain> {
  const conn = await network.create({ override: { chainId } });
  const ctx = await connectProvider(conn.provider, `in-process Hardhat network ${chainId}`);
  const setCode = async (address: Address, code: Hex): Promise<void> => {
    await conn.provider.request({ method: 'hardhat_setCode', params: [address, code] });
  };
  await setCode(WARP_PRECOMPILE, answering(blockchainID));
  await setCode(MESSENGER, '0x00');
  return {
    ctx,
    target: { ctx, wallet: ctx.wallet(ops) },
    setCode,
    nonce: () => ctx.publicClient.getTransactionCount({ address: ops.address }),
  };
}

describe('deployAll in l1 mode takes the ICM blockchain IDs from the chains', () => {
  it('refuses a swapped or mistyped blockchain ID before deploying anything', async () => {
    const c = await chain(31337, CCHAIN_ID);
    const l1 = await chain(202612, L1_ID);
    const run = (blockchainIDs: { core?: Hex; cchain?: Hex }) =>
      deployAll({ core: l1.target, cchain: c.target }, { mode: 'l1', accounts, teleporterMessenger: MESSENGER, blockchainIDs });
    await assert.rejects(run({ core: CCHAIN_ID, cchain: L1_ID }), /blockchain ID/);
    await assert.rejects(run({ cchain: keccak256(stringToBytes('the L1 subnet id, pasted by mistake')) }), /CCHAIN_BLOCKCHAIN_ID/);
    await assert.rejects(run({ core: keccak256(stringToBytes('a typo')) }), /L1_BLOCKCHAIN_ID/);
    assert.equal(await c.nonce(), 0, 'nothing was deployed on C-Chain');
    assert.equal(await l1.nonce(), 0, 'nothing was deployed on the L1');
  });

  it('with the right IDs, or none given, deploys and wires the IDs read from the chains', async () => {
    const c = await chain(31337, CCHAIN_ID);
    const l1 = await chain(202612, L1_ID);
    const result = await deployAll(
      { core: l1.target, cchain: c.target },
      { mode: 'l1', accounts, teleporterMessenger: MESSENGER, blockchainIDs: { core: L1_ID, cchain: CCHAIN_ID } },
    );
    assert.equal(result.core.icm?.blockchainID, L1_ID);
    assert.equal(result.cchain?.icm?.blockchainID, CCHAIN_ID);
    const remote = result.core.contracts['USDC']!;
    assert.equal(await l1.ctx.publicClient.readContract({ address: remote, abi: abiOf('SettlementTokenRemote'), functionName: 'homeBlockchainID' }), CCHAIN_ID);

    const c2 = await chain(31337, CCHAIN_ID);
    const l12 = await chain(202612, L1_ID);
    const read = await deployAll({ core: l12.target, cchain: c2.target }, { mode: 'l1', accounts, teleporterMessenger: MESSENGER });
    assert.equal(read.core.icm?.blockchainID, L1_ID);
  });

  it('refuses an existing settlement token that does not have 6 decimals, before deploying anything', async () => {
    const c = await chain(31337, CCHAIN_ID);
    const l1 = await chain(202612, L1_ID);
    const token: Address = '0x00000000000000000000000000000000000c0ffe';
    await c.setCode(token, answering(uint(18)));
    await assert.rejects(
      deployAll({ core: l1.target, cchain: c.target }, { mode: 'l1', accounts, teleporterMessenger: MESSENGER, settlementToken: token }),
      /18 decimals/,
    );
    assert.equal(await c.nonce(), 0);
    assert.equal(await l1.nonce(), 0);
    // single mode too
    await assert.rejects(deployAll({ core: c.target }, { mode: 'single', accounts, settlementToken: token }), /18 decimals/);
    assert.equal(await c.nonce(), 0);
  });
});

describe('deployAll can keep the oracle attestors apart from the registry and desk attestors', () => {
  it('grants ATTESTOR_ROLE on the registry and the desk to their own accounts, not to the oracle signer', async () => {
    const c = await chain(31337, CCHAIN_ID);
    const result = await deployAll(
      { core: c.target },
      { mode: 'single', accounts: { ...accounts, registryAttestors: [registryAttestor], deskAttestors: [deskAttestor] } },
    );
    const read = (name: 'ProviderRegistry' | 'CommitmentDesk', who: Address) =>
      c.ctx.publicClient.readContract({ address: result.core.contracts[name]!, abi: abiOf(name), functionName: 'hasRole', args: [Roles.ATTESTOR_ROLE, who] });
    const oracle = result.core.contracts['DeliveryOracle']!;
    assert.equal(await c.ctx.publicClient.readContract({ address: oracle, abi: abiOf('DeliveryOracle'), functionName: 'isAttestor', args: [attestor.address] }), true);
    assert.equal(await read('ProviderRegistry', attestor.address), false);
    assert.equal(await read('CommitmentDesk', attestor.address), false);
    assert.equal(await read('ProviderRegistry', registryAttestor), true);
    assert.equal(await read('CommitmentDesk', deskAttestor), true);
    assert.equal(await read('ProviderRegistry', deskAttestor), false);
    assert.equal(await read('CommitmentDesk', registryAttestor), false);
    assert.deepEqual([result.accounts.registryAttestors, result.accounts.deskAttestors], [[registryAttestor], [deskAttestor]]);
  });
});
