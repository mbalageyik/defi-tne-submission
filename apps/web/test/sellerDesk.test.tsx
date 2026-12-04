/**
 * The seller's desk on Provide (docs/DESIGN.md §4.6): what a provider may sell in the series' names, what
 * its settled positions paid it, and the summary panel.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ProviderStatus } from '@tne/sdk';
import { maySellText, paidToSeller, sellableGrades } from '../src/components/provide/SellerDesk.js';
import type { ProviderConsole } from '../src/lib/provide.js';

describe('the seller desk', () => {
  it('sells its own grade and every lower one, once qualified', () => {
    assert.deepEqual(sellableGrades({ status: ProviderStatus.Qualified, grade: 2 }), [2, 3, 4]);
    assert.deepEqual(sellableGrades({ status: ProviderStatus.Deranked, grade: 4 }), [4]);
    assert.deepEqual(sellableGrades({ status: ProviderStatus.Provisional, grade: 0 }), []);
    assert.deepEqual(sellableGrades({ status: ProviderStatus.Suspended, grade: 1 }), []);
  });

  it('says what it may sell in the series names', () => {
    assert.equal(maySellText({ status: ProviderStatus.Qualified, grade: 2, region: 1, dataClass: 3 }), 'Pulsar · Comet · Spark series in EU West, data terms up to Resident, zero retention');
    assert.equal(maySellText({ status: ProviderStatus.Qualified, grade: 1, region: 0, dataClass: 0 }), 'Nova · Pulsar · Comet · Spark series in US East, data terms up to Open data');
    assert.match(maySellText({ status: ProviderStatus.Provisional, grade: 0, region: 1, dataClass: 0 }), /^Nothing yet/);
  });

  it('adds up what the settled positions paid, and says nothing before one settles', () => {
    const p = (settled: boolean, sellerPayout: bigint) => ({ settled, sellerPayout }) as ProviderConsole['positions'][number];
    assert.equal(paidToSeller([p(true, 1_090_000n), p(false, 0n), p(true, 2_000_000n)]), 3_090_000n);
    assert.equal(paidToSeller([p(false, 0n)]), null);
  });
});
