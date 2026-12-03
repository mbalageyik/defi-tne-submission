import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BaseError, ContractFunctionExecutionError, ContractFunctionRevertedError, encodeErrorResult, type Abi } from 'viem';
import { parseDeployment } from '../src/deployments.js';
import { TxError, chainForDeployment, errorSummary, revertErrorArgs, revertErrorName, toTxError } from '../src/tx.js';

const abi = [
  { type: 'error', name: 'ReportExists', inputs: [{ name: 'seriesId', type: 'uint256' }, { name: 'seller', type: 'address' }] },
  { type: 'error', name: 'WindowNotEnded', inputs: [] },
  { type: 'function', name: 'submitReport', stateMutability: 'nonpayable', inputs: [], outputs: [] },
] as const satisfies Abi;

const seller = '0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65';

function reverted(errorName: 'ReportExists' | 'WindowNotEnded'): ContractFunctionExecutionError {
  const data = errorName === 'ReportExists' ? encodeErrorResult({ abi, errorName, args: [3n, seller] }) : encodeErrorResult({ abi, errorName });
  const cause = new ContractFunctionRevertedError({ abi, data, functionName: 'submitReport' });
  return new ContractFunctionExecutionError(cause, { abi, functionName: 'submitReport', args: [] });
}

const deployment = (chainId: number, network: string) =>
  parseDeployment({ chainId, network, mode: 'single', deployedAt: '2026-12-04T10:00:00Z', blockNumber: 0, deployer: '0x0000000000000000000000000000000000000001', contracts: {} });

describe('transaction errors', () => {
  it('finds the custom error and its arguments anywhere in a viem error chain', () => {
    const e = reverted('ReportExists');
    assert.equal(revertErrorName(e), 'ReportExists');
    assert.deepEqual(revertErrorArgs(e), [3n, seller]);
    assert.equal(revertErrorName(reverted('WindowNotEnded')), 'WindowNotEnded');
    assert.equal(revertErrorName(new Error('plain')), undefined);
    assert.equal(revertErrorArgs('nope'), undefined);
  });

  it('wraps failures as TxError with a one-line message that starts with the action', () => {
    const tx = toTxError(reverted('ReportExists'), `submitReport(3, ${seller})`, '0xabc');
    assert.ok(tx instanceof TxError);
    assert.equal(tx.message, `submitReport(3, ${seller}) failed: ReportExists(3, ${seller})`);
    assert.equal(tx.errorName, 'ReportExists');
    assert.equal(tx.hash, '0xabc');
    assert.ok(tx.cause instanceof ContractFunctionExecutionError);
    assert.equal(toTxError(reverted('WindowNotEnded'), 'submitReport').message, 'submitReport failed: WindowNotEnded');
    const plain = toTxError(new BaseError('insufficient funds for gas\nDetails: a very long dump'), 'settleSeller(1, 0x00)');
    assert.equal(plain.message, 'settleSeller(1, 0x00) failed: insufficient funds for gas');
    assert.equal(plain.errorName, undefined);
    assert.equal(toTxError(tx, 'other'), tx);
  });

  it('summarises any thrown value in one line', () => {
    assert.equal(errorSummary(new Error('first\nsecond')), 'first');
    assert.equal(errorSummary(Object.assign(new Error('long'), { shortMessage: 'short' })), 'short');
    assert.equal(errorSummary('text'), 'text');
  });
});

describe('chainForDeployment', () => {
  it('uses the known chain definition with the given RPC, or a minimal one for other ids', () => {
    const local = chainForDeployment(deployment(31337, 'localhost'), 'http://127.0.0.1:9545');
    assert.equal(local.id, 31337);
    assert.deepEqual(local.rpcUrls.default.http, ['http://127.0.0.1:9545']);
    const other = chainForDeployment(deployment(777_777, 'devnet'), 'http://10.0.0.5:8545');
    assert.deepEqual([other.id, other.name, other.rpcUrls.default.http], [777_777, 'devnet', ['http://10.0.0.5:8545']]);
  });
});
