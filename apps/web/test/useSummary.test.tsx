/**
 * The top of Use (docs/DESIGN.md §4.7): Redeem all (one redeem per redeemable series) and the API key's
 * state in words.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { capacityExchangeAbi } from '@tne/sdk';
import { keyState, planRedeemAll } from '../src/components/use/UseSummary.js';
import type { Holding } from '../src/lib/use.js';
import { protocol, SERIES } from './fixtures.js';

const P = protocol(31337);
const BOOK = { primaryLots: 6n, settledLots: 0n, redeemedLots: 0n, sellerCount: 1, settledSellers: 1, escrow: 0n, buyerPool: 0n, redeemedAmount: 0n, finalized: true };
const h = (seriesId: bigint, phase: Holding['phase'], payout: bigint | null, units = 2n): Holding => ({ seriesId, ticker: `T${seriesId}`, series: SERIES, book: BOOK, phase, units, ratePerMinute: 0n, payout });

describe('the top of Use', () => {
  it('redeems every finalized series with a payout, one after another, and nothing else', () => {
    const plan = planRedeemAll(P, { holdings: [h(7n, 'finalized', 20_000n, 3n), h(8n, 'finalized', 0n), h(9n, 'delivering', null), h(12n, 'finalized', 50_000n, 1n)] });
    assert.deepEqual(
      plan?.steps.map((s) => [s.label, s.request.address, s.request.abi === capacityExchangeAbi, s.request.functionName, s.request.args]),
      [
        ['Redeem 3 units of #7', P.addresses.exchange, true, 'redeem', [7n, 3n]],
        ['Redeem 1 unit of #12', P.addresses.exchange, true, 'redeem', [12n, 1n]],
      ],
    );
    assert.equal(planRedeemAll(P, { holdings: [h(9n, 'trading', null)] }), null);
  });

  it('says the API key state in words', () => {
    assert.deepEqual(keyState(null, 1_000), { text: 'none signed in this tab', active: false });
    assert.deepEqual(keyState({ exp: 999 }, 1_000), { text: 'expired: sign a new one', active: false });
    assert.deepEqual(keyState({ exp: 1_000 + 29 * 86_400 }, 1_000), { text: 'active · expires in 29 d', active: true });
  });
});
