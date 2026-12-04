/**
 * The error-mapping layer (lib/errors.ts) for the rules the security review added: every new custom
 * error reads as a sentence, and errors whose meaning depends on the call or its arguments are worded
 * for that case. Gateway refusals read by their code.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ContractFunctionRevertedError, encodeErrorResult, type Abi } from 'viem';
import { assuranceVaultAbi, capacityExchangeAbi, commitmentDeskAbi, computePriceIndexAbi, providerRegistryAbi, SliceState } from '@tne/sdk';
import { explainError, priceFloorOf } from '../src/lib/errors.js';
import { GatewayError } from '../src/lib/gateway.js';

const revert = (abi: Abi, errorName: string, args: readonly unknown[] = []) =>
  new ContractFunctionRevertedError({ abi, functionName: 'x', data: encodeErrorResult({ abi, errorName, args } as never) });

const KEY = `0x${'ab'.repeat(32)}` as const;
const ADDRESS = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

describe('error mapping for the review fixes', () => {
  it('gives every error the fix commits added a sentence of its own', () => {
    const added: readonly [Abi, string, readonly unknown[]][] = [
      [capacityExchangeAbi as Abi, 'NoReferencePrice', [KEY]],
      [capacityExchangeAbi as Abi, 'PriceBelowReference', [600_000n, 1_000_000n]],
      [providerRegistryAbi as Abi, 'ReservedEntity', [KEY]],
      [computePriceIndexAbi as Abi, 'ReleaseTooSoon', [KEY, 7n]],
      [assuranceVaultAbi as Abi, 'InvalidExitParams', [60n, 60n]],
      [commitmentDeskAbi as Abi, 'InvalidFloorParams', [5_000, 60n]],
      [commitmentDeskAbi as Abi, 'TransferByTooLate', [2_000_000_000n, 1_900_000_000n]],
    ];
    for (const [abi, name, args] of added) {
      const e = explainError(revert(abi, name, args));
      assert.equal(e.errorName, name);
      assert.ok(!e.title.startsWith('The contract rejected the call'), `${name}: ${e.title}`);
      assert.ok(e.title.endsWith(`(${name})`), e.title);
    }
  });

  it('states the lowest primary price with the reference price', () => {
    assert.equal(priceFloorOf(1_000_000n), 700_000n);
    assert.equal(priceFloorOf(1_000_001n), 700_001n, 'rounded up');
    assert.equal(
      explainError(revert(capacityExchangeAbi as Abi, 'PriceBelowReference', [600_000n, 1_000_000n])).title,
      'Primary prices must be at least 70% of the reference price $1.000: at least $0.700 per M dTok (PriceBelowReference)',
    );
  });

  it('words a collateral shortfall for the call: the maker at a buy, the seller at a withdrawal', () => {
    const e = revert(capacityExchangeAbi as Abi, 'InsufficientCollateral', [60_000_000n, 119_275_676n]);
    assert.match(explainError(e, { functionName: 'buy' }).title, /^The seller's collateral does not cover this fill's default exposure \(\$60\.00 deposited, \$119\.28 required\): pick another ask/);
    assert.match(explainError(e, { functionName: 'withdrawCollateral' }).title, /^Only collateral above the requirement can be withdrawn/);
    assert.match(explainError(e, { functionName: 'placeAsk' }).title, /deposit more on Provide/);
    assert.match(explainError(e).title, /default exposure of filled positions \(\$60\.00 deposited, \$119\.28 required\)/);
  });

  it('points at the exit window when the fund allows no withdrawal at all', () => {
    const closed = explainError(revert(assuranceVaultAbi as Abi, 'ERC4626ExceededMaxWithdraw', [ADDRESS, 100_000_000n, 0n]));
    assert.match(closed.title, /^Withdrawals open only inside your exit window: request an exit/);
    const some = explainError(revert(assuranceVaultAbi as Abi, 'ERC4626ExceededMaxWithdraw', [ADDRESS, 100_000_000n, 40_000_000n]));
    assert.equal(some.title, 'At most $40.00 can be withdrawn now (ERC4626ExceededMaxWithdraw)');
    assert.match(explainError(revert(assuranceVaultAbi as Abi, 'ERC4626ExceededMaxRedeem', [ADDRESS, 5n, 0n])).title, /exit window/);
  });

  it('explains a delisting a match overtook, and an authority that changed since listing', () => {
    const overtaken = explainError(revert(commitmentDeskAbi as Abi, 'InvalidState', [4n, SliceState.Matched]), { functionName: 'withdraw' });
    assert.match(overtaken.title, /matched the slice before the delisting landed: nothing moved/);
    assert.equal(
      explainError(revert(commitmentDeskAbi as Abi, 'InvalidState', [4n, SliceState.Listed]), { functionName: 'settle' }).title,
      'The slice is not in a state that allows this step (InvalidState)',
    );
    const rotated = explainError(revert(commitmentDeskAbi as Abi, 'UnknownAuthority', [KEY]), { functionName: 'submitConsent' });
    assert.match(rotated.title, /changed or was removed since listing/);
    assert.match(explainError(revert(commitmentDeskAbi as Abi, 'UnknownAuthority', [KEY]), { functionName: 'list' }).title, /^No consent authority is set/);
    assert.match(explainError(revert(commitmentDeskAbi as Abi, 'KybRequired', [ADDRESS])).title, /^0x7099…79C8 is not KYB-cleared/);
    assert.match(explainError(revert(commitmentDeskAbi as Abi, 'TransferByTooLate', [2_000_000_000n, 1_900_000_000n])).title, /at the latest/);
    assert.equal(explainError(revert(commitmentDeskAbi as Abi, 'ZeroValue', []), { functionName: 'claim' }).title, 'Nothing is held for this account (ZeroValue)');
  });

  it('reads gateway refusals by their code, keeping the gateway message as detail', () => {
    const wrong = explainError(new GatewayError('Invalid API key: this key is for http://127.0.0.1:9 on chain 31337, not this gateway', 401, 'invalid_api_key'));
    assert.equal(wrong.title, 'This key was signed for another gateway or chain: sign a new key here');
    assert.match(wrong.detail, /not this gateway/);
    assert.match(explainError(new GatewayError('Invalid API key: this key names no gateway: sign a new key for this gateway', 401, 'invalid_api_key')).title, /names no gateway/);
    assert.equal(explainError(new GatewayError('API key has been revoked', 401, 'revoked_api_key')).title, 'This API key was revoked: sign a new one');
    assert.match(explainError(new GatewayError('About 9000 prompt tokens exceed', 400, 'context_length_exceeded')).title, /shorten the prompt/);
    assert.equal(explainError(new GatewayError('No seller is connected', 503, 'no_provider_available')).title, 'No seller is connected', 'other codes keep the gateway message');
  });
});
