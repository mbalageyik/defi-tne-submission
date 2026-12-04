/**
 * The Provide page's chain reads and rules (docs/DESIGN.md §9.4): the connected provider's registry
 * record and its history, collateral, resting asks and primary positions with their settlement
 * outcomes; the checks on the registration form and the arguments register() takes; collateral, cancel
 * and settle plans; and the tne-node commands that connect a node to the gateway.
 */
import type { Address, Hex, PublicClient } from 'viem';
import {
  capacityExchangeAbi,
  capacityTokenAbi,
  dataClassCode,
  decodeProviderMetadata,
  deliveryOracleAbi,
  modelDigest,
  mockUsdcAbi,
  parseDataClassCode,
  providerEntityId,
  providerRegistryAbi,
  ProviderKind,
  ProviderStatus,
  regionCode,
  seriesTicker,
  Side,
  Source,
  type ExchangeParams,
  type ProviderMetadata,
  type Series,
} from '@tne/sdk';
import { bpsText, dataClassText, gradeText, moneyText, regionText } from './format.js';
import { blockTimestamps, readLogs } from './logs.js';
import { optionalRead } from './chainReads.js';
import { fillableLots, fillExposure, clearsPriceFloor, type ReferencePrice } from './collateral.js';
import { readHead, readParams, readReference, readSellerCollateral, readTrades, toBookData, toSeries, type ChainHead, type SeriesBookData } from './market.js';
import type { DeployedProtocol } from './protocol.js';
import { seriesPhase, settleAvailability, type SeriesPhase, type SettleAvailability } from './seriesState.js';
import type { TxPlan, TxStep } from './tx.js';

// ── Registry record ───────────────────────────────────────────────────────────────────────

export interface RegistryRecord {
  readonly kind: number;
  readonly status: number;
  readonly track: number;
  /** 1–4 once qualified; 0 before. */
  readonly grade: number;
  readonly region: number;
  /** Highest data class qualified. */
  readonly dataClass: number;
  readonly registeredAt: bigint;
  readonly updatedAt: bigint;
  readonly entityId: Hex;
  readonly modelDigest: Hex;
  readonly teeQuoteHash: Hex;
  readonly metadataURI: string;
  readonly metadata: ProviderMetadata | null;
  /** The data class the provider applied for (recorded in its metadata), when it gave one. */
  readonly requestedDataClass: number | null;
  /**
   * Whether an attestor confirmed the declared entity (qualification confirms it): only then does the
   * index count the provider's wallets as that entity. Undefined on a registry without confirmation.
   */
  readonly entityConfirmed?: boolean;
}

export type RegistryEventKind = 'registered' | 'metadata' | 'qualified' | 'deranked' | 'suspended' | 'reinstated';

export interface RegistryEvent {
  readonly kind: RegistryEventKind;
  /** What happened, in a line: "Qualified G2 · D2 · Attested". */
  readonly text: string;
  readonly blockNumber: bigint;
  readonly timestamp: bigint;
  readonly transactionHash: Hex;
}

/** The data class in a metadata URI's `dataClass` field ("D2"), or null. */
export function requestedDataClassOf(uri: string): number | null {
  const prefix = 'data:application/json,';
  if (!uri.startsWith(prefix)) return null;
  try {
    const raw = JSON.parse(decodeURIComponent(uri.slice(prefix.length))) as { dataClass?: unknown };
    return typeof raw.dataClass === 'string' ? parseDataClassCode(raw.dataClass) : null;
  } catch {
    return null;
  }
}

/** An IProviderRegistry Provider as the app shows it; null when the account is not registered. */
export function toRegistryRecord(p: {
  kind: number;
  status: number;
  track: number;
  grade: number;
  region: number;
  dataClass: number;
  registeredAt: bigint;
  updatedAt: bigint;
  entityId: Hex;
  modelDigest: Hex;
  teeQuoteHash: Hex;
  metadataURI: string;
}): RegistryRecord | null {
  if (Number(p.status) === ProviderStatus.None) return null;
  return {
    kind: Number(p.kind),
    status: Number(p.status),
    track: Number(p.track),
    grade: Number(p.grade),
    region: Number(p.region),
    dataClass: Number(p.dataClass),
    registeredAt: BigInt(p.registeredAt),
    updatedAt: BigInt(p.updatedAt),
    entityId: p.entityId,
    modelDigest: p.modelDigest,
    teeQuoteHash: p.teeQuoteHash,
    metadataURI: p.metadataURI,
    metadata: decodeProviderMetadata(p.metadataURI),
    requestedDataClass: requestedDataClassOf(p.metadataURI),
  };
}

const REGISTRY_EVENTS = [
  'ProviderRegistered',
  'ProviderMetadataUpdated',
  'ProviderQualified',
  'ProviderDeranked',
  'ProviderSuspended',
  'ProviderReinstated',
] as const;

const TRACKS = ['Attested', 'Surveilled'];

/** One registry event in a line. */
export function registryEventText(eventName: string, a: Readonly<Record<string, unknown>>): { kind: RegistryEventKind; text: string } {
  switch (eventName) {
    case 'ProviderRegistered':
      return {
        kind: 'registered',
        text: `Registered as ${Number(a['kind']) === ProviderKind.DataCenter ? 'data center' : 'local'} in ${regionText(Number(a['region']))}: provisional`,
      };
    case 'ProviderMetadataUpdated':
      return { kind: 'metadata', text: a['requalificationRequired'] === true ? 'Metadata updated with new weights: back to provisional' : 'Metadata updated' };
    case 'ProviderQualified':
      return {
        kind: 'qualified',
        text: `Qualified ${gradeText(Number(a['grade']))} · ${dataClassText(Number(a['dataClass']))} · ${TRACKS[Number(a['track'])] ?? 'track ' + String(a['track'])}`,
      };
    case 'ProviderDeranked':
      return { kind: 'deranked', text: `Deranked from G${Number(a['fromGrade'])} to G${Number(a['toGrade'])}` };
    case 'ProviderSuspended':
      return { kind: 'suspended', text: 'Suspended: no new selling; open positions still settle' };
    default:
      return { kind: 'reinstated', text: 'Reinstated: provisional until qualified again' };
  }
}

/** What a registry status means for selling, in a sentence (IProviderRegistry status rules). */
export function statusMeaning(status: number): string {
  switch (status) {
    case ProviderStatus.Provisional:
      return 'Registered. An attestor probes the node, then qualifies a grade, data class and verification track; selling starts then.';
    case ProviderStatus.Qualified:
      return 'Qualified: may place primary asks in the series its grade, hub and data class cover.';
    case ProviderStatus.Deranked:
      return 'Deranked after a grade failure: still sells, at the lower grade.';
    case ProviderStatus.Suspended:
      return 'Suspended: no new selling; open positions still settle. Governance reinstates to provisional.';
    default:
      return 'Not registered.';
  }
}

/**
 * The series a provider may sell primary into (IProviderRegistry.isEligible: Qualified or Deranked,
 * series grade number at or above its grade, the same hub, series data class at or below its class).
 */
export function eligibilityText(r: Pick<RegistryRecord, 'status' | 'grade' | 'region' | 'dataClass'>): string {
  const parts = eligibilityParts(r);
  return parts ? parts.join(' · ') : 'None yet';
}

/**
 * The three parts of what a provider may sell (grades, hub, data classes): ["G2–G4", "EU West (EUW)",
 * "D0–D3"], or null when it may sell nothing yet. Pages set each part whole (components/provide/Registry.tsx
 * Eligibility), so a line never breaks inside "G2–G4" (after its en dash) or starts with a dot.
 */
export function eligibilityParts(r: Pick<RegistryRecord, 'status' | 'grade' | 'region' | 'dataClass'>): readonly [string, string, string] | null {
  if (r.status !== ProviderStatus.Qualified && r.status !== ProviderStatus.Deranked) return null;
  const grades = r.grade >= 4 ? 'G4' : `G${r.grade}–G4`;
  const classes = r.dataClass === 0 ? 'D0' : `D0–D${r.dataClass}`;
  return [grades, regionText(r.region), classes];
}

// ── Asks and positions ────────────────────────────────────────────────────────────────────

export interface ProviderAsk {
  readonly id: bigint;
  readonly seriesId: bigint;
  readonly ticker: string;
  readonly source: number;
  readonly price: bigint;
  readonly lots: bigint;
  readonly remaining: bigint;
  readonly createdAt: bigint;
  /** Primary asks can be placed and cancelled until the series starts; this one's start. */
  readonly start: bigint;
  /** Lot size of the series, dTok. */
  readonly lotDTok: bigint;
  /** The reference price of the series' key now; undefined for resale asks and deployments without one. */
  readonly reference: ReferencePrice | undefined;
}

export interface ProviderPosition {
  readonly seriesId: bigint;
  readonly ticker: string;
  readonly series: Series;
  readonly book: SeriesBookData;
  readonly phase: SeriesPhase;
  readonly lots: bigint;
  readonly notional: bigint;
  readonly settled: boolean;
  readonly defaulted: boolean;
  readonly deliveredBps: number;
  readonly sellerPayout: bigint;
  readonly refund: bigint;
  readonly imbalance: bigint;
  readonly collateralSlashed: bigint;
  readonly vaultCovered: bigint;
  readonly report: { readonly deliveredBps: number; readonly spotPrice: bigint } | undefined;
  readonly settle: SettleAvailability;
}

/** Whether buyers can fill a resting primary ask now, against the provider's collateral and the key's reference price. */
export interface AskFill {
  /** Default exposure the ask adds once filled in full, at the reference price of now. */
  readonly exposure: bigint;
  /** Lots buyers can fill now (each fill is tested on its own; asks share the same collateral). */
  readonly fillable: bigint;
  /** Why buyers can fill none of it, when they cannot. */
  readonly blocker: string | undefined;
}

/** The fill state of a resting primary ask; undefined for resale asks, started series and deployments without the rule. */
export function askFillOf(ask: ProviderAsk, collateral: ProviderConsole['collateral'], params: ExchangeParams): AskFill | undefined {
  const ref = ask.reference;
  if (!ref || ask.source !== Source.Primary) return undefined;
  if (ref.price === 0n) return { exposure: 0n, fillable: 0n, blocker: 'no reference price for this key yet' };
  if (!clearsPriceFloor(ask.price, ref)) return { exposure: 0n, fillable: 0n, blocker: `below ${Number(ref.floorBps) / 100}% of the reference price now: reprice it` };
  const exposure = fillExposure(ask.remaining, ask.lotDTok, ask.price, ref.price, params);
  const fillable = fillableLots(collateral, ask.remaining, ask.lotDTok, ask.price, ref.price, params);
  return { exposure, fillable, blocker: fillable === 0n ? 'collateral does not cover the default exposure of a fill' : undefined };
}

/**
 * What the provider's resting primary asks need to fill in full: open exposure plus each ask's exposure
 * at the reference price of now (or the current requirement when that is higher), and how much more
 * collateral that is. Undefined without resting primary asks the rule applies to.
 */
export function collateralToFill(data: Pick<ProviderConsole, 'asks' | 'collateral' | 'params'>): { readonly needed: bigint; readonly shortfall: bigint; readonly asks: number } | undefined {
  const fills = data.asks.map((a) => askFillOf(a, data.collateral, data.params)).filter((f): f is AskFill => f !== undefined && f.exposure > 0n);
  if (fills.length === 0) return undefined;
  const byExposure = data.collateral.exposure + fills.reduce((t, f) => t + f.exposure, 0n);
  const needed = byExposure > data.collateral.required ? byExposure : data.collateral.required;
  return { needed, shortfall: needed > data.collateral.deposited ? needed - data.collateral.deposited : 0n, asks: fills.length };
}

export type OutcomeKind = 'pending' | 'settleable' | 'delivered' | 'short' | 'unreported';

/** Settlement outcome of a position in a word and a sentence. */
export function positionOutcome(p: Pick<ProviderPosition, 'settled' | 'defaulted' | 'deliveredBps' | 'settle' | 'imbalance' | 'collateralSlashed' | 'vaultCovered'>): {
  readonly kind: OutcomeKind;
  readonly label: string;
  readonly detail: string;
} {
  if (!p.settled) {
    if (p.settle.can) {
      return {
        kind: 'settleable',
        label: 'Settleable',
        detail: p.settle.basis === 'report' ? 'The delivery report is in: anyone may settle' : 'No report and the grace period is over: settles as delivered in full',
      };
    }
    return { kind: 'pending', label: 'Open', detail: p.settle.reason };
  }
  if (p.defaulted) {
    return { kind: 'unreported', label: 'No report', detail: 'Settled after the grace period without a delivery report: counted as delivered in full' };
  }
  if (p.deliveredBps < 10_000) {
    const fund = p.vaultCovered > 0n ? `, the fund covered ${moneyText(p.vaultCovered)}` : '';
    return {
      kind: 'short',
      label: 'Short',
      detail: `Delivered ${bpsText(p.deliveredBps)}; imbalance ${moneyText(p.imbalance)}: collateral paid ${moneyText(p.collateralSlashed)}${fund}`,
    };
  }
  return { kind: 'delivered', label: 'Delivered', detail: 'Delivered in full: paid the notional less the seller fee' };
}

/**
 * The positions table puts what still needs the provider (open, settleable, short, settled without a
 * report) first and folds the positions that need nothing more, settled and delivered in full, under one
 * summary row (docs/DESIGN.md §4.6), with the lots they sold and what they paid.
 */
export function foldPositions(positions: readonly ProviderPosition[]): {
  readonly active: readonly ProviderPosition[];
  readonly done: readonly ProviderPosition[];
  readonly doneLots: bigint;
  readonly donePaid: bigint;
} {
  const isDone = (p: ProviderPosition): boolean => positionOutcome(p).kind === 'delivered';
  const done = positions.filter(isDone);
  return {
    active: positions.filter((p) => !isDone(p)),
    done,
    doneLots: done.reduce((t, p) => t + p.lots, 0n),
    donePaid: done.reduce((t, p) => t + p.sellerPayout, 0n),
  };
}

// ── The console loader ────────────────────────────────────────────────────────────────────

export interface ProviderConsole {
  readonly head: ChainHead;
  readonly now: bigint;
  readonly account: Address;
  readonly params: ExchangeParams;
  /** Null when the account is not registered. */
  readonly provider: RegistryRecord | null;
  /** Registry events of this account, oldest first. */
  readonly history: readonly RegistryEvent[];
  /** `exposure`: open default exposure (0 on a deployment without the rule, then `exposureKnown` is false). */
  readonly collateral: { readonly deposited: bigint; readonly required: bigint; readonly openNotional: bigint; readonly exposure: bigint; readonly exposureKnown: boolean; readonly free: bigint };
  readonly balance: bigint;
  /** Settlement-token allowance to CapacityExchange (collateral deposits pull from it). */
  readonly allowance: bigint;
  /** Resting asks, newest first. */
  readonly asks: readonly ProviderAsk[];
  /** Primary positions, newest series first. */
  readonly positions: readonly ProviderPosition[];
}

const same = (a: unknown, b: string): boolean => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();

/** Everything the Provide page shows for `account`. */
export async function loadProviderConsole(
  client: PublicClient,
  protocol: DeployedProtocol,
  account: Address,
  now: (head: ChainHead) => bigint = (h) => h.timestamp,
): Promise<ProviderConsole> {
  const { registry, exchange, usdc, token, oracle } = protocol.addresses;
  const head = await readHead(client);
  const t = now(head);
  const [raw, params, collateral, balance, allowance, registryLogs, orderLogs, trades, entityConfirmed] = await Promise.all([
    client.readContract({ address: registry, abi: providerRegistryAbi, functionName: 'getProvider', args: [account] }),
    readParams(client, exchange),
    readSellerCollateral(client, exchange, account),
    client.readContract({ address: usdc, abi: mockUsdcAbi, functionName: 'balanceOf', args: [account] }),
    client.readContract({ address: usdc, abi: mockUsdcAbi, functionName: 'allowance', args: [account, exchange] }),
    readLogs(client as never, {
      chainId: protocol.chainId,
      address: registry,
      abi: providerRegistryAbi,
      eventNames: REGISTRY_EVENTS,
      fromBlock: protocol.fromBlock,
      toBlock: head.number,
    }),
    readLogs(client as never, {
      chainId: protocol.chainId,
      address: exchange,
      abi: capacityExchangeAbi,
      eventNames: ['OrderPlaced'],
      fromBlock: protocol.fromBlock,
      toBlock: head.number,
    }),
    readTrades(client, protocol, head.number),
    optionalRead(client.readContract({ address: registry, abi: providerRegistryAbi, functionName: 'entityConfirmed', args: [account] })),
  ]);

  const mine = registryLogs.filter((l) => same(l.args['provider'], account));
  const times = await blockTimestamps(client as never, protocol.chainId, mine.map((l) => l.blockNumber));
  const history = mine.map((l) => ({
    ...registryEventText(l.eventName, l.args),
    blockNumber: l.blockNumber,
    timestamp: times.get(l.blockNumber) ?? 0n,
    transactionHash: l.transactionHash,
  }));

  // Series reads are shared between asks and positions.
  const seriesCache = new Map<bigint, Promise<Series>>();
  const seriesOf = (id: bigint): Promise<Series> => {
    let s = seriesCache.get(id);
    if (!s) {
      s = client.readContract({ address: token, abi: capacityTokenAbi, functionName: 'getSeries', args: [id] }).then(toSeries);
      seriesCache.set(id, s);
    }
    return s;
  };

  // reference prices by index key, read once per key of a resting primary ask
  const references = new Map<string, Promise<ReferencePrice | undefined>>();
  const referenceOf = (key: Hex): Promise<ReferencePrice | undefined> => {
    let r = references.get(key);
    if (!r) {
      r = readReference(client, protocol, key);
      references.set(key, r);
    }
    return r;
  };

  const askIds = orderLogs
    .filter((l) => same(l.args['maker'], account) && Number(l.args['side']) === Side.Ask)
    .map((l) => l.args['orderId'] as bigint);
  const asks = (
    await Promise.all(
      askIds.map(async (id): Promise<ProviderAsk | null> => {
        const o = await client.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'getOrder', args: [id] });
        if (!o.active) return null;
        const s = await seriesOf(o.seriesId);
        const source = Number(o.source);
        return {
          id,
          seriesId: o.seriesId,
          ticker: seriesTicker(s),
          source,
          price: BigInt(o.price),
          lots: BigInt(o.lots),
          remaining: BigInt(o.remaining),
          createdAt: BigInt(o.createdAt),
          start: s.start,
          lotDTok: s.lotDTok,
          reference: source === Source.Primary && t < s.start && collateral.exposureKnown ? await referenceOf(s.indexKey) : undefined,
        };
      }),
    )
  )
    .filter((a): a is ProviderAsk => a !== null)
    .sort((a, b) => (a.id < b.id ? 1 : -1));

  const seriesIds = [...new Set(trades.filter((tr) => same(tr.seller, account) && tr.source === Source.Primary).map((tr) => tr.seriesId))].sort((a, b) =>
    a < b ? 1 : -1,
  );
  const positions = await Promise.all(
    seriesIds.map(async (seriesId): Promise<ProviderPosition> => {
      const [series, rawBook, p, [hasReport, r]] = await Promise.all([
        seriesOf(seriesId),
        client.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'seriesBook', args: [seriesId] }),
        client.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'positionOf', args: [seriesId, account] }),
        client.readContract({ address: oracle, abi: deliveryOracleAbi, functionName: 'getReport', args: [seriesId, account] }),
      ]);
      const book = toBookData(rawBook);
      const lots = BigInt(p.lots);
      return {
        seriesId,
        ticker: seriesTicker(series),
        series,
        book,
        phase: seriesPhase({ start: series.start, end: series.end, now: t, finalized: book.finalized, sellerCount: book.sellerCount, reportGrace: params.reportGrace }),
        lots,
        notional: BigInt(p.notional),
        settled: p.settled,
        defaulted: p.defaulted,
        deliveredBps: Number(p.deliveredBps),
        sellerPayout: BigInt(p.sellerPayout),
        refund: BigInt(p.refund),
        imbalance: BigInt(p.imbalance),
        collateralSlashed: BigInt(p.collateralSlashed),
        vaultCovered: BigInt(p.vaultCovered),
        report: hasReport ? { deliveredBps: Number(r.deliveredBps), spotPrice: BigInt(r.spotPrice) } : undefined,
        settle: settleAvailability({ now: t, end: series.end, reportGrace: params.reportGrace, lots, settled: p.settled, hasReport }),
      };
    }),
  );

  const { deposited, required, openNotional, exposure, exposureKnown } = collateral;
  const record = toRegistryRecord(raw);
  return {
    head,
    now: t,
    account,
    params,
    provider: record && entityConfirmed !== undefined ? { ...record, entityConfirmed } : record,
    history,
    collateral: { deposited, required, openNotional, exposure, exposureKnown, free: deposited > required ? deposited - required : 0n },
    balance,
    allowance,
    asks,
    positions,
  };
}

// ── Registration ──────────────────────────────────────────────────────────────────────────

export interface RegistrationForm {
  readonly kind: number;
  readonly region: number;
  /** The data class applied for; the attestor qualifies the class after its probes. */
  readonly dataClass: number;
  readonly name: string;
  /** Operator or legal-entity name: wallets that give the same name are one entity to the index. */
  readonly entity: string;
  readonly model: string;
  /** sha256 of the weights (64 hex characters, "sha256:" or "0x" prefix allowed); empty derives one from the model id. */
  readonly digest: string;
  readonly hardware: string;
  readonly backend: string;
}

export interface RegistrationArgs {
  readonly kind: number;
  readonly region: number;
  readonly entityId: Hex;
  readonly modelDigest: Hex;
  readonly metadataURI: string;
}

export type RegistrationField = 'name' | 'entity' | 'model' | 'digest' | 'hardware' | 'kind' | 'region' | 'dataClass';

export interface RegistrationCheck {
  /** What to change, per field. */
  readonly errors: Partial<Record<RegistrationField, string>>;
  /** The register() arguments, when every field is valid. */
  readonly args: RegistrationArgs | undefined;
}

const MAX_METADATA_URI = 8_192;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/;
const DIGEST = /^(?:sha256:|0x)?[0-9a-fA-F]{64}$/;

/**
 * The metadata URI register() stores: the SDK's JSON data URI (name, models, hardware, backend) plus
 * `dataClass`, the class applied for. Throws RangeError past the registry's 8,192-character limit.
 */
export function registrationMetadataURI(form: Pick<RegistrationForm, 'name' | 'model' | 'hardware' | 'backend' | 'dataClass'>): string {
  const meta: Record<string, unknown> = { name: form.name.trim(), models: [form.model.trim()] };
  if (form.hardware.trim()) meta['hardware'] = form.hardware.trim();
  if (form.backend.trim()) meta['backend'] = form.backend.trim();
  meta['dataClass'] = dataClassCode(form.dataClass);
  const uri = `data:application/json,${encodeURIComponent(JSON.stringify(meta))}`;
  if (uri.length > MAX_METADATA_URI) throw new RangeError(`the metadata is ${uri.length} characters encoded (at most ${MAX_METADATA_URI})`);
  return uri;
}

/** Checks the registration form; with no errors, the arguments for ProviderRegistry.register. */
export function checkRegistration(form: RegistrationForm): RegistrationCheck {
  const errors: Partial<Record<RegistrationField, string>> = {};
  if (form.kind !== ProviderKind.Local && form.kind !== ProviderKind.DataCenter) errors.kind = 'Pick Local or Data center';
  if (!Number.isInteger(form.region) || form.region < 0 || form.region > 2) errors.region = 'Pick a delivery hub';
  if (!Number.isInteger(form.dataClass) || form.dataClass < 0 || form.dataClass > 3) errors.dataClass = 'Pick a data class';
  const name = form.name.trim();
  if (name === '') errors.name = 'Enter the name buyers see';
  else if (name.length > 80) errors.name = 'Use at most 80 characters';
  const entity = form.entity.trim();
  if (entity === '') errors.entity = 'Enter the operator or company name';
  else if (entity.length > 120) errors.entity = 'Use at most 120 characters';
  const model = form.model.trim();
  if (model === '') errors.model = 'Enter the model id the node serves';
  else if (!MODEL_ID.test(model)) errors.model = 'A model id has no spaces, e.g. llama3.1:8b or Qwen/Qwen2.5-7B-Instruct';
  const digest = form.digest.trim();
  if (digest !== '' && !DIGEST.test(digest)) errors.digest = 'A sha256 digest is 64 hex characters (sha256: prefix allowed), or leave it empty';
  if (form.hardware.trim().length > 200) errors.hardware = 'Use at most 200 characters';
  if (Object.keys(errors).length > 0) return { errors, args: undefined };
  let metadataURI: string;
  try {
    metadataURI = registrationMetadataURI(form);
  } catch (error) {
    return { errors: { hardware: (error as Error).message }, args: undefined };
  }
  return {
    errors,
    args: {
      kind: form.kind,
      region: form.region,
      // providerEntityId ignores the account when a label is given: keccak256("tne.entity:" + trimmed, lowercased name).
      entityId: providerEntityId('0x0000000000000000000000000000000000000000', entity),
      modelDigest: modelDigest(model, digest === '' ? null : digest),
      metadataURI,
    },
  };
}

export function planRegister(protocol: DeployedProtocol, args: RegistrationArgs): TxPlan {
  return {
    steps: [
      {
        label: 'Register provider',
        request: {
          address: protocol.addresses.registry,
          abi: providerRegistryAbi,
          functionName: 'register',
          args: [args.kind, args.region, args.entityId, args.modelDigest, args.metadataURI],
        },
      },
    ],
  };
}

// ── Collateral ────────────────────────────────────────────────────────────────────────────

/** The collateral rule for a provider kind: "20% of open notional, at least $25.00". */
export function collateralRuleText(kind: number, params: ExchangeParams): string {
  const dc = kind === ProviderKind.DataCenter;
  return `${bpsText(dc ? params.collateralBpsDataCenter : params.collateralBpsLocal).replace(/\.00%$/, '%')} of open notional, at least ${moneyText(
    dc ? params.minCollateralDataCenter : params.minCollateralLocal,
  )}`;
}

export interface PlanDecision {
  readonly plan: TxPlan | null;
  /** Why the action cannot run (null plan). */
  readonly reason: string | undefined;
}

const none = (reason: string): PlanDecision => ({ plan: null, reason });

/** Deposit `amount`: approve CapacityExchange first when the allowance is short. */
export function planDeposit(
  protocol: DeployedProtocol,
  input: { readonly amount: bigint | undefined; readonly balance: bigint; readonly allowance: bigint; readonly symbol: string },
): PlanDecision {
  const { amount, balance, allowance, symbol } = input;
  if (amount === undefined) return none('Enter an amount');
  if (amount === 0n) return none('Enter an amount above zero');
  if (amount > balance) return none(`Balance is ${moneyText(balance)} ${symbol}`);
  const steps: TxStep[] = [];
  if (allowance < amount) {
    steps.push({
      label: `Approve ${moneyText(amount)} ${symbol}`,
      request: { address: protocol.addresses.usdc, abi: mockUsdcAbi, functionName: 'approve', args: [protocol.addresses.exchange, amount] },
    });
  }
  steps.push({
    label: `Deposit ${moneyText(amount)} collateral`,
    request: { address: protocol.addresses.exchange, abi: capacityExchangeAbi, functionName: 'depositCollateral', args: [amount] },
  });
  return { plan: { steps }, reason: undefined };
}

/** Withdraw `amount` of free collateral (deposited - required). */
export function planWithdraw(protocol: DeployedProtocol, input: { readonly amount: bigint | undefined; readonly free: bigint }): PlanDecision {
  const { amount, free } = input;
  if (amount === undefined) return none('Enter an amount');
  if (amount === 0n) return none('Enter an amount above zero');
  if (amount > free) return none(`Only ${moneyText(free)} is free; the rest backs open notional`);
  return {
    plan: {
      steps: [
        {
          label: `Withdraw ${moneyText(amount)} collateral`,
          request: { address: protocol.addresses.exchange, abi: capacityExchangeAbi, functionName: 'withdrawCollateral', args: [amount] },
        },
      ],
    },
    reason: undefined,
  };
}

/** Cancel a resting ask (primary asks free their collateral requirement). */
export function planCancel(protocol: DeployedProtocol, ask: Pick<ProviderAsk, 'id'>): TxPlan {
  return {
    steps: [
      {
        label: `Cancel ask #${ask.id}`,
        request: { address: protocol.addresses.exchange, abi: capacityExchangeAbi, functionName: 'cancel', args: [ask.id] },
      },
    ],
  };
}

/** Settle a seller's position (permissionless once settleAvailability allows it). */
export function planSettle(protocol: DeployedProtocol, seriesId: bigint, seller: Address): TxPlan {
  return {
    steps: [
      {
        label: `Settle series #${seriesId}`,
        request: { address: protocol.addresses.exchange, abi: capacityExchangeAbi, functionName: 'settleSeller', args: [seriesId, seller] },
      },
    ],
  };
}

// ── Node setup ────────────────────────────────────────────────────────────────────────────

export type NodeBackend = 'ollama' | 'vllm' | 'llamacpp' | 'mock';

export const NODE_BACKENDS: readonly { readonly id: NodeBackend; readonly label: string; readonly note: string }[] = [
  { id: 'ollama', label: 'Ollama', note: 'Open weights on a Mac or a GPU box; the weights digest comes from Ollama' },
  { id: 'vllm', label: 'vLLM', note: 'An OpenAI-compatible server for GPU clusters' },
  { id: 'llamacpp', label: 'llama.cpp', note: 'The llama-server binary with a GGUF file, OpenAI-compatible' },
  { id: 'mock', label: 'Mock', note: 'Deterministic text at a fixed speed, for demos and tests' },
];

export interface NodeCommandInput {
  readonly backend: NodeBackend;
  readonly kind: number;
  readonly region: number;
  readonly name: string;
  readonly entity: string;
  readonly model: string;
  readonly digest: string;
  /** Hardware description for the metadata (optional). */
  readonly hardware?: string;
  /** Gateway node socket, e.g. ws://127.0.0.1:8787/v1/nodes/connect. */
  readonly gatewaySocket: string;
  /** The chain RPC the node registers on. */
  readonly rpcUrl: string;
  /** A Hardhat dev account index on a local devnet (the node signs with its public test key); else the key file. */
  readonly devAccount: number | undefined;
  /** Already registered: the register step is left out. */
  readonly registered: boolean;
  /** Where the register form is, for the register step's note (default 'form'). */
  readonly registerVia?: RegisterVia | undefined;
}

/**
 * Where someone who would rather not run the register command finds the form: 'form' when it is on the page
 * above the commands, 'connect' when it shows once a wallet is connected, 'none' where nothing can be signed
 * (the Demo snapshot) or the form is not shown.
 */
export type RegisterVia = 'form' | 'connect' | 'none';

/** The register step's note for each RegisterVia ('' leaves the note out). */
export const REGISTER_NOTES: Readonly<Record<RegisterVia, string>> = {
  form: 'Or use the form above: the same register() call, signed by the same key.',
  connect: 'Or connect a wallet and register with the form on this page: the same register() call.',
  none: '',
};

export interface CommandBlock {
  readonly title: string;
  readonly note: string;
  /** Commands to run in order; a long one spans several lines joined by backslash continuations. */
  readonly lines: readonly string[];
}

/** Quotes a shell word when it needs it (POSIX single quotes). */
export function shellWord(word: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

/** Commands longer than this many characters put each option on its own line. */
export const COMMAND_WIDTH = 88;

/**
 * One shell command from its parts (the program and each option with its value): on one line when it
 * fits COMMAND_WIDTH, else one part per line joined by " \" continuations, options indented.
 */
export function commandText(parts: readonly string[], width = COMMAND_WIDTH): string {
  const line = parts.join(' ');
  return line.length <= width ? line : parts.join(' \\\n  ');
}

const CLI = 'pnpm --filter @tne/node start';

/** The tne-node commands for this provider and backend, in the order to run them. */
export function nodeCommands(input: NodeCommandInput): CommandBlock[] {
  const globals = [
    ...(input.rpcUrl !== 'http://127.0.0.1:8545' ? [`--rpc ${shellWord(input.rpcUrl)}`] : []),
    ...(input.devAccount !== undefined ? [`--dev-account ${input.devAccount}`] : []),
  ];
  const cli = (command: string, ...options: readonly string[]): string => commandText([`${CLI} ${command}`, ...globals, ...options]);
  const model = input.model.trim() || (input.backend === 'mock' ? 'mock-1' : 'llama3.1:8b');
  const gateway = `--gateway ${shellWord(input.gatewaySocket)}`;
  const blocks: CommandBlock[] = [];
  if (input.devAccount === undefined) {
    blocks.push({
      title: 'Key',
      note: 'Creates .tne/node/key.json and prints the provider address (or set TNE_PROVIDER_KEY). Fund it with gas and the settlement token.',
      lines: [cli('init')],
    });
  }
  if (!input.registered) {
    const backendName = input.backend === 'llamacpp' ? 'llama.cpp' : input.backend;
    const hardware = input.hardware?.trim() ?? '';
    blocks.push({
      title: 'Register',
      note: REGISTER_NOTES[input.registerVia ?? 'form'],
      lines: [
        cli(
          'register',
          `--kind ${input.kind === ProviderKind.DataCenter ? 'datacenter' : 'local'}`,
          `--region ${regionCode(input.region)}`,
          `--name ${shellWord(input.name.trim() || 'My node')}`,
          `--model ${shellWord(model)}`,
          ...(input.digest.trim() ? [`--digest ${shellWord(input.digest.trim())}`] : []),
          ...(input.entity.trim() ? [`--entity ${shellWord(input.entity.trim())}`] : []),
          ...(hardware ? [`--hardware ${shellWord(hardware)}`] : []),
          `--backend ${shellWord(backendName)}`,
        ),
      ],
    });
  }
  switch (input.backend) {
    case 'ollama':
      blocks.push({
        title: 'Serve with Ollama',
        note: 'Ollama listens on port 11434 of this machine; the node reads the weights digest from /api/tags.',
        lines: [`ollama pull ${shellWord(model)}`, 'ollama serve', cli('serve', '--backend ollama', `--model ${shellWord(model)}`, gateway)],
      });
      break;
    case 'vllm':
      blocks.push({
        title: 'Serve with vLLM',
        note: 'vLLM speaks the OpenAI API; the node uses its openai backend.',
        lines: [`vllm serve ${shellWord(model)} --port 8000`, cli('serve', '--backend openai', '--url http://127.0.0.1:8000', `--model ${shellWord(model)}`, gateway)],
      });
      break;
    case 'llamacpp':
      blocks.push({
        title: 'Serve with llama.cpp',
        note: 'llama-server speaks the OpenAI API; pass the GGUF file and the model id you registered.',
        lines: [
          `llama-server -m ./model.gguf --alias ${shellWord(model)} --port 8080`,
          cli('serve', '--backend openai', '--url http://127.0.0.1:8080', `--model ${shellWord(model)}`, gateway),
        ],
      });
      break;
    case 'mock':
      blocks.push({
        title: 'Serve the mock backend',
        note: 'Answers with deterministic text at 120 tokens per second (model mock-1).',
        lines: [cli('serve', '--backend mock', '--tok-per-sec 120', gateway)],
      });
      break;
  }
  return blocks;
}
