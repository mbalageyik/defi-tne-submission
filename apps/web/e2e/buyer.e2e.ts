/**
 * Buyer, the core loop: a buyer buys one lot of an upcoming series that has asks; balance and holdings
 * update; the buyer signs an API key on Use; once the delivery window opens (the keeper's dev server
 * moves chain time), Try it streams a completion from the gateway, served by the seller's provider node;
 * the header's fast-forward moves past the window; the gateway's attestor reports delivery and the
 * keeper settles every seller; the buyer redeems, or the app shows there is nothing to redeem after
 * full delivery. It moves chain time, so `pnpm e2e` runs it last.
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { capacityExchangeAbi } from '@tne/sdk';
import { Session, button, closeBrowser } from './lib/browser.js';
import { address, advance, allSeries, chainNow, client, eventually, persona, primaryAsks, stack, unitsOf, usdcOf, type AskView, type SeriesView } from './lib/stack.js';

after(closeBrowser);

const book = async (seriesId: bigint) =>
  client().readContract({ address: address('CapacityExchange'), abi: capacityExchangeAbi, functionName: 'seriesBook', args: [seriesId] });

/** The soonest upcoming series with an ask by a provider whose node is online (so the gateway can serve it). */
async function pickSeries(): Promise<{ readonly series: SeriesView; readonly ask: AskView }> {
  const now = await chainNow();
  const upcoming = (await allSeries()).filter((s) => s.start > now + 120n).sort((a, b) => Number(a.start - b.start) || a.window - b.window);
  for (const series of upcoming) {
    const ask = (await primaryAsks(series.id)).find((a) => stack().servedProviders.has(a.maker.toLowerCase()));
    if (ask) return { series, ask };
  }
  throw new Error('no upcoming series has an ask from a provider with a node online');
}

describe('buyer', () => {
  it('buys a lot, calls the API through the gateway, and redeems after settlement', async (t) => {
    const buyer = persona('Indie developer');
    const { series, ask } = await pickSeries();
    t.diagnostic(`series #${series.id} ${series.ticker}, ask #${ask.id} by ${ask.maker} at ${ask.price} per M dTok`);
    const [, , quoted] = await client().readContract({ address: address('CapacityExchange'), abi: capacityExchangeAbi, functionName: 'quoteBuy', args: [ask.id, 1n] });
    const units0 = await unitsOf(buyer.address, series.id);
    const usdc0 = await usdcOf(buyer.address);
    const session = await Session.open({ label: 'buyer' });
    try {
      await session.step(`buy 1 lot of ${series.ticker} from ask #${ask.id}`, async () => {
        await session.go(`/series/${series.id}`);
        await session.actAs(buyer.name);
        // the order book has a Buy button per ask too: act inside the ticket
        const ticket = session.page.getByRole('region', { name: 'Trade ticket' });
        await ticket.getByRole('tab', { name: 'Buy' }).click();
        await ticket.getByLabel('Ask', { exact: true }).selectOption(String(ask.id));
        await ticket.getByLabel('Lots', { exact: true }).fill('1');
        await button(ticket, /^(Approve and buy|Buy)$/).click();
        await eventually('the units to arrive', async () => ((await unitsOf(buyer.address, series.id)) === units0 + 1n ? true : undefined), 60_000);
      });
      assert.equal(await usdcOf(buyer.address), usdc0 - quoted, 'the buyer paid exactly the quoted total (notional + fee)');

      let apiKey = '';
      await session.step('see the holding and sign an API key on Use', async () => {
        await session.go('/use');
        await session.page.getByRole('link', { name: series.name, exact: true }).first().waitFor({ state: 'visible', timeout: 30_000 });
        await button(session.page, /^Sign (an )?API key$/).click();
        // the key is shown once, as text in the SDK's format: tne_ + base64url(payload) + . + base64url(signature)
        const key = session.page.getByText(/^tne_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/).first();
        await key.waitFor({ state: 'visible', timeout: 30_000 });
        apiKey = (await key.innerText()).trim();
        const done = session.page.getByRole('button', { name: /copied/i });
        if ((await done.count()) > 0) await done.first().click();
      });

      await session.step('open the delivery window and stream from Try it', async () => {
        await advance(Number(series.start - (await chainNow())) + 5);
        await eventually(
          'the gateway to route the series to a connected seller',
          async () => {
            const view = (await (await fetch(`${stack().gateway}/v1/providers`)).json()) as { series: { seriesId: string | number; sellers: { seller: string; connected: boolean }[] }[] };
            const entry = view.series.find((s) => String(s.seriesId) === String(series.id));
            return entry?.sellers.some((s) => s.connected && s.seller.toLowerCase() === ask.maker.toLowerCase()) ? true : undefined;
          },
          60_000,
        );
        // the buyer can hold units of other series in delivery (the seed fills some): draw on the one it bought
        const pick = session.page.getByRole('combobox', { name: 'Series', exact: true });
        await eventually(
          `Try it to offer series #${series.id} once its window opens`,
          async () => ((await pick.locator(`option[value="${series.id}"]`).count()) > 0 ? true : undefined),
          60_000,
        );
        await pick.selectOption(String(series.id));
        const send = button(session.page, /^Send$/);
        await eventually('Try it to accept a prompt', async () => ((await send.isEnabled()) ? true : undefined), 60_000);
        await send.click();
        await session.page.getByText(/served by/).first().waitFor({ state: 'visible', timeout: 60_000 });
        await session.page.getByText(/metered/).first().waitFor({ state: 'visible', timeout: 10_000 });
        t.diagnostic(`Try it: ${(await session.page.getByText(/served by/).first().innerText()).replace(/\s+/g, ' ')}`);
      });
      const usage = (await (await fetch(`${stack().gateway}/v1/usage`, { headers: { authorization: `Bearer ${apiKey}` } })).json()) as {
        series: { seriesId: string | number; requests: number }[];
      };
      assert.ok(
        usage.series.some((u) => String(u.seriesId) === String(series.id) && u.requests >= 1),
        'the gateway metered the request against the series',
      );

      await session.step('fast-forward past the window with the header control', async () => {
        const ff = session.page.getByRole('group', { name: /Fast-forward/ }).getByRole('button', { name: /1 h/ });
        while ((await chainNow()) < series.end) {
          await ff.first().click();
          await session.settle(60_000);
        }
      });

      await session.step('settlement', async () => {
        await eventually('every seller of the series to settle', async () => ((await book(series.id)).finalized ? true : undefined), 180_000, 1_000);
      });

      const final = await book(series.id);
      const seller = await client().readContract({ address: address('CapacityExchange'), abi: capacityExchangeAbi, functionName: 'positionOf', args: [series.id, ask.maker] });
      t.diagnostic(`settled: seller delivered ${seller.deliveredBps} bps${seller.defaulted ? ' (no report: grace)' : ''}; buyer pool ${final.buyerPool}`);
      const units = await unitsOf(buyer.address, series.id);
      const payout = final.primaryLots > final.redeemedLots ? (final.buyerPool * units) / (BigInt(final.primaryLots) - BigInt(final.redeemedLots)) : 0n;
      await session.step(payout > 0n ? 'redeem' : 'nothing to redeem after full delivery', async () => {
        await session.go('/use');
        const fold = session.page.getByRole('button', { name: /^Show them$/ });
        if (payout === 0n && (await fold.count()) > 0) await fold.first().click();
        const row = session.page.getByRole('row').filter({ has: session.page.getByRole('link', { name: series.name, exact: true }) }).first();
        await row.waitFor({ state: 'visible', timeout: 30_000 });
        if (payout > 0n) {
          const usdc1 = await usdcOf(buyer.address);
          await row.getByRole('button', { name: 'Redeem' }).click();
          await eventually('the redemption', async () => ((await unitsOf(buyer.address, series.id)) === 0n ? true : undefined), 60_000);
          assert.ok((await usdcOf(buyer.address)) >= usdc1 + payout, 'the redemption paid the holder its share of the buyer pool');
        } else {
          await row.getByText(/nothing to redeem/).first().waitFor({ state: 'visible', timeout: 30_000 });
        }
      });
      assert.deepEqual(session.problems, [], 'console errors, uncaught exceptions or failed requests');
    } finally {
      await session.close();
    }
  });
});
