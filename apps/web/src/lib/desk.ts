/**
 * The Commitment Desk (docs/DESIGN.md §9.6, ICommitmentDesk): slices of corporate AI commitments
 * offered for assignment. Chain reads for the slice list and one slice (with its SliceTransition
 * history), and the desk's rules as pure functions: the lifecycle timeline, which action each role
 * can take now and why not, the price corridor on one scale with the stolen-inventory floor, the
 * listing and matching plans, and the hashes and codes the desk records (SHA-256 of documents, short
 * reason codes). The contract stays the judge: every write is simulated before the wallet opens.
 */
import { sha256, stringToBytes, stringToHex, type Address, type Hex, type PublicClient } from 'viem';
import {
  commitmentDeskAbi,
  computePriceIndexAbi,
  deskCorridor,
  deskFees,
  deskSettlement,
  instrumentId,
  isBelowStolenInventoryFloor,
  mockUsdcAbi,
  regionCode,
  Roles,
  SaleMode,
  SLICE_EXITS,
  SLICE_MAIN_PATH,
  SLICE_STATE_LABELS,
  SliceState,
  slicePricePerFace,
  sliceIndexKey,
  STOLEN_INVENTORY_FLOOR_BPS,
  type Corridor,
} from '@tne/sdk';
import { bytes32Text } from './bytes.js';
import { moneyText, timeText } from './format.js';
import { blockTimestamps, readLogs } from './logs.js';
import { readHead, type ChainHead } from './market.js';
import type { DeployedProtocol } from './protocol.js';
import type { TxPlan, TxStep } from './tx.js';

/** Instrument families the desk knows by name (the seed lists Azure OpenAI provisioned throughput units). */
export const KNOWN_INSTRUMENTS: readonly string[] = ['PTU.AZURE-OPENAI'];

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const DAY = 86_400n;
/** How long a consent signature stays valid when the simulated authority signs: 7 days, capped at transferBy. */
export const CONSENT_VALIDITY = 7n * DAY;

// ── Slice records ─────────────────────────────────────────────────────────────────────────

/** The public slice schedule in termsURI (the seed's JSON: units, term, billing, hub). */
export interface SliceTerms {
  readonly instrument?: string;
  readonly units?: number;
  readonly unit?: string;
  readonly termMonthsRemaining?: number;
  readonly billing?: string;
  readonly region?: string;
  readonly note?: string;
}

/** The terms in a `data:application/json,` URI (or bare JSON); null when unreadable. Unknown fields are dropped. */
export function parseTerms(uri: string): SliceTerms | null {
  let json: string;
  try {
    if (uri.startsWith('data:application/json,')) json = decodeURIComponent(uri.slice('data:application/json,'.length));
    else if (uri.trimStart().startsWith('{')) json = uri;
    else return null;
    const raw = JSON.parse(json) as unknown;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    const o = raw as Record<string, unknown>;
    const out: { -readonly [K in keyof SliceTerms]: SliceTerms[K] } = {};
    for (const k of ['instrument', 'unit', 'billing', 'region', 'note'] as const) if (typeof o[k] === 'string' && o[k] !== '') out[k] = o[k];
    for (const k of ['units', 'termMonthsRemaining'] as const) if (typeof o[k] === 'number' && Number.isFinite(o[k]) && o[k] >= 0) out[k] = o[k];
    return out;
  } catch {
    return null;
  }
}

export interface SliceRecord {
  readonly id: bigint;
  readonly seller: Address;
  /** Null until a buyer matches. */
  readonly buyer: Address | null;
  readonly state: number;
  readonly mode: number;
  readonly region: number;
  readonly transferBy: bigint;
  readonly matchedAt: bigint;
  readonly consentedAt: bigint;
  readonly updatedAt: bigint;
  readonly instrument: Hex;
  /** "PTU.AZURE-OPENAI" when known (a known family, or the terms' name when it hashes to the instrument). */
  readonly instrumentName: string | undefined;
  readonly faceValue: bigint;
  readonly providerBilling: bigint;
  readonly bestAlternative: bigint;
  readonly askPrice: bigint;
  readonly escrowed: bigint;
  readonly bond: bigint;
  readonly docsHash: Hex;
  readonly consentLetterHash: Hex;
  readonly executionHash: Hex;
  readonly termsURI: string;
  readonly terms: SliceTerms | null;
}

/** The name of an instrument id among the known families and the slice's own terms. */
export function instrumentNameOf(instrument: Hex, terms: SliceTerms | null): string | undefined {
  const k = instrument.toLowerCase();
  const known = KNOWN_INSTRUMENTS.find((n) => instrumentId(n) === k);
  if (known) return known;
  if (terms?.instrument && instrumentId(terms.instrument) === k) return terms.instrument;
  return undefined;
}

type RawSlice = {
  seller: Address;
  buyer: Address;
  state: number;
  mode: number;
  region: number;
  transferBy: bigint;
  matchedAt: bigint;
  consentedAt: bigint;
  updatedAt: bigint;
  instrument: Hex;
  faceValue: bigint;
  providerBilling: bigint;
  bestAlternative: bigint;
  askPrice: bigint;
  escrowed: bigint;
  bond: bigint;
  docsHash: Hex;
  consentLetterHash: Hex;
  executionHash: Hex;
  termsURI: string;
};

export function toSliceRecord(id: bigint, s: RawSlice): SliceRecord {
  const terms = parseTerms(s.termsURI);
  return {
    id,
    seller: s.seller,
    buyer: s.buyer.toLowerCase() === ZERO_ADDRESS ? null : s.buyer,
    state: Number(s.state),
    mode: Number(s.mode),
    region: Number(s.region),
    transferBy: BigInt(s.transferBy),
    matchedAt: BigInt(s.matchedAt),
    consentedAt: BigInt(s.consentedAt),
    updatedAt: BigInt(s.updatedAt),
    instrument: s.instrument,
    instrumentName: instrumentNameOf(s.instrument, terms),
    faceValue: BigInt(s.faceValue),
    providerBilling: BigInt(s.providerBilling),
    bestAlternative: BigInt(s.bestAlternative),
    askPrice: BigInt(s.askPrice),
    escrowed: BigInt(s.escrowed),
    bond: BigInt(s.bond),
    docsHash: s.docsHash,
    consentLetterHash: s.consentLetterHash,
    executionHash: s.executionHash,
    termsURI: s.termsURI,
    terms,
  };
}

/** "50 PTU · 4 months · prepaid" from the terms, or null. */
export function termsSummary(terms: SliceTerms | null): string | null {
  if (!terms) return null;
  const parts: string[] = [];
  if (terms.units !== undefined) parts.push(`${terms.units} ${terms.unit ?? 'units'}`);
  if (terms.termMonthsRemaining !== undefined) parts.push(`${terms.termMonthsRemaining} ${terms.termMonthsRemaining === 1 ? 'month' : 'months'} left`);
  if (terms.billing) parts.push(terms.billing);
  return parts.length > 0 ? parts.join(' · ') : null;
}

export class DeskNotDeployedError extends Error {
  constructor(chainId: number) {
    super(`the deployment on chain ${chainId} has no CommitmentDesk`);
    this.name = 'DeskNotDeployedError';
  }
}

export class SliceNotFoundError extends Error {
  constructor(readonly sliceId: bigint) {
    super(`slice ${sliceId} does not exist`);
    this.name = 'SliceNotFoundError';
  }
}

/** The desk address of a deployment (DeskNotDeployedError when it has none). */
export const deskOf = (protocol: DeployedProtocol): Address => {
  if (!protocol.addresses.desk) throw new DeskNotDeployedError(protocol.chainId);
  return protocol.addresses.desk;
};

export interface DeskSnapshot {
  readonly head: ChainHead;
  readonly now: bigint;
  /** Newest first. */
  readonly slices: readonly SliceRecord[];
  readonly listingBond: bigint;
  readonly executionWindow: bigint;
  readonly paused: boolean;
  /** The connected account's desk roles, KYB state and token figures. */
  readonly account: DeskAccount | undefined;
}

/** Every slice on the desk with the desk's parameters (and the connected account's roles). */
export async function loadDesk(
  client: PublicClient,
  protocol: DeployedProtocol,
  now: (head: ChainHead) => bigint = (h) => h.timestamp,
  account?: Address,
): Promise<DeskSnapshot> {
  const desk = deskOf(protocol);
  const head = await readHead(client);
  const [count, listingBond, executionWindow, paused, accountView] = await Promise.all([
    client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'sliceCount' }),
    client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'listingBond' }),
    client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'executionWindow' }),
    client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'paused' }),
    account ? readDeskAccount(client, protocol, account) : Promise.resolve(undefined),
  ]);
  const ids = Array.from({ length: Number(count) }, (_, i) => BigInt(Number(count) - i));
  const slices = await Promise.all(
    ids.map(async (id) => toSliceRecord(id, (await client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'getSlice', args: [id] })) as RawSlice)),
  );
  return { head, now: now(head), slices, listingBond: BigInt(listingBond), executionWindow: BigInt(executionWindow), paused, account: accountView };
}

/** An account's desk roles (ATTESTOR, KYB, OPERATOR), KYB state, and settlement-token balance and allowance to the desk. */
export async function readDeskAccount(client: PublicClient, protocol: DeployedProtocol, account: Address): Promise<DeskAccount> {
  const desk = deskOf(protocol);
  const [attestor, kyb, operator, kybCleared, balance, allowance] = await Promise.all([
    client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'hasRole', args: [Roles.ATTESTOR_ROLE, account] }),
    client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'hasRole', args: [Roles.KYB_ROLE, account] }),
    client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'hasRole', args: [Roles.OPERATOR_ROLE, account] }),
    client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'kybCleared', args: [account] }),
    client.readContract({ address: protocol.addresses.usdc, abi: mockUsdcAbi, functionName: 'balanceOf', args: [account] }),
    client.readContract({ address: protocol.addresses.usdc, abi: mockUsdcAbi, functionName: 'allowance', args: [account, desk] }),
  ]);
  return { address: account, roles: { attestor, kyb, operator }, kybCleared, balance, allowance };
}

// ── One slice ─────────────────────────────────────────────────────────────────────────────

export interface SliceTransitionEvent {
  readonly from: number;
  readonly to: number;
  readonly actor: Address;
  /** docsHash, consent letter hash, consent digest, execution hash or reason code, by transition. */
  readonly note: Hex;
  readonly blockNumber: bigint;
  readonly timestamp: bigint;
  readonly transactionHash: Hex;
}

export interface DeskRoles {
  readonly attestor: boolean;
  readonly kyb: boolean;
  readonly operator: boolean;
}

export interface DeskAccount {
  readonly address: Address;
  readonly roles: DeskRoles;
  readonly kybCleared: boolean;
  readonly balance: bigint;
  /** Settlement-token allowance to the desk (listing bonds and buyer escrow are pulled from it). */
  readonly allowance: bigint;
}

export interface SliceDetail {
  readonly head: ChainHead;
  readonly now: bigint;
  readonly slice: SliceRecord;
  /** Oldest first. */
  readonly transitions: readonly SliceTransitionEvent[];
  /** Set at consent: min(transferBy, consentedAt + execution window); 0 before. */
  readonly executionDeadline: bigint;
  /** The instrument's consent authority; null when none is set. */
  readonly consentAuthority: Address | null;
  /** Official value of the instrument's slice index (per 1.000000 of face); 0 when none is published. */
  readonly indexValue: bigint;
  readonly listingBond: bigint;
  readonly executionWindow: bigint;
  readonly paused: boolean;
  readonly account: DeskAccount | undefined;
}

export async function loadSliceDetail(
  client: PublicClient,
  protocol: DeployedProtocol,
  sliceId: bigint,
  account: Address | undefined,
  now: (head: ChainHead) => bigint = (h) => h.timestamp,
): Promise<SliceDetail> {
  const desk = deskOf(protocol);
  const head = await readHead(client);
  const count = await client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'sliceCount' });
  if (sliceId < 1n || sliceId > count) throw new SliceNotFoundError(sliceId);
  const slice = toSliceRecord(sliceId, (await client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'getSlice', args: [sliceId] })) as RawSlice);
  const [logs, executionDeadline, authority, latest, listingBond, executionWindow, paused] = await Promise.all([
    readLogs(client as never, {
      chainId: protocol.chainId,
      address: desk,
      abi: commitmentDeskAbi,
      eventNames: ['SliceTransition'],
      fromBlock: protocol.fromBlock,
      toBlock: head.number,
    }),
    client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'executionDeadline', args: [sliceId] }),
    client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'consentAuthority', args: [slice.instrument] }),
    client.readContract({ address: protocol.addresses.index, abi: computePriceIndexAbi, functionName: 'latest', args: [sliceIndexKey(slice.instrument)] }),
    client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'listingBond' }),
    client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'executionWindow' }),
    client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'paused' }),
  ]);
  const own = logs.filter((l) => l.args['sliceId'] === sliceId);
  const times = await blockTimestamps(client as never, protocol.chainId, own.map((l) => l.blockNumber));
  const transitions = own.map((l) => ({
    from: Number(l.args['from']),
    to: Number(l.args['to']),
    actor: l.args['actor'] as Address,
    note: l.args['note'] as Hex,
    blockNumber: l.blockNumber,
    timestamp: times.get(l.blockNumber) ?? 0n,
    transactionHash: l.transactionHash,
  }));

  const accountView = account ? await readDeskAccount(client, protocol, account) : undefined;

  return {
    head,
    now: now(head),
    slice,
    transitions,
    executionDeadline: BigInt(executionDeadline),
    consentAuthority: authority.toLowerCase() === ZERO_ADDRESS ? null : authority,
    indexValue: BigInt(latest.value),
    listingBond: BigInt(listingBond),
    executionWindow: BigInt(executionWindow),
    paused,
    account: accountView,
  };
}

// ── Timeline ──────────────────────────────────────────────────────────────────────────────

export type TimelineStatus = 'done' | 'current' | 'upcoming' | 'skipped';

export interface TimelineStep {
  readonly state: number;
  readonly label: string;
  readonly status: TimelineStatus;
  /** When the slice entered the state (block time), when it did. */
  readonly at?: bigint;
  readonly actor?: Address;
  readonly note?: Hex;
  readonly transactionHash?: Hex;
}

export interface SliceTimeline {
  /** The eleven states of the main path, left to right. */
  readonly main: readonly TimelineStep[];
  /** Exit states the slice went through (e.g. Failed execution, then Refunded). */
  readonly exits: readonly TimelineStep[];
  /** Exits still open from the current state. */
  readonly possibleExits: readonly number[];
}

const label = (state: number): string => SLICE_STATE_LABELS[state as SliceState] ?? `State ${state}`;

/** The lifecycle of a slice in `state`, with each state's entry time from its SliceTransition logs. */
export function sliceTimeline(state: number, transitions: readonly SliceTransitionEvent[]): SliceTimeline {
  const entered = new Map<number, SliceTransitionEvent>();
  for (const t of transitions) entered.set(t.to, t);
  const onMain = (SLICE_MAIN_PATH as readonly number[]).includes(state);
  const withEntry = (s: number, status: TimelineStatus): TimelineStep => {
    const t = entered.get(s);
    return t ? { state: s, label: label(s), status, at: t.timestamp, actor: t.actor, note: t.note, transactionHash: t.transactionHash } : { state: s, label: label(s), status };
  };
  const main = SLICE_MAIN_PATH.map((s): TimelineStep => {
    if (s === state) return withEntry(s, 'current');
    if (entered.has(s)) return withEntry(s, 'done');
    return withEntry(s, onMain ? 'upcoming' : 'skipped');
  });
  const exits = transitions
    .filter((t) => !(SLICE_MAIN_PATH as readonly number[]).includes(t.to))
    .map((t) => withEntry(t.to, t.to === state ? 'current' : 'done'));
  const possibleExits = Object.entries(SLICE_EXITS)
    .filter(([, from]) => (from as readonly number[]).includes(state))
    .map(([to]) => Number(to));
  return { main, exits, possibleExits };
}

/** Plain text of a bytes32 note (a reason code such as "DOCS_INCOMPLETE"), or null when it is a hash. */
export const noteText = (note: Hex): string | null => bytes32Text(note);

// ── Codes and hashes ──────────────────────────────────────────────────────────────────────

/** SHA-256 of a document's bytes (or its UTF-8 text): what the desk records as docsHash, consent letter or execution hash. */
export function documentHash(content: string | Uint8Array): Hex {
  return sha256(typeof content === 'string' ? stringToBytes(content) : content);
}

/** A reject reason as bytes32: printable ASCII, at most 32 characters. */
export function reasonCode(text: string): { readonly value: Hex | undefined; readonly error: string | undefined } {
  const t = text.trim();
  if (t === '') return { value: undefined, error: 'Enter a short reason, e.g. DOCS_INCOMPLETE' };
  if (!/^[\x20-\x7e]+$/.test(t)) return { value: undefined, error: 'Use plain ASCII letters, digits and punctuation' };
  if (t.length > 32) return { value: undefined, error: 'At most 32 characters' };
  return { value: stringToHex(t, { size: 32 }), error: undefined };
}

// ── Corridor ──────────────────────────────────────────────────────────────────────────────

const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

/**
 * The lowest ask the stolen-inventory floor lets through for `faceValue` when the slice index has the
 * official value `indexValue` (per 1.000000 of face): price-per-face = ask × 1e6 / face must be at least
 * 40% of it. Null when no official value exists (no floor applies).
 */
export function stolenInventoryMinAsk(faceValue: bigint, indexValue: bigint): bigint | null {
  if (indexValue === 0n || faceValue === 0n) return null;
  const minPerFace = ceilDiv(indexValue * BigInt(STOLEN_INVENTORY_FLOOR_BPS), 10_000n);
  return ceilDiv(minPerFace * faceValue, 1_000_000n);
}

export interface CorridorView extends Corridor {
  readonly mode: number;
  readonly face: bigint;
  /** Where on the 0 … face scale each mark sits, in percent (clamped to 0–100). */
  readonly floorPct: number;
  readonly ceilingPct: number;
  readonly ask: bigint | null;
  readonly askPct: number | null;
  readonly minAsk: bigint | null;
  readonly minAskPct: number | null;
  /** Whether the ask is inside the corridor and above the stolen-inventory floor. */
  readonly askOk: boolean | null;
}

const pctOf = (v: bigint, face: bigint): number => {
  if (face === 0n) return 0;
  const bp = (v * 10_000n) / face;
  return Number(bp > 10_000n ? 10_000n : bp < 0n ? 0n : bp) / 100;
};

/** Floor, ceiling, ask and the stolen-inventory minimum of a slice on one 0 … face-value scale. */
export function corridorView(
  slice: Pick<SliceRecord, 'faceValue' | 'providerBilling' | 'bestAlternative'>,
  mode: number,
  ask: bigint | null,
  indexValue: bigint,
): CorridorView {
  const c = deskCorridor(slice, mode);
  const face = slice.faceValue;
  const minAsk = stolenInventoryMinAsk(face, indexValue);
  const askOk =
    ask === null || face === 0n
      ? null
      : !c.empty && ask >= c.floor && ask <= c.ceiling && (indexValue === 0n || !isBelowStolenInventoryFloor(slicePricePerFace(ask, face), indexValue));
  return {
    ...c,
    mode,
    face,
    floorPct: pctOf(c.floor, face),
    ceilingPct: pctOf(c.ceiling, face),
    ask,
    askPct: ask === null ? null : pctOf(ask, face),
    minAsk,
    minAskPct: minAsk === null ? null : pctOf(minAsk, face),
    askOk,
  };
}

// ── Actions by role ───────────────────────────────────────────────────────────────────────

export type DeskRole = 'seller' | 'buyer' | 'attestor' | 'kyb' | 'operator' | 'authority' | 'anyone';

export type DeskActionId =
  | 'attest'
  | 'reject'
  | 'clearKyb'
  | 'precheck'
  | 'list'
  | 'withdraw'
  | 'match'
  | 'requestConsent'
  | 'consent'
  | 'execution'
  | 'settle'
  | 'expire'
  | 'failExecution';

export interface DeskAction {
  readonly id: DeskActionId;
  readonly role: DeskRole;
  readonly label: string;
  /** Why the connected account cannot take it now; undefined when it can. */
  readonly reason: string | undefined;
}

export interface DeskContext {
  readonly now: bigint;
  readonly account: DeskAccount | undefined;
  readonly consentAuthority: Address | null;
  readonly executionDeadline: bigint;
  readonly paused: boolean;
  /** Local devnet: the seed's consent authority signs through the local node (simulated), so any connected wallet relays. */
  readonly simulatedAuthority?: boolean;
}

const sameAddress = (a: string | null | undefined, b: string | null | undefined): boolean => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/**
 * The actions open in the slice's state, for every role, each with the first reason the connected
 * account cannot take it (in the order the contract checks). Terminal states have none.
 */
export function sliceActions(slice: SliceRecord, ctx: DeskContext): DeskAction[] {
  const a = ctx.account;
  const wallet = a ? undefined : 'Connect a wallet';
  const roleGate = (has: boolean | undefined, need: string): string | undefined => wallet ?? (has ? undefined : `Needs ${need}`);
  const attestor = roleGate(a?.roles.attestor, 'the attestor role');
  const rejecter = wallet ?? (a?.roles.attestor || a?.roles.operator ? undefined : 'Needs the attestor or operator role');
  const operator = roleGate(a?.roles.operator, 'the operator role');
  const isSeller = sameAddress(a?.address, slice.seller);
  const seller = wallet ?? (isSeller ? undefined : 'Only the seller of this slice');
  const beforeTransferBy = ctx.now <= slice.transferBy ? undefined : `The transfer deadline passed ${timeText(slice.transferBy)}: only expiry is left`;
  const afterTransferBy = ctx.now > slice.transferBy ? undefined : `Opens after the transfer deadline, ${timeText(slice.transferBy)}`;
  const authority =
    wallet ??
    (ctx.consentAuthority === null
      ? 'No consent authority is set for this instrument'
      : sameAddress(a?.address, ctx.consentAuthority) || ctx.simulatedAuthority === true
        ? undefined
        : 'Only the consent authority of this instrument signs');
  const out: DeskAction[] = [];
  const add = (id: DeskActionId, role: DeskRole, label: string, reason: string | undefined): void => {
    out.push({ id, role, label, reason });
  };
  const reject = (): void => add('reject', 'operator', 'Reject', rejecter);
  const expire = (): void => add('expire', 'anyone', 'Expire', afterTransferBy);
  switch (slice.state) {
    case SliceState.Intake:
      add('attest', 'attestor', 'Attest documents and values', attestor);
      reject();
      break;
    case SliceState.Attested:
      add('clearKyb', 'kyb', 'Clear seller KYB', roleGate(a?.roles.kyb, 'the KYB role'));
      reject();
      break;
    case SliceState.KybCleared:
      add('precheck', 'operator', 'Consent precheck', operator ?? (ctx.consentAuthority === null ? 'No consent authority is set for this instrument' : undefined));
      reject();
      break;
    case SliceState.ConsentPrecheck:
      add(
        'list',
        'seller',
        'List',
        seller ??
          (ctx.paused ? 'Listing is paused by governance' : undefined) ??
          (ctx.consentAuthority === null ? 'No consent authority is set for this instrument' : undefined) ??
          (a?.kybCleared ? undefined : 'The seller is not KYB-cleared'),
      );
      reject();
      break;
    case SliceState.Listed:
      add(
        'match',
        'buyer',
        'Match',
        wallet ??
          (isSeller ? 'The seller cannot match their own slice' : undefined) ??
          (ctx.paused ? 'Matching is paused by governance' : undefined) ??
          (a?.kybCleared ? undefined : 'This account is not KYB-cleared: the desk clears buyers first') ??
          beforeTransferBy,
      );
      add('withdraw', 'seller', 'Withdraw', seller ?? beforeTransferBy);
      expire();
      break;
    case SliceState.Matched:
      add('requestConsent', 'operator', 'Request consent', operator ?? beforeTransferBy);
      add('withdraw', 'seller', 'Withdraw (bond to buyer)', seller ?? beforeTransferBy);
      expire();
      break;
    case SliceState.ConsentRequested:
      add('consent', 'authority', 'Sign consent decision', authority ?? beforeTransferBy);
      expire();
      break;
    case SliceState.Consented: {
      const inWindow = ctx.now <= ctx.executionDeadline ? undefined : `The execution window closed ${timeText(ctx.executionDeadline)}`;
      add('execution', 'authority', 'Confirm execution', authority ?? inWindow);
      add(
        'failExecution',
        'anyone',
        'Fail execution',
        ctx.now <= ctx.executionDeadline ? `Opens after the execution deadline, ${timeText(ctx.executionDeadline)}` : ctx.now > slice.transferBy ? 'The transfer deadline passed: expire instead' : undefined,
      );
      expire();
      break;
    }
    case SliceState.Executed:
      add('settle', 'anyone', 'Settle and print', undefined);
      break;
    default:
      break;
  }
  return out;
}

// ── Plans ─────────────────────────────────────────────────────────────────────────────────

export interface DeskDecision {
  readonly plan: TxPlan | null;
  readonly reason: string | undefined;
}

const deny = (reason: string): DeskDecision => ({ plan: null, reason });

const step = (protocol: DeployedProtocol, label: string, functionName: string, args: readonly unknown[]): TxStep => ({
  label,
  request: { address: deskOf(protocol), abi: commitmentDeskAbi, functionName, args },
});

const approve = (protocol: DeployedProtocol, amount: bigint, symbol: string): TxStep => ({
  label: `Approve ${moneyText(amount)} ${symbol}`,
  request: { address: protocol.addresses.usdc, abi: mockUsdcAbi, functionName: 'approve', args: [deskOf(protocol), amount] },
});

export interface IntakeForm {
  readonly instrument: string;
  readonly region: number;
  readonly units: string;
  readonly unit: string;
  readonly termMonths: string;
  readonly billing: 'prepaid' | 'monthly';
}

export interface IntakeCheck {
  readonly errors: Partial<Record<'instrument' | 'units' | 'unit' | 'termMonths', string>>;
  readonly args: { readonly instrument: Hex; readonly region: number; readonly termsURI: string } | undefined;
}

/** Checks the intake form; with no errors, the intake() arguments with the terms as a JSON data URI. */
export function checkIntake(form: IntakeForm): IntakeCheck {
  const errors: IntakeCheck['errors'] = {};
  const name = form.instrument.trim();
  if (!/^[A-Z0-9][A-Z0-9._-]{1,63}$/.test(name)) errors.instrument = 'An instrument family name in capitals, e.g. PTU.AZURE-OPENAI';
  const units = Number(form.units.trim());
  if (!/^\d+$/.test(form.units.trim()) || units < 1 || units > 1_000_000) errors.units = 'Enter a whole number of units';
  if (!/^[A-Za-z][A-Za-z0-9 ._-]{0,23}$/.test(form.unit.trim())) errors.unit = 'Name the unit, e.g. PTU';
  const months = Number(form.termMonths.trim());
  if (!/^\d+$/.test(form.termMonths.trim()) || months < 1 || months > 120) errors.termMonths = 'Enter the months left on the commitment (1–120)';
  if (Object.keys(errors).length > 0) return { errors, args: undefined };
  const terms = { instrument: name, units, unit: form.unit.trim(), termMonthsRemaining: months, billing: form.billing, region: regionCode(form.region) };
  return { errors, args: { instrument: instrumentId(name), region: form.region, termsURI: `data:application/json,${encodeURIComponent(JSON.stringify(terms))}` } };
}

export function planIntake(protocol: DeployedProtocol, args: NonNullable<IntakeCheck['args']>): TxPlan {
  return { steps: [step(protocol, 'Open slice', 'intake', [args.instrument, args.region, args.termsURI])] };
}

/** Attest: the documents' SHA-256 and the three attested values (face value > 0). */
export function planAttest(
  protocol: DeployedProtocol,
  sliceId: bigint,
  input: { readonly docsHash: Hex | undefined; readonly faceValue: bigint | undefined; readonly providerBilling: bigint | undefined; readonly bestAlternative: bigint | undefined },
): DeskDecision {
  if (!input.docsHash) return deny('Add the order form or commitment documents');
  if (input.faceValue === undefined || input.faceValue === 0n) return deny('Enter the face value');
  if (input.providerBilling === undefined) return deny('Enter what the provider still bills (0 when prepaid)');
  if (input.bestAlternative === undefined) return deny("Enter the seller's best alternative value");
  return { plan: { steps: [step(protocol, `Attest slice #${sliceId}`, 'attest', [sliceId, input.docsHash, input.faceValue, input.providerBilling, input.bestAlternative])] }, reason: undefined };
}

export const planClearKyb = (protocol: DeployedProtocol, sliceId: bigint): TxPlan => ({ steps: [step(protocol, `Clear KYB for slice #${sliceId}`, 'clearKyb', [sliceId])] });
export const planPrecheck = (protocol: DeployedProtocol, sliceId: bigint): TxPlan => ({ steps: [step(protocol, `Consent precheck for slice #${sliceId}`, 'precheckConsent', [sliceId])] });
export const planSetKyb = (protocol: DeployedProtocol, account: Address, cleared: boolean): TxPlan => ({
  steps: [step(protocol, `${cleared ? 'Clear' : 'Revoke'} KYB for ${account.slice(0, 6)}…${account.slice(-4)}`, 'setKyb', [account, cleared])],
});
export const planReject = (protocol: DeployedProtocol, sliceId: bigint, code: Hex): TxPlan => ({ steps: [step(protocol, `Reject slice #${sliceId}`, 'reject', [sliceId, code])] });
export const planRequestConsent = (protocol: DeployedProtocol, sliceId: bigint, letterHash: Hex): TxPlan => ({
  steps: [step(protocol, `Request consent for slice #${sliceId}`, 'requestConsent', [sliceId, letterHash])],
});
export const planWithdrawSlice = (protocol: DeployedProtocol, sliceId: bigint): TxPlan => ({ steps: [step(protocol, `Withdraw slice #${sliceId}`, 'withdraw', [sliceId])] });
export const planExpire = (protocol: DeployedProtocol, sliceId: bigint): TxPlan => ({ steps: [step(protocol, `Expire slice #${sliceId}`, 'expire', [sliceId])] });
export const planFailExecution = (protocol: DeployedProtocol, sliceId: bigint): TxPlan => ({ steps: [step(protocol, `Fail execution of slice #${sliceId}`, 'failExecution', [sliceId])] });
export const planSettleSlice = (protocol: DeployedProtocol, sliceId: bigint): TxPlan => ({ steps: [step(protocol, `Settle slice #${sliceId}`, 'settle', [sliceId])] });
export const planSubmitConsent = (protocol: DeployedProtocol, sliceId: bigint, approve_: boolean, deadline: bigint, signature: Hex): TxPlan => ({
  steps: [step(protocol, `Relay ${approve_ ? 'consent' : 'refusal'} for slice #${sliceId}`, 'submitConsent', [sliceId, approve_, deadline, signature])],
});
export const planConfirmExecution = (protocol: DeployedProtocol, sliceId: bigint, executionHash: Hex, signature: Hex): TxPlan => ({
  steps: [step(protocol, `Relay execution of slice #${sliceId}`, 'confirmExecution', [sliceId, executionHash, signature])],
});

/**
 * List the slice: ask inside the corridor of `mode` and above the stolen-inventory floor, transferBy in
 * the future; approve the listing bond first when the allowance is short.
 */
export function planList(
  protocol: DeployedProtocol,
  detail: Pick<SliceDetail, 'slice' | 'indexValue' | 'listingBond' | 'now'> & { readonly account: Pick<DeskAccount, 'balance' | 'allowance'> | undefined },
  input: { readonly ask: bigint | undefined; readonly mode: number; readonly transferBy: bigint | undefined; readonly symbol: string },
): DeskDecision {
  const { slice, listingBond, indexValue, account, now } = detail;
  if (input.ask === undefined || input.ask === 0n) return deny('Enter the ask');
  if (input.transferBy === undefined) return deny('Pick the transfer deadline');
  if (input.transferBy <= now) return deny('The transfer deadline must be in the future');
  if (slicePricePerFace(input.ask, slice.faceValue) === 0n) return deny('The ask is too small for this face value');
  if (indexValue > 0n && isBelowStolenInventoryFloor(slicePricePerFace(input.ask, slice.faceValue), indexValue)) {
    const min = stolenInventoryMinAsk(slice.faceValue, indexValue)!;
    return deny(`Below the stolen-inventory floor: at least ${moneyText(min)} (40% of the official slice index value)`);
  }
  const c = deskCorridor(slice, input.mode);
  if (c.empty) return deny('The corridor is empty in this mode: the floor is above the ceiling');
  if (input.ask < c.floor || input.ask > c.ceiling) return deny(`The ask must be between ${moneyText(c.floor)} and ${moneyText(c.ceiling)}`);
  const steps: TxStep[] = [];
  if (listingBond > 0n) {
    if (account && account.balance < listingBond) return deny(`The listing bond is ${moneyText(listingBond)} ${input.symbol}; balance ${moneyText(account.balance)}`);
    if (!account || account.allowance < listingBond) steps.push(approve(protocol, listingBond, input.symbol));
  }
  steps.push(step(protocol, `List slice #${slice.id} at ${moneyText(input.ask)}`, 'list', [slice.id, input.ask, input.mode, input.transferBy]));
  return { plan: { steps }, reason: undefined };
}

/** Match a listed slice: escrow ask + buyer fee (approve first when the allowance is short). */
export function planMatch(
  protocol: DeployedProtocol,
  slice: Pick<SliceRecord, 'id' | 'askPrice' | 'mode'>,
  account: Pick<DeskAccount, 'balance' | 'allowance'> | undefined,
  symbol: string,
): DeskDecision {
  const { escrowed } = deskSettlement(slice.askPrice, slice.mode);
  if (account && account.balance < escrowed) return deny(`Matching escrows ${moneyText(escrowed)} ${symbol}; balance ${moneyText(account.balance)}`);
  const steps: TxStep[] = [];
  if (!account || account.allowance < escrowed) steps.push(approve(protocol, escrowed, symbol));
  steps.push(step(protocol, `Match slice #${slice.id}`, 'matchSlice', [slice.id]));
  return { plan: { steps }, reason: undefined };
}

/** The deadline a consent signature carries: 7 days from now, never past the slice's transferBy. */
export const consentDeadline = (now: bigint, transferBy: bigint): bigint => (now + CONSENT_VALIDITY < transferBy ? now + CONSENT_VALIDITY : transferBy);

/** Fees and cash legs of a slice at its ask (success-only). */
export function sliceCash(slice: Pick<SliceRecord, 'askPrice' | 'mode'>): ReturnType<typeof deskSettlement> & ReturnType<typeof deskFees> {
  return { ...deskSettlement(slice.askPrice, slice.mode), ...deskFees(slice.mode) };
}

/** Modes in display order. */
export const SALE_MODES: readonly number[] = [SaleMode.Desk, SaleMode.RFQ, SaleMode.Posted];
