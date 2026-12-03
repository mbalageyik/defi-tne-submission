/**
 * Provider: somebody new (a fresh address, not a seed account) connects a browser wallet, takes test
 * USDC from the faucet, registers as a Local provider on Provide, posts collateral, is qualified by the
 * attestor (the app has no attestor screen, so the attestor account does it directly) and places a
 * primary ask on an upcoming series of its grade. The chain shows each step.
 *
 * The browser wallet is a minimal EIP-1193 provider for an account the local node impersonates
 * (hardhat_impersonateAccount), so transactions need no key in the page.
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { DataClass, Grade, ProviderStatus, Region, VerificationTrack, capacityExchangeAbi, indexKey, providerRegistryAbi, tick as tickOf } from '@tne/sdk';
import { Session, button, closeBrowser } from './lib/browser.js';
import { address, allSeries, chainNow, client, eventually, sendAs, stack, persona, usdcOf } from './lib/stack.js';

after(closeBrowser);

async function rpc(method: string, params: readonly unknown[]): Promise<unknown> {
  const res = await fetch(stack().rpc, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const body = (await res.json()) as { result?: unknown; error?: { message: string } };
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result;
}

const record = async (who: `0x${string}`) =>
  client().readContract({ address: address('ProviderRegistry'), abi: providerRegistryAbi, functionName: 'getProvider', args: [who] });

const collateral = async (who: `0x${string}`): Promise<bigint> =>
  (await client().readContract({ address: address('CapacityExchange'), abi: capacityExchangeAbi, functionName: 'collateralOf', args: [who] }))[0];

describe('provider', () => {
  it('a new local provider registers, posts collateral, is qualified and places an ask', async (t) => {
    const me = privateKeyToAccount(generatePrivateKey()).address;
    t.diagnostic(`new provider ${me}`);
    await rpc('hardhat_impersonateAccount', [me]);
    await rpc('hardhat_setBalance', [me, '0x56bc75e2d63100000']); // 100 of the gas token
    const session = await Session.open({ label: 'provider', wallet: { address: me, chainId: stack().chainId } });
    try {
      await session.step('connect the browser wallet', async () => {
        await session.go('/provide');
        await session.connectBrowserWallet();
      });

      await session.step('take test USDC from the faucet', async () => {
        await button(session.page, /Faucet/).click();
        await eventually('the faucet to pay', async () => ((await usdcOf(me)) > 0n ? true : undefined), 60_000);
      });

      await session.step('register as a local provider', async () => {
        await session.settle();
        await session.page.getByLabel('Name buyers see').fill('E2E Homelab (test run)');
        await session.page.getByLabel(/^Entity/).fill('E2E Homelab');
        await session.page.getByLabel('Model id').fill('e2e-open-8b-instruct');
        await button(session.page, /^Register$/).click();
        await eventually('the registration', async () => ((await record(me)).status === ProviderStatus.Provisional ? true : undefined), 60_000);
      });
      const registered = await record(me);
      assert.equal(registered.kind, 0, 'registered as a Local provider');
      assert.equal(registered.region, Region.EUW);

      await session.step('post collateral', async () => {
        await session.settle();
        await session.page.getByLabel(/^Deposit/).first().fill('60');
        await button(session.page, /^(Approve and deposit|Deposit)$/).click();
        await eventually('the collateral deposit', async () => ((await collateral(me)) === 60_000_000n ? true : undefined), 60_000);
      });

      // the attestor qualifies the endpoint after its probes; the app has no screen for that role
      await sendAs(persona('Attestor 1').index, {
        address: address('ProviderRegistry'),
        abi: providerRegistryAbi,
        functionName: 'qualify',
        args: [me, Grade.G4, DataClass.D0, VerificationTrack.Attested, registered.modelDigest, `0x${'0'.repeat(64)}`],
      });
      assert.equal((await record(me)).status, ProviderStatus.Qualified);
      assert.equal(
        await client().readContract({ address: address('ProviderRegistry'), abi: providerRegistryAbi, functionName: 'entityConfirmed', args: [me] }),
        true,
        'qualification confirms the declared entity',
      );

      const now = await chainNow();
      const target = (await allSeries())
        .filter((s) => s.grade === Grade.G4 && s.region === Region.EUW && s.dataClass === DataClass.D0 && s.start > now + 300n)
        .sort((a, b) => Number(a.start - b.start))[0];
      assert.ok(target, 'an upcoming DGT.G4.EUW.D0 series is listed');
      t.diagnostic(`ask on series #${target.id} ${target.ticker}`);

      // a primary price must be at least 70% of the key's reference price: $0.700, or the floor when that is higher
      const tick = tickOf(target.grade);
      const reference = await client().readContract({ address: address('CapacityExchange'), abi: capacityExchangeAbi, functionName: 'referencePrice', args: [indexKey(target.grade, target.region, target.dataClass)] });
      assert.ok(reference > 0n, `the seed gives ${target.label} a reference price`);
      const floor = (((reference * 7_000n + 9_999n) / 10_000n + tick - 1n) / tick) * tick;
      const price = floor > 700_000n ? floor : 700_000n;
      t.diagnostic(`reference ${reference}, ask at ${price} per M dTok`);

      await session.step(`place an ask on series ${target.id}`, async () => {
        await session.go(`/series/${target.id}`);
        const ticket = session.page.getByRole('region', { name: 'Trade ticket' });
        await ticket.getByRole('tab', { name: 'Place ask' }).click();
        await ticket.getByText(/^Primary prices: at least \$/).first().waitFor({ state: 'visible', timeout: 15_000 });
        await ticket.getByLabel('Price', { exact: true }).fill((Number(price) / 1e6).toFixed(3));
        await ticket.getByLabel('Lots', { exact: true }).fill('1');
        await button(ticket, /^(Approve and place ask|Place ask)$/).click();
        await eventually(
          'the ask on the book',
          async () => {
            const ids = await client().readContract({ address: address('CapacityExchange'), abi: capacityExchangeAbi, functionName: 'activeOrderIds', args: [target.id] });
            for (const id of ids) {
              const o = await client().readContract({ address: address('CapacityExchange'), abi: capacityExchangeAbi, functionName: 'getOrder', args: [id] });
              if (o.maker.toLowerCase() === me.toLowerCase() && o.price === price && o.lots === 1n) return true;
            }
            return undefined;
          },
          60_000,
        );
      });
      assert.deepEqual(session.problems, [], 'console errors, uncaught exceptions or failed requests');
    } finally {
      await session.close();
      await rpc('hardhat_stopImpersonatingAccount', [me]).catch(() => undefined);
    }
  });
});
