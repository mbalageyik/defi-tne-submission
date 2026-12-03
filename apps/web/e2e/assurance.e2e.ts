/**
 * Assurance: the fund's liquidity provider deposits into the Delivery Assurance Fund (ERC-4626) on the
 * Assurance page and withdraws the same amount; the chain shows the shares minted and burned and the
 * settlement token moving both ways.
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assuranceVaultAbi } from '@tne/sdk';
import { Session, button, closeBrowser } from './lib/browser.js';
import { address, client, eventually, persona, usdcOf } from './lib/stack.js';

after(closeBrowser);

const shares = async (owner: `0x${string}`): Promise<bigint> =>
  client().readContract({ address: address('AssuranceVault'), abi: assuranceVaultAbi, functionName: 'balanceOf', args: [owner] });

describe('assurance', () => {
  it('the Assurance LP deposits 100 into the fund, then withdraws 100', async (t) => {
    const lp = persona('Assurance LP');
    const session = await Session.open({ label: 'assurance' });
    try {
      const shares0 = await shares(lp.address);
      const usdc0 = await usdcOf(lp.address);
      assert.ok(usdc0 >= 100_000_000n, 'the seed funds the LP with test USDC');

      await session.step('open the fund as the LP', async () => {
        await session.go('/assurance');
        await session.actAs(lp.name);
      });

      await session.step('deposit', async () => {
        await session.page.getByLabel(/^Deposit/).first().fill('100');
        await button(session.page, /^(Approve and deposit|Deposit)$/).click();
        await eventually('the deposit to land', async () => ((await shares(lp.address)) > shares0 ? true : undefined), 60_000);
      });
      const shares1 = await shares(lp.address);
      t.diagnostic(`100 tUSDC minted ${shares1 - shares0} shares`);
      assert.equal(await usdcOf(lp.address), usdc0 - 100_000_000n, 'exactly 100 tUSDC left the LP');

      await session.step('withdraw', async () => {
        await session.settle();
        await session.page.getByLabel(/^Withdraw/).first().fill('100');
        await button(session.page, /^Withdraw$/).click();
        await eventually('the withdrawal to land', async () => ((await shares(lp.address)) < shares1 ? true : undefined), 60_000);
      });
      assert.equal(await usdcOf(lp.address), usdc0, 'the 100 tUSDC came back');
      // ERC-4626 rounds in the fund's favour: the shares burned for the assets may exceed those minted by a unit
      assert.ok(shares0 - (await shares(lp.address)) <= 2n, 'withdrawing what was deposited burns the shares it minted, to rounding');
      assert.deepEqual(session.problems, [], 'console errors, uncaught exceptions or failed requests');
    } finally {
      await session.close();
    }
  });
});
