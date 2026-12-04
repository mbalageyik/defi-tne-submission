/**
 * Assurance: the fund's liquidity provider deposits into the Delivery Assurance Fund (ERC-4626) on the
 * Assurance page, then leaves in the two steps the fund requires: it requests an exit, sees withdrawals
 * held for the cooldown, and withdraws the same amount once its window opens. The chain shows the shares
 * minted and burned and the settlement token moving both ways.
 *
 * Ops (the governor) first sets the exit timing to its shortest, a 1-hour cooldown and a 1-hour window,
 * so the journey moves chain time one hour instead of a day (the later journeys trade in the next
 * hourly series); the app has no governance screen, so Ops does it directly, and the timing is put back
 * at the end.
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assuranceVaultAbi } from '@tne/sdk';
import { Session, button, closeBrowser } from './lib/browser.js';
import { address, advance, chainNow, client, eventually, persona, sendAs, usdcOf } from './lib/stack.js';

after(closeBrowser);

const vault = () => address('AssuranceVault');
const read = <T>(functionName: string, args: readonly unknown[] = []): Promise<T> =>
  client().readContract({ address: vault(), abi: assuranceVaultAbi, functionName, args } as never) as Promise<T>;
const shares = (owner: `0x${string}`): Promise<bigint> => read<bigint>('balanceOf', [owner]);
const exitWindowOf = (owner: `0x${string}`): Promise<readonly [bigint, bigint]> => read<readonly [bigint, bigint]>('exitWindowOf', [owner]);

const HOUR = 3_600n;

describe('assurance', () => {
  it('the Assurance LP deposits 100 into the fund, requests an exit, and withdraws 100 inside its window', async (t) => {
    const lp = persona('Assurance LP');
    const ops = persona('T&E Ops');
    const [cooldown0, window0] = await Promise.all([read<bigint>('exitCooldown'), read<bigint>('exitWindow')]);
    await sendAs(ops.index, { address: vault(), abi: assuranceVaultAbi, functionName: 'setExitParams', args: [HOUR, HOUR] });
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

      await session.step('request an exit', async () => {
        await session.settle();
        await button(session.page, /^Request (a new )?exit$/).click();
        await eventually('the exit request', async () => ((await exitWindowOf(lp.address))[0] > (await chainNow()) ? true : undefined), 60_000);
        await session.settle();
        await session.page.getByText(/^Exit requested: your window opens /).first().waitFor({ state: 'visible', timeout: 30_000 });
      });
      const [opensAt, closesAt] = await exitWindowOf(lp.address);
      assert.equal(closesAt - opensAt, HOUR, 'a 1-hour window');
      assert.equal(await read<bigint>('exitSharesOf', [lp.address]), shares1, 'the request covers every share held');
      assert.equal(await read<bigint>('maxWithdraw', [lp.address]), 0n, 'nothing leaves during the cooldown');

      await session.step('withdrawals wait for the window', async () => {
        await session.page.getByLabel(/^Withdraw/).first().fill('100');
        await session.page.getByText(/^Your exit window opens /).first().waitFor({ state: 'visible', timeout: 15_000 });
        assert.equal(await button(session.page, /^Withdraw$/).isDisabled(), true, 'Withdraw is disabled in the cooldown');
      });

      await session.step('the cooldown passes and the window opens', async () => {
        await advance(Number(opensAt - (await chainNow())) + 5);
        await session.page.reload();
        await session.settle();
        await session.page.getByText(/^Your exit window is open until /).first().waitFor({ state: 'visible', timeout: 30_000 });
      });

      await session.step('withdraw inside the window', async () => {
        await session.page.getByLabel(/^Withdraw/).first().fill('100');
        await button(session.page, /^Withdraw$/).click();
        await eventually('the withdrawal to land', async () => ((await shares(lp.address)) < shares1 ? true : undefined), 60_000);
      });
      assert.ok((await chainNow()) < closesAt, 'withdrawn before the window closed');
      assert.equal(await usdcOf(lp.address), usdc0, 'the 100 tUSDC came back');
      // ERC-4626 rounds in the fund's favour: the shares burned for the assets may exceed those minted by a unit
      assert.ok(shares0 - (await shares(lp.address)) <= 2n, 'withdrawing what was deposited burns the shares it minted, to rounding');
      assert.deepEqual(session.problems, [], 'console errors, uncaught exceptions or failed requests');
    } finally {
      await session.close();
      await sendAs(ops.index, { address: vault(), abi: assuranceVaultAbi, functionName: 'setExitParams', args: [cooldown0, window0] }).catch(() => undefined);
    }
  });
});
