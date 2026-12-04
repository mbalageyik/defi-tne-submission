import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ChainClock } from '../src/clock.js';

/** A fake chain whose latest block and the wall clock are set by the test. */
function setup(initialBlock: bigint, wallMs: number) {
  const state = { block: initialBlock, wall: wallMs, reads: 0 };
  const clock = new ChainClock({
    readLatestTimestamp: async () => {
      state.reads++;
      return state.block;
    },
    wallNowMs: () => state.wall,
    refreshMs: 1_000,
  });
  return { state, clock };
}

describe('ChainClock', () => {
  it('follows the wall clock on a live chain whose blocks lag slightly', async () => {
    const { state, clock } = setup(1_000_000n, 1_000_002_000);
    assert.equal(await clock.now(), 1_000_002n);
    state.wall += 30_000; // 30 s without a new block
    assert.equal(await clock.now(), 1_000_032n);
  });

  it('follows a fast-forwarded devnet from the moment its newest block is seen, even when idle', async () => {
    const { state, clock } = setup(1_000_000n, 1_000_000_000);
    assert.equal(await clock.now(), 1_000_000n);
    // evm_increaseTime(3600) + evm_mine
    state.wall += 5_000;
    state.block = 1_003_605n;
    assert.equal(await clock.now(), 1_003_605n);
    // idle for 10 minutes: no new block, the chain clock keeps running
    state.wall += 600_000;
    assert.equal(await clock.now(), 1_004_205n);
  });

  it('never goes backwards and reads the chain at most once per refresh interval', async () => {
    const { state, clock } = setup(2_000_000n, 1_000_000_000);
    await clock.now();
    await clock.now();
    assert.equal(state.reads, 1);
    state.wall += 1_000;
    await clock.now();
    assert.equal(state.reads, 2);
    const before = clock.peek();
    state.wall -= 500_000; // wall clock stepped back (NTP)
    assert.ok(clock.peek() >= before);
  });

  it('peek() uses the wall clock before any observation and observe() feeds receipts', () => {
    const { clock } = setup(0n, 1_700_000_000_000);
    assert.equal(clock.peek(), 1_700_000_000n);
    clock.observe(1_700_003_600n);
    assert.equal(clock.peek(), 1_700_003_600n);
    assert.equal(clock.latestBlockTimestamp, 1_700_003_600n);
  });
});
