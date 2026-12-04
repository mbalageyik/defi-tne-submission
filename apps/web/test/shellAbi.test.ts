/** The shell's settlement-token ABI fragment (src/lib/shellAbi.ts) is the SDK's MockUSDC ABI, item for item. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mockUsdcAbi } from '@tne/sdk';
import { shellUsdcAbi } from '../src/lib/shellAbi.js';

describe('shell ABI fragment', () => {
  it('copies each item verbatim from the SDK ABI', () => {
    for (const item of shellUsdcAbi) {
      const sdk = mockUsdcAbi.find((x) => x.type === item.type && 'name' in x && x.name === item.name);
      assert.deepEqual(item, sdk, `${item.type} ${item.name}`);
    }
  });

  it('holds what the shell calls: symbol, decimals, the faucet limit and the faucet', () => {
    assert.deepEqual(
      shellUsdcAbi.filter((x) => x.type === 'function').map((x) => x.name),
      ['FAUCET_LIMIT', 'decimals', 'faucet', 'symbol'],
    );
  });
});
