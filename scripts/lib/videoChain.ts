/**
 * What the demo video needs to know about the seeded local chain before the camera rolls, read with
 * viem (ids are always discovered, never assumed: the seed changes): the series the buyer buys, the
 * provider whose node is measured live, a settled series with mixed delivery and a holder who has not
 * redeemed yet, a series the Delivery Assurance Fund paid cover on (when the seed has one), a printed
 * desk slice, the index key to open and the collateral rule; and the keeper's time travel, which moves
 * chain time to just before the target series opens.
 */
import { createPublicClient, getAddress, http, type Address } from 'viem';
import { capacityExchangeAbi, capacityTokenAbi, commitmentDeskAbi, contractAddress, type Deployment, keyLabel, redeemPayout, seriesName, seriesTicker, Side, SliceState, Source } from '@tne/sdk';
import { activeOrderIds, type OrderPager } from './providers.js';
import type { StackAccount } from './stack.js';

/** Seed personas of the shot list (SPEC §9; fictional names). */
export const PERSONAS = {
  provider: 'Lisbon Homelab (RTX 4090)',
  buyer: 'Indie developer',
} as const;

/** The key the buyer trades (a local provider's grade, EU West, open data). */
export const TRADE_KEY = 'DGT.G4.EUW.D0';
/** The index key the Index shot opens. */
export const INDEX_KEY = 'DGT.G2.EUW.D2';

const HOUR = 3_600n;
/** Before recording, chain time moves to this long before the target series opens (the shot list then moves +1 h twice). */
export const LEAD_SECONDS = 55n * 60n;

export interface SeriesInfo {
  readonly id: bigint;
  readonly ticker: string;
  /** The plain name the app shows and names the series' links by. */
  readonly name: string;
  /** Index key, e.g. DGT.G4.EUW.D0. */
  readonly key: string;
  readonly window: number;
  readonly start: bigint;
  readonly end: bigint;
  readonly finalized: boolean;
  readonly sellerCount: bigint;
  readonly primaryLots: bigint;
  readonly redeemedLots: bigint;
  readonly buyerPool: bigint;
}

export interface Position {
  readonly seller: Address;
  readonly name: string;
  readonly lots: bigint;
  readonly settled: boolean;
  readonly deliveredBps: number;
  readonly refund: bigint;
  readonly imbalance: bigint;
  readonly slashed: bigint;
  readonly cover: bigint;
}

export interface DemoPlan {
  /** The exchange chain. */
  readonly chainId: number;
  readonly provider: StackAccount;
  readonly buyer: StackAccount;
  /** The series the buyer buys: a seller with a node online has a primary ask on it. */
  readonly target: { readonly series: SeriesInfo; readonly seller: string; readonly askId: bigint };
  /** Chain time to move to before recording (undefined: no move). */
  readonly moveTo: bigint | undefined;
  /** A series of the provider's that is in delivery once time has moved (its node is probed live). */
  readonly providerLive: SeriesInfo | undefined;
  /** A settled series whose sellers delivered differently, with its positions. */
  readonly mixed: { readonly series: SeriesInfo; readonly positions: readonly Position[] } | undefined;
  /** A holder who has not redeemed (of `covered`'s series if it has one, else of `mixed`'s): redeems on camera. */
  readonly holder: { readonly account: StackAccount; readonly units: bigint; readonly payout: bigint; readonly series: SeriesInfo } | undefined;
  /** A settled position the Delivery Assurance Fund paid cover on. */
  readonly covered: { readonly series: SeriesInfo; readonly position: Position } | undefined;
  /** A printed commitment slice. */
  readonly slice: bigint | undefined;
  readonly indexKey: string;
  /** Collateral rule for local providers. */
  readonly collateral: { readonly bps: number; readonly min: bigint };
}

export function chainClient(rpcUrl: string) {
  return createPublicClient({ transport: http(rpcUrl, { batch: true }) });
}

/** The keeper dev server's estimate of chain time now (seconds). */
export async function keeperNow(keeperUrl: string): Promise<bigint> {
  const res = await fetch(`${keeperUrl}/dev/time`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`GET /dev/time answered ${res.status}`);
  const body = (await res.json()) as { now?: number; timestamp?: number };
  const now = body.now ?? body.timestamp;
  if (typeof now !== 'number') throw new Error('GET /dev/time gave no time');
  return BigInt(Math.floor(now));
}

/** Moves chain time forward through the keeper's dev server and waits for its tick. */
export async function advance(keeperUrl: string, seconds: bigint): Promise<void> {
  if (seconds <= 0n) return;
  const res = await fetch(`${keeperUrl}/dev/advance`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ seconds: Number(seconds), wait: true }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`POST /dev/advance answered ${res.status}: ${await res.text()}`);
}

/** Every listed series with its book. */
export async function readSeries(rpcUrl: string, deployment: Deployment): Promise<SeriesInfo[]> {
  const c = chainClient(rpcUrl);
  const token = contractAddress(deployment, 'CapacityToken');
  const exchange = contractAddress(deployment, 'CapacityExchange');
  const count = await c.readContract({ address: token, abi: capacityTokenAbi, functionName: 'seriesCount' });
  return Promise.all(
    Array.from({ length: Number(count) }, async (_, i) => {
      const id = BigInt(i + 1);
      const [s, b] = await Promise.all([
        c.readContract({ address: token, abi: capacityTokenAbi, functionName: 'getSeries', args: [id] }),
        c.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'seriesBook', args: [id] }),
      ]);
      const terms = { grade: Number(s.grade), region: Number(s.region), dataClass: Number(s.dataClass), window: Number(s.window), start: BigInt(s.start) };
      return {
        id,
        ticker: seriesTicker(terms as Parameters<typeof seriesTicker>[0]),
        name: seriesName({ ...terms, end: BigInt(s.end) }).full,
        key: keyLabel(terms.grade, terms.region, terms.dataClass),
        window: terms.window,
        start: BigInt(s.start),
        end: BigInt(s.end),
        finalized: b.finalized,
        sellerCount: BigInt(b.sellerCount),
        primaryLots: BigInt(b.primaryLots),
        redeemedLots: BigInt(b.redeemedLots),
        buyerPool: BigInt(b.buyerPool),
      };
    }),
  );
}

/** The resting primary asks of a series, cheapest first (orders read in pages, as the stack does). */
export async function primaryAsks(rpcUrl: string, deployment: Deployment, seriesId: bigint): Promise<{ id: bigint; maker: Address; price: bigint; remaining: bigint }[]> {
  const c = chainClient(rpcUrl);
  const exchange = contractAddress(deployment, 'CapacityExchange');
  const pager: OrderPager = {
    count: (id) => c.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'activeOrderCount', args: [id] }),
    page: (id, offset, limit) => c.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'activeOrderIdsPage', args: [id, offset, limit] }),
  };
  const ids = await activeOrderIds(pager, seriesId);
  const orders = await Promise.all(ids.map(async (id) => ({ id, o: await c.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'getOrder', args: [id] }) })));
  return orders
    .filter(({ o }) => o.active && Number(o.side) === Side.Ask && Number(o.source) === Source.Primary && BigInt(o.remaining) > 0n)
    .map(({ id, o }) => ({ id, maker: getAddress(o.maker), price: BigInt(o.price), remaining: BigInt(o.remaining) }))
    .sort((a, b) => (a.price < b.price ? -1 : a.price > b.price ? 1 : 0));
}

/** Every seller's position in a series (named after the demo accounts where they are one). */
export async function positions(rpcUrl: string, deployment: Deployment, seriesId: bigint, accounts: readonly StackAccount[]): Promise<Position[]> {
  const c = chainClient(rpcUrl);
  const exchange = contractAddress(deployment, 'CapacityExchange');
  const sellers = await c.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'sellersOf', args: [seriesId] });
  const all = await Promise.all(
    sellers.map(async (seller) => ({ seller: getAddress(seller), p: await c.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'positionOf', args: [seriesId, seller] }) })),
  );
  const nameOf = (a: Address): string => accounts.find((x) => x.address.toLowerCase() === a.toLowerCase())?.name ?? `${a.slice(0, 6)}…${a.slice(-4)}`;
  return all
    .filter(({ p }) => BigInt(p.lots) > 0n)
    .map(({ seller, p }) => ({
      seller,
      name: nameOf(seller),
      lots: BigInt(p.lots),
      settled: p.settled,
      deliveredBps: Number(p.deliveredBps),
      refund: BigInt(p.refund),
      imbalance: BigInt(p.imbalance),
      slashed: BigInt(p.collateralSlashed),
      cover: BigInt(p.vaultCovered),
    }));
}

const byName = (accounts: readonly StackAccount[], name: string): StackAccount => {
  const a = accounts.find((x) => x.name === name);
  if (!a) throw new Error(`the seed has no demo account called ${JSON.stringify(name)}`);
  return a;
};

/**
 * Reads the chain and plans the recording. `served` are the providers a node serves (only their units
 * get answers from the gateway); `now` is chain time.
 */
export async function planDemo(i: {
  readonly rpcUrl: string;
  readonly deployment: Deployment;
  readonly accounts: readonly StackAccount[];
  readonly served: ReadonlySet<string>;
  readonly now: bigint;
}): Promise<DemoPlan> {
  const { rpcUrl, deployment, accounts, served, now } = i;
  const provider = byName(accounts, PERSONAS.provider);
  const buyer = byName(accounts, PERSONAS.buyer);
  const nameOf = (address: string): string => accounts.find((a) => a.address.toLowerCase() === address.toLowerCase())?.name ?? `${address.slice(0, 6)}…${address.slice(-4)}`;
  const all = await readSeries(rpcUrl, deployment);
  const hourly = (s: SeriesInfo): boolean => s.end - s.start === HOUR;

  // The target: the soonest hourly series of the trade key (else any key) that opens at least 10 minutes
  // from now with a primary ask from a served seller; where the provider sold the hour before it, its
  // node is in delivery (and measured) while the target can still be bought.
  const upcoming = all.filter((s) => hourly(s) && s.start >= now + 600n).sort((a, b) => Number(a.start - b.start) || (a.key === TRADE_KEY ? -1 : 1));
  const ordered = [...upcoming.filter((s) => s.key === TRADE_KEY), ...upcoming.filter((s) => s.key !== TRADE_KEY)];
  let target: DemoPlan['target'] | undefined;
  let fallback: DemoPlan['target'] | undefined;
  let providerLive: SeriesInfo | undefined;
  for (const series of ordered) {
    const ask = (await primaryAsks(rpcUrl, deployment, series.id)).find((a) => served.has(a.maker.toLowerCase()) && a.maker.toLowerCase() !== buyer.address.toLowerCase());
    if (!ask) continue;
    const candidate = { series, seller: nameOf(ask.maker), askId: ask.id };
    fallback ??= candidate;
    const before = all.find((s) => hourly(s) && s.key === series.key && s.start === series.start - HOUR && !s.finalized);
    if (before && (await positions(rpcUrl, deployment, before.id, accounts)).some((p) => p.seller.toLowerCase() === provider.address.toLowerCase())) {
      target = candidate;
      providerLive = before;
      break;
    }
  }
  target ??= fallback;
  if (!target) throw new Error('no upcoming hourly series has a primary ask from a provider with a node online');
  const moveTo = target.series.start - LEAD_SECONDS > now ? target.series.start - LEAD_SECONDS : undefined;

  // A settled series whose sellers delivered differently (the seed's day series: 100, 82 and 40%).
  let mixed: DemoPlan['mixed'];
  const finalized = all.filter((s) => s.finalized && s.sellerCount >= 2n).sort((a, b) => b.window - a.window || Number(a.id - b.id));
  for (const series of finalized) {
    const ps = await positions(rpcUrl, deployment, series.id, accounts);
    if (new Set(ps.map((p) => p.deliveredBps)).size >= 2 && ps.some((p) => p.deliveredBps < 10_000)) {
      mixed = { series, positions: ps };
      break;
    }
  }

  // A position the Delivery Assurance Fund covered (the seed may have one).
  let covered: DemoPlan['covered'];
  const mixedCover = mixed?.positions.find((p) => p.cover > 0n);
  if (mixed && mixedCover) covered = { series: mixed.series, position: mixedCover };
  else {
    for (const series of all.filter((s) => s.finalized && s.sellerCount > 0n).sort((a, b) => Number(b.id - a.id))) {
      const p = (await positions(rpcUrl, deployment, series.id, accounts)).find((x) => x.cover > 0n);
      if (p) {
        covered = { series, position: p };
        break;
      }
    }
  }

  // The holder with the most units left (redeems on camera): of the covered series, else of the mixed one.
  const c = chainClient(rpcUrl);
  const token = contractAddress(deployment, 'CapacityToken');
  const holderOf = async (series: SeriesInfo): Promise<DemoPlan['holder']> => {
    if (series.primaryLots <= series.redeemedLots) return undefined;
    const held = await Promise.all(
      accounts
        .filter((a) => a.role === 'buyer')
        .map(async (a) => ({ a, units: await c.readContract({ address: token, abi: capacityTokenAbi, functionName: 'balanceOf', args: [a.address, series.id] }) })),
    );
    const best = held.filter((h) => h.units > 0n).sort((x, y) => (y.units > x.units ? 1 : y.units < x.units ? -1 : 0))[0];
    return best ? { account: best.a, units: best.units, payout: redeemPayout(series.buyerPool, best.units, series.primaryLots), series } : undefined;
  };
  const holder = (covered ? await holderOf(covered.series) : undefined) ?? (mixed ? await holderOf(mixed.series) : undefined);

  // The latest printed slice of the desk.
  let slice: bigint | undefined;
  const desk = deployment.contracts['CommitmentDesk'] as Address | undefined;
  if (desk) {
    const count = await c.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'sliceCount' });
    for (let id = count; id >= 1n && slice === undefined; id--) {
      const s = await c.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'getSlice', args: [id] });
      if (Number(s.state) === SliceState.Printed) slice = id;
    }
  }

  const keys = Object.keys(deployment.feeds);
  const indexKey = keys.includes(INDEX_KEY) ? INDEX_KEY : (keys.find((k) => k.startsWith('DGT.')) ?? keys[0] ?? INDEX_KEY);

  const params = await c.readContract({ address: contractAddress(deployment, 'CapacityExchange'), abi: capacityExchangeAbi, functionName: 'params' });

  return {
    chainId: deployment.chainId,
    provider,
    buyer,
    target,
    moveTo,
    providerLive,
    mixed,
    holder,
    covered,
    slice,
    indexKey,
    collateral: { bps: Number(params.collateralBpsLocal), min: BigInt(params.minCollateralLocal) },
  };
}

/** Waits until the gateway has probed `provider`'s seat in `seriesId` (its measured speed shows), at most `timeoutMs`. */
export async function waitForProbe(gatewayUrl: string, seriesId: bigint, provider: Address, timeoutMs = 30_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const view = (await (await fetch(`${gatewayUrl}/v1/providers`, { signal: AbortSignal.timeout(5_000) })).json()) as {
        series?: { seriesId: string | number; sellers?: { seller: string; lastProbe?: unknown }[] }[];
      };
      const entry = view.series?.find((s) => String(s.seriesId) === String(seriesId));
      if (entry?.sellers?.some((s) => s.seller.toLowerCase() === provider.toLowerCase() && s.lastProbe != null)) return true;
    } catch {
      // the gateway is busy: look again
    }
    await new Promise((r) => setTimeout(r, 1_000));
  }
  return false;
}

/** Units of `seriesId` that `owner` holds. */
export async function unitsOf(rpcUrl: string, deployment: Deployment, owner: Address, seriesId: bigint): Promise<bigint> {
  return chainClient(rpcUrl).readContract({ address: contractAddress(deployment, 'CapacityToken'), abi: capacityTokenAbi, functionName: 'balanceOf', args: [owner, seriesId] });
}

/** Whether every seller of the series has settled. */
export async function isFinalized(rpcUrl: string, deployment: Deployment, seriesId: bigint): Promise<boolean> {
  const b = await chainClient(rpcUrl).readContract({ address: contractAddress(deployment, 'CapacityExchange'), abi: capacityExchangeAbi, functionName: 'seriesBook', args: [seriesId] });
  return b.finalized;
}
