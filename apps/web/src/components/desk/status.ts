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
  [SliceState.Listed]: ['ink', false, 'a KYB-cleared buyer can match it'],
  [SliceState.Matched]: ['ink', true, "a buyer's cash is in escrow; the operator requests consent next"],
  [SliceState.ConsentRequested]: ['ink', true, "waiting for the instrument's consent authority to sign"],
  [SliceState.Consented]: ['ink', true, 'consent given; the authority confirms the execution next'],
  [SliceState.Executed]: ['ink', true, 'assignment executed; anyone can settle and print it'],
  [SliceState.Settled]: ['ink', false, 'the seller is paid; the print goes to the slice index'],
  [SliceState.Printed]: ['ink', false, 'settled and printed in the slice index'],
  [SliceState.Rejected]: ['down', false, 'turned down before listing; nothing is owed'],
  [SliceState.Withdrawn]: ['muted', false, 'the seller delisted it, or backed out of a match'],
  [SliceState.Expired]: ['muted', false, 'the escrow went back to the buyer and the bond to the seller'],
  [SliceState.Refused]: ['down', false, 'the consent authority refused; the buyer was refunded in full'],
  [SliceState.FailedExecution]: ['down', false, 'not executed in time; the buyer is refunded in full'],
  [SliceState.Refunded]: ['muted', false, "the buyer's escrow came back in full"],
};

/** What a closed slice's Actions sheet says: what happened, and that nothing is left to do. */
const FINAL: Readonly<Record<number, string>> = {
  [SliceState.Printed]: 'Settled and printed in the slice index. Nothing is left to do.',
  [SliceState.Rejected]: 'Turned down before listing; nothing is owed and nothing is left to do.',
  [SliceState.Withdrawn]: 'Withdrawn by the seller. Nothing is left to do.',
  [SliceState.Expired]: "Expired: the buyer's escrow and the seller's bond went back. Nothing is left to do.",
  [SliceState.Refused]: 'The consent authority refused and the buyer was refunded in full. Nothing is left to do.',
  [SliceState.Refunded]: "The buyer's escrow came back in full. Nothing is left to do.",
};

/** The Actions sheet's dek for a slice with no action open: what happened to it, then that nothing is left. */
export function finalText(state: number): string {
  return FINAL[state] ?? 'Nothing is left to do in this state.';
}

export function sliceStatus(state: number): SliceStatusView {
  const view = VIEWS[state];
  const label = SLICE_STATE_LABELS[state as SliceState] ?? `State ${state}`;
  if (!view) return { tone: 'muted', hollow: true, label, title: label };
  return { tone: view[0], hollow: view[1], label, title: view[2] };
}
