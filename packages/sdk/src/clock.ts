/**
 * Chain time without mining a block. On a live network block timestamps follow the wall clock, but a
 * local devnet that is fast-forwarded (`evm_increaseTime`) runs ahead of it, and an idle devnet mines
 * no blocks, so its latest block falls behind. `ChainClock` estimates "now" as the chain would see it
 * in its next block:
 *
 *   estimate = max( T_b + (W − W_b),  W )
 *
 * where T_b is the newest block timestamp observed, W_b the wall time at which that block was first
 * observed and W the wall time now. The first term follows a chain that runs ahead of the wall clock
 * (time travel) from the moment its newest block was seen; the second covers an idle chain without
 * travel. Estimates never decrease. Used by the gateway (which series are active), the keeper (what is
 * due) and the web app. Browser-safe.
 */

export interface ChainClockOptions {
  /** Timestamp (unix seconds) of the latest block. */
  readonly readLatestTimestamp: () => Promise<bigint>;
  /** Wall clock in milliseconds (default Date.now). */
  readonly wallNowMs?: () => number;
  /** Minimum interval between two reads of the latest block, milliseconds (default 1,000). */
  readonly refreshMs?: number;
}

export class ChainClock {
  private readonly readLatest: () => Promise<bigint>;
  private readonly wallNowMs: () => number;
  private readonly refreshMs: number;
  private blockTs: bigint | undefined;
  private blockSeenAtMs = 0;
  private lastReadMs = Number.NEGATIVE_INFINITY;
  private last = 0n;
  private inflight: Promise<void> | undefined;

  constructor(options: ChainClockOptions) {
    this.readLatest = options.readLatestTimestamp;
    this.wallNowMs = options.wallNowMs ?? Date.now;
    this.refreshMs = options.refreshMs ?? 1_000;
    if (!(this.refreshMs >= 0)) throw new RangeError('refreshMs must be non-negative');
  }

  /** Records a block timestamp seen elsewhere (e.g. from a transaction receipt). */
  observe(timestamp: bigint, wallMs: number = this.wallNowMs()): void {
    if (this.blockTs === undefined || timestamp > this.blockTs) {
      this.blockTs = timestamp;
      this.blockSeenAtMs = wallMs;
    }
  }

  /** Reads the latest block now, whatever the refresh interval. */
  async refresh(): Promise<void> {
    this.inflight ??= (async () => {
      try {
        const ts = await this.readLatest();
        const wall = this.wallNowMs();
        this.lastReadMs = wall;
        this.observe(ts, wall);
      } finally {
        this.inflight = undefined;
      }
    })();
    return this.inflight;
  }

  /** Chain time estimate (unix seconds), reading the latest block when the last read is older than refreshMs. */
  async now(): Promise<bigint> {
    if (this.blockTs === undefined || this.wallNowMs() - this.lastReadMs >= this.refreshMs) await this.refresh();
    return this.peek();
  }

  /** Chain time estimate from what has been observed so far (no RPC). Before any observation: the wall clock. */
  peek(): bigint {
    const wallMs = this.wallNowMs();
    const wall = BigInt(Math.floor(wallMs / 1000));
    let estimate = wall;
    if (this.blockTs !== undefined) {
      const sinceBlock = BigInt(Math.max(0, Math.floor((wallMs - this.blockSeenAtMs) / 1000)));
      const followed = this.blockTs + sinceBlock;
      if (followed > estimate) estimate = followed;
    }
    if (estimate < this.last) estimate = this.last;
    this.last = estimate;
    return estimate;
  }

  /** Newest block timestamp observed, if any. */
  get latestBlockTimestamp(): bigint | undefined {
    return this.blockTs;
  }
}
