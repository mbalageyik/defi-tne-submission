/**
 * Slice actions by role (docs/DESIGN.md §9.6): every action the slice's state opens, for the seller,
 * the buyer, the attestor, KYB, the operator, the consent authority and anyone, each with its inputs
 * and the first reason the connected account cannot take it. Consent and execution are EIP-712
 * signatures by the instrument's consent authority that anyone relays; on the local devnet the seed's
 * authority is a demo key the node holds, labelled simulated.
 */
import { useState, type ReactNode } from 'react';
import type { Hex, TypedDataDefinition } from 'viem';
import { signTypedData } from 'wagmi/actions';
import { SALE_MODE_LABELS, type ConsentMessage } from '@tne/sdk';
import { rpcUrlOf } from '../../lib/chains.js';
import {
  authorityMode,
  nodeSigner,
  signConsentDecision,
  signExecutionConfirmation,
  type AuthorityMode,
  type SignedConsent,
  type SignedExecution,
  type TypedDataSigner,
} from '../../lib/consent.js';
import {
  authorityChanged,
  consentDeadline,
  corridorView,
  deskOf,
  documentHash,
  planAttest,
  planClaim,
  planClearKyb,
  planConfirmExecution,
  planExpire,
  planFailExecution,
  planList,
  planMatch,
  planPrecheck,
  planReject,
  planRequestConsent,
  planSettleSlice,
  planSubmitConsent,
  planWithdrawAfterMatch,
  planWithdrawSlice,
  reasonCode,
  SALE_MODES,
  sliceActions,
  sliceCash,
  type DeskAction,
  type DeskRole,
  type SliceDetail,
} from '../../lib/desk.js';
import { explainError } from '../../lib/errors.js';
import { useSelectedChainId } from '../../lib/network.js';
import { isSnapshotChain, SNAPSHOT_READ_ONLY } from '../../lib/snapshot.js';
import { bpsText, durationText, moneyText, timeText } from '../../lib/format.js';
import { parseDecimalInput, parseIntegerInput } from '../../lib/input.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { wagmiConfig } from '../../lib/wagmi.js';
import { AmountInput } from '../AmountInput.js';
import { Empty } from '../States.js';
import { StatusChip } from '../StatusChip.js';
import { TextField } from '../TextField.js';
import { TxButton } from '../TxButton.js';
import { CorridorBar } from './Corridor.js';

const ROLE_LABELS: Readonly<Record<DeskRole, string>> = {
  seller: 'Seller',
  buyer: 'Buyer',
  attestor: 'Attestor',
  kyb: 'KYB',
  operator: 'Operator',
  authority: 'Consent authority',
  anyone: 'Anyone',
};

/** The role chip's label: the consent authority is marked simulated where the local node signs for it. */
export function roleLabel(role: DeskRole, mode: AuthorityMode): string {
  return role === 'authority' && mode.kind === 'simulated' ? 'Consent authority · simulated' : ROLE_LABELS[role];
}

interface ActionProps {
  readonly protocol: DeployedProtocol;
  readonly detail: SliceDetail;
  readonly action: DeskAction;
  readonly symbol: string;
  readonly mode: AuthorityMode;
}

function Card({ action, mode, children, note }: { readonly action: DeskAction; readonly mode: AuthorityMode; readonly children: ReactNode; readonly note?: ReactNode }) {
  return (
    <div className="ticket stack desk-action" aria-label={action.label}>
      <div className="title-row">
        <StatusChip tone={action.role === 'authority' && mode.kind === 'simulated' ? 'accent' : 'neutral'} variant={action.role === 'authority' && mode.kind === 'simulated' ? 'dashed' : 'outline'} label={roleLabel(action.role, mode)} />
        <span className="desk-action__title">{action.label}</span>
      </div>
      {note ? <p className="caption">{note}</p> : null}
      {children}
    </div>
  );
}

const plain = (amount: bigint): string => moneyText(amount).replace(/^\$/, '').replace(/,/g, '');

function AttestForm({ protocol, detail, action, symbol, mode }: ActionProps) {
  const s = detail.slice;
  const [docs, setDocs] = useState('');
  const [face, setFace] = useState('');
  const [billing, setBilling] = useState('0');
  const [alt, setAlt] = useState('');
  const f = parseDecimalInput(face, 6);
  const b = parseDecimalInput(billing, 6);
  const a = parseDecimalInput(alt, 6);
  const docsHash = docs.trim() ? documentHash(docs) : undefined;
  const decision = planAttest(protocol, s.id, { docsHash, faceValue: f.value, providerBilling: b.value, bestAlternative: a.value });
  return (
    <Card action={action} mode={mode} note="Records the SHA-256 of the order form and the three attested values; the corridor follows from them.">
      <TextField label="Order form or commitment documents (text)" rows={3} value={docs} onChange={setDocs} hint={docsHash ? `docsHash ${docsHash.slice(0, 18)}…` : 'Paste the documents as text; only their SHA-256 goes on chain'} />
      <div className="ticket__grid">
        <AmountInput label={`Face value · ${symbol}`} value={face} onChange={setFace} unit={symbol} error={f.error} placeholder="0.00" />
        <AmountInput label={`Provider still bills · ${symbol}`} value={billing} onChange={setBilling} unit={symbol} error={b.error} hint="0 when prepaid" />
        <AmountInput label={`Seller's best alternative · ${symbol}`} value={alt} onChange={setAlt} unit={symbol} error={a.error} hint="e.g. the provider's credit for an unused commitment" />
      </div>
      <TxButton protocol={protocol} label="Attest" plan={decision.plan} reason={action.reason ?? f.error ?? b.error ?? a.error ?? decision.reason} />
    </Card>
  );
}

function RejectForm({ protocol, detail, action, mode }: ActionProps) {
  const [text, setText] = useState('');
  const code = reasonCode(text);
  return (
    <Card action={action} mode={mode} note="Before listing only; the slice closes and nothing is owed.">
      <TextField label="Reason code" mono value={text} onChange={setText} error={text ? code.error : undefined} placeholder="DOCS_INCOMPLETE" hint="at most 32 ASCII characters, stored as bytes32" />
      <TxButton protocol={protocol} variant="danger" label="Reject" plan={code.value ? planReject(protocol, detail.slice.id, code.value) : null} reason={action.reason ?? code.error} />
    </Card>
  );
}

function ListForm({ protocol, detail, action, symbol, mode }: ActionProps) {
  const s = detail.slice;
  const [askText, setAskText] = useState('');
  const [saleMode, setSaleMode] = useState<number>(SALE_MODES[0] ?? 0);
  const [daysText, setDaysText] = useState('30');
  const ask = parseDecimalInput(askText, 6);
  const days = parseIntegerInput(daysText);
  const transferBy = days.value !== undefined && days.value > 0n ? detail.now + days.value * 86_400n : undefined;
  const view = corridorView(s, saleMode, ask.value ?? null, detail.floor.reference, detail.floor.bps);
  const decision = planList(protocol, detail, { ask: ask.value, mode: saleMode, transferBy, symbol });
  const fees = sliceCash({ askPrice: ask.value ?? 0n, mode: saleMode });
  return (
    <Card
      action={action}
      mode={mode}
      note={`Pulls the listing bond, ${moneyText(detail.listingBond)} ${symbol}, returned at settlement or on a delisting; backing out after a match pays it to the buyer. Records the consent authority of now: only it can approve this slice.`}
    >
      <div className="row">
        <span className="field__label">Sale mode</span>
        <span className="seg" role="group" aria-label="Sale mode">
          {SALE_MODES.map((m) => (
            <button key={m} type="button" aria-pressed={saleMode === m} onClick={() => setSaleMode(m)}>
              {SALE_MODE_LABELS[m as keyof typeof SALE_MODE_LABELS]}
            </button>
          ))}
        </span>
        <span className="caption">
          seller fee {bpsText(fees.sellerFeeBps)} · buyer fee {bpsText(fees.buyerFeeBps)}
        </span>
      </div>
      <CorridorBar view={view} symbol={symbol} />
      <div className="ticket__grid">
        <AmountInput
          label={`Ask · ${symbol}`}
          value={askText}
          onChange={setAskText}
          unit={symbol}
          error={ask.error}
          placeholder="0.00"
          onMax={view.empty ? undefined : () => setAskText(plain(view.ceiling))}
          hint={view.empty ? 'no ask fits this mode' : `${moneyText(view.floor)} – ${moneyText(view.ceiling)}`}
        />
        <AmountInput
          label="Transfer by · days from now"
          mode="integer"
          value={daysText}
          onChange={setDaysText}
          unit="days"
          error={days.error}
          hint={
            transferBy
              ? `${timeText(transferBy)}: consent and execution must land by then${detail.maxTransferWindow !== undefined ? ` (at most ${durationText(detail.maxTransferWindow)} out)` : ''}`
              : detail.maxTransferWindow !== undefined
                ? `at most ${durationText(detail.maxTransferWindow)} out`
                : undefined
          }
        />
      </div>
      {ask.value ? (
        <p className="caption">
          Seller receives {moneyText(fees.sellerProceeds)} at settlement; the buyer escrows {moneyText(fees.escrowed)}.
        </p>
      ) : null}
      <TxButton protocol={protocol} label={decision.plan && decision.plan.steps.length > 1 ? 'Approve bond and list' : 'List'} plan={decision.plan} reason={action.reason ?? ask.error ?? days.error ?? decision.reason} />
    </Card>
  );
}

function MatchPanel({ protocol, detail, action, symbol, mode }: ActionProps) {
  const s = detail.slice;
  const cash = sliceCash(s);
  const decision = planMatch(protocol, s, detail.account, symbol);
  return (
    <Card
      action={action}
      mode={mode}
      note={`Escrows ${moneyText(cash.escrowed)} ${symbol} (ask ${moneyText(s.askPrice)} + buyer fee ${moneyText(cash.buyerFee)}); refunded in full if consent is refused, execution fails or the slice expires.`}
    >
      <TxButton protocol={protocol} label={decision.plan && decision.plan.steps.length > 1 ? 'Approve and match' : 'Match'} plan={decision.plan} reason={action.reason ?? decision.reason} />
    </Card>
  );
}

function RequestConsentForm({ protocol, detail, action, mode }: ActionProps) {
  const [letter, setLetter] = useState('');
  const hash = letter.trim() ? documentHash(letter) : undefined;
  return (
    <Card action={action} mode={mode} note="Sends the assignment request to the instrument's consent authority; its SHA-256 is recorded.">
      <TextField label="Consent letter (text)" rows={3} value={letter} onChange={setLetter} hint={hash ? `letter hash ${hash.slice(0, 18)}…` : undefined} />
      <TxButton protocol={protocol} label="Request consent" plan={hash ? planRequestConsent(protocol, detail.slice.id, hash) : null} reason={action.reason ?? (hash ? undefined : 'Add the consent letter')} />
    </Card>
  );
}

/** The signer for the authority in this session: the local node (simulated) or the connected wallet. */
function signerFor(chainId: number, mode: AuthorityMode, authority: `0x${string}`): TypedDataSigner | undefined {
  if (mode.kind === 'simulated') {
    const rpc = rpcUrlOf(chainId);
    return rpc ? nodeSigner(rpc, authority) : undefined;
  }
  if (mode.kind === 'wallet') return (typedData: TypedDataDefinition) => signTypedData(wagmiConfig, typedData as never);
  return undefined;
}

function SignButton({ mode, busy, onSign, disabledReason: given }: { readonly mode: AuthorityMode; readonly busy: boolean; readonly onSign: () => void; readonly disabledReason: string | undefined }) {
  const label = mode.kind === 'simulated' ? 'Sign as the authority (simulated)' : 'Sign with your wallet';
  // The Demo snapshot is a recording: nothing is signed there.
  const disabledReason = isSnapshotChain(useSelectedChainId()) ? SNAPSHOT_READ_ONLY : given;
  return (
    <span className="row">
      <button type="button" className="btn" disabled={busy || disabledReason !== undefined} onClick={onSign}>
        {busy ? 'Signing…' : label}
      </button>
      {disabledReason ? <span className="reason">{disabledReason}</span> : null}
    </span>
  );
}

function ConsentForm({ protocol, detail, action, mode }: ActionProps) {
  const s = detail.slice;
  const [approve, setApprove] = useState(true);
  const [signed, setSigned] = useState<SignedConsent | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const authority = detail.consentAuthority;
  const deadline = consentDeadline(detail.now, s.transferBy);
  const signer = authority ? signerFor(protocol.chainId, mode, authority) : undefined;
  const sign = async (): Promise<void> => {
    if (!authority || !signer || !s.buyer) return;
    setBusy(true);
    setError(undefined);
    try {
      const message: ConsentMessage = { sliceId: s.id, seller: s.seller, buyer: s.buyer, approve, deadline };
      setSigned(await signConsentDecision(signer, protocol.chainId, deskOf(protocol), authority, message));
    } catch (e) {
      setError(explainError(e).title);
    } finally {
      setBusy(false);
    }
  };
  const current = signed && signed.message.approve === approve ? signed : null;
  return (
    <Card
      action={action}
      mode={mode}
      note={
        mode.kind === 'simulated'
          ? `Simulated: ${mode.name} is a demo key held by the local node, standing in for the provider's consent desk. Any connected wallet relays its signature.`
          : 'The authority signs Consent(sliceId, seller, buyer, approve, deadline); anyone relays it.'
      }
    >
      <div className="radio-row">
        <label>
          <input type="radio" name={`consent-${s.id}`} checked={approve} onChange={() => setApprove(true)} />
          Approve <span className="faint">· the assignment may execute</span>
        </label>
        <label>
          <input type="radio" name={`consent-${s.id}`} checked={!approve} onChange={() => setApprove(false)} />
          Refuse <span className="faint">· full refund to the buyer, bond back to the seller</span>
        </label>
      </div>
      <p className="caption">Signature valid until {timeText(deadline)} (7 days, never past transfer-by).</p>
      <SignButton
        mode={mode}
        busy={busy}
        onSign={() => void sign()}
        disabledReason={mode.kind === 'external' ? mode.reason : action.reason ?? (signer ? undefined : 'No RPC to sign through')}
      />
      {error ? <div className="reason reason--critical">{error}</div> : null}
      {current ? (
        <div className="stack">
          <p className="caption mono">
            signed {current.signature.slice(0, 18)}… by {authority}
          </p>
          <TxButton
            protocol={protocol}
            label={approve ? 'Relay consent' : 'Relay refusal'}
            variant={approve ? 'primary' : 'danger'}
            plan={planSubmitConsent(protocol, s.id, current.message.approve, current.message.deadline, current.signature)}
            reason={action.reason}
          />
        </div>
      ) : null}
    </Card>
  );
}

function ExecutionForm({ protocol, detail, action, mode }: ActionProps) {
  const s = detail.slice;
  const [evidence, setEvidence] = useState('');
  const [signed, setSigned] = useState<SignedExecution | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const authority = detail.consentAuthority;
  const hash: Hex | undefined = evidence.trim() ? documentHash(evidence) : undefined;
  const signer = authority ? signerFor(protocol.chainId, mode, authority) : undefined;
  const sign = async (): Promise<void> => {
    if (!authority || !signer || !hash) return;
    setBusy(true);
    setError(undefined);
    try {
      setSigned(await signExecutionConfirmation(signer, protocol.chainId, deskOf(protocol), authority, { sliceId: s.id, executionHash: hash }));
    } catch (e) {
      setError(explainError(e).title);
    } finally {
      setBusy(false);
    }
  };
  const current = signed && signed.message.executionHash === hash ? signed : null;
  return (
    <Card
      action={action}
      mode={mode}
      note={`The authority confirms the assignment executed (e.g. the transfer record); due by ${timeText(detail.executionDeadline)}.${mode.kind === 'simulated' ? ' Simulated signer on the local devnet.' : ''}`}
    >
      <TextField label="Execution evidence (text)" rows={2} value={evidence} onChange={setEvidence} hint={hash ? `execution hash ${hash.slice(0, 18)}…` : undefined} />
      <SignButton
        mode={mode}
        busy={busy}
        onSign={() => void sign()}
        disabledReason={mode.kind === 'external' ? mode.reason : action.reason ?? (hash ? undefined : 'Add the execution evidence') ?? (signer ? undefined : 'No RPC to sign through')}
      />
      {error ? <div className="reason reason--critical">{error}</div> : null}
      {current ? (
        <TxButton protocol={protocol} label="Relay execution" plan={planConfirmExecution(protocol, s.id, current.message.executionHash, current.signature)} reason={action.reason} />
      ) : null}
    </Card>
  );
}

function SimpleAction({ protocol, detail, action, symbol, mode }: ActionProps) {
  const s = detail.slice;
  const id = s.id;
  let plan;
  let note: string | undefined;
  let variant: 'primary' | 'secondary' | 'danger' = 'primary';
  switch (action.id) {
    case 'clearKyb':
      plan = planClearKyb(protocol, id);
      note = 'Marks the seller KYB-cleared as well.';
      break;
    case 'precheck':
      plan = planPrecheck(protocol, id);
      note = detail.consentAuthority ? `Consent authority on file: ${detail.consentAuthority}.` : 'No consent authority is set for this instrument.';
      break;
    case 'withdraw':
      plan = planWithdrawSlice(protocol, id);
      variant = 'danger';
      note = 'Delists before a match: the listing bond comes back. If a buyer matches first, the delisting fails and nothing moves; you can then back out of the match instead.';
      break;
    case 'withdrawAfterMatch':
      plan = planWithdrawAfterMatch(protocol, id);
      variant = 'danger';
      note = `The buyer's escrow is refunded in full and the listing bond, ${moneyText(s.bond)} ${symbol}, goes to the buyer as documented costs.`;
      break;
    case 'settle': {
      const cash = sliceCash(s);
      plan = planSettleSlice(protocol, id);
      note = `Pays the seller ${moneyText(cash.sellerProceeds)} plus the bond, fees ${moneyText(cash.sellerFee + cash.buyerFee)} to the treasury, the title NFT to the buyer, and records the print in the slice index.`;
      break;
    }
    case 'expire':
      plan = planExpire(protocol, id);
      variant = 'secondary';
      note = authorityChanged(s, detail)
        ? 'The consent authority changed since listing, so the slice can expire now: full refund to the buyer, bond back to the seller.'
        : `After transfer-by (${timeText(s.transferBy)}): full refund to the buyer, bond back to the seller.`;
      break;
    case 'failExecution':
      plan = planFailExecution(protocol, id);
      variant = 'danger';
      note = `After the execution deadline (${timeText(detail.executionDeadline)}): full refund, no fee.`;
      break;
    default:
      return null;
  }
  return (
    <Card action={action} mode={mode} note={note}>
      <TxButton protocol={protocol} label={action.label} variant={variant} plan={plan} reason={action.reason} />
    </Card>
  );
}

/**
 * Payments the settlement token refused to the connected account (a refund, bond, proceeds or fee to an
 * address it blocks): the desk holds them, and only that account can claim them (review C10).
 */
export function HeldPayments({ protocol, amount, symbol }: { readonly protocol: DeployedProtocol; readonly amount: bigint; readonly symbol: string }) {
  return (
    <div className="ticket stack desk-action" aria-label="Payments held for you">
      <div className="title-row">
        <StatusChip tone="accent" variant="outline" label="You" />
        <span className="desk-action__title">Payments held for you</span>
      </div>
      <p className="caption">
        {moneyText(amount)} {symbol}: a desk payment to this account that the settlement token refused, held so it never blocks the
        other side of a slice. Claim it once the token lets this account receive again.
      </p>
      <TxButton protocol={protocol} label={`Claim ${moneyText(amount)}`} plan={planClaim(protocol, amount, symbol)} />
    </div>
  );
}

export function SliceActions({ protocol, detail, symbol, account }: { readonly protocol: DeployedProtocol; readonly detail: SliceDetail; readonly symbol: string; readonly account: `0x${string}` | undefined }) {
  const mode = authorityMode(protocol.chainId, detail.consentAuthority, account);
  const actions = sliceActions(detail.slice, {
    now: detail.now,
    account: detail.account,
    consentAuthority: detail.consentAuthority,
    executionDeadline: detail.executionDeadline,
    paused: detail.paused,
    simulatedAuthority: mode.kind === 'simulated',
    sliceAuthority: detail.sliceAuthority,
    sellerKybCleared: detail.sellerKybCleared,
  });
  const held = detail.account?.claimable ?? 0n;
  if (actions.length === 0) {
    return (
      <div className="stack">
        {held > 0n ? <HeldPayments protocol={protocol} amount={held} symbol={symbol} /> : null}
        <Empty label="No actions open">This slice is in a final state; its history stays on chain.</Empty>
      </div>
    );
  }
  return (
    <div className="desk-actions">
      {held > 0n ? <HeldPayments protocol={protocol} amount={held} symbol={symbol} /> : null}
      {actions.map((action) => {
        const props: ActionProps = { protocol, detail, action, symbol, mode };
        switch (action.id) {
          case 'attest':
            return <AttestForm key={action.id} {...props} />;
          case 'reject':
            return <RejectForm key={action.id} {...props} />;
          case 'list':
            return <ListForm key={action.id} {...props} />;
          case 'match':
            return <MatchPanel key={action.id} {...props} />;
          case 'requestConsent':
            return <RequestConsentForm key={action.id} {...props} />;
          case 'consent':
            return <ConsentForm key={action.id} {...props} />;
          case 'execution':
            return <ExecutionForm key={action.id} {...props} />;
          default:
            return <SimpleAction key={action.id} {...props} />;
        }
      })}
    </div>
  );
}
