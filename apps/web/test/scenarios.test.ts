/**
 * What settlement would pay (src/lib/scenarios.ts): the contract's settlement arithmetic at 100%, 80%
 * and 0% delivery, summed over a series' positions. The numbers are the seeded Kestrel Labs settlement
 * (SPEC §9 step 2): 20 daily lots for $178.56, 82.00% delivered, $45.10 back to buyers.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_EXCHANGE_PARAMS } from '@tne/sdk';
import { adderText, OUTCOME_HEAD, outcomeMode, OUTCOMES, outcomeText, scenarioPositions, settledOutcome, settlementScenarios } from '../src/lib/scenarios.js';
import { ruleText } from '../src/components/series/Scenarios.js';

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

/** A settled position as positionOf reports it (the seeded settlement of the snapshot's series #1). */
const settledPosition = (over: Partial<Parameters<typeof settledOutcome>[0]> = {}): Parameters<typeof settledOutcome>[0] => ({
  seller: '0x976EA74026E726554dB657fA54763abd0C3a0aa9',
  lots: 20n,
  notional: 178_560_000n,
  settled: true,
  defaulted: false,
  deliveredBps: 8_200,
  sellerPayout: 142_026_624n,
  refund: 32_140_800n,
  imbalance: 12_960_000n,
  collateralSlashed: 12_960_000n,
  vaultCovered: 0n,
  ...over,
});

describe('what settlement paid', () => {
  it('reads a settled position: the payout after the fee, and what went back to the holders and who paid it', () => {
    const o = settledOutcome(settledPosition());
    assert.deepEqual(
      [o.delivered, o.sellerFee, o.payout, o.refund, o.imbalance, o.slashed, o.covered, o.uncovered, o.toHolders],
      [146_419_200n, 4_392_576n, 142_026_624n, 32_140_800n, 12_960_000n, 12_960_000n, 0n, 0n, 45_100_800n],
    );
    assert.equal(o.payout + o.sellerFee + o.refund, o.notional, 'the escrow is accounted for');
    // Lisbon Homelab: 40% delivered, the imbalance paid by collateral and the Assurance Fund
    const lisbon = settledOutcome(settledPosition({ lots: 33n, notional: 294_150_000n, deliveredBps: 4_000, sellerPayout: 114_130_200n, refund: 176_490_000n, imbalance: 71_280_000n, collateralSlashed: 60_000_000n, vaultCovered: 11_280_000n }));
    assert.deepEqual([lisbon.sellerFee, lisbon.toHolders, lisbon.uncovered], [3_529_800n, 247_770_000n, 0n]);
    // collateral and the fund's cap ran out: the rest of the imbalance is said, not hidden
    const short = settledOutcome(settledPosition({ collateralSlashed: 6_000_000n, vaultCovered: 2_000_000n }));
    assert.deepEqual([short.uncovered, short.toHolders], [4_960_000n, 40_140_800n]);
  });

  it('shows what settlement would pay until a seller is settled, then what it paid', () => {
    const open = { lots: 20n, settled: false };
    const done = { lots: 15n, settled: true };
    assert.equal(outcomeMode([]), 'would-pay');
    assert.equal(outcomeMode([open, open]), 'would-pay');
    assert.equal(outcomeMode([done, open]), 'paid-so-far');
    assert.equal(outcomeMode([done, done, { lots: 0n, settled: false }]), 'paid', 'a seller without lots has nothing to settle');
    assert.deepEqual(
      (['would-pay', 'paid-so-far', 'paid'] as const).map((m) => OUTCOME_HEAD[m].title),
      ['What settlement would pay', 'What settlement paid so far', 'What settlement paid'],
    );
  });

  it('writes the rule in the page\'s unit, $/M dTok, never "per million dTok"', () => {
    const rule = ruleText(DEFAULT_EXCHANGE_PARAMS);
    assert.match(rule, /less the 3\.00% seller fee/);
    assert.match(rule, /\+ max\(15% × spot, \$0\.25\) in \$\/M\u00a0dTok/);
    assert.doesNotMatch(rule, /per million/);
  });
});
