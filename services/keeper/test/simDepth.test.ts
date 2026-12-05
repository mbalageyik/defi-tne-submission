/**
 * The simulator's depth orders never cross the resting book: the price level walks from period to
 * period while older orders (the seed's, earlier passes') keep resting, so a new bid stays below the
 * lowest ask and a new ask above the highest bid.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { depthAskPrice, depthBidPrice, restingTouch } from '../../../contracts/scripts/lib/activityRunner.js';
import { Side } from '@tne/sdk';

const tick = 5_000n; // $0.005
const order = (side: number, price: bigint, remaining = 4n) => ({ side, price, remaining });

describe('simulator depth orders', () => {
  it('reads the highest resting bid and the lowest resting ask, ignoring filled orders', () => {
    const touch = restingTouch([
      order(Side.Ask, 4_825_000n),
      order(Side.Ask, 4_835_000n),
      order(Side.Ask, 4_800_000n, 0n),
      order(Side.Bid, 4_815_000n),
      order(Side.Bid, 4_820_000n),
    ]);
    assert.deepEqual(touch, { highestBid: 4_820_000n, lowestAsk: 4_825_000n });
    assert.deepEqual(restingTouch([]), { highestBid: null, lowestAsk: null });
  });

  it('rests three ticks and more away from the level when the book allows it', () => {
    assert.equal(depthBidPrice(4_850_000n, tick, 0n, 4_900_000n), 4_835_000n);
    assert.equal(depthBidPrice(4_850_000n, tick, 1n, null), 4_830_000n);
    assert.equal(depthAskPrice(4_850_000n, tick, 0n, 4_800_000n), 4_865_000n);
    assert.equal(depthAskPrice(4_850_000n, tick, 1n, null), 4_870_000n);
  });

  it('keeps a bid below the lowest resting ask after the level walked up (series 37 of the local seed)', () => {
    // seed asks at $4.825; the period level walked to $4.850: the old rule bid $4.835, a crossed book
    const p = depthBidPrice(4_850_000n, tick, 0n, 4_825_000n);
    assert.equal(p, 4_810_000n);
    assert.ok(p < 4_825_000n);
  });

  it('keeps an ask above the highest resting bid after the level walked down', () => {
    const p = depthAskPrice(4_800_000n, tick, 1n, 4_820_000n);
    assert.equal(p, 4_840_000n);
    assert.ok(p > 4_820_000n);
  });
});
