import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEV_ACCOUNTS, devAccount, devAccountForChain, devAccountIndex } from '../src/devAccounts.js';
import { checkDeploymentLiveness, assertDeploymentLive } from '../src/readiness.js';
import { DeploymentError, parseDeployment } from '../src/deployments.js';
import type { Address, Hex } from 'viem';

describe('dev accounts', () => {
  it('derives the well-known Hardhat accounts of the public test mnemonic', () => {
    assert.equal(devAccount(0).address, '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');
    assert.equal(devAccount(1).address, '0x70997970C51812dc3A010C7d01b50e0d17dc79C8');
    assert.equal(devAccount(1), devAccount(1));
  });

  it('maps SPEC §9 roles to indices and refuses dev keys off local chains', () => {
    assert.equal(DEV_ACCOUNTS.length, 18);
    assert.equal(devAccountIndex('ops'), 0);
    assert.equal(devAccountIndex('attestor'), 1);
    assert.equal(DEV_ACCOUNTS[9]!.name, 'Lisbon Homelab (RTX 4090)');
    assert.equal(devAccountForChain(31337, 1)?.address, devAccount(1).address);
    assert.equal(devAccountForChain(202612, 0)?.address, devAccount(0).address);
    assert.equal(devAccountForChain(43113, 0), undefined);
    assert.throws(() => devAccount(-1), RangeError);
  });
});

describe('deployment liveness', () => {
  const deployment = parseDeployment({
    chainId: 31337,
    network: 'localhost',
    mode: 'single',
    deployedAt: '2026-12-04T10:00:00.000Z',
    blockNumber: 1,
    deployer: '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266',
    explorer: null,
    contracts: { CapacityToken: `0x${'01'.repeat(20)}`, DeliveryOracle: `0x${'02'.repeat(20)}` },
    feeds: {},
    icm: null,
    accounts: {},
    params: {},
  });
  const client = (chainId: number, code: Record<string, Hex>) => ({
    getChainId: async () => chainId,
    getCode: async ({ address }: { address: Address }) => code[address.toLowerCase()],
  });

  it('passes when every named contract has code on the right chain', async () => {
    const c = client(31337, { [`0x${'01'.repeat(20)}`]: '0x6080', [`0x${'02'.repeat(20)}`]: '0x6080' });
    const r = await checkDeploymentLiveness(c, deployment);
    assert.equal(r.ok, true);
    await assertDeploymentLive(c, deployment, ['CapacityToken']);
  });

  it('explains a stale deployment, a wrong chain, a missing name and an unreachable RPC', async () => {
    const stale = client(31337, { [`0x${'01'.repeat(20)}`]: '0x6080' });
    await assert.rejects(assertDeploymentLive(stale, deployment, undefined, 'http://127.0.0.1:8545'), (e: unknown) => {
      assert.ok(e instanceof DeploymentError);
      assert.match(e.message, /no code at DeliveryOracle/);
      assert.match(e.message, /redeploy/);
      return true;
    });
    await assert.rejects(assertDeploymentLive(client(43113, {}), deployment), /serves chain 43113/);
    await assert.rejects(assertDeploymentLive(client(31337, {}), deployment, ['CapacityExchange']), /has no CapacityExchange/);
    const down = { getChainId: async () => Promise.reject(new Error('fetch failed')), getCode: async () => undefined };
    await assert.rejects(assertDeploymentLive(down, deployment, undefined, 'http://127.0.0.1:1'), /cannot reach the RPC at http:\/\/127\.0\.0\.1:1: fetch failed/);
  });
});
