/**
 * Chain time per network (docs/DESIGN.md §4: the chain's clock, not the browser's). One @tne/sdk
 * ChainClock per chain, fed by every block the loaders read, so a fast-forwarded local devnet moves
 * the app's "now" with it; `useChainNow` re-renders on a coarse tick for countdowns. The Demo
 * snapshot's clock stands still at its recorded chain time (lib/snapshot.ts).
 */
import { useEffect, useState } from 'react';
import { ChainClock } from '@tne/sdk';
import { isSnapshotChain, snapshotNowMs } from './snapshot.js';

const clocks = new Map<number, ChainClock>();
const heads = new Map<number, bigint>();

/** The clock of `chainId`. It only learns time from observed blocks (no RPC of its own). */
export function chainClock(chainId: number): ChainClock {
  let clock = clocks.get(chainId);
  if (!clock) {
    clock = new ChainClock({
      readLatestTimestamp: async () => clock?.latestBlockTimestamp ?? BigInt(Math.floor(Date.now() / 1000)),
      refreshMs: Number.MAX_SAFE_INTEGER,
      ...(isSnapshotChain(chainId) ? { wallNowMs: () => snapshotNowMs() ?? Date.now() } : {}),
    });
    clocks.set(chainId, clock);
  }
  return clock;
}

/**
 * For loaders: records the head's timestamp and gives the chain-time estimate. A head below the last
 * one seen means the chain was restarted (local devnet): its clock starts over.
 */
export const observeHead =
  (chainId: number) =>
  (head: { readonly number: bigint; readonly timestamp: bigint }): bigint => {
    const last = heads.get(chainId);
    if (last !== undefined && head.number < last) clocks.delete(chainId);
    heads.set(chainId, head.number);
    const clock = chainClock(chainId);
    clock.observe(head.timestamp);
    return clock.peek();
  };

/** Chain time on `chainId` (unix seconds), refreshed every `tickMs`. */
export function useChainNow(chainId: number, tickMs = 5_000): bigint {
  const [now, setNow] = useState(() => chainClock(chainId).peek());
  useEffect(() => {
    setNow(chainClock(chainId).peek());
    const timer = setInterval(() => setNow(chainClock(chainId).peek()), tickMs);
    return () => clearInterval(timer);
  }, [chainId, tickMs]);
  return now;
}
