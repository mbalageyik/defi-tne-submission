/**
 * What settlement would pay (docs/DESIGN.md §4.3): the series' primary positions run through
 * CapacityExchange.settleSeller's arithmetic (SPEC §4.3, the SDK's previewSettlement) at a few delivery
 * outcomes, 100%, 80% and 0% by default. Each outcome says what the sellers are paid (what they delivered,
 * after the seller fee) and what goes back to the holders: the undelivered notional plus the imbalance
 * for the shortfall, at the spot the attestor would report (the key's official index value, else each
 * seller's own VWAP, which leaves the adder alone).
 *
 * The imbalance is what the contract charges; it is paid from the seller's collateral first, then by the
 * Assurance Fund up to its cap per claim, so a projection states it as owed, not as guaranteed.
 */
import { DEFAULT_EXCHANGE_PARAMS, previewSettlement, type ExchangeParams } from '@tne/sdk';

/** The delivery outcomes shown by default, in basis points. */
export const OUTCOMES: readonly number[] = [10_000, 8_000, 0];

/** One primary position of a seller in the series (CapacityExchange.positionOf). */
export interface ScenarioPosition {
  readonly notional: bigint;
  readonly lots: bigint;
}

export interface Scenario {
  /** The outcome, in basis points of what was sold. */
  readonly deliveredBps: number;
  /** Notional of the positions taken together. */
  readonly notional: bigint;
  /** notional × delivered share. */
  readonly delivered: bigint;
  /** The seller fee on what was delivered. */
  readonly sellerFee: bigint;
  /** Paid to the sellers: delivered minus the seller fee. */
  readonly toSellers: bigint;
  /** notional minus delivered. */
  readonly refund: bigint;
  /** Owed for the shortfall at the imbalance price (from collateral, then the fund). */
  readonly imbalance: bigint;
  /** Back to the holders: refund + imbalance. */
  readonly toHolders: bigint;
  /** dTok not delivered. */
  readonly shortfallDTok: bigint;
}

export interface ScenarioInput {
  readonly positions: readonly ScenarioPosition[];
  readonly lotDTok: bigint;
  /** P_spot ($/M dTok): the key's official index value; null when the key has none (each position's VWAP). */
  readonly spot: bigint | null;
  readonly params?: ExchangeParams | undefined;
  readonly outcomes?: readonly number[] | undefined;
}

/** Far above any imbalance: the projection counts what is owed, not what one seller's collateral covers. */
const ALL_OF_IT = 1n << 200n;

/** Settlement of every position at each outcome, summed. Positions without lots are left out. */
export function settlementScenarios({ positions, lotDTok, spot, params = DEFAULT_EXCHANGE_PARAMS, outcomes = OUTCOMES }: ScenarioInput): Scenario[] {
  const open = positions.filter((p) => p.lots > 0n);
  return outcomes.map((deliveredBps) => {
    const sum = { notional: 0n, delivered: 0n, sellerFee: 0n, toSellers: 0n, refund: 0n, imbalance: 0n, shortfallDTok: 0n };
    for (const p of open) {
      const vwapSpot = (p.notional * 1_000_000n) / (p.lots * lotDTok);
      const s = previewSettlement({
        notional: p.notional,
        lots: p.lots,
        lotDTok,
        deliveredBps,
        spotPrice: spot ?? vwapSpot,
        collateralDeposited: ALL_OF_IT,
        vaultCoverAvailable: 0n,
        params,
      });
      sum.notional += p.notional;
      sum.delivered += s.delivered;
      sum.sellerFee += s.sellerFee;
      sum.toSellers += s.sellerPayout;
      sum.refund += s.refund;
      sum.imbalance += s.imbalance;
      sum.shortfallDTok += s.shortfallDTok;
    }
    return { deliveredBps, ...sum, toHolders: sum.refund + sum.imbalance };
  });
}

/** The positions of a series as settlement sees them: every seller's unsettled or settled primary position. */
export const scenarioPositions = (sellers: readonly { readonly notional: bigint; readonly lots: bigint }[]): ScenarioPosition[] =>
  sellers.map((s) => ({ notional: s.notional, lots: s.lots }));

/** "100%", "80%", "0%": an outcome as a whole percent. */
export const outcomeText = (bps: number): string => `${Math.round(bps / 100)}%`;

/** The adder rule in words: "max(15% × spot, $0.25)". */
export function adderText(params: Pick<ExchangeParams, 'adderAlphaBps' | 'adderFloor'> = DEFAULT_EXCHANGE_PARAMS): string {
  const alpha = `${params.adderAlphaBps / 100}%`;
  const floor = Number(params.adderFloor) / 1_000_000;
  return `max(${alpha} × spot, $${floor.toFixed(2)})`;
}
