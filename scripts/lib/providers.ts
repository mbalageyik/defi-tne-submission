/**
 * Which seeded providers the local stack serves with a provider node (`tne-node serve`): those that
 * sold capacity in a series that is delivering or has not started (a position there), or offer it in
 * one that has not started (a resting primary ask a buyer can lift). A seller with an open position and
 * no node fails the gateway's availability probes and settles as a shortfall, and a buyer of its units
 * gets no answer from the gateway, so these are exactly the providers that need one.
 */
import { createPublicClient, getAddress, http, type Address } from 'viem';
import { DEV_ACCOUNTS, capacityExchangeAbi, capacityTokenAbi, contractAddress, devAccount, type Deployment } from '@tne/sdk';

export interface SeededProvider {
  /** Demo account index (SPEC §9). */
  readonly index: number;
  readonly name: string;
  readonly address: Address;
}

/** The seed's provider accounts (dev accounts 4–10 of the public test mnemonic). */
export function seededProviders(): readonly SeededProvider[] {
  return DEV_ACCOUNTS.filter((a) => a.role === 'provider').map((a) => ({ index: a.index, name: a.name, address: devAccount(a.index).address }));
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

/** The chain reads of a scan (a viem client in the stack, a fake in tests). */
export interface MarketReader {
  /** Timestamp of the latest block. */
  now(): Promise<bigint>;
  /** Every listed series. */
  series(): Promise<readonly SeriesWindow[]>;
  /** Sellers with a position in a series. */
  sellersOf(seriesId: bigint): Promise<readonly Address[]>;
  /** The active orders of a series. */
  orders(seriesId: bigint): Promise<readonly RestingOrder[]>;
}

/**
 * The providers among `candidates` that sold capacity in a current or upcoming series, or rest a
 * primary ask in an upcoming one, in candidate order.
 */
export async function sellingProviders(reader: MarketReader, candidates: readonly SeededProvider[]): Promise<SeededProvider[]> {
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
  return {
    async now() {
      return (await client.getBlock({ blockTag: 'latest' })).timestamp;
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
      const ids = await client.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'activeOrderIds', args: [seriesId] });
      return Promise.all(
        ids.map(async (id) => {
          const o = await client.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'getOrder', args: [id] });
          return { maker: getAddress(o.maker), side: Number(o.side), source: Number(o.source), active: o.active, remaining: BigInt(o.remaining) };
        }),
      );
    },
  };
}
