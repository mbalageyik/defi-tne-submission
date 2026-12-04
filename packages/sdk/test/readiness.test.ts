import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DeploymentError } from '../src/deployments.js';
import { selectDeployment } from '../src/readiness.js';

const document = (chainId: number): Record<string, unknown> => ({
  chainId,
  network: 'localhost',
  mode: 'single',
  deployedAt: '2026-12-04T10:00:00Z',
  blockNumber: 0,
  deployer: '0x0000000000000000000000000000000000000001',
  contracts: { CapacityToken: '0x5fbdb2315678afecb367f032d93f642f64180aa3' },
});

describe('selectDeployment', () => {
  it('prefers a document read from disk and checks that it is for the RPC chain', () => {
    const d = selectDeployment(31337, { document: document(31337), source: '/repo/packages/sdk/deployments/31337.json' });
    assert.equal(d.chainId, 31337);
    assert.equal(d.contracts['CapacityToken'], '0x5FbDB2315678afecb367f032d93F642f64180aa3');
    assert.throws(
      () => selectDeployment(43113, { document: document(31337), source: 'deployments.json' }),
      (e: unknown) => e instanceof DeploymentError && /deployments\.json is for chain 31337, but the RPC serves chain 43113/.test(e.message),
    );
  });

  it('names the fix when a chain has no deployment', () => {
    assert.throws(
      () => selectDeployment(999_999),
      (e: unknown) =>
        e instanceof DeploymentError &&
        /contracts are not deployed on chain 999999/.test(e.message) &&
        /pnpm dev/.test(e.message) &&
        /DEPLOYMENTS_FILE/.test(e.message),
    );
  });

  it('rejects a malformed document with the source in the message', () => {
    assert.throws(() => selectDeployment(31337, { document: { chainId: 31337 }, source: 'bad.json' }), (e: unknown) => e instanceof DeploymentError && /bad\.json/.test(e.message));
  });
});
