/**
 * What settlement would pay (src/lib/scenarios.ts): the contract's settlement arithmetic at 100%, 80%
 * and 0% delivery, summed over a series' positions. The numbers are the seeded Kestrel Labs settlement
 * (SPEC §9 step 2): 20 daily lots for $178.56, 82.00% delivered, $45.10 back to buyers.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_EXCHANGE_PARAMS } from '@tne/sdk';
import { adderText, OUTCOMES, outcomeText, scenarioPositions, settlementScenarios } from '../src/lib/scenarios.js';

const DAY_LOT = 14_400_000n; // dTok in one lot of a one-day series
const KESTREL = { notional: 178_560_000n, lots: 20n }; // $0.620 per M dTok

describe('what settlement would pay', () => {
  it('pays the sellers what they delivered after the fee, and the holders the rest plus the imbalance', () => {
    const [full, short, none] = settlementScenarios({ positions: [KESTREL], lotDTok: DAY_LOT, spot: null, outcomes: [10_000, 8_200, 0] });
    assert.deepEqual(
      [full!.toSellers, full!.sellerFee, full!.refund, full!.imbalance, full!.toHolders],
      [173_203_200n, 5_356_800n, 0n, 0n, 0n],
      'delivered in full: nothing goes back',
    );
    assert.deepEqual(
      [short!.toSellers, short!.sellerFee, short!.refund, short!.imbalance, short!.toHolders, short!.shortfallDTok],
      [142_026_624n, 4_392_576n, 32_140_800n, 12_960_000n, 45_100_800n, 51_840_000n],
      '82% delivered: the seeded settlement, $45.10 back to buyers',
    );
    assert.deepEqual([none!.toSellers, none!.refund, none!.imbalance, none!.toHolders], [0n, 178_560_000n, 72_000_000n, 250_560_000n]);
    for (const s of [full!, short!, none!]) assert.equal(s.toSellers + s.sellerFee + s.refund, s.notional, 'the escrow is split exactly');
  });

  it("prices the shortfall at the key's index value when it is above the trade price", () => {
    const [, short] = settlementScenarios({ positions: [KESTREL], lotDTok: DAY_LOT, spot: 700_000n, outcomes: [10_000, 8_200] });
    // (0.70 - 0.62) + max(15% × 0.70, 0.25) = 0.33 per M dTok over 51.84M dTok short
    assert.equal(short!.imbalance, 17_107_200n);
  });

  it('sums every position and leaves empty ones out', () => {
    const one = settlementScenarios({ positions: [KESTREL], lotDTok: DAY_LOT, spot: null });
    const two = settlementScenarios({ positions: [KESTREL, KESTREL, { notional: 0n, lots: 0n }], lotDTok: DAY_LOT, spot: null });
    assert.deepEqual(OUTCOMES, [10_000, 8_000, 0]);
    assert.equal(two.length, 3);
    two.forEach((s, i) => {
      assert.equal(s.toHolders, one[i]!.toHolders * 2n);
      assert.equal(s.toSellers, one[i]!.toSellers * 2n);
    });
    assert.deepEqual(settlementScenarios({ positions: [], lotDTok: DAY_LOT, spot: null }).map((s) => s.notional), [0n, 0n, 0n]);
    assert.deepEqual(scenarioPositions([{ notional: 5n, lots: 1n }]), [{ notional: 5n, lots: 1n }]);
  });

  it('says the outcome and the adder rule in words', () => {
    assert.deepEqual(OUTCOMES.map(outcomeText), ['100%', '80%', '0%']);
    assert.equal(adderText(DEFAULT_EXCHANGE_PARAMS), 'max(15% × spot, $0.25)');
  });
});
