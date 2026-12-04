/**
 * The Commitment Desk (docs/DESIGN.md §9.6, ICommitmentDesk): slices of corporate AI commitments
 * offered for assignment. Chain reads for the slice list and one slice (with its SliceTransition
 * history), and the desk's rules as pure functions: the lifecycle timeline, which action each role
 * can take now and why not, the price corridor on one scale with the stolen-inventory floor, the
 * listing and matching plans, and the hashes and codes the desk records (SHA-256 of documents, short
 * reason codes). The contract stays the judge: every write is simulated before the wallet opens.
 */
import {
  BaseError,
  ContractFunctionZeroDataError,
  ExecutionRevertedError,
  sha256,
  stringToBytes,
  stringToHex,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import {
  commitmentDeskAbi,
  computePriceIndexAbi,
  deskCorridor,
  deskFees,
  deskSettlement,
  instrumentId,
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
  type Deployment,
} from '@tne/sdk';
import { spanText, unbroken } from '../components/desk/glue.js';
import { bytes32Text } from './bytes.js';
import { moneyText, timeText } from './format.js';
import { blockTimestamps, readLogs } from './logs.js';
import { readHead, type ChainHead } from './market.js';
import type { DeployedProtocol } from './protocol.js';
import type { TxPlan, TxStep } from './tx.js';

/**
 * Whether a failed read says the contract has no such function: no data came back (an address without
 * that code), or the call reverted with no data at all (a contract without the function and without a
 * fallback). A failing RPC, a revert with a reason or a custom error, and a read the Demo snapshot did
 * not record are not that.
 */
export function isFunctionAbsent(error: unknown): boolean {
  if (!(error instanceof BaseError)) return false;
  if (error.walk((e) => e instanceof ContractFunctionZeroDataError)) return true;
  // the node said the call reverted (code 3, or "execution reverted"); an internal error or a timeout is not a revert
  if (!error.walk((e) => e instanceof ExecutionRevertedError)) return false;
  // revert data anywhere in the chain (a reason string or a custom error) means the function exists and ran
  const carriesData = (e: unknown): boolean => {
    const { raw, data } = e as { raw?: unknown; data?: unknown };
    const inner = typeof data === 'object' && data !== null ? (data as { data?: unknown }).data : undefined;
    return [raw, data, inner].some((x) => typeof x === 'string' && x !== '' && x !== '0x');
  };
  return !error.walk(carriesData);
}

/**
 * A view that desks deployed before a review fix lack (the floor parameters, the transfer cap, the
 * authority recorded at listing, held payments): undefined where the desk has no such function, so the
 * page reads older deployments as they are. Any other failure fails the read, and the page shows its
 * error state with Retry rather than a default the desk may not use.
 */
async function viewIfPresent<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch (e) {
    if (isFunctionAbsent(e)) return undefined;
    throw e;
  }
}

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
  /** The newest `limit` slices, newest first (intake rows of other sellers left out for non-staff, see `hiddenIntake`). */
  readonly slices: readonly SliceRecord[];
  /** Slices on the desk in all. */
  readonly total: number;
  /** Slices read: the newest ones up to here (a page; "Show older" reads more). */
  readonly read: number;
  /** Intake slices of other sellers among those read, not shown to an account without a desk role. */
  readonly hiddenIntake: number;
  readonly listingBond: bigint;
  readonly executionWindow: bigint;
  readonly paused: boolean;
  /** Stolen-inventory floor (bps of a fresh official value, 0 = off) and the oldest value it uses; undefined on a desk without them. */
  readonly floorParams: { readonly bps: bigint; readonly maxReferenceAge: bigint } | undefined;
  /** Latest transferBy a listing may set, after the listing; undefined on a desk without the cap. */
  readonly maxTransferWindow: bigint | undefined;
  /** The connected account's desk roles, KYB state and token figures. */
  readonly account: DeskAccount | undefined;
}

/** Slices the Desk page reads at first: the newest ones (intake is open to anyone, so the list can be long; review C14). */
export const SLICE_PAGE = 50;

/** Whether an account sees other sellers' slices in Intake: desk staff (attestor, KYB, operator) do. */
export const seesIntake = (account: Pick<DeskAccount, 'roles'> | undefined): boolean => !!account && (account.roles.attestor || account.roles.kyb || account.roles.operator);

/**
 * The newest `limit` slices on the desk with the desk's parameters (and the connected account's roles
 * and held payments). Intake rows of other sellers are left out for accounts without a desk role: anyone
 * can open a slice, so they carry no signal until an attestor has looked at them.
 */
export async function loadDesk(
  client: PublicClient,
  protocol: DeployedProtocol,
  now: (head: ChainHead) => bigint = (h) => h.timestamp,
  account?: Address,
  limit: number = SLICE_PAGE,
): Promise<DeskSnapshot> {
  const desk = deskOf(protocol);
  const head = await readHead(client);
  const [count, listingBond, executionWindow, paused, accountView, floorParams, maxTransferWindow] = await Promise.all([
    client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'sliceCount' }),
    client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'listingBond' }),
    client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'executionWindow' }),
    client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'paused' }),
    account ? readDeskAccount(client, protocol, account) : Promise.resolve(undefined),
    viewIfPresent(client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'stolenInventoryFloor' })),
    viewIfPresent(client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'MAX_TRANSFER_WINDOW' })),
  ]);
  const total = Number(count);
  const read = Math.min(total, Math.max(0, limit));
  const ids = Array.from({ length: read }, (_, i) => BigInt(total - i));
  const all = await Promise.all(
    ids.map(async (id) => toSliceRecord(id, (await client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'getSlice', args: [id] })) as RawSlice)),
  );
  const staff = seesIntake(accountView);
  const mine = (s: SliceRecord): boolean => !!account && s.seller.toLowerCase() === account.toLowerCase();
  const slices = all.filter((s) => staff || s.state !== SliceState.Intake || mine(s));
  return {
    head,
    now: now(head),
    slices,
    total,
    read,
    hiddenIntake: all.length - slices.length,
    listingBond: BigInt(listingBond),
    executionWindow: BigInt(executionWindow),
    paused,
    floorParams: floorParams ? { bps: BigInt(floorParams[0]), maxReferenceAge: BigInt(floorParams[1]) } : undefined,
    maxTransferWindow: maxTransferWindow === undefined ? undefined : BigInt(maxTransferWindow),
    account: accountView,
  };
}

/** An account's desk roles (ATTESTOR, KYB, OPERATOR), KYB state, and settlement-token balance and allowance to the desk. */
export async function readDeskAccount(client: PublicClient, protocol: DeployedProtocol, account: Address): Promise<DeskAccount> {
  const desk = deskOf(protocol);
  const [attestor, kyb, operator, kybCleared, balance, allowance, claimable] = await Promise.all([
    client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'hasRole', args: [Roles.ATTESTOR_ROLE, account] }),
    client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'hasRole', args: [Roles.KYB_ROLE, account] }),
    client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'hasRole', args: [Roles.OPERATOR_ROLE, account] }),
    client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'kybCleared', args: [account] }),
    client.readContract({ address: protocol.addresses.usdc, abi: mockUsdcAbi, functionName: 'balanceOf', args: [account] }),
    client.readContract({ address: protocol.addresses.usdc, abi: mockUsdcAbi, functionName: 'allowance', args: [account, desk] }),
    viewIfPresent(client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'claimable', args: [account] })),
  ]);
  return { address: account, roles: { attestor, kyb, operator }, kybCleared, balance, allowance, claimable: claimable ?? 0n };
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
  /** Payments the settlement token refused to this account, held for claim() (review C10); 0 on a desk without it. */
  readonly claimable: bigint;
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
  /**
   * The consent authority recorded when the slice was listed (null before listing); consent and
   * execution need it to still be the instrument's (review C11). Undefined on a desk without it.
   */
  readonly sliceAuthority: Address | null | undefined;
  /** Whether the seller is still KYB-cleared (a match needs it, review C12); undefined when it could not be read. */
  readonly sellerKybCleared: boolean | undefined;
  /** Official value of the instrument's slice index (per 1.000000 of face); 0 when none is published. */
  readonly indexValue: bigint;
  /** The stolen-inventory floor as it applies to a listing now (review C13). */
  readonly floor: StolenInventoryFloor;
  /** Latest transferBy a listing may set, counted from now; undefined on a desk without the cap. */
  readonly maxTransferWindow: bigint | undefined;
  readonly listingBond: bigint;
  readonly executionWindow: bigint;
  readonly paused: boolean;
  readonly account: DeskAccount | undefined;
}

/**
 * The stolen-inventory floor of a listing now: `bps` of `reference`, the official slice index value,
 * applied only while that value is at most `maxReferenceAge` old; `reference` 0 means no floor applies
 * (`why` says whether it is off, has no value, or the value is too old).
 */
export interface StolenInventoryFloor {
  readonly bps: bigint;
  readonly maxReferenceAge: bigint | undefined;
  readonly reference: bigint;
  readonly why: 'applies' | 'off' | 'no-value' | 'stale';
}

/** The floor as the desk applies it (CommitmentDesk._floorReference), from its parameters and the key's official value and age. */
export function floorOf(params: { readonly bps: bigint; readonly maxReferenceAge: bigint | undefined }, official: { readonly value: bigint; readonly ageSeconds: bigint }): StolenInventoryFloor {
  if (params.bps === 0n) return { ...params, reference: 0n, why: 'off' };
  if (official.value === 0n) return { ...params, reference: 0n, why: 'no-value' };
  if (params.maxReferenceAge !== undefined && official.ageSeconds > params.maxReferenceAge) return { ...params, reference: 0n, why: 'stale' };
  return { ...params, reference: official.value, why: 'applies' };
}

/** The floor in words for the slice page: "40% of the official slice index value while it is at most 90 days old". */
export function floorText(f: StolenInventoryFloor): string {
  const share = `${Number(f.bps) / 100}%`;
  const age = f.maxReferenceAge !== undefined ? ` while it is at most ${spanText(f.maxReferenceAge)} old` : '';
  switch (f.why) {
    case 'off':
      return 'Stolen-inventory floor: off (governance switched it off)';
    case 'no-value':
      return `Stolen-inventory floor: ${share} of the official slice index value${age}; no official value yet, so no floor applies`;
    case 'stale':
      return `Stolen-inventory floor: ${share} of the official slice index value${age}; the value is older than that, so no floor applies`;
    case 'applies':
      return `Stolen-inventory floor: asks at least ${share} of the official slice index value${age}`;
  }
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
  const index = protocol.addresses.index;
  const key = sliceIndexKey(slice.instrument);
  const [logs, executionDeadline, authority, latest, listingBond, executionWindow, paused, recorded, sellerKyb, floorParams, maxTransferWindow, info, current, periodLength] = await Promise.all([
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
    client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'latest', args: [key] }),
    client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'listingBond' }),
    client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'executionWindow' }),
    client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'paused' }),
    viewIfPresent(client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'sliceAuthority', args: [sliceId] })),
    viewIfPresent(client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'kybCleared', args: [slice.seller] })),
    viewIfPresent(client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'stolenInventoryFloor' })),
    viewIfPresent(client.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'MAX_TRANSFER_WINDOW' })),
    viewIfPresent(client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'keyInfo', args: [key] })),
    viewIfPresent(client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'currentPeriod' })),
    viewIfPresent(client.readContract({ address: index, abi: computePriceIndexAbi, functionName: 'periodLength' })),
  ]);
  // the floor uses the official value while it is young enough; a desk deployed before the floor became a
  // governance parameter applied its constant 40% to any value, so that is the rule read for such a desk
  const officialValue = info ? BigInt(info.officialValue) : BigInt(latest.value);
  const ageSeconds = info && current !== undefined && periodLength !== undefined ? (BigInt(current) - BigInt(info.officialPeriod)) * BigInt(periodLength) : 0n;
  const floor = floorOf(
    floorParams ? { bps: BigInt(floorParams[0]), maxReferenceAge: BigInt(floorParams[1]) } : { bps: BigInt(STOLEN_INVENTORY_FLOOR_BPS), maxReferenceAge: undefined },
    { value: floorParams ? officialValue : BigInt(latest.value), ageSeconds: floorParams ? ageSeconds : 0n },
  );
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
    sliceAuthority: recorded === undefined ? undefined : recorded.toLowerCase() === ZERO_ADDRESS ? null : recorded,
    sellerKybCleared: sellerKyb,
    indexValue: BigInt(latest.value),
    floor,
    maxTransferWindow: maxTransferWindow === undefined ? undefined : BigInt(maxTransferWindow),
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
  /** For an exit: the state the slice left (Consent requested, for a refusal). */
  readonly from?: number;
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
    .map((t): TimelineStep => ({ ...withEntry(t.to, t.to === state ? 'current' : 'done'), from: t.from }));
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
 * The lowest ask the stolen-inventory floor lets through for `faceValue` when the floor applies to the
 * official slice index value `reference` (per 1.000000 of face): price-per-face = ask × 1e6 / face must
 * be at least `bps` of it (40% by default, a governance parameter since review C13). Null when no floor
 * applies (no official value, too old, or the floor is off).
 */
export function stolenInventoryMinAsk(faceValue: bigint, reference: bigint, bps: bigint = BigInt(STOLEN_INVENTORY_FLOOR_BPS)): bigint | null {
  if (reference === 0n || faceValue === 0n || bps === 0n) return null;
  const minPerFace = ceilDiv(reference * bps, 10_000n);
  return ceilDiv(minPerFace * faceValue, 1_000_000n);
}

/** True when the ask's price per face is below `bps` of `reference` (the floor's test); false when no floor applies. */
export const belowFloor = (ask: bigint, faceValue: bigint, reference: bigint, bps: bigint = BigInt(STOLEN_INVENTORY_FLOOR_BPS)): boolean =>
  reference !== 0n && bps !== 0n && faceValue !== 0n && slicePricePerFace(ask, faceValue) * 10_000n < reference * bps;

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

/**
 * Floor, ceiling, ask and the stolen-inventory minimum of a slice on one 0 … face-value scale.
 * `floorReference`: the official value the stolen-inventory floor applies to (0 when none does).
 */
export function corridorView(
  slice: Pick<SliceRecord, 'faceValue' | 'providerBilling' | 'bestAlternative'>,
  mode: number,
  ask: bigint | null,
  floorReference: bigint,
  floorBps: bigint = BigInt(STOLEN_INVENTORY_FLOOR_BPS),
): CorridorView {
  const c = deskCorridor(slice, mode);
  const face = slice.faceValue;
  const minAsk = stolenInventoryMinAsk(face, floorReference, floorBps);
  const askOk = ask === null || face === 0n ? null : !c.empty && ask >= c.floor && ask <= c.ceiling && !belowFloor(ask, face, floorReference, floorBps);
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
  | 'withdrawAfterMatch'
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
  /** The authority recorded at listing (null before listing); undefined on a desk without it. */
  readonly sliceAuthority?: Address | null | undefined;
  /** Whether the seller is still KYB-cleared; undefined when unknown. */
  readonly sellerKybCleared?: boolean | undefined;
}

/**
 * True when the consent authority recorded at the slice's listing is no longer the instrument's
 * (governance removed or rotated it): the slice can never be consented, and from Listed, Matched or
 * ConsentRequested anyone may expire it at once (review C11).
 */
export function authorityChanged(slice: Pick<SliceRecord, 'state'>, ctx: Pick<DeskContext, 'sliceAuthority' | 'consentAuthority'>): boolean {
  if (ctx.sliceAuthority === undefined) return false;
  const inFlight = slice.state === SliceState.Listed || slice.state === SliceState.Matched || slice.state === SliceState.ConsentRequested || slice.state === SliceState.Consented;
  return inFlight && (ctx.sliceAuthority === null || !sameAddress(ctx.sliceAuthority, ctx.consentAuthority));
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
  const changed = authorityChanged(slice, ctx);
  const out: DeskAction[] = [];
  const add = (id: DeskActionId, role: DeskRole, label: string, reason: string | undefined): void => {
    out.push({ id, role, label, reason });
  };
  const reject = (): void => add('reject', 'operator', 'Reject', rejecter);
  // a slice whose authority changed since listing can be expired at once (not once consented: that fails its execution)
  const expire = (): void => add('expire', 'anyone', 'Expire', changed && slice.state !== SliceState.Consented ? undefined : afterTransferBy);
  const CHANGED = 'The consent authority changed since listing: this slice can no longer be consented';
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
          beforeTransferBy ??
          (changed ? `${CHANGED}, only expired with the bond back to the seller` : undefined) ??
          (ctx.sellerKybCleared === false ? "The seller's KYB was revoked: the slice cannot be matched" : undefined),
      );
      add('withdraw', 'seller', 'Delist', seller ?? beforeTransferBy);
      expire();
      break;
    case SliceState.Matched:
      add('requestConsent', 'operator', 'Request consent', operator ?? beforeTransferBy ?? (changed ? `${CHANGED}: expire it for a full refund` : undefined));
      add('withdrawAfterMatch', 'seller', 'Back out of the match (bond to buyer)', seller ?? beforeTransferBy);
      expire();
      break;
    case SliceState.ConsentRequested:
      add('consent', 'authority', 'Sign consent decision', authority ?? beforeTransferBy ?? (changed ? `${CHANGED}: expire it for a full refund` : undefined));
      expire();
      break;
    case SliceState.Consented: {
      const inWindow = ctx.now <= ctx.executionDeadline ? undefined : `The execution window closed ${timeText(ctx.executionDeadline)}`;
      add(
        'execution',
        'authority',
        'Confirm execution',
        authority ?? inWindow ?? (changed ? 'The consent authority changed since listing: execution can no longer be confirmed; fail it after its deadline for a full refund' : undefined),
      );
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
/** Delist a Listed slice (withdraw: Listed only since review C9; the bond comes back). */
export const planWithdrawSlice = (protocol: DeployedProtocol, sliceId: bigint): TxPlan => ({ steps: [step(protocol, `Delist slice #${sliceId}`, 'withdraw', [sliceId])] });
/** Back out of a match (withdrawAfterMatch: Matched only; the buyer is refunded and paid the bond). */
export const planWithdrawAfterMatch = (protocol: DeployedProtocol, sliceId: bigint): TxPlan => ({
  steps: [step(protocol, `Back out of the match on slice #${sliceId}`, 'withdrawAfterMatch', [sliceId])],
});
/** Claim the payments the settlement token refused to this account earlier (review C10). */
export const planClaim = (protocol: DeployedProtocol, amount: bigint, symbol: string): TxPlan => ({
  steps: [step(protocol, `Claim ${moneyText(amount)} ${symbol} held for you`, 'claim', [])],
});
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
  detail: Pick<SliceDetail, 'slice' | 'listingBond' | 'now'> &
    Partial<Pick<SliceDetail, 'floor' | 'maxTransferWindow' | 'indexValue'>> & { readonly account: Pick<DeskAccount, 'balance' | 'allowance'> | undefined },
  input: { readonly ask: bigint | undefined; readonly mode: number; readonly transferBy: bigint | undefined; readonly symbol: string },
): DeskDecision {
  const { slice, listingBond, account, now } = detail;
  // the floor as the desk applies it; a desk without floor parameters: 40% of any official value
  const floor = detail.floor ?? floorOf({ bps: BigInt(STOLEN_INVENTORY_FLOOR_BPS), maxReferenceAge: undefined }, { value: detail.indexValue ?? 0n, ageSeconds: 0n });
  if (input.ask === undefined || input.ask === 0n) return deny('Enter the ask');
  if (input.transferBy === undefined) return deny('Pick the transfer deadline');
  if (input.transferBy <= now) return deny('The transfer deadline must be in the future');
  if (detail.maxTransferWindow !== undefined && input.transferBy > now + detail.maxTransferWindow) {
    return deny(`The transfer deadline can be at most ${spanText(detail.maxTransferWindow)} after listing`);
  }
  if (slicePricePerFace(input.ask, slice.faceValue) === 0n) return deny('The ask is too small for this face value');
  if (belowFloor(input.ask, slice.faceValue, floor.reference, floor.bps)) {
    const min = stolenInventoryMinAsk(slice.faceValue, floor.reference, floor.bps)!;
    return deny(`Below the stolen-inventory floor: at least ${moneyText(min)} (${Number(floor.bps) / 100}% of the official slice index value)`);
  }
  const c = deskCorridor(slice, input.mode);
  if (c.empty) return deny('The corridor is empty in this mode: the floor is above the ceiling');
  if (input.ask < c.floor || input.ask > c.ceiling) return deny(`The ask must be between ${moneyText(c.floor)} and ${moneyText(c.ceiling)}`);
  const steps: TxStep[] = [];
  if (listingBond > 0n) {
    if (account && account.balance < listingBond) {
      return deny(`The listing bond is ${unbroken(`${moneyText(listingBond)} ${input.symbol}`)}; balance ${unbroken(`${moneyText(account.balance)} ${input.symbol}`)}`);
    }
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
  if (account && account.balance < escrowed) return deny(`Matching escrows ${unbroken(`${moneyText(escrowed)} ${symbol}`)}; balance ${unbroken(`${moneyText(account.balance)} ${symbol}`)}`);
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

// ── Page helpers ──────────────────────────────────────────────────────────────────────────

/** A slice id from the route ("3"); undefined for anything but a positive whole number. */
export function parseSliceId(raw: string | undefined): bigint | undefined {
  if (raw === undefined || !/^\d{1,30}$/.test(raw)) return undefined;
  const id = BigInt(raw);
  return id > 0n ? id : undefined;
}

/** The chains among `deployments`, other than `chainId`, whose deployment has a CommitmentDesk. */
export function chainsWithDesk(chainId: number, deployments: readonly Pick<Deployment, 'chainId' | 'contracts'>[]): number[] {
  return deployments.filter((d) => d.chainId !== chainId && !!d.contracts.CommitmentDesk).map((d) => d.chainId);
}

/** What a slice in each state is doing, in a few words (one group per phrase, in lifecycle order). */
const STAGE_WORDS: Readonly<Record<number, string>> = {
  [SliceState.Intake]: 'in review',
  [SliceState.Attested]: 'in review',
  [SliceState.KybCleared]: 'in review',
  [SliceState.ConsentPrecheck]: 'in review',
  [SliceState.Listed]: 'listed',
  [SliceState.Matched]: 'matched',
  [SliceState.ConsentRequested]: 'waiting for consent',
  [SliceState.Consented]: 'consented',
  [SliceState.Executed]: 'executed',
  [SliceState.Settled]: 'settled',
  [SliceState.Printed]: 'printed',
  [SliceState.Rejected]: 'rejected',
  [SliceState.Withdrawn]: 'withdrawn',
  [SliceState.Expired]: 'expired',
  [SliceState.Refused]: 'refused',
  [SliceState.FailedExecution]: 'failed in execution',
  [SliceState.Refunded]: 'refunded',
};

/**
 * How many slices stand where, in lifecycle order: "1 listed, 1 waiting for consent, 5 printed and 1
 * refused". Null for no slices.
 */
export function stageCounts(slices: readonly Pick<SliceRecord, 'state'>[]): string | null {
  const counts = new Map<string, number>();
  const order = [...slices].map((s) => s.state).sort((a, b) => a - b);
  for (const state of order) {
    const word = STAGE_WORDS[state] ?? `in state ${state}`;
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  const parts = [...counts.entries()].map(([word, n]) => `${n} ${word}`);
  if (parts.length === 0) return null;
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]!}`;
}

/** A station of the route every slice travels, with how many slices stand at it now. */
export interface DeskStation {
  readonly key: string;
  /** The station's name: "In review", "Consent requested". */
  readonly label: string;
  /** The slice states the station holds (In review holds the four before listing). */
  readonly states: readonly number[];
  /** Slices at the station, the ones not listed for this viewer included. */
  readonly count: number;
  /** Of `count`, the intake slices of other sellers the list leaves out until review (In review only). */
  readonly unlisted: number;
}

/** An exit some slices took off the route, with how many. */
export interface DeskExit {
  readonly state: number;
  readonly label: string;
  readonly count: number;
}

const ROUTE: readonly { readonly key: string; readonly label: string; readonly states: readonly number[] }[] = [
  { key: 'review', label: 'In review', states: [SliceState.Intake, SliceState.Attested, SliceState.KybCleared, SliceState.ConsentPrecheck] },
  { key: 'listed', label: 'Listed', states: [SliceState.Listed] },
  { key: 'matched', label: 'Matched', states: [SliceState.Matched] },
  { key: 'consent', label: 'Consent requested', states: [SliceState.ConsentRequested] },
  { key: 'consented', label: 'Consented', states: [SliceState.Consented] },
  { key: 'executed', label: 'Executed', states: [SliceState.Executed] },
  { key: 'settled', label: 'Settled', states: [SliceState.Settled] },
  { key: 'printed', label: 'Printed', states: [SliceState.Printed] },
];

/**
 * Where the slices on the desk stand, as the stations of the route every slice travels (the four review
 * states before listing make one station) and the exits taken off it, in lifecycle order; an exit with no
 * slice is left out. `unlisted` intake slices (other sellers', left out of the list until review) still
 * stand In review, so they count there.
 */
export function deskRoute(slices: readonly Pick<SliceRecord, 'state'>[], unlisted = 0): { readonly stations: DeskStation[]; readonly exits: DeskExit[] } {
  const count = (state: number): number => slices.filter((s) => s.state === state).length;
  const stations = ROUTE.map((r) => {
    const hidden = r.key === 'review' ? unlisted : 0;
    return { ...r, count: r.states.reduce((n, state) => n + count(state), hidden), unlisted: hidden };
  });
  const onRoute = new Set(ROUTE.flatMap((r) => r.states));
  const exitStates = [...new Set(slices.map((s) => s.state).filter((state) => !onRoute.has(state)))].sort((a, b) => a - b);
  const exits = exitStates.map((state) => ({ state, label: label(state), count: count(state) }));
  return { stations, exits };
}
