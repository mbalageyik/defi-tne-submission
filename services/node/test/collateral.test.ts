import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DEFAULT_EXCHANGE_PARAMS, ProviderKind } from '@tne/sdk';
import { askCollateral, clearsPriceFloor, primaryPriceFloor, type AskCollateralInput } from '../src/collateral.js';

const H = 600_000n; // dTok per H lot
const G4_REF = 620_000n; // $0.62 / M dTok

/** A Local G4 seller with nothing open, asking 500 H lots at the reference price. */
const ask = (over: Partial<AskCollateralInput> = {}): AskCollateralInput => ({
  deposited: 150_000_000n,
  openNotional: 0n,
  openExposure: 0n,
  kind: ProviderKind.Local,
  params: DEFAULT_EXCHANGE_PARAMS,
  price: G4_REF,
  lots: 500n,
  lotDTok: H,
  reference: G4_REF,
  ...over,
});

describe('primary price floor', () => {
  test('70% of the reference, as the exchange tests it, rounded up to the tick for the hint', () => {
    assert.equal(clearsPriceFloor(434_000n, G4_REF), true);
    assert.equal(clearsPriceFloor(433_000n, G4_REF), false);
    assert.equal(clearsPriceFloor(620_000n, 0n), false, 'no reference: refused');
    assert.equal(primaryPriceFloor(G4_REF, 1_000n), 434_000n);
    // $2.45 × 70% = $1.715, on the $0.005 tick of G1–G2; $2.46 × 70% = $1.722 → $1.725
    assert.equal(primaryPriceFloor(2_450_000n, 5_000n), 1_715_000n);
    assert.equal(primaryPriceFloor(2_460_000n, 5_000n), 1_725_000n);
  });
});

describe('askCollateral', () => {
  test('placing reserves the notional; filling adds the default exposure', () => {
    const a = askCollateral(ask());
    assert.equal(a.notional, 186_000_000n); // 500 × 600,000 dTok × $0.62
    assert.equal(a.requiredToPlace, 37_200_000n); // 20% of $186
    assert.equal(a.exposure, 75_000_300n); // 300M dTok × ($0.25 + $0.000001)
    assert.equal(a.requiredToFill, 75_000_300n);
    assert.equal(a.fillableLots, 500n, '$150 backs every lot');
  });

  test('a deposit below the exposure of the whole ask: placeable, but only partly fillable', () => {
    const a = askCollateral(ask({ deposited: 50_000_000n }));
    assert.equal(a.requiredToPlace, 37_200_000n);
    assert.equal(a.requiredToFill, 75_000_300n);
    // 50,000,000 × 1e6 / (600,000 × 250,001) = 333.33… lots
    assert.equal(a.fillableLots, 333n);
  });

  test('the open exposure of earlier fills counts at placement and leaves less room for this ask', () => {
    const a = askCollateral(ask({ deposited: 80_000_000n, openNotional: 186_000_000n, openExposure: 75_000_300n, lots: 100n }));
    // open notional $186 + $37.20 → 20% = $44.64, below the $75.0003 already exposed
    assert.equal(a.requiredToPlace, 75_000_300n);
    assert.equal(a.exposure, 15_000_060n);
    assert.equal(a.requiredToFill, 90_000_360n);
    // room $4.9997 → 33 lots
    assert.equal(a.fillableLots, 33n);
  });

  test('a seller already under its requirement cannot place, so nothing is fillable', () => {
    const a = askCollateral(ask({ deposited: 70_000_000n, openNotional: 186_000_000n, openExposure: 75_000_300n }));
    assert.ok(a.requiredToPlace > 70_000_000n);
    assert.equal(a.fillableLots, 0n);
  });

  test('a price under the reference adds R − P to the exposure of every lot', () => {
    const a = askCollateral(ask({ price: 434_000n, lots: 7n }));
    assert.equal(a.exposure, 1_831_205n); // 4.2M dTok × ($0.186 + $0.25 + $0.000001), rounded up
  });

  test('a DataCenter seller is held to its $5,000 minimum and 10% rate', () => {
    const a = askCollateral(
      ask({ kind: ProviderKind.DataCenter, deposited: 6_000_000_000n, price: 2_500_000n, lots: 10n, reference: 2_450_000n }),
    );
    assert.equal(a.requiredToPlace, 5_000_000_000n);
    assert.equal(a.exposure, 2_205_006n);
    assert.equal(a.requiredToFill, 5_000_000_000n);
    assert.equal(a.fillableLots, 10n);
  });

  test('a key without a reference price is refused (NoReferencePrice)', () => {
    assert.throws(() => askCollateral(ask({ reference: 0n })), /NoReferencePrice/);
  });
});
