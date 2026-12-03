/**
 * Everything the gateway reads from (and writes to) the chain, behind one interface so the HTTP,
 * metering, probing and attestation logic can run against an in-memory chain in tests. The viem
 * implementation reads the deployment's CapacityToken, CapacityExchange, ProviderRegistry,
 * DeliveryOracle and ComputePriceIndex; it only writes `DeliveryOracle.submitReport`.
 */
import { createPublicClient, createWalletClient, http, type Address, type Hex, type LocalAccount, type PublicClient } from 'viem';
import {
  ChainClock,
  TxError,
  abis,
  chainForDeployment,
  contractAddress,
  toTxError,
  type DeliveryReport,
  type Deployment,
  type Series,
} from '@tne/sdk';

/** A seller's primary delivery obligation in a series (ICapacityExchange.Position, the fields the gateway uses). */
export interface PositionInfo {
  readonly lots: bigint;
  readonly notional: bigint;
  readonly settled: boolean;
}

/** IProviderRegistry.Provider, the fields the gateway shows. */
export interface ProviderInfo {
  readonly kind: number;
  readonly status: number;
  readonly track: number;
  readonly grade: number;
  readonly region: number;
  readonly dataClass: number;
  readonly entityId: Hex;
  readonly modelDigest: Hex;
  readonly metadataURI: string;
}

/** Inputs of the spot price rule (SPEC §5.1): index value, else last print, else the seller's VWAP. */
export interface SpotInputs {
  /** `latest(key).value`, 0 when nothing has been published. */
  readonly indexValue: bigint;
  /** `lastPrint(key).price`, 0 before the first print. */
  readonly lastPrintPrice: bigint;
}

export interface ChainView {
  readonly chainId: number;
  /** DeliveryOracle: the EIP-712 verifying contract of delivery reports. */
  readonly oracle: Address;
  /** Chain time estimate (unix seconds), reading the latest block at most once a second. */
  now(): Promise<bigint>;
  /** Chain time estimate without an RPC call. */
  peekNow(): bigint;
  seriesCount(): Promise<bigint>;
  getSeries(seriesId: bigint): Promise<Series>;
  /** ERC-1155 balances of `owner` for each id, in order. */
  balancesOf(owner: Address, seriesIds: readonly bigint[]): Promise<readonly bigint[]>;
  sellersOf(seriesId: bigint): Promise<readonly Address[]>;
  positionOf(seriesId: bigint, seller: Address): Promise<PositionInfo>;
  getProvider(provider: Address): Promise<ProviderInfo>;
  reportExists(seriesId: bigint, seller: Address): Promise<boolean>;
  oracleThreshold(): Promise<number>;
  isAttestor(account: Address): Promise<boolean>;
  spotInputs(indexKey: Hex): Promise<SpotInputs>;
  /** Sends DeliveryOracle.submitReport and waits for it; resolves with the transaction hash. Throws TxError. */
  submitReport(report: DeliveryReport, signatures: readonly Hex[]): Promise<Hex>;
}

export interface ViemChainViewOptions {
  readonly deployment: Deployment;
  readonly rpcUrl: string;
  /** Account that sends submitReport (needs gas); without one the view is read-only. */
  readonly submitter?: LocalAccount;
  readonly pollingIntervalMs?: number;
}

export function createPublic(deployment: Deployment, rpcUrl: string, pollingIntervalMs = 1_000): PublicClient {
  return createPublicClient({
    chain: chainForDeployment(deployment, rpcUrl),
    transport: http(rpcUrl, { batch: { batchSize: 100, wait: 5 }, retryCount: 2, timeout: 20_000 }),
    pollingInterval: pollingIntervalMs,
  });
}

export function createViemChainView(options: ViemChainViewOptions): ChainView & { readonly client: PublicClient } {
  const { deployment, rpcUrl } = options;
  const client = createPublic(deployment, rpcUrl, options.pollingIntervalMs);
  const token = contractAddress(deployment, 'CapacityToken');
  const exchange = contractAddress(deployment, 'CapacityExchange');
  const registry = contractAddress(deployment, 'ProviderRegistry');
  const oracle = contractAddress(deployment, 'DeliveryOracle');
  const index = contractAddress(deployment, 'ComputePriceIndex');
  const clock = new ChainClock({
    readLatestTimestamp: async () => (await client.getBlock({ blockTag: 'latest' })).timestamp,
  });
  const wallet = options.submitter
    ? createWalletClient({ account: options.submitter, chain: chainForDeployment(deployment, rpcUrl), transport: http(rpcUrl) })
    : undefined;

  return {
    client,
    chainId: deployment.chainId,
    oracle,
    now: () => clock.now(),
    peekNow: () => clock.peek(),
    seriesCount: () => client.readContract({ address: token, abi: abis.CapacityToken, functionName: 'seriesCount' }),
    async getSeries(seriesId) {
      const s = await client.readContract({ address: token, abi: abis.CapacityToken, functionName: 'getSeries', args: [seriesId] });
      return {
        grade: s.grade,
        region: s.region,
        dataClass: s.dataClass,
        window: s.window,
        start: s.start,
        end: s.end,
        lotDTPM: s.lotDTPM,
        minLots: s.minLots,
        tick: s.tick,
        lotDTok: s.lotDTok,
        indexKey: s.indexKey,
      };
    },
    async balancesOf(owner, seriesIds) {
      if (seriesIds.length === 0) return [];
      return client.readContract({
        address: token,
        abi: abis.CapacityToken,
        functionName: 'balanceOfBatch',
        args: [seriesIds.map(() => owner), [...seriesIds]],
      });
    },
    sellersOf: (seriesId) => client.readContract({ address: exchange, abi: abis.CapacityExchange, functionName: 'sellersOf', args: [seriesId] }),
    async positionOf(seriesId, seller) {
      const p = await client.readContract({
        address: exchange,
        abi: abis.CapacityExchange,
        functionName: 'positionOf',
        args: [seriesId, seller],
      });
      return { lots: p.lots, notional: p.notional, settled: p.settled };
    },
    async getProvider(provider) {
      const p = await client.readContract({ address: registry, abi: abis.ProviderRegistry, functionName: 'getProvider', args: [provider] });
      return {
        kind: p.kind,
        status: p.status,
        track: p.track,
        grade: p.grade,
        region: p.region,
        dataClass: p.dataClass,
        entityId: p.entityId,
        modelDigest: p.modelDigest,
        metadataURI: p.metadataURI,
      };
    },
    async reportExists(seriesId, seller) {
      const [exists] = await client.readContract({ address: oracle, abi: abis.DeliveryOracle, functionName: 'getReport', args: [seriesId, seller] });
      return exists;
    },
    oracleThreshold: () => client.readContract({ address: oracle, abi: abis.DeliveryOracle, functionName: 'threshold' }),
    isAttestor: (account) => client.readContract({ address: oracle, abi: abis.DeliveryOracle, functionName: 'isAttestor', args: [account] }),
    async spotInputs(indexKey) {
      const [point, last] = await Promise.all([
        client.readContract({ address: index, abi: abis.ComputePriceIndex, functionName: 'latest', args: [indexKey] }),
        client.readContract({ address: index, abi: abis.ComputePriceIndex, functionName: 'lastPrint', args: [indexKey] }),
      ]);
      return { indexValue: point.value, lastPrintPrice: last[0] };
    },
    async submitReport(report, signatures) {
      if (!wallet || !options.submitter) throw new TxError('submitReport failed: no submitter account configured');
      const args = [
        {
          seriesId: report.seriesId,
          seller: report.seller,
          deliveredBps: report.deliveredBps,
          spotPrice: report.spotPrice,
          servedDTok: report.servedDTok,
          evidenceHash: report.evidenceHash,
        },
        [...signatures],
      ] as const;
      const action = `submitReport(${report.seriesId}, ${report.seller})`;
      let hash: Hex | undefined;
      try {
        const { request } = await client.simulateContract({
          account: options.submitter,
          address: oracle,
          abi: abis.DeliveryOracle,
          functionName: 'submitReport',
          args,
        });
        hash = await wallet.writeContract(request);
        const receipt = await client.waitForTransactionReceipt({ hash });
        if (receipt.status !== 'success') throw new TxError(`${action} reverted in ${hash}`, { hash });
        clock.observe((await client.getBlock({ blockNumber: receipt.blockNumber })).timestamp);
        return hash;
      } catch (error) {
        throw toTxError(error, action, hash);
      }
    },
  };
}
