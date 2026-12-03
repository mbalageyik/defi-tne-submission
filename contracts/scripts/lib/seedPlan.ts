/**
 * The demo seed of SPEC §9 as data: who the participants are, what they are funded with, and the trades
 * of every step. seed.ts executes this plan; test/e2e.lifecycle.test.ts checks it against the index
 * rulebook; the market-activity simulator (lib/activity.ts) trades as the same participants. Everything
 * here is deterministic and fictional (names, models, hardware, documents).
 */
import type { Hex } from 'viem';
import { IDX } from './accounts.js';
import {
  DataClass,
  DeliveryWindow,
  Grade,
  ONE_USDC,
  ProviderKind,
  Region,
  SaleMode,
  VerificationTrack,
  indexKey,
  keyLabel,
  type ProviderMetadata,
} from './sdk.js';

/** `n` whole dollars in settlement-token base units. */
export const usd = (n: number): bigint => BigInt(n) * ONE_USDC;

// ── Step 1: participants ────────────────────────────────────────────────────────────────

export interface ProviderSpec {
  /** Demo account index (SPEC §9). */
  readonly index: number;
  readonly kind: ProviderKind;
  readonly region: Region;
  readonly grade: Grade;
  readonly dataClass: DataClass;
  readonly track: VerificationTrack;
  /** Collateral posted after qualification. */
  readonly collateral: bigint;
  /** The model id behind the registry modelDigest. */
  readonly model: string;
  readonly metadata: ProviderMetadata;
}

/** The eleven providers of SPEC §9 with their registry entries. Model ids and contacts are fictional. */
export const PROVIDERS: readonly ProviderSpec[] = [
  {
    index: IDX.halden,
    kind: ProviderKind.DataCenter,
    region: Region.USE,
    grade: Grade.G1,
    dataClass: DataClass.D2,
    track: VerificationTrack.Surveilled,
    collateral: usd(8_000),
    model: 'demo-frontier-chat-xl',
    metadata: { name: 'Halden Compute', models: ['demo-frontier-chat-xl'], hardware: 'H200 cluster, US East', contact: 'ops@halden.example' },
  },
  {
    index: IDX.brightwater,
    kind: ProviderKind.DataCenter,
    region: Region.EUW,
    grade: Grade.G2,
    dataClass: DataClass.D3,
    track: VerificationTrack.Attested,
    collateral: usd(10_000),
    model: 'demo-open-70b-instruct',
    metadata: { name: 'Brightwater DC', models: ['demo-open-70b-instruct'], hardware: 'H100 cluster, Frankfurt', contact: 'desk@brightwater.example', backend: 'vllm' },
  },
  {
    index: IDX.kestrel,
    kind: ProviderKind.DataCenter,
    region: Region.EUW,
    grade: Grade.G2,
    dataClass: DataClass.D2,
    track: VerificationTrack.Attested,
    collateral: usd(7_000),
    model: 'demo-open-70b-instruct',
    metadata: { name: 'Kestrel Labs', models: ['demo-open-70b-instruct'], hardware: 'L40S cluster, Amsterdam', contact: 'capacity@kestrel.example', backend: 'vllm' },
  },
  {
    index: IDX.nordlys,
    kind: ProviderKind.DataCenter,
    region: Region.EUW,
    grade: Grade.G1,
    dataClass: DataClass.D3,
    track: VerificationTrack.Attested,
    collateral: usd(9_000),
    model: 'demo-open-405b-instruct',
    metadata: { name: 'Nordlys AI', models: ['demo-open-405b-instruct'], hardware: 'H200 cluster, Stockholm', contact: 'market@nordlys.example', backend: 'vllm' },
  },
  {
    index: IDX.calder,
    kind: ProviderKind.DataCenter,
    region: Region.EUW,
    grade: Grade.G2,
    dataClass: DataClass.D2,
    track: VerificationTrack.Surveilled,
    collateral: usd(6_000),
    model: 'demo-frontier-chat-l',
    metadata: { name: 'Calder Cloud', models: ['demo-frontier-chat-l'], hardware: 'A100 cluster, Dublin', contact: 'trading@calder.example' },
  },
  {
    index: IDX.lisbon,
    kind: ProviderKind.Local,
    region: Region.EUW,
    grade: Grade.G4,
    dataClass: DataClass.D0,
    track: VerificationTrack.Attested,
    // the step-2 sale of 33 D lots adds $119.28 of default exposure (SPEC §3): its collateral holds it
    collateral: usd(150),
    model: 'demo-open-8b-instruct-q4',
    metadata: { name: 'Lisbon Homelab (RTX 4090)', models: ['demo-open-8b-instruct-q4'], hardware: 'RTX 4090, Lisbon', backend: 'ollama' },
  },
  {
    index: IDX.ostrava,
    kind: ProviderKind.Local,
    region: Region.EUW,
    grade: Grade.G3,
    dataClass: DataClass.D1,
    track: VerificationTrack.Attested,
    // enough for the default exposure of every open-market ask it rests if all of them are taken ($112.80)
    collateral: usd(150),
    model: 'demo-open-32b-instruct',
    metadata: { name: 'Ostrava GPU Co-op (2× Mac Studio)', models: ['demo-open-32b-instruct'], hardware: '2× Mac Studio, Ostrava', backend: 'llama.cpp' },
  },
  // US East G1 data centers: with Halden they give DGT.G1.USE.D2 five unrelated sellers
  {
    index: IDX.ashgrove,
    kind: ProviderKind.DataCenter,
    region: Region.USE,
    grade: Grade.G1,
    dataClass: DataClass.D2,
    track: VerificationTrack.Attested,
    collateral: usd(8_000),
    model: 'demo-frontier-chat-xl',
    metadata: { name: 'Ashgrove Compute', models: ['demo-frontier-chat-xl'], hardware: 'H200 cluster, Ashburn', contact: 'markets@ashgrove.example', backend: 'vllm' },
  },
  {
    index: IDX.tidewater,
    kind: ProviderKind.DataCenter,
    region: Region.USE,
    grade: Grade.G1,
    dataClass: DataClass.D3,
    track: VerificationTrack.Surveilled,
    collateral: usd(7_000),
    model: 'demo-open-405b-instruct',
    metadata: { name: 'Tidewater GPU Cloud', models: ['demo-open-405b-instruct'], hardware: 'H100 cluster, Richmond', contact: 'capacity@tidewater.example' },
  },
  {
    index: IDX.cobalt,
    kind: ProviderKind.DataCenter,
    region: Region.USE,
    grade: Grade.G1,
    dataClass: DataClass.D2,
    track: VerificationTrack.Attested,
    collateral: usd(9_000),
    model: 'demo-frontier-chat-xl',
    metadata: { name: 'Cobalt Ridge AI', models: ['demo-frontier-chat-xl'], hardware: 'B200 cluster, Columbus', contact: 'desk@cobaltridge.example', backend: 'vllm' },
  },
  {
    index: IDX.harborline,
    kind: ProviderKind.DataCenter,
    region: Region.USE,
    grade: Grade.G1,
    dataClass: DataClass.D2,
    track: VerificationTrack.Surveilled,
    collateral: usd(6_500),
    model: 'demo-open-405b-instruct',
    metadata: { name: 'Harborline Inference', models: ['demo-open-405b-instruct'], hardware: 'H200 cluster, Newark', contact: 'trading@harborline.example', backend: 'vllm' },
  },
];

export const providerSpec = (index: number): ProviderSpec => {
  const p = PROVIDERS.find((x) => x.index === index);
  if (!p) throw new RangeError(`demo account #${index} is not a provider`);
  return p;
};

/**
 * Settlement-token balance each demo account is topped up to in step 1. The treasury is left out on
 * purpose: its balance is the fees it collects.
 */
export const FUNDING: ReadonlyMap<number, bigint> = new Map([
  [IDX.ops, usd(1_000)],
  [IDX.attestor, usd(1_000)],
  [IDX.consentAuthority, usd(1_000)],
  [IDX.halden, usd(12_000)],
  [IDX.brightwater, usd(12_000)],
  [IDX.kestrel, usd(12_000)],
  [IDX.nordlys, usd(12_000)],
  [IDX.calder, usd(12_000)],
  [IDX.lisbon, usd(500)],
  [IDX.ostrava, usd(500)],
  [IDX.atlas, usd(25_000)],
  [IDX.meridian, usd(60_000)],
  [IDX.indie, usd(2_000)],
  [IDX.kuzey, usd(40_000)],
  [IDX.fjord, usd(40_000)],
  [IDX.lp, usd(60_000)],
  [IDX.corporate, usd(5_000)],
  [IDX.ashgrove, usd(12_000)],
  [IDX.tidewater, usd(12_000)],
  [IDX.cobalt, usd(12_000)],
  [IDX.harborline, usd(12_000)],
  [IDX.pinecrest, usd(25_000)],
  [IDX.orbita, usd(10_000)],
  [IDX.brackenridge, usd(1_000)],
  [IDX.solenne, usd(1_000)],
  [IDX.quarry, usd(1_000)],
  [IDX.tamsin, usd(1_000)],
]);

/** The liquidity provider's deposit into the AssuranceVault. */
export const LP_DEPOSIT = usd(50_000);

/** The seven demo buyers: no index period needs any of them to hold more than a seventh of its volume. */
export const BUYERS: readonly number[] = [IDX.atlas, IDX.meridian, IDX.indie, IDX.kuzey, IDX.fjord, IDX.pinecrest, IDX.orbita];

/** Holders of unused commitments who sell slices on the desk (one printed slice each in step 3). */
export const CORPORATE_SELLERS: readonly number[] = [IDX.corporate, IDX.brackenridge, IDX.solenne, IDX.quarry, IDX.tamsin];

// ── Index keys ──────────────────────────────────────────────────────────────────────────

export interface MarketKey {
  readonly grade: Grade;
  readonly region: Region;
  readonly dataClass: DataClass;
  readonly label: string;
  readonly key: Hex;
  readonly tick: bigint;
}

const market = (grade: Grade, region: Region, dataClass: DataClass): MarketKey => ({
  grade,
  region,
  dataClass,
  label: keyLabel(grade, region, dataClass),
  key: indexKey(grade, region, dataClass),
  tick: grade <= Grade.G2 ? 5_000n : 1_000n,
});

export const G1_USE_D2 = market(Grade.G1, Region.USE, DataClass.D2);
export const G2_EUW_D2 = market(Grade.G2, Region.EUW, DataClass.D2);
export const G3_EUW_D1 = market(Grade.G3, Region.EUW, DataClass.D1);
export const G4_EUW_D0 = market(Grade.G4, Region.EUW, DataClass.D0);

/** The four DGT keys of SPEC §9, in the order the index lists them. */
export const DGT_MARKETS: readonly MarketKey[] = [G1_USE_D2, G2_EUW_D2, G3_EUW_D1, G4_EUW_D0];

/**
 * Demo providers registry-eligible to sell series of `m`: qualified at or above its grade (G1 is the
 * highest), in its hub, at or above its data class (ProviderRegistry.isEligible), in PROVIDERS order.
 */
export function eligibleSellers(m: Pick<MarketKey, 'grade' | 'region' | 'dataClass'>): number[] {
  return PROVIDERS.filter((p) => p.grade <= m.grade && p.region === m.region && p.dataClass >= m.dataClass).map((p) => p.index);
}

// ── Step 4: history ─────────────────────────────────────────────────────────────────────

export const HISTORY_PERIODS = 8;
/** The period with only two trades: insufficient, published CARRIED. */
export const THIN_PERIOD = 3;
/** The period where G2 trades 35% above the official value: published OUTLIER_HOLD, then released. */
export const JUMP_PERIOD = 5;

export interface HistoryMarket extends MarketKey {
  /** Four eligible sellers; slot j of period k is sellers[(j + k) % 4]. */
  readonly sellers: readonly number[];
  /** Price level per period ($/M dTok, on the tick). */
  readonly levels: readonly bigint[];
}

/** Every DGT key trades in every history period, so each one has SUFFICIENT points before the demo starts. */
export const HISTORY_MARKETS: readonly HistoryMarket[] = [
  {
    ...G1_USE_D2,
    sellers: [IDX.halden, IDX.ashgrove, IDX.tidewater, IDX.cobalt],
    levels: [4_800_000n, 4_815_000n, 4_790_000n, 4_825_000n, 4_805_000n, 4_830_000n, 4_810_000n, 4_820_000n],
  },
  {
    ...G2_EUW_D2,
    sellers: [IDX.brightwater, IDX.kestrel, IDX.nordlys, IDX.calder],
    // around $2.45; period 5 is the 35% jump (2.45 × 1.35 ≈ 3.31)
    levels: [2_450_000n, 2_460_000n, 2_440_000n, 2_470_000n, 2_450_000n, 3_310_000n, 2_480_000n, 2_460_000n],
  },
  {
    ...G3_EUW_D1,
    sellers: [IDX.ostrava, IDX.brightwater, IDX.nordlys, IDX.calder],
    levels: [1_150_000n, 1_152_000n, 1_147_000n, 1_155_000n, 1_151_000n, 1_149_000n, 1_156_000n, 1_153_000n],
  },
  {
    ...G4_EUW_D0,
    sellers: [IDX.lisbon, IDX.ostrava, IDX.kestrel, IDX.calder],
    levels: [620_000n, 621_000n, 619_000n, 622_000n, 620_000n, 623_000n, 618_000n, 621_000n],
  },
];

/** [buyer slot, seller slot, lots]. Each normal template gives every buyer 4 of 20 lots (20%), no seller over 6 (30%). */
type TradeTemplate = readonly (readonly [number, number, number])[];

const TEMPLATES: readonly TradeTemplate[] = [
  [[0, 0, 4], [1, 1, 4], [2, 2, 4], [3, 3, 4], [4, 0, 2], [4, 1, 2]],
  [[0, 0, 2], [0, 1, 2], [1, 2, 4], [2, 3, 4], [3, 0, 4], [4, 1, 3], [4, 2, 1]],
  [[0, 0, 2], [0, 1, 2], [1, 2, 2], [1, 3, 2], [2, 0, 4], [3, 1, 4], [4, 2, 2], [4, 3, 2]],
];
const THIN_TEMPLATE: TradeTemplate = [[0, 0, 2], [1, 1, 2]];

/** Ask price offset of seller slot j, in ticks from the period level. */
const SLOT_OFFSETS: readonly bigint[] = [0n, 1n, -1n, 0n];

export interface HistoryAsk {
  readonly seller: number;
  readonly price: bigint;
  readonly lots: bigint;
}

export interface HistoryTrade {
  readonly buyer: number;
  readonly seller: number;
  readonly lots: bigint;
}

export interface HistoryPeriodPlan {
  readonly asks: readonly HistoryAsk[];
  readonly trades: readonly HistoryTrade[];
}

/** Asks (one per seller, sized to its trades) and trades of `m` in history period `k`. */
export function historyPeriod(m: HistoryMarket, k: number): HistoryPeriodPlan {
  if (!Number.isInteger(k) || k < 0 || k >= HISTORY_PERIODS) throw new RangeError(`history period ${k}`);
  const template = k === THIN_PERIOD ? THIN_TEMPLATE : TEMPLATES[k % TEMPLATES.length]!;
  const seller = (slot: number): number => m.sellers[(slot + k) % m.sellers.length]!;
  const buyer = (slot: number): number => BUYERS[(slot + k) % BUYERS.length]!;
  const level = m.levels[k]!;
  const lotsBySlot = new Map<number, bigint>();
  for (const [, s, lots] of template) lotsBySlot.set(s, (lotsBySlot.get(s) ?? 0n) + BigInt(lots));
  const asks = [...lotsBySlot.entries()]
    .sort(([a], [b]) => a - b)
    .map(([slot, lots]) => ({ seller: seller(slot), price: level + SLOT_OFFSETS[slot]! * m.tick, lots }));
  const trades = template.map(([b, s, lots]) => ({ buyer: buyer(b), seller: seller(s), lots: BigInt(lots) }));
  return { asks, trades };
}

// ── Step 2: a completed series with mixed delivery ─────────────────────────────────────

export interface CompletedSale {
  readonly seller: number;
  readonly buyer: number;
  readonly price: bigint;
  readonly lots: bigint;
  /** Delivery outcome reported by the attestor (simulated in the demo). */
  readonly deliveredBps: number;
}

export interface CompletedSeriesPlan {
  readonly market: MarketKey;
  readonly window: DeliveryWindow;
  readonly sales: readonly CompletedSale[];
  /** Buyers that redeem their units once the series is final. */
  readonly redeemers: readonly number[];
}

/** One D series of G4.EUW.D0 (SPEC §9 step 2). */
export const COMPLETED_SERIES: CompletedSeriesPlan = {
  market: G4_EUW_D0,
  window: DeliveryWindow.D,
  sales: [
    // full delivery
    { seller: IDX.ostrava, buyer: IDX.atlas, price: 621_000n, lots: 15n, deliveredBps: 10_000 },
    // 82%: the imbalance payment comes out of Kestrel's collateral
    { seller: IDX.kestrel, buyer: IDX.meridian, price: 620_000n, lots: 20n, deliveredBps: 8_200 },
    // 40%: the imbalance is paid from Lisbon's collateral as well, which holds the default exposure of the
    // sale at the key's reference price; the AssuranceVault pays nothing at a spot of the reference or below
    { seller: IDX.lisbon, buyer: IDX.kuzey, price: 619_000n, lots: 33n, deliveredBps: 4_000 },
  ],
  redeemers: [IDX.atlas, IDX.kuzey],
};

// ── Step 2b: the Assurance Fund pays (the market moves after a sale) ────────────────────

export interface CoveredDefaultPlan {
  readonly market: MarketKey;
  /** The seller that fails to deliver, and the collateral it keeps posted for this sale (it withdraws the rest). */
  readonly seller: number;
  readonly collateral: bigint;
  /** Its primary ask, at the key's reference price (no index value yet: the governance value), and its buyers. */
  readonly price: bigint;
  readonly sales: readonly { readonly buyer: number; readonly lots: bigint }[];
  /** Delivery outcome reported by the attestor (simulated in the demo). */
  readonly deliveredBps: number;
  /**
   * The next hour of the key, traded while the seller's hour delivers (simulated activity): one ask per
   * seller and the fills of a SUFFICIENT index period (5 buyers at 20% each, 4 sellers at no more than 30%,
   * 6 pairs), whose VWAP `level` becomes the key's first index value and so the spot of the seller's report.
   */
  readonly moved: { readonly level: bigint; readonly asks: readonly HistoryAsk[]; readonly trades: readonly HistoryTrade[] };
  /** Buyers that redeem their units once the series is final (the others keep theirs redeemable). */
  readonly redeemers: readonly number[];
}

/**
 * SPEC §9 step 2b (local devnets): Ostrava sells 250 hourly lots of DGT.G3.EUW.D1 at the $1.15 reference
 * price ($172.50; default exposure $37.50015, held by the $40 it keeps posted); the next hour trades at
 * $1.38 (+20%), the key's first index value; Ostrava delivers nothing, so the imbalance at the $1.38 spot is
 * 150,000,000 dTok × (($1.38 − $1.15) + max(15% × $1.38, $0.25)) = $72.00: its $40.00 collateral pays first
 * and the AssuranceVault the $32.00 the spot moved above the fill's reference. The buyer pool, $172.50 +
 * $40.00 + $32.00 = $244.50, redeems at $0.978 a unit: Pinecrest's 150 units for $146.70; Orbita's 100 stay
 * redeemable.
 */
export const COVERED_DEFAULT: CoveredDefaultPlan = {
  market: G3_EUW_D1,
  seller: IDX.ostrava,
  collateral: usd(40),
  price: 1_150_000n,
  sales: [
    { buyer: IDX.pinecrest, lots: 150n },
    { buyer: IDX.orbita, lots: 100n },
  ],
  deliveredBps: 0,
  moved: {
    level: 1_380_000n,
    // VWAP exactly $1.380: 12 lots at the level, 4 a tick above and 4 a tick below
    asks: [
      { seller: IDX.brightwater, price: 1_380_000n, lots: 6n },
      { seller: IDX.kestrel, price: 1_380_000n, lots: 6n },
      { seller: IDX.nordlys, price: 1_381_000n, lots: 4n },
      { seller: IDX.calder, price: 1_379_000n, lots: 4n },
    ],
    trades: [
      { buyer: IDX.atlas, seller: IDX.brightwater, lots: 4n },
      { buyer: IDX.meridian, seller: IDX.kestrel, lots: 4n },
      { buyer: IDX.indie, seller: IDX.nordlys, lots: 4n },
      { buyer: IDX.kuzey, seller: IDX.calder, lots: 4n },
      { buyer: IDX.fjord, seller: IDX.brightwater, lots: 2n },
      { buyer: IDX.fjord, seller: IDX.kestrel, lots: 2n },
    ],
  },
  redeemers: [IDX.pinecrest],
};

// ── Step 5: open market ─────────────────────────────────────────────────────────────────

export interface OpenMarket extends MarketKey {
  /** Price level the orders are placed around ($/M dTok). */
  readonly level: bigint;
  /** Eligible makers in order of preference (repeated when there are fewer than three). */
  readonly makers: readonly number[];
  /** Two buyers that bid and take. */
  readonly buyers: readonly [number, number];
}

export const OPEN_MARKETS: readonly OpenMarket[] = [
  { ...G1_USE_D2, level: 4_820_000n, makers: [IDX.halden, IDX.ashgrove, IDX.harborline], buyers: [IDX.meridian, IDX.atlas] },
  { ...G2_EUW_D2, level: 2_450_000n, makers: [IDX.brightwater, IDX.kestrel, IDX.nordlys, IDX.calder], buyers: [IDX.atlas, IDX.fjord] },
  { ...G3_EUW_D1, level: 1_153_000n, makers: [IDX.brightwater, IDX.ostrava, IDX.nordlys], buyers: [IDX.fjord, IDX.kuzey] },
  { ...G4_EUW_D0, level: 621_000n, makers: [IDX.lisbon, IDX.ostrava, IDX.kestrel, IDX.calder], buyers: [IDX.indie, IDX.kuzey] },
];

/** Which listed window of an open market an order goes to: the three H series (0–2) or tomorrow's D series. */
export type OpenSlot = 'H1' | 'H2' | 'H3' | 'D';

export interface OpenOrder {
  readonly slot: OpenSlot;
  readonly side: 'ask' | 'bid';
  /** Index into the market's makers (asks) or buyers (bids). */
  readonly who: number;
  /** Ticks from the level (positive above). */
  readonly ticks: bigint;
  readonly lots: bigint;
}

export interface OpenFill {
  readonly slot: OpenSlot;
  /** Index of the ask in OPEN_ORDERS (among this market's orders). */
  readonly order: number;
  /** Index into the market's buyers. */
  readonly buyer: number;
  readonly lots: bigint;
}

/** The order book each open market gets. */
export const OPEN_ORDERS: readonly OpenOrder[] = [
  { slot: 'H1', side: 'ask', who: 0, ticks: 1n, lots: 8n },
  { slot: 'H1', side: 'ask', who: 1, ticks: 2n, lots: 6n },
  { slot: 'H1', side: 'bid', who: 0, ticks: -2n, lots: 4n },
  { slot: 'H2', side: 'ask', who: 1, ticks: 1n, lots: 10n },
  { slot: 'H2', side: 'ask', who: 2, ticks: 3n, lots: 5n },
  { slot: 'H2', side: 'bid', who: 1, ticks: -1n, lots: 3n },
  { slot: 'H3', side: 'ask', who: 2, ticks: 2n, lots: 12n },
  { slot: 'H3', side: 'bid', who: 0, ticks: -3n, lots: 5n },
  { slot: 'D', side: 'ask', who: 0, ticks: 2n, lots: 20n },
  { slot: 'D', side: 'ask', who: 1, ticks: 4n, lots: 15n },
  { slot: 'D', side: 'bid', who: 1, ticks: -2n, lots: 10n },
];

/**
 * "A few fills": takers lifting part of a resting ask (index into OPEN_ORDERS). Hourly lots only: they
 * print in the period the demo starts in, and a day-sized print there (one D lot = 24 H lots) would hold
 * more than 20% of its volume until the simulator diluted it with hundreds of lots.
 */
export const OPEN_FILLS: readonly OpenFill[] = [
  { slot: 'H1', order: 0, buyer: 1, lots: 2n },
  { slot: 'H2', order: 3, buyer: 0, lots: 3n },
];

/** The resale ask: the G2 H1 taker offers one of its units back, 4 ticks above the level. */
export const RESALE: { readonly market: string; readonly slot: OpenSlot; readonly ticks: bigint; readonly lots: bigint } = {
  market: G2_EUW_D2.label,
  slot: 'H1',
  ticks: 4n,
  lots: 1n,
};

/** Minimum time between now and the start of a series the seed lists (orders need time to rest). */
export const LISTING_LEAD = { local: 10n * 60n, live: 20n * 60n } as const;

// ── Step 3: commitment desk ─────────────────────────────────────────────────────────────

export const SLICE_INSTRUMENT_NAME = 'PTU.AZURE-OPENAI';

export type SliceTarget = 'Printed' | 'Listed' | 'ConsentRequested' | 'Refused' | 'Intake';

export interface SlicePlan {
  readonly target: SliceTarget;
  /** Demo account holding the unused commitment (intake, listing). */
  readonly seller: number;
  readonly mode: SaleMode;
  readonly units: number;
  readonly termMonths: number;
  readonly billing: 'prepaid' | 'monthly';
  readonly faceValue: bigint;
  readonly providerBilling: bigint;
  readonly bestAlternative: bigint;
  readonly askPrice: bigint;
  /** Demo account that matches (Printed, ConsentRequested, Refused). */
  readonly buyer?: number;
}

/** A printed slice of the step-3 set: 20 PTU for four months, prepaid ($24,000 face value each). */
const printed = (seller: number, buyer: number, mode: SaleMode, ask: number): SlicePlan => ({
  target: 'Printed',
  seller,
  mode,
  units: 20,
  termMonths: 4,
  billing: 'prepaid',
  faceValue: usd(24_000),
  providerBilling: 0n,
  bestAlternative: usd(6_000),
  askPrice: usd(ask),
  buyer,
});

/**
 * Five slices that settle in the same index period: five unrelated sellers and five unrelated buyers
 * with the same face value (each holds exactly 20% of the period's volume, the buyer limit), so the
 * SLICE.PTU.AZURE-OPENAI point of that period is SUFFICIENT at 0.65 per 1.00 of face value.
 */
export const PRINTED_SLICES: readonly SlicePlan[] = [
  printed(IDX.corporate, IDX.meridian, SaleMode.Desk, 15_600),
  printed(IDX.brackenridge, IDX.atlas, SaleMode.Desk, 15_360),
  printed(IDX.solenne, IDX.kuzey, SaleMode.Posted, 15_840),
  printed(IDX.quarry, IDX.fjord, SaleMode.RFQ, 15_120),
  printed(IDX.tamsin, IDX.pinecrest, SaleMode.Desk, 16_080),
];

/** The slices that stay in flight, one per earlier state of the lifecycle (all held by #17). */
export const OPEN_SLICES: readonly SlicePlan[] = [
  {
    target: 'Listed',
    seller: IDX.corporate,
    mode: SaleMode.Posted,
    units: 20,
    termMonths: 4,
    billing: 'prepaid',
    faceValue: usd(24_000),
    providerBilling: 0n,
    bestAlternative: usd(6_000),
    askPrice: usd(15_360),
  },
  {
    target: 'ConsentRequested',
    seller: IDX.corporate,
    mode: SaleMode.RFQ,
    units: 30,
    termMonths: 6,
    billing: 'monthly',
    faceValue: usd(36_000),
    providerBilling: usd(12_000),
    bestAlternative: usd(5_000),
    askPrice: usd(14_400),
    buyer: IDX.fjord,
  },
  {
    target: 'Refused',
    seller: IDX.corporate,
    mode: SaleMode.Desk,
    units: 15,
    termMonths: 3,
    billing: 'prepaid',
    faceValue: usd(18_000),
    providerBilling: 0n,
    bestAlternative: usd(4_500),
    askPrice: usd(11_700),
    buyer: IDX.kuzey,
  },
  {
    target: 'Intake',
    seller: IDX.corporate,
    mode: SaleMode.Desk,
    units: 10,
    termMonths: 5,
    billing: 'prepaid',
    faceValue: usd(15_000),
    providerBilling: 0n,
    bestAlternative: usd(3_000),
    askPrice: 0n,
  },
];

/** Every slice of step 3: the printed set first, then the open ones. */
export const SLICES: readonly SlicePlan[] = [...PRINTED_SLICES, ...OPEN_SLICES];

/** Days from listing to the execution deadline (transferBy) and to a consent signature's deadline. */
export const DESK_DAYS = { transferBy: 60n, consentDeadline: 7n } as const;

/** Public slice schedule (CommitmentDesk termsURI) as a data URI. */
export function sliceTermsURI(plan: SlicePlan, region: string): string {
  const terms = {
    instrument: SLICE_INSTRUMENT_NAME,
    units: plan.units,
    unit: 'PTU',
    termMonthsRemaining: plan.termMonths,
    billing: plan.billing,
    region,
    note: 'Demo seed: fictional commitment, not a real contract',
  };
  return `data:application/json,${encodeURIComponent(JSON.stringify(terms))}`;
}

/** Text of the evidence bundle behind a seeded delivery report (its keccak256 is the evidenceHash). */
export const SIMULATED_EVIDENCE_NOTE = 'Demo seed: simulated delivery outcome, not a measurement';
