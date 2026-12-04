/**
 * The state a series is in (docs/DESIGN.md §6), derived from chain time, its book and the delivery
 * oracle — the contracts store no such field. Phases follow the rules CapacityExchange enforces:
 * primary trading closes at start, resale at end, a seller can be settled once the window has ended
 * and either a report is in or end + reportGrace has passed, and the last settlement finalizes.
 */
import type { StatusTone } from '../components/atlas/StatusDot.js';
import type { ChipSpec } from './chips.js';

export type SeriesPhase = 'trading' | 'delivering' | 'awaiting-reports' | 'settling' | 'finalized' | 'closed';

export interface SellerSettlementState {
  readonly settled: boolean;
  readonly hasReport: boolean;
}

export interface PhaseInput {
  readonly start: bigint;
  readonly end: bigint;
  /** Chain time, unix seconds. */
  readonly now: bigint;
  readonly finalized: boolean;
  /** Sellers with a primary position (SeriesBook.sellerCount). */
  readonly sellerCount: number;
  /** CapacityExchange params().reportGrace, seconds. */
  readonly reportGrace: bigint;
  /** Per-seller settlement state; when unknown, the grace clock alone decides. */
  readonly sellers?: readonly SellerSettlementState[] | undefined;
}

export function seriesPhase(i: PhaseInput): SeriesPhase {
  if (i.finalized) return 'finalized';
  if (i.now < i.start) return 'trading';
  if (i.now < i.end) return 'delivering';
  if (i.sellerCount === 0) return 'closed';
  const graceOver = i.now >= i.end + i.reportGrace;
  if (graceOver) return 'settling';
  if (!i.sellers) return 'awaiting-reports';
  const waiting = i.sellers.some((s) => !s.settled && !s.hasReport);
  return waiting ? 'awaiting-reports' : 'settling';
}

export interface PhaseInfo {
  readonly label: string;
  readonly chip: ChipSpec;
  /**
   * The phase as a StatusDot (docs/DESIGN.md §2.2): delivering is live (the hour in progress), waiting on
   * the attestors is caution, settling is provisional (hollow), trading ink, the rest muted.
   */
  readonly dot: { readonly tone: StatusTone; readonly hollow?: boolean };
  /** What happens in this phase, for titles and captions. */
  readonly description: string;
  /** Sort rank on the Markets page (lower first). */
  readonly rank: number;
}

export const PHASE_INFO: Readonly<Record<SeriesPhase, PhaseInfo>> = {
  trading: {
    label: 'Trading',
    chip: { tone: 'accent', variant: 'outline' },
    dot: { tone: 'ink' },
    description: 'Before delivery starts: primary asks and bids rest on the book; holders may resell.',
    rank: 0,
  },
  delivering: {
    label: 'Delivering',
    chip: { tone: 'accent', variant: 'solid' },
    dot: { tone: 'live' },
    description: 'Inside the delivery window: holders draw throughput; resale orders stay open until the end.',
    rank: 1,
  },
  'awaiting-reports': {
    label: 'Awaiting reports',
    chip: { tone: 'neutral', variant: 'dashed' },
    dot: { tone: 'caution' },
    description: 'The window has ended; attestors are signing delivery reports while the grace period runs.',
    rank: 2,
  },
  settling: {
    label: 'Settling',
    chip: { tone: 'accent', variant: 'dashed' },
    dot: { tone: 'ink', hollow: true },
    description: 'Every unsettled seller can be settled now (report in, or grace over); anyone may call settle.',
    rank: 3,
  },
  finalized: {
    label: 'Finalized',
    chip: { tone: 'ok', variant: 'solid' },
    dot: { tone: 'muted' },
    description: 'Every seller is settled; holders redeem their share of the buyer pool.',
    rank: 4,
  },
  closed: {
    label: 'Closed',
    chip: { tone: 'ghost', variant: 'outline' },
    dot: { tone: 'muted', hollow: true },
    description: 'Ended without a primary trade: nothing to deliver or settle.',
    rank: 4,
  },
};

/** Open on the Markets page = not finalized and not closed. */
export const isOpenPhase = (phase: SeriesPhase): boolean => phase !== 'finalized' && phase !== 'closed';

export interface SortableSeries {
  readonly id: bigint;
  readonly phase: SeriesPhase;
  readonly start: bigint;
  readonly end: bigint;
}

/**
 * Markets order: Trading by start ascending, then Delivering, Awaiting reports, Settling (each by end
 * ascending), then Finalized and Closed by end descending; ties by id.
 */
export function compareSeries(a: SortableSeries, b: SortableSeries): number {
  const ra = PHASE_INFO[a.phase].rank;
  const rb = PHASE_INFO[b.phase].rank;
  if (ra !== rb) return ra - rb;
  const cmp = (x: bigint, y: bigint): number => (x < y ? -1 : x > y ? 1 : 0);
  let c: number;
  if (a.phase === 'trading') c = cmp(a.start, b.start);
  else if (ra === 4) c = cmp(b.end, a.end);
  else c = cmp(a.end, b.end);
  return c !== 0 ? c : cmp(a.id, b.id);
}

/** When a seller without a report becomes settleable: end + reportGrace. */
export const graceEndsAt = (end: bigint, reportGrace: bigint): bigint => end + reportGrace;

export type SettleAvailability =
  | { readonly can: true; readonly basis: 'report' | 'grace' }
  | { readonly can: false; readonly reason: string; readonly until?: bigint };

/** Whether `settleSeller(series, seller)` would pass its checks at `now`. */
export function settleAvailability(i: {
  readonly now: bigint;
  readonly end: bigint;
  readonly reportGrace: bigint;
  readonly lots: bigint;
  readonly settled: boolean;
  readonly hasReport: boolean;
}): SettleAvailability {
  if (i.lots === 0n) return { can: false, reason: 'No primary position' };
  if (i.settled) return { can: false, reason: 'Already settled' };
  if (i.now < i.end) return { can: false, reason: 'The delivery window has not ended', until: i.end };
  if (i.hasReport) return { can: true, basis: 'report' };
  const until = graceEndsAt(i.end, i.reportGrace);
  if (i.now < until) return { can: false, reason: 'Waiting for the delivery report', until };
  return { can: true, basis: 'grace' };
}
