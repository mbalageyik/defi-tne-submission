import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ProviderStatus } from '../src/dgt.js';
import {
  GRADE_POPULATION_RULES,
  GRADE_SPECS,
  canDeliverDataClass,
  canDeliverGrade,
  dciFloor,
  deliverableGrades,
  gradeForDci,
  gradeSpec,
  highestQualifyingGrade,
  isEligible,
  meetsSpeedFloor,
  probePasses,
  speedFloor,
} from '../src/grades.js';

describe('grade floors (doc 04 §2.2)', () => {
  it('dCI and speed floors move in opposite directions', () => {
    assert.deepEqual([1, 2, 3, 4].map(dciFloor), [55, 42, 28, 15]);
    assert.deepEqual([1, 2, 3, 4].map(speedFloor), [40, 60, 150, 400]);
    assert.deepEqual([1, 2, 3, 4].map((g) => gradeSpec(g).minContextTokens), [200_000, 128_000, 64_000, 32_000]);
    assert.equal(GRADE_SPECS[4].toolCallSchemaCompliancePct, null);
    assert.equal(GRADE_SPECS[1].name, 'Frontier');
    assert.deepEqual({ ...GRADE_POPULATION_RULES }, {
      minIndependentModelFamilies: 3,
      minUnaffiliatedSellers: 5,
      maxSingleSellerShareBps: 4_000,
    });
    assert.throws(() => dciFloor(0), RangeError);
    assert.throws(() => speedFloor(5), RangeError);
  });

  it('gradeForDci picks the highest grade whose floor is met', () => {
    assert.equal(gradeForDci(60), 1);
    assert.equal(gradeForDci(55), 1);
    assert.equal(gradeForDci(54.9), 2);
    assert.equal(gradeForDci(28), 3);
    assert.equal(gradeForDci(15), 4);
    assert.equal(gradeForDci(14.9), null);
    assert.throws(() => gradeForDci(Number.NaN), RangeError);
  });

  it('speed floor and gateway probes', () => {
    assert.equal(meetsSpeedFloor(2, 60), true);
    assert.equal(meetsSpeedFloor(2, 59.9), false);
    assert.equal(meetsSpeedFloor(4, Number.POSITIVE_INFINITY), false);
    assert.equal(meetsSpeedFloor(1, -1), false);
    assert.equal(probePasses(3, { completed: true, tokPerSec: 150 }), true);
    assert.equal(probePasses(3, { completed: true, tokPerSec: 149 }), false);
    assert.equal(probePasses(3, { completed: false, tokPerSec: 1_000 }), false);
  });

  it('highestQualifyingGrade needs both floors', () => {
    assert.equal(highestQualifyingGrade({ dci: 58, tokPerSec: 45 }), 1);
    assert.equal(highestQualifyingGrade({ dci: 58, tokPerSec: 30 }), null, 'too slow for every grade');
    assert.equal(highestQualifyingGrade({ dci: 30, tokPerSec: 500 }), 3);
    assert.equal(highestQualifyingGrade({ dci: 16, tokPerSec: 399 }), null);
  });

  it('a higher grade delivers a lower one; a stricter class delivers a looser one', () => {
    assert.deepEqual(deliverableGrades(2), [2, 3, 4]);
    assert.deepEqual(deliverableGrades(4), [4]);
    assert.throws(() => deliverableGrades(0), RangeError);
    assert.equal(canDeliverGrade(2, 3), true);
    assert.equal(canDeliverGrade(3, 2), false);
    assert.equal(canDeliverGrade(2, 5), false);
    assert.equal(canDeliverDataClass(3, 2), true);
    assert.equal(canDeliverDataClass(1, 2), false);
  });
});

describe('isEligible mirrors ProviderRegistry.isEligible', () => {
  const provider = { status: ProviderStatus.Qualified, grade: 2, region: 1, dataClass: 2 };
  const series = { grade: 3, region: 1, dataClass: 1 };

  it('qualified or deranked providers in the same region with grade and class at or above the series', () => {
    assert.equal(isEligible(provider, series), true);
    assert.equal(isEligible({ ...provider, status: ProviderStatus.Deranked }, series), true);
    assert.equal(isEligible(provider, { grade: 2, region: 1, dataClass: 2 }), true);
  });

  it('every failing condition', () => {
    for (const status of [ProviderStatus.None, ProviderStatus.Provisional, ProviderStatus.Suspended]) {
      assert.equal(isEligible({ ...provider, status }, series), false);
    }
    assert.equal(isEligible(provider, { ...series, grade: 1 }), false);
    assert.equal(isEligible(provider, { ...series, grade: 5 }), false);
    assert.equal(isEligible(provider, { ...series, region: 0 }), false);
    assert.equal(isEligible(provider, { ...series, dataClass: 3 }), false);
  });
});
