/**
 * How a slice state reads (docs/DESIGN.md §2.2, §3.3): a StatusDot tone and its word, with what the
 * state means and who acts next as the tooltip. Ink for the main path (hollow while an assignment is in
 * flight: provisional), muted before listing and after a quiet exit, `down` for a failure (rejected,
 * refused, failed execution). Never magenta: a listed slice is not live data.
 */
import { SLICE_STATE_LABELS, SliceState } from '@tne/sdk';
import type { StatusTone } from '../atlas/StatusDot.js';

export interface SliceStatusView {
  readonly tone: StatusTone;
  readonly hollow: boolean;
  /** The state's name: "Consent requested". */
  readonly label: string;
  /** What the state means and who acts next. */
  readonly title: string;
}

const VIEWS: Readonly<Record<number, readonly [StatusTone, boolean, string]>> = {
  [SliceState.Intake]: ['muted', true, 'opened by the seller; an attestor reviews the documents next'],
  [SliceState.Attested]: ['muted', true, 'documents and values attested; KYB clears the seller next'],
  [SliceState.KybCleared]: ['muted', true, 'seller KYB-cleared; the operator checks the consent authority next'],
  [SliceState.ConsentPrecheck]: ['muted', true, 'consent authority on file; the seller can list it'],
  [SliceState.Listed]: ['ink', false, 'listed: a KYB-cleared buyer can match it'],
  [SliceState.Matched]: ['ink', true, "a buyer's cash is in escrow; the operator requests consent next"],
  [SliceState.ConsentRequested]: ['ink', true, "waiting for the instrument's consent authority to sign"],
  [SliceState.Consented]: ['ink', true, 'consent given; the authority confirms the execution next'],
  [SliceState.Executed]: ['ink', true, 'assignment executed; anyone can settle and print it'],
  [SliceState.Settled]: ['ink', false, 'settled: the seller is paid, the print goes to the slice index'],
  [SliceState.Printed]: ['ink', false, 'settled and printed in the slice index'],
  [SliceState.Rejected]: ['down', false, 'rejected before listing; nothing is owed'],
  [SliceState.Withdrawn]: ['muted', false, 'withdrawn by the seller: delisted, or backed out of a match'],
  [SliceState.Expired]: ['muted', false, 'expired: the escrow went back to the buyer, the bond to the seller'],
  [SliceState.Refused]: ['down', false, 'the consent authority refused: full refund to the buyer'],
  [SliceState.FailedExecution]: ['down', false, 'not executed in time: the buyer is refunded in full'],
  [SliceState.Refunded]: ['muted', false, "refunded: the buyer's escrow came back"],
};

export function sliceStatus(state: number): SliceStatusView {
  const view = VIEWS[state];
  const label = SLICE_STATE_LABELS[state as SliceState] ?? `State ${state}`;
  if (!view) return { tone: 'muted', hollow: true, label, title: label };
  return { tone: view[0], hollow: view[1], label, title: view[2] };
}
