/**
 * The market-activity planner (contracts/scripts/lib/activity.ts) on plain data: the index sufficiency
 * tests, the trade plan (every limit met, nothing planned twice in a period, others' prints diluted or
 * left alone), the seeded price walk (bounds, ticks, determinism) and the top-up rules.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Hex } from 'viem';
import {
  ACTIVITY_BUYERS,
  ACTIVITY_MARKETS,
  DEFAULT_WALK,
  FAUCET_LIMIT,
  PeriodTally,
  SUFFICIENCY,
  assessPrints,
  collateralDeposit,
  driftReferencePeriod,
  faucetDraws,
  fillExposure,
  gasTopUp,
  isDrifted,
  isOutlier,
  periodLevel,
  planTrades,
  primaryPriceFloor,
  requiredCollateral,
  roundToTickNearest,
  seededBps,
  seededIndex,
  seededOrder,
  selectMarkets,
  sellerPrice,
  type PlanInput,
  type PlannedTrade,
  type PrintVolume,
  type Trader,
} from '../../../contracts/scripts/lib/activity.js';
import { ACCOUNT_COUNT, DEMO_ACCOUNT_INFO, IDX, childKey, demoAccounts } from '../../../contracts/scripts/lib/accounts.js';
import { BUYERS, COMPLETED_SERIES, HISTORY_MARKETS, OPEN_MARKETS, OPEN_ORDERS, PROVIDERS, providerSpec } from '../../../contracts/scripts/lib/seedPlan.js';
import { DEFAULT_EXCHANGE_PARAMS, DEV_ACCOUNTS, IndexFlag, ProviderKind } from '@tne/sdk';

const H_LOT = 600_000n; // dTok per lot of an hourly series
const ent = (n: number): Hex => `0x${n.toString(16).padStart(64, '0')}`;
const buyers: Trader[] = ACTIVITY_BUYERS.map((index) => ({ index, entity: ent(1_000 + index) }));
const sellersOf = (m: (typeof ACTIVITY_MARKETS)[number]): Trader[] => m.sellers.map((index) => ({ index, entity: ent(2_000 + index) }));
const entityOf = (index: number): Hex => (ACTIVITY_BUYERS.includes(index) ? ent(1_000 + index) : ent(2_000 + index));

/** The prints a plan's trades record. */
const printsOf = (trades: readonly PlannedTrade[], lotDTok = H_LOT): PrintVolume[] =>
  trades.map((t) => ({ buyerEntity: entityOf(t.buyer), sellerEntity: entityOf(t.seller), volume: t.lots * lotDTok }));

const input = (m: (typeof ACTIVITY_MARKETS)[number], over: Partial<PlanInput> = {}): PlanInput => ({
  existing: [],
  buyers,
  sellers: sellersOf(m),
  lotDTok: H_LOT,
  lots: 1n,
  minTrades: 5,
  maxTrades: 12,
  ...over,
});

describe('sufficiency (ComputePriceIndex tests)', () => {
  const p = (b: number, s: number, volume: bigint): PrintVolume => ({ buyerEntity: ent(b), sellerEntity: ent(s), volume });

  it('flags an empty period NO_TRADES only, and a thin one LOW_N and LOW_PAIRS', () => {
    assert.deepEqual(assessPrints([]).flags, IndexFlag.NO_TRADES);
    const thin = assessPrints([p(1, 11, 10n), p(2, 12, 10n)]);
    assert.ok(thin.flags & IndexFlag.LOW_N && thin.flags & IndexFlag.LOW_PAIRS);
    assert.equal(thin.sufficient, false);
  });

  it('accepts exactly 20% per buyer, 30% per seller and 40% per pair, and refuses one unit more', () => {
    // five buyers at 20% each, four sellers at 30/30/20/20
    const ok = [p(1, 11, 2n), p(2, 12, 2n), p(3, 13, 2n), p(4, 14, 2n), p(5, 11, 1n), p(5, 12, 1n)];
    const a = assessPrints(ok);
    assert.equal(a.sufficient, true);
    assert.deepEqual([a.n, a.pairs, a.volume, a.maxBuyer, a.maxSeller], [6, 6, 10n, 2n, 3n]);
    assert.ok(assessPrints([...ok.slice(0, 5), p(5, 11, 2n)]).flags & IndexFlag.CONTRIBUTOR_CONCENTRATION);
    assert.ok(assessPrints([p(1, 11, 3n), p(2, 12, 2n), p(3, 13, 2n), p(4, 14, 2n), p(5, 12, 1n)]).flags & IndexFlag.BUYER_CONCENTRATION);
    // one pair holding 4 of 10 passes, 5 of 11 does not
    const pairs = [p(1, 11, 4n), p(2, 12, 1n), p(3, 13, 1n), p(4, 14, 1n), p(5, 15, 1n), p(6, 16, 1n), p(7, 17, 1n)];
    assert.equal(assessPrints(pairs).flags & IndexFlag.PAIR_CONCENTRATION, 0);
    assert.ok(assessPrints([p(1, 11, 1n), ...pairs]).flags & IndexFlag.PAIR_CONCENTRATION);
  });

  it('ignores related prints (same entity on both sides), as the index does', () => {
    const t = new PeriodTally([p(1, 1, 100n), p(2, 12, 5n)]);
    assert.deepEqual([t.n, t.volume], [1, 5n]);
  });

  it('holds a VWAP more than 30% from the official value, not exactly 30%', () => {
    assert.equal(isOutlier(1_300_000n, 1_000_000n), false);
    assert.equal(isOutlier(1_300_001n, 1_000_000n), true);
    assert.equal(isOutlier(700_000n, 1_000_000n), false);
    assert.equal(isOutlier(5n, 0n), false, 'no official value: no outlier test');
  });
});

describe('trade plan', () => {
  it('makes a quiet period of every key SUFFICIENT with the fewest trades its sellers allow', () => {
    const expected: Record<string, number> = { 'DGT.G1.USE.D2': 5, 'DGT.G2.EUW.D2': 7, 'DGT.G3.EUW.D1': 5, 'DGT.G4.EUW.D0': 5 };
    for (const m of ACTIVITY_MARKETS) {
      const plan = planTrades(input(m));
      assert.equal(plan.reached, true, m.label);
      assert.equal(plan.trades.length, expected[m.label], m.label);
      assert.equal(plan.before.flags, IndexFlag.NO_TRADES);
      const after = assessPrints(printsOf(plan.trades));
      assert.deepEqual(after, plan.after);
      assert.equal(after.sufficient, true);
      assert.ok(after.maxBuyer * 10_000n <= after.volume * SUFFICIENCY.maxBuyerBps);
      assert.ok(after.maxSeller * 10_000n <= after.volume * SUFFICIENCY.maxSellerBps);
      assert.ok(after.maxPair * 10_000n <= after.volume * SUFFICIENCY.maxPairBps);
      for (const t of plan.trades) {
        assert.ok(m.sellers.includes(t.seller), `${m.label}: #${t.seller} is an eligible seller`);
        assert.ok(BUYERS.includes(t.buyer));
      }
    }
  });

  it('is idempotent within a period: planned again from the chain, it holds only what is still missing', () => {
    for (const m of ACTIVITY_MARKETS) {
      const full = planTrades(input(m, { lots: 2n }));
      assert.deepEqual(planTrades(input(m, { lots: 2n, existing: printsOf(full.trades) })).trades, [], `${m.label}: nothing after the whole plan`);
      for (let k = 1; k < full.trades.length; k++) {
        const rest = planTrades(input(m, { lots: 2n, existing: printsOf(full.trades.slice(0, k)) }));
        assert.equal(rest.reached, true);
        assert.equal(rest.trades.length, full.trades.length - k, `${m.label}: after ${k} trades landed`);
      }
    }
  });

  it('trades on past the sufficiency minimum to the target number of prints, keeping every limit', () => {
    const m = ACTIVITY_MARKETS[0]!;
    const plan = planTrades(input(m, { minTrades: 8 }));
    assert.equal(plan.reached, true);
    // eight equal trades would leave one of seven buyers at 25%: the plan goes on to ten (20% at most)
    assert.equal(plan.after.n, 10);
    assert.equal(plan.after.sufficient, true);
  });

  it('dilutes a buyer that took more than 20% (a judge acting as a demo buyer), using the other buyers', () => {
    const m = ACTIVITY_MARKETS[1]!;
    const judge: PrintVolume = { buyerEntity: entityOf(IDX.indie), sellerEntity: entityOf(IDX.kestrel), volume: 6n * H_LOT };
    const plan = planTrades(input(m, { existing: [judge], lots: 2n }));
    assert.equal(plan.reached, true);
    assert.ok(plan.trades.every((t) => t.buyer !== IDX.indie), 'the buyer that holds the most gets no more');
    assert.equal(assessPrints([judge, ...printsOf(plan.trades)]).sufficient, true);
  });

  it('doubles the lot size to dilute a large print of an outside buyer, up to maxLots', () => {
    const m = ACTIVITY_MARKETS[3]!;
    const outside: PrintVolume = { buyerEntity: ent(9_999), sellerEntity: entityOf(IDX.lisbon), volume: 40n * H_LOT };
    const plan = planTrades(input(m, { existing: [outside], lots: 1n, maxTrades: 12, maxLots: 32n }));
    assert.equal(plan.reached, true);
    assert.ok(plan.lotsPerTrade > 1n);
    assert.equal(assessPrints([outside, ...printsOf(plan.trades)]).sufficient, true);
  });

  it('reports a print too large to dilute as unreachable', () => {
    const m = ACTIVITY_MARKETS[0]!;
    const whale: PrintVolume = { buyerEntity: ent(9_999), sellerEntity: entityOf(IDX.halden), volume: 1_000_000n * H_LOT };
    const plan = planTrades(input(m, { existing: [whale], lots: 1n, maxTrades: 12, maxLots: 32n }));
    assert.equal(plan.reached, false);
    assert.ok(plan.after.flags & IndexFlag.BUYER_CONCENTRATION);
  });

  it('never pairs a buyer with a seller of the same entity, and stops when no seller is left', () => {
    const m = ACTIVITY_MARKETS[0]!;
    const sameEntity = buyers.map((b) => ({ index: b.index, entity: ent(2_000 + IDX.halden) }));
    const plan = planTrades(input(m, { buyers: sameEntity, sellers: [{ index: IDX.halden, entity: ent(2_000 + IDX.halden) }] }));
    assert.deepEqual(plan.trades, []);
    assert.equal(plan.reached, false);
  });

  it('with varied lot sizes, every period of a long run still ends SUFFICIENT within 16 trades', () => {
    for (const m of ACTIVITY_MARKETS) {
      for (let period = 0n; period < 150n; period++) {
        const plan = planTrades({
          ...input(m, { lots: 2n, maxTrades: 16, minTrades: 5 + seededIndex(3, 'tne-demo', 'trades', m.label, period) }),
          buyers: seededOrder(buyers, 'tne-demo', 'buyers', m.label, period),
          sellers: seededOrder(sellersOf(m), 'tne-demo', 'sellers', m.label, period),
          lotsFor: (ordinal, base) => base + BigInt(seededIndex(3, 'tne-demo', 'lots', m.label, period, ordinal) - 1) * (base / 2n > 0n ? base / 2n : 1n),
        });
        assert.equal(plan.reached, true, `${m.label} period ${period}`);
      }
    }
  });

  it('refuses nonsense inputs', () => {
    assert.throws(() => planTrades(input(ACTIVITY_MARKETS[0]!, { lots: 0n })), /lots/);
    assert.throws(() => planTrades(input(ACTIVITY_MARKETS[0]!, { lotDTok: 0n })), /lotDTok/);
  });
});

describe('price walk', () => {
  it('stays on the tick, within ±25% of the base and within 20% of the reference (inside the 30% outlier band)', () => {
    for (const m of ACTIVITY_MARKETS) {
      let reference: bigint | undefined;
      for (let period = 490_000n; period < 490_400n; period++) {
        const level = periodLevel({ seed: 'tne-demo', label: m.label, base: m.base, tick: m.tick, period, reference });
        assert.equal(level % m.tick, 0n);
        assert.ok(level * 4n >= m.base * 3n - 4n * m.tick && level * 4n <= m.base * 5n + 4n * m.tick, `${m.label} ${level}`);
        if (reference !== undefined) assert.equal(isOutlier(level, reference), false);
        reference = level;
      }
    }
  });

  it('is deterministic in its inputs and differs between seeds', () => {
    const m = ACTIVITY_MARKETS[1]!;
    const at = (seed: string, period: bigint) => periodLevel({ seed, label: m.label, base: m.base, tick: m.tick, period, reference: 2_460_000n });
    assert.equal(at('tne-demo', 7n), at('tne-demo', 7n));
    const levels = new Set(Array.from({ length: 20 }, (_, i) => at('tne-demo', BigInt(i))));
    assert.ok(levels.size > 5, 'the level moves from period to period');
    assert.ok(Array.from({ length: 20 }, (_, i) => at('a', BigInt(i)) !== at('b', BigInt(i))).some(Boolean));
  });

  it('pulls a reference far from the base back toward it by at most 20% a period', () => {
    const m = ACTIVITY_MARKETS[1]!;
    const high = periodLevel({ seed: 's', label: m.label, base: m.base, tick: m.tick, period: 1n, reference: m.base * 3n });
    assert.equal(high, roundToTickNearest((m.base * 3n * 8_000n) / 10_000n, m.tick));
    const low = periodLevel({ seed: 's', label: m.label, base: m.base, tick: m.tick, period: 1n, reference: m.base / 3n });
    assert.equal(low, roundToTickNearest(((m.base / 3n) * 12_000n) / 10_000n, m.tick));
    assert.equal(isOutlier(high, m.base * 3n), false);
    assert.equal(isOutlier(low, m.base / 3n), false);
    assert.equal(DEFAULT_WALK.maxMoveBps < SUFFICIENCY.outlierBandBps, true);
  });

  it('starts from the base without a reference and prices each seller within two ticks of the level', () => {
    const m = ACTIVITY_MARKETS[3]!;
    const level = periodLevel({ seed: 's', label: m.label, base: m.base, tick: m.tick, period: 5n });
    assert.ok(level * 100n >= m.base * 95n && level * 100n <= m.base * 105n);
    for (const seller of m.sellers) {
      const p = sellerPrice('s', m.label, 5n, seller, level, m.tick);
      assert.equal(p % m.tick, 0n);
      assert.ok(p >= level - 2n * m.tick && p <= level + 2n * m.tick);
    }
    assert.equal(sellerPrice('s', m.label, 5n, 9, m.tick, m.tick) >= m.tick, true, 'never below one tick');
  });

  it('keeps within 40% of the drift reference (inside the 50% drift band) where the other bounds allow it', () => {
    const m = ACTIVITY_MARKETS[1]!;
    // a released jump left the drift reference 35% above the base: the walk still never trips the drift hold
    const driftReference = (m.base * 135n) / 100n;
    let reference: bigint | undefined;
    for (let period = 1n; period < 200n; period++) {
      const level = periodLevel({ seed: 'tne-demo', label: m.label, base: m.base, tick: m.tick, period, reference, driftReference });
      assert.equal(isDrifted(level, driftReference), false, `period ${period}: ${level}`);
      if (reference !== undefined) assert.equal(isOutlier(level, reference), false);
      reference = level;
    }
    // a drift reference 40% below the base pulls the level down to within 40% of it (to the tick)
    const dref = (m.base * 60n) / 100n;
    const low = periodLevel({ seed: 's', label: m.label, base: m.base, tick: m.tick, period: 3n, reference: m.base, driftReference: dref });
    assert.ok(low <= (dref * 14n) / 10n + m.tick, `${low}`);
    assert.equal(isDrifted(low, dref), false);
    assert.equal(isOutlier(low, m.base), false);
    // one that no level within 20% of the reference can meet is left aside (the other bounds win)
    const apart = periodLevel({ seed: 's', label: m.label, base: m.base, tick: m.tick, period: 3n, reference: m.base, driftReference: m.base / 2n });
    assert.equal(apart, periodLevel({ seed: 's', label: m.label, base: m.base, tick: m.tick, period: 3n, reference: m.base }));
    assert.equal(DEFAULT_WALK.maxDriftBps < SUFFICIENCY.driftBandBps, true);
  });

  it('holds for drift beyond 50% of the reference 24 periods back or at the anchor, as ComputePriceIndex does', () => {
    assert.equal(isDrifted(3_000_000n, 2_000_000n), false, 'exactly 50% is not held');
    assert.equal(isDrifted(3_000_001n, 2_000_000n), true);
    assert.equal(isDrifted(999_999n, 2_000_000n), true);
    assert.equal(isDrifted(9_000_000n, 0n), false, 'no reference, no drift test');
    assert.equal(driftReferencePeriod(100n, 10n), 76n);
    assert.equal(driftReferencePeriod(100n, 90n), 90n, 'a later anchor (first official point or a release) wins');
    assert.equal(driftReferencePeriod(10n, 0n), 0n);
  });

  it('knows the primary price floor of the exchange: 70% of the reference price, on the tick', () => {
    assert.equal(primaryPriceFloor(2_450_000n, 5_000n), 1_715_000n);
    assert.equal(primaryPriceFloor(621_000n, 1_000n), 435_000n, '434,700 rounded up to the tick');
    assert.equal(primaryPriceFloor(0n, 1_000n), 1_000n);
    // the contract refuses price × 1e4 < R × 7,000
    for (const [r, tick] of [[4_820_000n, 5_000n], [1_153_000n, 1_000n], [619_000n, 1_000n]] as const) {
      const f = primaryPriceFloor(r, tick);
      assert.ok(f * 10_000n >= r * 7_000n && (f - tick) * 10_000n < r * 7_000n);
    }
  });

  it('rounds to the nearest tick, half up, never to zero', () => {
    assert.equal(roundToTickNearest(2_452_499n, 5_000n), 2_450_000n);
    assert.equal(roundToTickNearest(2_452_500n, 5_000n), 2_455_000n);
    assert.equal(roundToTickNearest(1n, 1_000n), 1_000n);
    assert.throws(() => roundToTickNearest(1n, 0n));
  });

  it('draws seeded numbers in range, the same for the same inputs', () => {
    for (let i = 0; i < 200; i++) {
      const v = seededBps('x', i);
      assert.ok(v >= -10_000n && v <= 10_000n);
      const j = seededIndex(5, 'x', i);
      assert.ok(j >= 0 && j < 5);
    }
    assert.equal(seededBps('x', 1, 'y'), seededBps('x', 1, 'y'));
    const order = seededOrder([1, 2, 3, 4, 5, 6, 7], 'x', 9);
    assert.deepEqual([...order].sort(), [1, 2, 3, 4, 5, 6, 7]);
    assert.deepEqual(order, seededOrder([1, 2, 3, 4, 5, 6, 7], 'x', 9));
  });
});

describe('top-ups', () => {
  const $ = (n: number): bigint => BigInt(n) * 1_000_000n;

  it('draws whole faucet amounts until the balance covers the need and the floor, at most five', () => {
    assert.deepEqual(faucetDraws($(2_000), $(500), $(1_000)), []);
    assert.deepEqual(faucetDraws($(100), $(500), $(1_000)), [FAUCET_LIMIT]);
    assert.deepEqual(faucetDraws(0n, $(25_000), $(1_000)), [FAUCET_LIMIT, FAUCET_LIMIT, FAUCET_LIMIT]);
    assert.equal(faucetDraws(0n, $(1_000_000), 0n).length, 5);
  });

  it('deposits collateral only when the new asks need more, with 20% headroom', () => {
    const p = DEFAULT_EXCHANGE_PARAMS;
    assert.equal(requiredCollateral(0n, ProviderKind.DataCenter, p), 0n);
    assert.equal(requiredCollateral($(100), ProviderKind.DataCenter, p), $(5_000));
    assert.equal(requiredCollateral($(1_000), ProviderKind.Local, p), $(200));
    assert.equal(collateralDeposit($(6_000), $(10), $(10), ProviderKind.DataCenter, p), 0n);
    assert.equal(collateralDeposit($(60), 0n, $(1), ProviderKind.Local, p), 0n);
    // a local provider whose collateral was slashed: required $25 minimum, deposit 1.2 × 25 − 10
    assert.equal(collateralDeposit($(10), 0n, $(1), ProviderKind.Local, p), $(20));
    assert.equal(collateralDeposit(0n, $(40_000), $(20_000), ProviderKind.DataCenter, p), $(7_200));
  });

  it('sizes the default exposure of a fill at the reference price as the exchange does', () => {
    const p = DEFAULT_EXCHANGE_PARAMS;
    const D_LOT = 14_400_000n;
    // the seed's 40% sale: 33 D lots of G4.EUW.D0 at $0.619 against R = $0.62 (InsufficientCollateral(60000000, 119275676) at $60)
    assert.equal(fillExposure(33n, D_LOT, 619_000n, 620_000n, p), 119_275_676n);
    // above the reference only the adder counts: max(15% × $2.45, $0.25) + 1e-6 per M dTok
    assert.equal(fillExposure(10n, H_LOT, 2_500_000n, 2_450_000n, p), 2_205_006n);
    assert.equal(fillExposure(0n, H_LOT, 2_500_000n, 2_450_000n, p), 0n);
    // the requirement is max(minimum, rate × open notional, open exposure)
    assert.equal(requiredCollateral($(100), ProviderKind.Local, p, $(119)), $(119));
    assert.equal(requiredCollateral($(1_000), ProviderKind.Local, p, $(119)), $(200));
    assert.equal(requiredCollateral(0n, ProviderKind.Local, p, $(119)), 0n);
    // a seller about to be filled for $119.28 of exposure tops up to 1.2 × that
    assert.equal(collateralDeposit($(60), 0n, $(300), ProviderKind.Local, p, 0n, 119_275_676n), 143_130_811n - $(60));
    assert.equal(collateralDeposit($(150), 0n, $(300), ProviderKind.Local, p, 0n, 119_275_676n), 0n);
  });

  it('gives every seed provider collateral for its step-2 sale and for all of its open-market asks taken at once', () => {
    const p = DEFAULT_EXCHANGE_PARAMS;
    const lotOf = (slot: string): bigint => (slot === 'D' ? 14_400_000n : H_LOT);
    const required = (index: number, notional: bigint, exposure: bigint): bigint => requiredCollateral(notional, providerSpec(index).kind, p, exposure);
    // step 2: the key has no index value yet, so R is the deploy's reference price (the base level)
    const r2 = ACTIVITY_MARKETS.find((m) => m.label === COMPLETED_SERIES.market.label)!.base;
    for (const sale of COMPLETED_SERIES.sales) {
      const notional = (sale.price * sale.lots * 14_400_000n) / 1_000_000n;
      const need = required(sale.seller, notional, fillExposure(sale.lots, 14_400_000n, sale.price, r2, p));
      assert.ok(need <= providerSpec(sale.seller).collateral, `#${sale.seller} needs ${need} for its step-2 sale`);
    }
    // step 5: R is the official value the history ends on; every resting ask filled in full
    const open = new Map<number, { notional: bigint; exposure: bigint }>();
    for (const m of OPEN_MARKETS) {
      const r5 = HISTORY_MARKETS.find((h) => h.label === m.label)!.levels.at(-1)!;
      for (const o of OPEN_ORDERS.filter((x) => x.side === 'ask')) {
        const maker = m.makers[o.who % m.makers.length]!;
        const price = m.level + o.ticks * m.tick;
        assert.ok(price >= primaryPriceFloor(r5, m.tick), `${m.label} ask at ${price} clears the price floor`);
        const cur = open.get(maker) ?? { notional: 0n, exposure: 0n };
        open.set(maker, {
          notional: cur.notional + (price * o.lots * lotOf(o.slot)) / 1_000_000n,
          exposure: cur.exposure + fillExposure(o.lots, lotOf(o.slot), price, r5, p),
        });
      }
    }
    for (const [maker, v] of open) {
      const need = required(maker, v.notional, v.exposure);
      assert.ok(need <= providerSpec(maker).collateral, `#${maker} needs ${need} if all its open-market asks are taken`);
    }
    assert.ok(PROVIDERS.every((x) => x.collateral > 0n));
  });

  it('sends gas only below the floor, up to the target', () => {
    assert.equal(gasTopUp(5n, 3n, 10n), 0n);
    assert.equal(gasTopUp(2n, 3n, 10n), 8n);
    assert.equal(gasTopUp(2n, 3n, 1n), 0n);
  });
});

describe('participants', () => {
  it('are the SDK demo accounts #0–#27, indices dense from 0', () => {
    assert.equal(ACCOUNT_COUNT, 28);
    assert.equal(ACCOUNT_COUNT, DEV_ACCOUNTS.length);
    assert.deepEqual(DEMO_ACCOUNT_INFO.map((a) => a.index), Array.from({ length: ACCOUNT_COUNT }, (_, i) => i));
    const mnemonic = demoAccounts({ kind: 'mnemonic' });
    assert.equal(mnemonic[IDX.tamsin]!.name, 'Tamsin Media');
    assert.equal(new Set(mnemonic.map((a) => a.address)).size, ACCOUNT_COUNT);
    // derived from a deployer key exactly like the first eighteen
    const root = `0x${'11'.repeat(32)}` as const;
    const derived = demoAccounts({ kind: 'derived', deployerKey: root });
    assert.equal(derived[IDX.ashgrove]!.account.address, derived[IDX.ashgrove]!.address);
    assert.notEqual(childKey(root, IDX.ashgrove), childKey(root, IDX.tidewater));
  });

  it('gives every DGT key enough eligible sellers (G1.USE.D2 5, G2.EUW.D2 4, G3.EUW.D1 5, G4.EUW.D0 6) and seven buyers', () => {
    assert.deepEqual(
      ACTIVITY_MARKETS.map((m) => [m.label, m.sellers.length]),
      [
        ['DGT.G1.USE.D2', 5],
        ['DGT.G2.EUW.D2', 4],
        ['DGT.G3.EUW.D1', 5],
        ['DGT.G4.EUW.D0', 6],
      ],
    );
    for (const m of ACTIVITY_MARKETS) {
      for (const index of m.sellers) {
        const p = PROVIDERS.find((x) => x.index === index)!;
        assert.ok(p.grade <= m.grade && p.region === m.region && p.dataClass >= m.dataClass, `#${index} may sell ${m.label}`);
      }
    }
    assert.equal(ACTIVITY_BUYERS.length, 7);
  });

  it('selects keys by label', () => {
    assert.deepEqual(selectMarkets([]).length, 4);
    assert.deepEqual(selectMarkets(['DGT.G4.EUW.D0', 'DGT.G1.USE.D2']).map((m) => m.label), ['DGT.G4.EUW.D0', 'DGT.G1.USE.D2']);
    assert.throws(() => selectMarkets(['DGT.G9.XXX.D9']), /not one of/);
  });
});
