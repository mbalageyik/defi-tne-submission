/**
 * Which providers the local stack serves with a provider node (`tne-node serve`): registered providers
 * whose key the local node holds (accounts of the public test mnemonic: the seed's providers, or a demo
 * account a person registered in the app) that sold capacity in a series that is delivering or has not
 * started (a position there), or offer it in one that has not started (a resting primary ask a buyer
 * can lift). A seller with an open position and no node fails the gateway's availability probes and
 * settles as a shortfall, and a buyer of its units gets no answer from the gateway, so these are exactly
 * the providers that need one. Providers registered with other keys run their own node.
 *
 * Resting orders are read in pages (activeOrderCount, then activeOrderIdsPage; security review C8), so a
 * series whose book is bloated with dust orders cannot push one read past the RPC's eth_call gas cap.
 */
import { createPublicClient, getAddress, http, toHex, type Address, type Hex } from 'viem';
import {
  DEV_ACCOUNTS,
  capacityExchangeAbi,
  capacityTokenAbi,
  contractAddress,
  decodeProviderMetadata,
  devAccount,
  providerRegistryAbi,
  type Deployment,
} from '@tne/sdk';

/** Test-mnemonic accounts looked at for provider keys (the seed uses fewer; the rest is headroom). */
export const LOCAL_ACCOUNT_SCAN = 40;

export interface LocalProvider {
  /** Index of its account in the public test mnemonic. */
  readonly index: number;
  readonly name: string;
  readonly address: Address;
}

/** A registered provider as the registry describes it. */
export interface ProviderRecord {
  readonly address: Address;
  /** Display name from its metadata, when it has one. */
  readonly name: string | undefined;
}

/** One series as the scan needs it. */
export interface SeriesWindow {
  readonly id: bigint;
  readonly start: bigint;
  readonly end: bigint;
}

/** One resting order as the scan needs it (Side: 0 ask, 1 bid; Source: 0 primary, 1 resale). */
export interface RestingOrder {
  readonly maker: Address;
  readonly side: number;
  readonly source: number;
  readonly active: boolean;
  readonly remaining: bigint;
}

/** Ids read per activeOrderIdsPage call. */
export const ORDER_PAGE_SIZE = 100n;

/** CapacityExchange's bounded views of a series' resting orders. */
export interface OrderPager {
  /** activeOrderCount(seriesId). */
  count(seriesId: bigint): Promise<bigint>;
  /** activeOrderIdsPage(seriesId, offset, limit): at most `limit` ids from `offset`, empty past the end. */
  page(seriesId: bigint, offset: bigint, limit: bigint): Promise<readonly bigint[]>;
}

/**
 * Ids of the resting orders of `seriesId`, read in pages of `pageSize` (in parallel) after the count. A
 * fill between two page reads can move an id into a page already read (the set is swap-removed), so each
 * id is returned once; an order that left meanwhile may be missing or inactive when read.
 */
export async function activeOrderIds(pager: OrderPager, seriesId: bigint, pageSize: bigint = ORDER_PAGE_SIZE): Promise<bigint[]> {
  if (pageSize <= 0n) throw new RangeError('pageSize must be positive');
  const count = await pager.count(seriesId);
  const pages = Number((count + pageSize - 1n) / pageSize);
  const ids = await Promise.all(Array.from({ length: pages }, (_, i) => pager.page(seriesId, BigInt(i) * pageSize, pageSize)));
  return [...new Set(ids.flat())];
}

/** The chain reads of a scan (a viem client in the stack, a fake in tests). */
export interface MarketReader {
  /** Timestamp of the latest block. */
  now(): Promise<bigint>;
  /** Every registered provider. */
  providers(): Promise<readonly ProviderRecord[]>;
  /** Every listed series. */
  series(): Promise<readonly SeriesWindow[]>;
  /** Sellers with a position in a series. */
  sellersOf(seriesId: bigint): Promise<readonly Address[]>;
  /** The active orders of a series. */
  orders(seriesId: bigint): Promise<readonly RestingOrder[]>;
}

/** Index of each of the first `count` test-mnemonic accounts, by lower-cased address. */
export function localAccounts(count = LOCAL_ACCOUNT_SCAN): ReadonlyMap<string, number> {
  const map = new Map<string, number>();
  for (let i = 0; i < count; i++) map.set(devAccount(i).address.toLowerCase(), i);
  return map;
}

/** The private key of test-mnemonic account `index` (public knowledge; for local chains only). */
export function localKey(index: number): Hex {
  const key = devAccount(index).getHdKey().privateKey;
  if (!key) throw new Error(`no private key for test account ${index}`);
  return toHex(key);
}

/** The registered providers whose key is a local test account, by account index. */
export async function localProviders(reader: MarketReader, accounts: ReadonlyMap<string, number> = localAccounts()): Promise<LocalProvider[]> {
  const out: LocalProvider[] = [];
  for (const p of await reader.providers()) {
    const index = accounts.get(p.address.toLowerCase());
    if (index === undefined) continue;
    const name = DEV_ACCOUNTS.find((a) => a.index === index)?.name ?? p.name ?? `test account #${index}`;
    out.push({ index, name, address: getAddress(p.address) });
  }
  return out.sort((a, b) => a.index - b.index);
}

/**
 * The providers among `candidates` that sold capacity in a current or upcoming series, or rest a
 * primary ask in an upcoming one, in candidate order.
 */
export async function sellingProviders(reader: MarketReader, candidates: readonly LocalProvider[]): Promise<LocalProvider[]> {
  if (candidates.length === 0) return [];
  const now = await reader.now();
  const open = (await reader.series()).filter((s) => s.end > now);
  const selling = new Set<string>();
  await Promise.all(
    open.map(async (s) => {
      const [sellers, orders] = await Promise.all([reader.sellersOf(s.id), s.start > now ? reader.orders(s.id) : Promise.resolve([])]);
      for (const seller of sellers) selling.add(seller.toLowerCase());
      for (const o of orders) if (o.active && o.side === 0 && o.source === 0 && o.remaining > 0n) selling.add(o.maker.toLowerCase());
    }),
  );
  return candidates.filter((c) => selling.has(c.address.toLowerCase()));
}

/** A MarketReader over the exchange chain's RPC (JSON-RPC batched: a Hardhat node has no Multicall3). */
export function rpcMarketReader(rpcUrl: string, deployment: Deployment): MarketReader {
  const client = createPublicClient({ transport: http(rpcUrl, { batch: { batchSize: 200, wait: 5 }, retryCount: 1, timeout: 20_000 }) });
  const token = contractAddress(deployment, 'CapacityToken');
  const exchange = contractAddress(deployment, 'CapacityExchange');
  const registry = contractAddress(deployment, 'ProviderRegistry');
  const pager: OrderPager = {
    count: (seriesId) => client.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'activeOrderCount', args: [seriesId] }),
    page: (seriesId, offset, limit) =>
      client.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'activeOrderIdsPage', args: [seriesId, offset, limit] }),
  };
  return {
    async now() {
      return (await client.getBlock({ blockTag: 'latest' })).timestamp;
    },
    async providers() {
      const count = await client.readContract({ address: registry, abi: providerRegistryAbi, functionName: 'providerCount' });
      return Promise.all(
        Array.from({ length: Number(count) }, async (_, i) => {
          const address = await client.readContract({ address: registry, abi: providerRegistryAbi, functionName: 'providerAt', args: [BigInt(i)] });
          const record = await client.readContract({ address: registry, abi: providerRegistryAbi, functionName: 'getProvider', args: [address] });
          return { address: getAddress(address), name: decodeProviderMetadata(record.metadataURI)?.name };
        }),
      );
    },
    async series() {
      const count = await client.readContract({ address: token, abi: capacityTokenAbi, functionName: 'seriesCount' });
      const ids = Array.from({ length: Number(count) }, (_, i) => BigInt(i + 1));
      return Promise.all(
        ids.map(async (id) => {
          const s = await client.readContract({ address: token, abi: capacityTokenAbi, functionName: 'getSeries', args: [id] });
          return { id, start: BigInt(s.start), end: BigInt(s.end) };
        }),
      );
    },
    async sellersOf(seriesId) {
      const sellers = await client.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'sellersOf', args: [seriesId] });
      return sellers.map((a) => getAddress(a));
    },
    async orders(seriesId) {
      const ids = await activeOrderIds(pager, seriesId);
      return Promise.all(
        ids.map(async (id) => {
          const o = await client.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'getOrder', args: [id] });
          return { maker: getAddress(o.maker), side: Number(o.side), source: Number(o.source), active: o.active, remaining: BigInt(o.remaining) };
        }),
      );
    },
  };
}
