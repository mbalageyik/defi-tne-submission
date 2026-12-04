/**
 * The Commitment Desk (src/lib/desk.ts and src/lib/consent.ts): slice terms and records, the lifecycle
 * timeline, the corridor with the stolen-inventory floor, which action each role can take and why
 * not, the intake, attest, list and match plans, document hashes and reason codes, the consent
 * authority's EIP-712 signatures (a local test key, and the local node through a fake JSON-RPC
 * server), and the slice list and slice loaders over a scripted chain.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CallExecutionError,
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  createPublicClient,
  custom,
  encodeErrorResult,
  ExecutionRevertedError,
  http,
  HttpRequestError,
  RpcRequestError,
  sha256,
  stringToHex,
  zeroAddress,
  zeroHash,
  type Address,
  type Hex,
  type Transport,
  type TypedDataDefinition,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { commitmentDeskAbi, instrumentId, Roles, SaleMode, sliceIndexKey, SliceState } from '@tne/sdk';
import { roleLabel } from '../src/components/desk/Actions.js';
import { NBSP } from '../src/components/atlas/tokens.js';
import { askTone, isOpenSlice } from '../src/components/desk/SliceTable.js';
import { bytes32Text } from '../src/lib/bytes.js';
import { authorityMode, isSimulatedAuthority, nodeSigner, signConsentDecision, signExecutionConfirmation, WrongSignerError, type TypedDataSigner } from '../src/lib/consent.js';
import { SNAPSHOT_CHAIN_ID, SnapshotMissError } from '../src/lib/snapshotReplay.js';
import {
  authorityChanged,
  checkIntake,
  CONSENT_VALIDITY,
  consentDeadline,
  corridorView,
  DeskNotDeployedError,
  deskOf,
  documentHash,
  floorOf,
  floorText,
  instrumentNameOf,
  isFunctionAbsent,
  loadDesk,
  loadSliceDetail,
  noteText,
  parseTerms,
  planAttest,
  planClearKyb,
  planConfirmExecution,
  planExpire,
  planFailExecution,
  planIntake,
  planList,
  planMatch,
  planPrecheck,
  planReject,
  planRequestConsent,
  planSetKyb,
  planSettleSlice,
  planSubmitConsent,
  planWithdrawAfterMatch,
  planWithdrawSlice,
  reasonCode,
  SALE_MODES,
  seesIntake,
  sliceActions,
  sliceCash,
  SliceNotFoundError,
  sliceTimeline,
  stolenInventoryMinAsk,
  termsSummary,
  toSliceRecord,
  type DeskAccount,
  type DeskActionId,
  type DeskContext,
  type IntakeForm,
  type SliceRecord,
  type SliceTransitionEvent,
} from '../src/lib/desk.js';
import { resetLogCache } from '../src/lib/logs.js';
import { resolveProtocol, type DeployedProtocol } from '../src/lib/protocol.js';
import { sliceCorridor } from '../src/pages/Desk.js';
import type { TxPlan } from '../src/lib/tx.js';
import { ADDR, CONTRACTS, deployment, protocol, START } from './fixtures.js';
import { eventLog, scriptedClient } from './scriptedChain.js';

const P = protocol(31337);
const DESK = CONTRACTS.CommitmentDesk;
const DAY = 86_400n;
const SELLER = ADDR.fjord;
const BUYER = ADDR.indie;
/** Hardhat accounts #1 (an attestor) and #2 (the seed's consent authority): public test keys. */
const ATTESTOR_KEY = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
const AUTHORITY_KEY = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a');
const AUTHORITY = AUTHORITY_KEY.address;

const INSTRUMENT = instrumentId('PTU.AZURE-OPENAI');
const TERMS = { instrument: 'PTU.AZURE-OPENAI', units: 50, unit: 'PTU', termMonthsRemaining: 4, billing: 'prepaid', region: 'USE' };
const termsURI = (t: object): string => `data:application/json,${encodeURIComponent(JSON.stringify(t))}`;
const TRANSFER_BY = START + 30n * DAY;
const DOCS = documentHash('order form');

/** A $100,000 face slice listed at $60,000 in Desk mode (corridor $50,000 – $100,000). */
const rawSlice = (patch: Record<string, unknown> = {}) => ({
  seller: SELLER,
  buyer: zeroAddress,
  state: SliceState.Listed,
  mode: SaleMode.Desk,
  region: 0,
  transferBy: TRANSFER_BY,
  matchedAt: 0n,
  consentedAt: 0n,
  updatedAt: START,
  instrument: INSTRUMENT,
  faceValue: 100_000_000_000n,
  providerBilling: 0n,
  bestAlternative: 45_000_000_000n,
  askPrice: 60_000_000_000n,
  escrowed: 0n,
  bond: 250_000_000n,
  docsHash: DOCS,
  consentLetterHash: zeroHash,
  executionHash: zeroHash,
  termsURI: termsURI(TERMS),
  ...patch,
});
const slice = (patch: Record<string, unknown> = {}, id = 3n): SliceRecord => toSliceRecord(id, rawSlice(patch) as Parameters<typeof toSliceRecord>[1]);
const calls = (plan: TxPlan | null) => plan?.steps.map((s) => [s.request.address, s.request.functionName, s.request.args]);

describe('slice records', () => {
  it('reads the terms from a JSON data URI or bare JSON, keeping only the known fields', () => {
    assert.deepEqual(parseTerms(termsURI(TERMS)), TERMS);
    assert.deepEqual(parseTerms(' {"units": 5, "unit": "PTU"}'), { units: 5, unit: 'PTU' });
    assert.deepEqual(parseTerms(termsURI({ units: -1, unit: 7, billing: '', note: 'renewal in May', extra: true, termMonthsRemaining: 'four' })), { note: 'renewal in May' });
    for (const uri of ['', 'ipfs://terms', 'data:application/json,%7Bnot', termsURI([1, 2])]) assert.equal(parseTerms(uri), null, uri);
  });

  it('summarizes the terms in a line', () => {
    assert.equal(termsSummary(TERMS), '50 PTU · 4 months left · prepaid');
    assert.equal(termsSummary({ units: 1, termMonthsRemaining: 1 }), '1 units · 1 month left');
    assert.equal(termsSummary({ note: 'x' }), null);
    assert.equal(termsSummary(null), null);
  });

  it('names a known instrument family, or the one the terms name when it hashes to the id', () => {
    assert.equal(instrumentNameOf(INSTRUMENT, null), 'PTU.AZURE-OPENAI');
    const other = instrumentId('TPU.GCP-VERTEX');
    assert.equal(instrumentNameOf(other, { instrument: 'TPU.GCP-VERTEX' }), 'TPU.GCP-VERTEX');
    assert.equal(instrumentNameOf(other, { instrument: 'PTU.AZURE-OPENAI' }), undefined);
    assert.equal(instrumentNameOf(other, null), undefined);
  });

  it('normalizes a slice: no buyer before a match, figures as bigints, terms parsed', () => {
    const s = slice();
    assert.equal(s.id, 3n);
    assert.equal(s.buyer, null);
    assert.equal(s.instrumentName, 'PTU.AZURE-OPENAI');
    assert.deepEqual(s.terms, TERMS);
    assert.equal(slice({ buyer: BUYER }).buyer, BUYER);
  });

  it('finds the desk of a deployment, or says it has none', () => {
    assert.equal(deskOf(P), DESK);
    const { CommitmentDesk: _desk, ...withoutDesk } = CONTRACTS;
    const bare = resolveProtocol(31337, [deployment(31337, withoutDesk)]) as DeployedProtocol;
    assert.throws(() => deskOf(bare), DeskNotDeployedError);
  });
});

describe('sliceTimeline', () => {
  const t = (to: number, block: bigint, note: Hex = zeroHash): SliceTransitionEvent => ({
    from: to - 1,
    to,
    actor: ADDR.ops,
    note,
    blockNumber: block,
    timestamp: START + block,
    transactionHash: `0x${block.toString(16).padStart(64, '0')}` as Hex,
  });

  it('marks the states passed, the current one and those ahead, with entry times', () => {
    const tl = sliceTimeline(SliceState.Listed, [t(1, 10n), t(2, 11n, DOCS), t(3, 12n), t(4, 13n), t(5, 14n)]);
    assert.equal(tl.main.length, 11);
    assert.deepEqual(
      tl.main.map((s) => s.status),
      ['done', 'done', 'done', 'done', 'current', 'upcoming', 'upcoming', 'upcoming', 'upcoming', 'upcoming', 'upcoming'],
    );
    assert.deepEqual([tl.main[1]?.label, tl.main[1]?.at, tl.main[1]?.note], ['Attested', START + 11n, DOCS]);
    assert.equal(tl.main[5]?.at, undefined);
    assert.deepEqual(tl.exits, []);
    assert.deepEqual(tl.possibleExits, [SliceState.Withdrawn, SliceState.Expired]);
  });

  it('shows the exits a slice took and skips the main path it left', () => {
    const tl = sliceTimeline(SliceState.Refunded, [t(1, 1n), t(2, 2n), t(3, 3n), t(4, 4n), t(5, 5n), t(6, 6n), t(7, 7n), t(8, 8n), { ...t(16, 9n), from: SliceState.Consented }, t(17, 10n)]);
    assert.deepEqual(
      tl.main.map((s) => s.status),
      ['done', 'done', 'done', 'done', 'done', 'done', 'done', 'done', 'skipped', 'skipped', 'skipped'],
    );
    assert.deepEqual(
      tl.exits.map((s) => [s.label, s.status, s.at, s.from]),
      [
        ['Failed execution', 'done', START + 9n, SliceState.Consented],
        ['Refunded', 'current', START + 10n, SliceState.FailedExecution],
      ],
    );
    assert.deepEqual(tl.possibleExits, []);
    assert.equal(sliceTimeline(SliceState.Intake, []).main[0]?.status, 'current');
    assert.deepEqual(sliceTimeline(SliceState.ConsentRequested, []).possibleExits, [SliceState.Expired, SliceState.Refused]);
  });
});

describe('codes and hashes', () => {
  it('hashes documents with SHA-256, as text or bytes', () => {
    assert.equal(documentHash('abc'), '0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    assert.equal(documentHash(new TextEncoder().encode('abc')), documentHash('abc'));
  });

  it('turns a short ASCII reason into bytes32, and reads it back', () => {
    const { value, error } = reasonCode('  DOCS_INCOMPLETE ');
    assert.equal(error, undefined);
    assert.equal(value, stringToHex('DOCS_INCOMPLETE', { size: 32 }));
    assert.equal(noteText(value!), 'DOCS_INCOMPLETE');
    assert.equal(noteText(DOCS), null);
    assert.equal(reasonCode('').error, 'Enter a short reason, e.g. DOCS_INCOMPLETE');
    assert.equal(reasonCode('ÜBERHOLT').error, 'Use plain ASCII letters, digits and punctuation');
    assert.equal(reasonCode('X'.repeat(33)).error, 'At most 32 characters');
    assert.equal(reasonCode('X'.repeat(32)).error, undefined);
  });

  it('reads short codes out of bytes32 and nothing out of hashes', () => {
    assert.equal(bytes32Text(stringToHex('PRIMARY_BUYER_FEE', { size: 32 })), 'PRIMARY_BUYER_FEE');
    assert.equal(bytes32Text(stringToHex('A'.repeat(32))), 'A'.repeat(32));
    assert.equal(bytes32Text(zeroHash), null);
    assert.equal(bytes32Text(sha256(stringToHex('x'))), null);
    assert.equal(bytes32Text('0xzz' as Hex), null);
  });
});

describe('corridor', () => {
  it('places floor, ceiling, ask and the stolen-inventory minimum on one scale', () => {
    // Index value 0.6 per $1 of face: the floor is 40% of it, $24,000 on $100,000.
    assert.equal(stolenInventoryMinAsk(100_000_000_000n, 600_000n), 24_000_000_000n);
    assert.equal(stolenInventoryMinAsk(100_000_000_000n, 0n), null);
    assert.equal(stolenInventoryMinAsk(0n, 600_000n), null);
    const v = corridorView(slice(), SaleMode.Desk, 60_000_000_000n, 600_000n);
    assert.deepEqual(
      [v.floor, v.ceiling, v.empty, v.floorPct, v.ceilingPct, v.askPct, v.minAsk, v.minAskPct, v.askOk],
      [50_000_000_000n, 100_000_000_000n, false, 50, 100, 60, 24_000_000_000n, 24, true],
    );
    // Posted mode charges the buyer 2% and the seller 8%: the corridor narrows at the top and widens below.
    const posted = corridorView(slice(), SaleMode.Posted, null, 0n);
    assert.deepEqual([posted.floor, posted.ceiling, posted.ask, posted.askOk, posted.minAsk], [48_913_043_478n, 98_039_215_686n, null, null, null]);
  });

  it('flags an ask outside the corridor or below the stolen-inventory floor', () => {
    assert.equal(corridorView(slice(), SaleMode.Desk, 40_000_000_000n, 0n).askOk, false);
    // Inside the corridor but under 40% of an index value of 1.6 per $1 of face.
    const stolen = corridorView(slice(), SaleMode.Desk, 60_000_000_000n, 1_600_000n);
    assert.deepEqual([stolen.askOk, stolen.minAsk, stolen.minAskPct], [false, 64_000_000_000n, 64]);
    // Marks past the face value are clamped to the end of the scale.
    assert.equal(corridorView(slice(), SaleMode.Desk, 60_000_000_000n, 3_000_000n).minAskPct, 100);
    const unattested = corridorView(slice({ faceValue: 0n, bestAlternative: 0n }), SaleMode.Desk, 1n, 0n);
    assert.deepEqual([unattested.floorPct, unattested.ceilingPct, unattested.askOk], [0, 0, null]);
  });

  it('shows the listed mode and ask on the slice page, else Desk mode with no ask', () => {
    const noFloor = floorOf({ bps: 4_000n, maxReferenceAge: 90n * DAY }, { value: 0n, ageSeconds: 0n });
    const listed = sliceCorridor({ slice: slice({ mode: SaleMode.Posted }), floor: noFloor });
    assert.deepEqual([listed.mode, listed.ask], [SaleMode.Posted, 60_000_000_000n]);
    const attested = sliceCorridor({ slice: slice({ state: SliceState.Attested, mode: SaleMode.Posted, askPrice: 0n }), floor: noFloor });
    assert.deepEqual([attested.mode, attested.ask], [SaleMode.Desk, null]);
  });
});

describe('sliceActions', () => {
  const account = (patch: Omit<Partial<DeskAccount>, 'roles'> & { readonly roles?: Partial<DeskAccount['roles']> } = {}): DeskAccount => ({
    address: BUYER,
    kybCleared: true,
    claimable: 0n,
    balance: 0n,
    allowance: 0n,
    ...patch,
    roles: { attestor: false, kyb: false, operator: false, ...patch.roles },
  });
  const ctx = (patch: Partial<DeskContext> = {}): DeskContext => ({
    now: START,
    account: account(),
    consentAuthority: AUTHORITY,
    executionDeadline: 0n,
    paused: false,
    ...patch,
  });
  /** id → reason ('ok' when the account can take it). */
  const open = (state: number, c: DeskContext, patch: Record<string, unknown> = {}): Partial<Record<DeskActionId, string>> =>
    Object.fromEntries(sliceActions(slice({ state, ...patch }), c).map((a) => [a.id, a.reason ?? 'ok']));

  it('asks for a wallet first, except for the actions anyone can take', () => {
    assert.deepEqual(open(SliceState.Intake, ctx({ account: undefined })), { attest: 'Connect a wallet', reject: 'Connect a wallet' });
    assert.deepEqual(open(SliceState.Executed, ctx({ account: undefined })), { settle: 'ok' });
    for (const state of [SliceState.Printed, SliceState.Rejected, SliceState.Withdrawn, SliceState.Expired, SliceState.Refused, SliceState.Refunded]) {
      assert.deepEqual(sliceActions(slice({ state }), ctx()), [], `state ${state}`);
    }
  });

  it('gates intake, attestation, KYB and precheck by role', () => {
    assert.deepEqual(open(SliceState.Intake, ctx({ account: account({ roles: { attestor: true } }) })), { attest: 'ok', reject: 'ok' });
    assert.deepEqual(open(SliceState.Intake, ctx({ account: account({ roles: { operator: true } }) })), { attest: 'Needs the attestor role', reject: 'ok' });
    assert.deepEqual(open(SliceState.Intake, ctx()), { attest: 'Needs the attestor role', reject: 'Needs the attestor or operator role' });
    assert.deepEqual(open(SliceState.Attested, ctx({ account: account({ roles: { kyb: true } }) })), { clearKyb: 'ok', reject: 'Needs the attestor or operator role' });
    const operator = account({ roles: { operator: true } });
    assert.equal(open(SliceState.KybCleared, ctx({ account: operator })).precheck, 'ok');
    assert.equal(open(SliceState.KybCleared, ctx({ account: operator, consentAuthority: null })).precheck, 'No consent authority is set for this instrument');
  });

  it('lets only a KYB-cleared seller list, and not while paused', () => {
    const seller = account({ address: SELLER });
    assert.equal(open(SliceState.ConsentPrecheck, ctx({ account: seller })).list, 'ok');
    assert.equal(open(SliceState.ConsentPrecheck, ctx()).list, 'Only the seller of this slice');
    assert.equal(open(SliceState.ConsentPrecheck, ctx({ account: seller, paused: true })).list, 'Listing is paused by governance');
    assert.equal(open(SliceState.ConsentPrecheck, ctx({ account: seller, consentAuthority: null })).list, 'No consent authority is set for this instrument');
    assert.equal(open(SliceState.ConsentPrecheck, ctx({ account: account({ address: SELLER, kybCleared: false }) })).list, 'The seller is not KYB-cleared');
  });

  it('matches a listed slice for a cleared buyer before transfer-by; expiry opens after it', () => {
    assert.deepEqual(open(SliceState.Listed, ctx()), { match: 'ok', withdraw: 'Only the seller of this slice', expire: `Opens after the transfer deadline, 3 Jan 2027 11:00 UTC` });
    assert.equal(open(SliceState.Listed, ctx({ account: account({ address: SELLER }) })).match, 'The seller cannot match their own slice');
    assert.equal(open(SliceState.Listed, ctx({ paused: true })).match, 'Matching is paused by governance');
    assert.match(open(SliceState.Listed, ctx({ account: account({ kybCleared: false }) })).match ?? '', /not KYB-cleared: the desk clears buyers first/);
    const late = open(SliceState.Listed, ctx({ now: TRANSFER_BY + 1n }));
    assert.equal(late.match, 'The transfer deadline passed 3 Jan 2027 11:00 UTC: only expiry is left');
    assert.equal(late.expire, 'ok');
    assert.equal(open(SliceState.Listed, ctx({ account: account({ address: SELLER }) })).withdraw, 'ok');
  });

  it('lets the operator request consent once matched, and the seller back out of the match at the cost of the bond', () => {
    const acts = sliceActions(slice({ state: SliceState.Matched, buyer: BUYER }), ctx({ account: account({ address: SELLER, roles: { operator: true } }) }));
    assert.deepEqual(
      acts.map((a) => [a.id, a.role, a.label, a.reason]),
      [
        ['requestConsent', 'operator', 'Request consent', undefined],
        ['withdrawAfterMatch', 'seller', 'Back out of the match (bond to buyer)', undefined],
        ['expire', 'anyone', 'Expire', 'Opens after the transfer deadline, 3 Jan 2027 11:00 UTC'],
      ],
    );
  });

  it('delists a listed slice with withdraw, and a matched one only with withdrawAfterMatch (review C9)', () => {
    const listed = sliceActions(slice({ state: SliceState.Listed }), ctx({ account: account({ address: SELLER }) }));
    assert.deepEqual(listed.filter((a) => a.role === 'seller').map((a) => [a.id, a.label]), [['withdraw', 'Delist']]);
    const matched = sliceActions(slice({ state: SliceState.Matched, buyer: BUYER }), ctx({ account: account({ address: SELLER }) }));
    assert.deepEqual(matched.filter((a) => a.role === 'seller').map((a) => a.id), ['withdrawAfterMatch']);
    assert.deepEqual(calls(planWithdrawAfterMatch(P, 3n)), [[DESK, 'withdrawAfterMatch', [3n]]]);
  });

  it('blocks consent and matching once the authority recorded at listing changed, and opens expiry at once (review C11, C12)', () => {
    const NEW = ADDR.fjord;
    const rotated = ctx({ simulatedAuthority: true, sliceAuthority: AUTHORITY, consentAuthority: NEW });
    assert.equal(authorityChanged(slice({ state: SliceState.ConsentRequested }), rotated), true);
    assert.equal(authorityChanged(slice({ state: SliceState.ConsentRequested }), ctx({ sliceAuthority: AUTHORITY })), false, 'unchanged');
    assert.equal(authorityChanged(slice({ state: SliceState.ConsentRequested }), ctx({ sliceAuthority: undefined, consentAuthority: NEW })), false, 'a desk without the record');
    assert.equal(authorityChanged(slice({ state: SliceState.Printed }), rotated), false, 'not in flight');
    const requested = open(SliceState.ConsentRequested, rotated);
    assert.match(requested.consent ?? '', /^The consent authority changed since listing: this slice can no longer be consented: expire it for a full refund$/);
    assert.equal(requested.expire, 'ok', 'expires at once');
    const consented = open(SliceState.Consented, { ...rotated, executionDeadline: START + 14n * DAY });
    assert.match(consented.execution ?? '', /execution can no longer be confirmed; fail it after its deadline/);
    assert.match(consented.expire ?? '', /^Opens after the transfer deadline/, 'a consented slice fails its execution instead');
    const listed = sliceActions(slice({ state: SliceState.Listed }), ctx({ ...rotated, account: account() }));
    assert.match(listed.find((a) => a.id === 'match')?.reason ?? '', /no longer be consented, only expired with the bond back to the seller/);
    const revoked = sliceActions(slice({ state: SliceState.Listed }), ctx({ sliceAuthority: AUTHORITY, sellerKybCleared: false, account: account() }));
    assert.equal(revoked.find((a) => a.id === 'match')?.reason, "The seller's KYB was revoked: the slice cannot be matched");
  });

  it('leaves consent to the authority, or to any wallet when the local node signs for it (simulated)', () => {
    assert.equal(open(SliceState.ConsentRequested, ctx()).consent, 'Only the consent authority of this instrument signs');
    assert.equal(open(SliceState.ConsentRequested, ctx({ simulatedAuthority: true })).consent, 'ok');
    assert.equal(open(SliceState.ConsentRequested, ctx({ account: account({ address: AUTHORITY }) })).consent, 'ok');
    assert.equal(open(SliceState.ConsentRequested, ctx({ consentAuthority: null, simulatedAuthority: true })).consent, 'No consent authority is set for this instrument');
  });

  it('confirms execution inside the window; after it anyone fails the execution, unless transfer-by passed too', () => {
    const deadline = START + 14n * DAY;
    const inside = open(SliceState.Consented, ctx({ simulatedAuthority: true, executionDeadline: deadline }));
    assert.equal(inside.execution, 'ok');
    assert.equal(inside.failExecution, 'Opens after the execution deadline, 18 Dec 2026 11:00 UTC');
    const after = open(SliceState.Consented, ctx({ simulatedAuthority: true, executionDeadline: deadline, now: deadline + 1n }));
    assert.equal(after.execution, 'The execution window closed 18 Dec 2026 11:00 UTC');
    assert.equal(after.failExecution, 'ok');
    assert.equal(open(SliceState.Consented, ctx({ executionDeadline: deadline, now: TRANSFER_BY + 1n })).failExecution, 'The transfer deadline passed: expire instead');
  });

  it('labels the simulated authority wherever it appears', () => {
    const simulated = authorityMode(31337, AUTHORITY, BUYER);
    assert.equal(roleLabel('authority', simulated), 'Consent authority · simulated');
    assert.equal(roleLabel('authority', { kind: 'wallet' }), 'Consent authority');
    assert.equal(roleLabel('seller', simulated), 'Seller');
  });
});

describe('desk plans', () => {
  const FORM: IntakeForm = { instrument: 'PTU.AZURE-OPENAI', region: 0, units: '50', unit: 'PTU', termMonths: '4', billing: 'prepaid' };

  it('checks the intake form and writes the terms as a JSON data URI', () => {
    const { args, errors } = checkIntake(FORM);
    assert.deepEqual(errors, {});
    assert.ok(args);
    assert.equal(args.instrument, INSTRUMENT);
    assert.deepEqual(parseTerms(args.termsURI), TERMS);
    assert.deepEqual(calls(planIntake(P, args)), [[DESK, 'intake', [INSTRUMENT, 0, args.termsURI]]]);
    const errorsOf = (patch: Partial<IntakeForm>) => checkIntake({ ...FORM, ...patch }).errors;
    assert.match(errorsOf({ instrument: 'ptu.azure' }).instrument ?? '', /in capitals/);
    for (const units of ['0', '1.5', '', '1000001']) assert.equal(errorsOf({ units }).units, 'Enter a whole number of units', units);
    assert.equal(errorsOf({ unit: '' }).unit, 'Name the unit, e.g. PTU');
    for (const termMonths of ['0', '121', 'four']) assert.match(errorsOf({ termMonths }).termMonths ?? '', /1–120/, termMonths);
    assert.equal(checkIntake({ ...FORM, units: 'x' }).args, undefined);
  });

  it('attests documents and values in the order the contract checks them', () => {
    const input = { docsHash: DOCS, faceValue: 100_000_000_000n, providerBilling: 0n, bestAlternative: 45_000_000_000n };
    assert.equal(planAttest(P, 3n, { ...input, docsHash: undefined }).reason, 'Add the order form or commitment documents');
    assert.equal(planAttest(P, 3n, { ...input, faceValue: 0n }).reason, 'Enter the face value');
    assert.match(planAttest(P, 3n, { ...input, providerBilling: undefined }).reason ?? '', /still bills/);
    assert.match(planAttest(P, 3n, { ...input, bestAlternative: undefined }).reason ?? '', /best alternative/);
    assert.deepEqual(calls(planAttest(P, 3n, input).plan), [[DESK, 'attest', [3n, DOCS, 100_000_000_000n, 0n, 45_000_000_000n]]]);
  });

  it('lists inside the corridor and above the stolen-inventory floor, approving the bond when needed', () => {
    const detail = (patch: Record<string, unknown> = {}, extra: Partial<{ indexValue: bigint; listingBond: bigint; account: { balance: bigint; allowance: bigint } | undefined }> = {}) => ({
      slice: slice({ state: SliceState.ConsentPrecheck, askPrice: 0n, ...patch }),
      indexValue: 0n,
      listingBond: 250_000_000n,
      now: START,
      account: { balance: 1_000_000_000n, allowance: 0n },
      ...extra,
    });
    const input = { ask: 60_000_000_000n, mode: SaleMode.Desk, transferBy: TRANSFER_BY, symbol: 'tUSDC' };
    assert.equal(planList(P, detail(), { ...input, ask: undefined }).reason, 'Enter the ask');
    assert.equal(planList(P, detail(), { ...input, transferBy: undefined }).reason, 'Pick the transfer deadline');
    assert.equal(planList(P, detail(), { ...input, transferBy: START }).reason, 'The transfer deadline must be in the future');
    assert.equal(planList(P, detail({ faceValue: 10n ** 18n }), { ...input, ask: 1n }).reason, 'The ask is too small for this face value');
    assert.equal(planList(P, detail({}, { indexValue: 1_600_000n }), input).reason, 'Below the stolen-inventory floor: at least $64,000.00 (40% of the official slice index value)');
    assert.equal(planList(P, detail({ bestAlternative: 95_000_000_000n }), input).reason, 'The corridor is empty in this mode: the floor is above the ceiling');
    assert.equal(planList(P, detail(), { ...input, ask: 40_000_000_000n }).reason, 'The ask must be between $50,000.00 and $100,000.00');
    assert.equal(planList(P, detail({}, { account: { balance: 1n, allowance: 0n } }), input).reason, `The listing bond is $250.00${NBSP}tUSDC; balance $0.00${NBSP}tUSDC`);
    const list = [DESK, 'list', [3n, 60_000_000_000n, SaleMode.Desk, TRANSFER_BY]];
    assert.deepEqual(calls(planList(P, detail(), input).plan), [[CONTRACTS.USDC, 'approve', [DESK, 250_000_000n]], list]);
    assert.deepEqual(calls(planList(P, detail({}, { account: { balance: 1_000_000_000n, allowance: 250_000_000n } }), input).plan), [list]);
    assert.deepEqual(calls(planList(P, detail({}, { listingBond: 0n }), input).plan), [list]);
    // Without a wallet the plan still shows the approval it will need.
    assert.equal(planList(P, detail({}, { account: undefined }), input).plan?.steps.length, 2);
  });

  it('matches by escrowing the ask plus the buyer fee', () => {
    const posted = slice({ mode: SaleMode.Posted });
    assert.equal(planMatch(P, posted, { balance: 1n, allowance: 0n }, 'tUSDC').reason, `Matching escrows $61,200.00${NBSP}tUSDC; balance $0.00${NBSP}tUSDC`);
    assert.deepEqual(calls(planMatch(P, posted, { balance: 70_000_000_000n, allowance: 0n }, 'tUSDC').plan), [
      [CONTRACTS.USDC, 'approve', [DESK, 61_200_000_000n]],
      [DESK, 'matchSlice', [3n]],
    ]);
    assert.deepEqual(calls(planMatch(P, posted, { balance: 70_000_000_000n, allowance: 61_200_000_000n }, 'tUSDC').plan), [[DESK, 'matchSlice', [3n]]]);
    assert.deepEqual(sliceCash(slice()), { askPrice: 60_000_000_000n, sellerFee: 6_000_000_000n, buyerFee: 0n, escrowed: 60_000_000_000n, sellerProceeds: 54_000_000_000n, sellerFeeBps: 1_000, buyerFeeBps: 0 });
    assert.deepEqual(SALE_MODES, [SaleMode.Desk, SaleMode.RFQ, SaleMode.Posted]);
  });

  it('calls the desk for every other step', () => {
    const code = stringToHex('DOCS_INCOMPLETE', { size: 32 });
    const sig = `0x${'11'.repeat(65)}` as Hex;
    assert.deepEqual(
      [
        planClearKyb(P, 3n),
        planPrecheck(P, 3n),
        planSetKyb(P, ADDR.brightwater, true),
        planReject(P, 3n, code),
        planRequestConsent(P, 3n, DOCS),
        planWithdrawSlice(P, 3n),
        planExpire(P, 3n),
        planFailExecution(P, 3n),
        planSettleSlice(P, 3n),
        planSubmitConsent(P, 3n, true, START, sig),
        planConfirmExecution(P, 3n, DOCS, sig),
      ].map((p) => [p.steps[0]?.label, ...(calls(p)?.[0] ?? []).slice(1)]),
      [
        ['Clear KYB for slice #3', 'clearKyb', [3n]],
        ['Consent precheck for slice #3', 'precheckConsent', [3n]],
        ['Clear KYB for 0x9965…A4dc', 'setKyb', [ADDR.brightwater, true]],
        ['Reject slice #3', 'reject', [3n, code]],
        ['Request consent for slice #3', 'requestConsent', [3n, DOCS]],
        ['Delist slice #3', 'withdraw', [3n]],
        ['Expire slice #3', 'expire', [3n]],
        ['Fail execution of slice #3', 'failExecution', [3n]],
        ['Settle slice #3', 'settle', [3n]],
        ['Relay consent for slice #3', 'submitConsent', [3n, true, START, sig]],
        ['Relay execution of slice #3', 'confirmExecution', [3n, DOCS, sig]],
      ],
    );
    assert.equal(planSubmitConsent(P, 3n, false, START, sig).steps[0]?.label, 'Relay refusal for slice #3');
    assert.equal(planSetKyb(P, ADDR.brightwater, false).steps[0]?.label, 'Revoke KYB for 0x9965…A4dc');
  });

  it('gives consent seven days, never past transfer-by', () => {
    assert.equal(CONSENT_VALIDITY, 7n * DAY);
    assert.equal(consentDeadline(START, TRANSFER_BY), START + 7n * DAY);
    assert.equal(consentDeadline(TRANSFER_BY - DAY, TRANSFER_BY), TRANSFER_BY);
  });

  it('tones the ask as posted while listed and transacted once settled', () => {
    assert.equal(askTone({ state: SliceState.Attested, askPrice: 0n }), null);
    assert.equal(askTone({ state: SliceState.Listed, askPrice: 1n }), 'posted');
    assert.equal(askTone({ state: SliceState.Settled, askPrice: 1n }), 'transacted');
    assert.equal(askTone({ state: SliceState.Printed, askPrice: 1n }), 'transacted');
    assert.deepEqual(
      [SliceState.Listed, SliceState.FailedExecution, SliceState.Printed, SliceState.Refunded].map(isOpenSlice),
      [true, true, false, false],
    );
  });
});

describe('consent signatures', () => {
  const message = { sliceId: 3n, seller: SELLER, buyer: BUYER, approve: true, deadline: START + 7n * DAY } as const;
  const signerOf =
    (key: typeof AUTHORITY_KEY): TypedDataSigner =>
    (typedData) =>
      key.signTypedData(typedData as Parameters<typeof key.signTypedData>[0]);

  it('says who can sign: the wallet, the local node for the seed authority (simulated), or someone else', () => {
    // acting as the seed's demo authority: the wallet signs, and the authority is still labelled simulated
    const actingAs = authorityMode(31337, AUTHORITY, AUTHORITY.toLowerCase() as Address);
    assert.deepEqual(actingAs, { kind: 'wallet', simulated: true, name: 'Provider consent desk (simulated)' });
    assert.equal(isSimulatedAuthority(actingAs), true);
    assert.equal(roleLabel('authority', actingAs), 'Consent authority · simulated');
    // a real authority's own wallet (on Fuji, or any account that is not the seed's demo key) is not simulated
    assert.deepEqual(authorityMode(43113, AUTHORITY, AUTHORITY), { kind: 'wallet' });
    assert.deepEqual(authorityMode(31337, ADDR.atlas, ADDR.atlas), { kind: 'wallet' });
    assert.equal(isSimulatedAuthority({ kind: 'wallet' }), false);
    assert.deepEqual(authorityMode(31337, AUTHORITY, BUYER), { kind: 'simulated', name: 'Provider consent desk (simulated)', index: 2 });
    assert.equal(isSimulatedAuthority(authorityMode(31337, AUTHORITY, BUYER)), true);
    assert.deepEqual(authorityMode(31337, AUTHORITY, undefined), { kind: 'simulated', name: 'Provider consent desk (simulated)', index: 2 });
    assert.deepEqual(authorityMode(43113, AUTHORITY, BUYER), { kind: 'external', reason: `Only the consent authority ${AUTHORITY} signs; anyone can relay its signature` });
    // the Demo snapshot records a local devnet: its authority is labelled simulated there too, and stays the
    // simulated one when it is the account viewed (a viewed account is not a wallet: nothing signs there)
    assert.equal(authorityMode(SNAPSHOT_CHAIN_ID, AUTHORITY, BUYER).kind, 'simulated');
    assert.deepEqual(authorityMode(SNAPSHOT_CHAIN_ID, AUTHORITY, AUTHORITY), { kind: 'simulated', name: 'Provider consent desk (simulated)', index: 2 });
    assert.equal(authorityMode(31337, ADDR.atlas, BUYER).kind, 'external');
    assert.deepEqual(authorityMode(31337, null, BUYER), { kind: 'external', reason: 'No consent authority is set for this instrument' });
  });

  it('signs consent and execution as the authority', async () => {
    const consent = await signConsentDecision(signerOf(AUTHORITY_KEY), 31337, DESK, AUTHORITY, message);
    assert.equal(consent.message, message);
    assert.match(consent.signature, /^0x[0-9a-f]{130}$/);
    const execution = await signExecutionConfirmation(signerOf(AUTHORITY_KEY), 31337, DESK, AUTHORITY, { sliceId: 3n, executionHash: DOCS });
    assert.match(execution.signature, /^0x[0-9a-f]{130}$/);
  });

  it('refuses a signature by anyone but the authority', async () => {
    await assert.rejects(signConsentDecision(signerOf(ATTESTOR_KEY), 31337, DESK, AUTHORITY, message), (e: unknown) => {
      assert.ok(e instanceof WrongSignerError);
      assert.deepEqual([e.signer, e.authority], [ATTESTOR_KEY.address, AUTHORITY]);
      return true;
    });
    await assert.rejects(signExecutionConfirmation(signerOf(ATTESTOR_KEY), 31337, DESK, AUTHORITY, { sliceId: 3n, executionHash: DOCS }), WrongSignerError);
    // A signature for another desk does not recover to the authority either.
    const elsewhere: TypedDataSigner = (typedData) => signerOf(AUTHORITY_KEY)({ ...typedData, domain: { ...typedData.domain, verifyingContract: CONTRACTS.CapacityExchange } } as TypedDataDefinition);
    await assert.rejects(signConsentDecision(elsewhere, 31337, DESK, AUTHORITY, message), WrongSignerError);
  });

  describe('through the local node', () => {
    let server: Server;
    let url = '';
    const requests: { method: string; params: unknown[] }[] = [];
    before(async () => {
      // A JSON-RPC endpoint that signs eth_signTypedData_v4 with the authority's key, as the Hardhat node does.
      server = createServer((req, res) => {
        let body = '';
        req.on('data', (c: Buffer) => (body += c.toString()));
        req.on('end', () => {
          const rpc = JSON.parse(body) as { id: number; method: string; params: unknown[] };
          requests.push({ method: rpc.method, params: rpc.params });
          const answer = async (): Promise<unknown> => {
            if (rpc.method !== 'eth_signTypedData_v4') throw new Error(`unexpected ${rpc.method}`);
            const typed = JSON.parse(String(rpc.params[1])) as TypedDataDefinition & { types: Record<string, unknown> };
            const { EIP712Domain: _domain, ...types } = typed.types;
            return AUTHORITY_KEY.signTypedData({ ...typed, types } as Parameters<typeof AUTHORITY_KEY.signTypedData>[0]);
          };
          answer().then(
            (result) => res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result })),
            (e: Error) => res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, error: { code: -32601, message: e.message } })),
          );
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    after(() => new Promise<void>((resolve) => server.close(() => resolve())));

    it('asks the node to sign as the authority and checks what it returns', async () => {
      const signed = await signConsentDecision(nodeSigner(url, AUTHORITY), 31337, DESK, AUTHORITY, message);
      assert.equal(requests.at(-1)?.method, 'eth_signTypedData_v4');
      assert.equal(String(requests.at(-1)?.params[0]).toLowerCase(), AUTHORITY.toLowerCase());
      const direct = await signConsentDecision(signerOf(AUTHORITY_KEY), 31337, DESK, AUTHORITY, message);
      assert.equal(signed.signature, direct.signature);
    });
  });
});

/**
 * What viem throws for a view the contract does not have, as the Hardhat node answers it: the call reverts
 * with no data ("function selector was not recognized and there's no fallback function").
 */
const noSuchFunction = (functionName: string) => (): never => {
  const message = "Transaction reverted: function selector was not recognized and there's no fallback function";
  const rpc = new RpcRequestError({ body: { method: 'eth_call' }, url: 'http://127.0.0.1:8545', error: { code: 3, message, data: '0x' } });
  const call = new CallExecutionError(new ExecutionRevertedError({ cause: rpc, message }), {});
  throw new ContractFunctionExecutionError(new ContractFunctionRevertedError({ abi: [], data: '0x', functionName, message, cause: call }), { abi: [], functionName, args: [] });
};

describe('reads of views an older desk lacks', () => {
  // A JSON-RPC endpoint that answers every eth_call with the reply under test, read through viem's own pipeline.
  let server: Server;
  let url: string;
  let reply: Readonly<Record<string, unknown>> = {};
  before(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        const rpc = JSON.parse(body) as { id: number };
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, ...reply }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const failure = async (answer: Readonly<Record<string, unknown>>, transport?: Transport): Promise<unknown> => {
    reply = answer;
    const client = createPublicClient({ transport: transport ?? http(url, { retryCount: 0 }) });
    try {
      await client.readContract({ address: DESK, abi: commitmentDeskAbi, functionName: 'stolenInventoryFloor' });
    } catch (e) {
      return e;
    }
    throw new Error('the read succeeded');
  };

  it('treat only a missing function as absent: a revert with no data, or no data back', async () => {
    // Hardhat: the selector is not recognized and there is no fallback
    assert.equal(isFunctionAbsent(await failure({ error: { code: 3, message: "Transaction reverted: function selector was not recognized and there's no fallback function", data: '0x' } })), true);
    // geth and coreth answer an empty revert with a plain "execution reverted" and no data
    assert.equal(isFunctionAbsent(await failure({ error: { code: -32000, message: 'execution reverted' } })), true);
    // an address without code answers with no data at all
    assert.equal(isFunctionAbsent(await failure({ result: '0x' })), true);
    assert.equal(isFunctionAbsent((() => { try { return noSuchFunction('claimable')(); } catch (e) { return e; } })()), true);
  });

  it('treat every other failure as a failure: a custom error, a reason, the RPC, a read the Demo snapshot did not record', async () => {
    assert.equal(isFunctionAbsent(await failure({ error: { code: 3, message: 'execution reverted', data: '0x7c946ed7' } })), false);
    const reason = encodeErrorResult({ abi: [{ type: 'error', name: 'Error', inputs: [{ type: 'string', name: 'message' }] }], errorName: 'Error', args: ['paused'] });
    assert.equal(isFunctionAbsent(await failure({ error: { code: 3, message: 'execution reverted: paused', data: reason } })), false);
    assert.equal(isFunctionAbsent(await failure({ error: { code: -32603, message: 'internal error' } })), false);
    assert.equal(isFunctionAbsent(await failure({}, http('http://127.0.0.1:1', { retryCount: 0 }))), false);
    const unrecorded = custom({
      request: async ({ method }: { method: string }) => {
        throw new SnapshotMissError(method);
      },
    });
    assert.equal(isFunctionAbsent(await failure({}, unrecorded)), false);
    assert.equal(isFunctionAbsent(new Error('Not in the demo snapshot')), false);
    assert.equal(isFunctionAbsent(undefined), false);
  });
});

describe('desk loaders', () => {
  beforeEach(() => resetLogCache());

  const head = { number: 60n, timestamp: START + DAY };
  const slices = new Map([
    [1n, rawSlice({ state: SliceState.Printed, buyer: BUYER })],
    [2n, rawSlice({ state: SliceState.ConsentRequested, buyer: BUYER, matchedAt: START })],
  ]);
  const transition = (block: bigint, sliceId: bigint, from: number, to: number, note: Hex = zeroHash) =>
    eventLog(DESK, 'SliceTransition', block, { sliceId, from, to, actor: ADDR.ops, note });
  let indexKeyAsked: unknown;
  const script = (authority: Address, desk: Readonly<Record<string, unknown>> = {}) =>
    scriptedClient({
      head,
      reads: {
        CommitmentDesk: {
          sliceCount: 2n,
          listingBond: 250_000_000n,
          executionWindow: 14n * DAY,
          paused: false,
          getSlice: ([id]: readonly unknown[]) => slices.get(id as bigint),
          executionDeadline: 0n,
          consentAuthority: authority,
          hasRole: ([role]: readonly unknown[]) => role === Roles.OPERATOR_ROLE,
          kybCleared: true,
          // a desk deployed before these views: each read answers that the function does not exist
          claimable: noSuchFunction('claimable'),
          sliceAuthority: noSuchFunction('sliceAuthority'),
          stolenInventoryFloor: noSuchFunction('stolenInventoryFloor'),
          MAX_TRANSFER_WINDOW: noSuchFunction('MAX_TRANSFER_WINDOW'),
          ...desk,
        },
        ComputePriceIndex: {
          latest: ([key]: readonly unknown[]) => {
            indexKeyAsked = key;
            return { period: 10n, value: 600_000n, vwap: 600_000n, publishedAt: START, n: 3, pairs: 2, flags: 1, volume: 1n };
          },
          keyInfo: noSuchFunction('keyInfo'),
          currentPeriod: noSuchFunction('currentPeriod'),
          periodLength: noSuchFunction('periodLength'),
        },
        USDC: { balanceOf: 5_000_000n, allowance: 7n },
      },
      logs: [
        transition(10n, 1n, 0, 1),
        transition(11n, 2n, 0, 1),
        transition(12n, 2n, 1, 2, DOCS),
        transition(13n, 1n, 1, 2),
        transition(20n, 2n, 6, 7, DOCS),
      ],
    });

  it('lists every slice newest first with the desk parameters and the account roles', async () => {
    const { client } = script(AUTHORITY);
    const d = await loadDesk(client, P, undefined, SELLER);
    assert.deepEqual(
      d.slices.map((s) => [s.id, s.state]),
      [
        [2n, SliceState.ConsentRequested],
        [1n, SliceState.Printed],
      ],
    );
    assert.deepEqual([d.listingBond, d.executionWindow, d.paused, d.now], [250_000_000n, 14n * DAY, false, head.timestamp]);
    assert.deepEqual(d.account, { address: SELLER, roles: { attestor: false, kyb: false, operator: true }, kybCleared: true, balance: 5_000_000n, allowance: 7n, claimable: 0n });
    assert.deepEqual([d.total, d.read, d.hiddenIntake], [2, 2, 0]);
    assert.equal(d.floorParams, undefined, 'a desk without floor parameters');
    assert.equal(d.maxTransferWindow, undefined, 'a desk without the transfer cap');
    const { client: anonymous, calls } = script(AUTHORITY);
    assert.equal((await loadDesk(anonymous, P)).account, undefined);
    assert.ok(!calls.includes('CommitmentDesk.hasRole'));
  });

  it("reads one slice with its own transitions, the authority and the instrument's index value", async () => {
    const { client } = script(AUTHORITY);
    const d = await loadSliceDetail(client, P, 2n, undefined);
    assert.equal(d.slice.id, 2n);
    assert.deepEqual(
      d.transitions.map((t) => [t.from, t.to, t.blockNumber, t.timestamp, t.note]),
      [
        [0, 1, 11n, head.timestamp - 98n, zeroHash],
        [1, 2, 12n, head.timestamp - 96n, DOCS],
        [6, 7, 20n, head.timestamp - 80n, DOCS],
      ],
    );
    assert.equal(d.consentAuthority, AUTHORITY);
    assert.equal(indexKeyAsked, sliceIndexKey(INSTRUMENT));
    assert.equal(d.indexValue, 600_000n);
    assert.equal(d.account, undefined);
    const { client: unset } = script(zeroAddress);
    assert.equal((await loadSliceDetail(unset, P, 1n, BUYER)).consentAuthority, null);
  });

  it('reads the newest page of slices, and shows intake rows of other sellers to desk staff only (review C14)', async () => {
    const many = new Map([
      [1n, rawSlice({ state: SliceState.Printed, buyer: BUYER })],
      [2n, rawSlice({ state: SliceState.Intake })],
      [3n, rawSlice({ state: SliceState.Intake, seller: BUYER })],
      [4n, rawSlice({ state: SliceState.Listed })],
    ]);
    const paged = (roles: (role: unknown) => boolean) =>
      scriptedClient({
        head,
        reads: {
          CommitmentDesk: {
            sliceCount: 4n,
            listingBond: 250_000_000n,
            executionWindow: 14n * DAY,
            paused: false,
            getSlice: ([id]: readonly unknown[]) => many.get(id as bigint),
            hasRole: ([role]: readonly unknown[]) => roles(role),
            kybCleared: true,
            claimable: 1_500_000n,
            stolenInventoryFloor: [4_000, 90n * DAY],
            MAX_TRANSFER_WINDOW: 180n * DAY,
          },
          USDC: { balanceOf: 0n, allowance: 0n },
        },
      });
    const first = await loadDesk(paged(() => false).client, P, undefined, BUYER, 3);
    assert.deepEqual([first.total, first.read], [4, 3]);
    // #2 is another seller's intake: hidden from a buyer; #3 is the buyer's own
    assert.deepEqual(first.slices.map((s) => s.id), [4n, 3n]);
    assert.equal(first.hiddenIntake, 1);
    assert.equal(first.account?.claimable, 1_500_000n);
    assert.deepEqual(first.floorParams, { bps: 4_000n, maxReferenceAge: 90n * DAY });
    assert.equal(first.maxTransferWindow, 180n * DAY);
    const staff = await loadDesk(paged((role) => role === Roles.ATTESTOR_ROLE).client, P, undefined, ADDR.ops, 50);
    assert.deepEqual(staff.slices.map((s) => s.id), [4n, 3n, 2n, 1n]);
    assert.equal(staff.hiddenIntake, 0);
    assert.equal(seesIntake(undefined), false);
  });

  it('applies the stolen-inventory floor only to a fresh official value, at the governance share', () => {
    const params = { bps: 4_000n, maxReferenceAge: 90n * DAY };
    assert.deepEqual(floorOf(params, { value: 600_000n, ageSeconds: 10n * DAY }), { ...params, reference: 600_000n, why: 'applies' });
    assert.deepEqual(floorOf(params, { value: 600_000n, ageSeconds: 91n * DAY }), { ...params, reference: 0n, why: 'stale' });
    assert.deepEqual(floorOf(params, { value: 0n, ageSeconds: 0n }), { ...params, reference: 0n, why: 'no-value' });
    assert.deepEqual(floorOf({ ...params, bps: 0n }, { value: 600_000n, ageSeconds: 0n }), { bps: 0n, maxReferenceAge: 90n * DAY, reference: 0n, why: 'off' });
    assert.equal(floorText(floorOf(params, { value: 600_000n, ageSeconds: 0n })), `Stolen-inventory floor: asks at least 40% of the official slice index value while it is at most 90${NBSP}days old`);
    assert.match(floorText(floorOf(params, { value: 600_000n, ageSeconds: 91n * DAY })), /the value is older than that, so no floor applies$/);
    assert.equal(stolenInventoryMinAsk(100_000_000_000n, 600_000n, 2_000n), 12_000_000_000n, 'a lower governance floor');
  });

  it("reads an older desk's slice with the rules it had: the constant floor on any value, no recorded authority", async () => {
    const d = await loadSliceDetail(script(AUTHORITY).client, P, 2n, undefined);
    assert.deepEqual(d.floor, { bps: 4_000n, maxReferenceAge: undefined, reference: 600_000n, why: 'applies' });
    assert.equal(d.sliceAuthority, undefined);
    assert.equal(d.maxTransferWindow, undefined);
  });

  it('fails the read when the desk does not answer a view, rather than assume its default rules', async () => {
    const down = (): never => {
      throw new ContractFunctionExecutionError(new CallExecutionError(new HttpRequestError({ url: 'http://127.0.0.1:1', details: 'fetch failed' }), {}), {
        abi: [],
        functionName: 'stolenInventoryFloor',
        args: [],
      });
    };
    await assert.rejects(loadDesk(script(AUTHORITY, { stolenInventoryFloor: down }).client, P), ContractFunctionExecutionError);
    await assert.rejects(loadSliceDetail(script(AUTHORITY, { stolenInventoryFloor: down }).client, P, 2n, undefined), ContractFunctionExecutionError);
    await assert.rejects(loadSliceDetail(script(AUTHORITY, { sliceAuthority: down }).client, P, 2n, undefined), ContractFunctionExecutionError);
    await assert.rejects(loadDesk(script(AUTHORITY, { claimable: down }).client, P, undefined, SELLER), ContractFunctionExecutionError);
  });

  it('says when a slice does not exist', async () => {
    const { client } = script(AUTHORITY);
    for (const id of [0n, 3n]) await assert.rejects(loadSliceDetail(client, P, id, undefined), (e: unknown) => e instanceof SliceNotFoundError && e.sliceId === id);
  });
});
