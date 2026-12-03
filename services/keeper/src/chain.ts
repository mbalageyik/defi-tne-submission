/**
 * Everything the keeper reads from and writes to the chains, behind small interfaces so the keeper
 * loop runs against in-memory chains in tests:
 *
 *  - `CoreChain`: the chain of the exchange (CapacityToken, ComputePriceIndex, CapacityExchange,
 *    DeliveryOracle, and when deployed SettlementKeeper and IndexBroadcaster),
 *  - `MessengerEndpoint`: one (Mock)TeleporterMessenger, for the ICM relay of `multichain-local` mode,
 *  - `TimeMachine`: `evm_increaseTime` + `evm_mine` on a local chain, for the dev server.
 *
 * Writes are simulated first and throw TxError (from @tne/sdk) whose `errorName` is the decoded custom
 * error, so the keeper can tell "not yet" (e.g. PeriodNotEnded) from real failures. Time-dependent
 * simulations and views run against the pending block: on an idle local chain the latest block can be
 * hours old, while the transaction itself is mined at the current time.
 */
import {
  createPublicClient,
  createWalletClient,
  decodeAbiParameters,
  encodeAbiParameters,
  http,
  parseAbi,
  parseEventLogs,
  type Address,
  type BlockTag,
  type Chain,
  type Hex,
  type LocalAccount,
  type PublicClient,
  type TransactionReceipt,
  type WalletClient,
} from 'viem';
import { ChainClock, Roles, TxError, abis, chainForDeployment, contractAddress, toTxError, type Deployment } from '@tne/sdk';
import type { KeyProgress } from './plan.js';

export interface TxResult {
  readonly hash: Hex;
  readonly blockNumber: bigint;
}

/** CapacityToken.getSeries, the fields the keeper uses. */
export interface SeriesInfo {
  readonly grade: number;
  readonly region: number;
  readonly dataClass: number;
  readonly window: number;
  readonly start: bigint;
  readonly end: bigint;
  readonly indexKey: Hex;
}

/** CapacityExchange.seriesBook, the fields the keeper uses. */
export interface BookInfo {
  readonly sellerCount: number;
  readonly settledSellers: number;
}

export interface CreatedSeries extends TxResult {
  readonly seriesId: bigint;
}

/** A published index point (from PointPublished). */
export interface PublishedPoint extends TxResult {
  readonly value: bigint;
  readonly flags: number;
  readonly n: number;
}

/** A settled seller (from SellerSettled). */
export interface SettledSeller extends TxResult {
  readonly deliveredBps: number;
  readonly defaulted: boolean;
}

export interface SeriesSeller {
  readonly seriesId: bigint;
  readonly seller: Address;
}

/** SettlementKeeper.checkUpkeep, with performData decoded. */
export interface UpkeepCheck {
  readonly needed: boolean;
  readonly performData: Hex;
  readonly pairs: readonly SeriesSeller[];
}

/** SettlementKeeper.performUpkeep, from UpkeepPerformed, SettlementFailed and the exchange's SellerSettled. */
export interface UpkeepResult extends TxResult {
  readonly settled: number;
  readonly failed: number;
  /** Pairs settled by this transaction. */
  readonly settledPairs: readonly SeriesSeller[];
  /** Pairs whose settlement reverted, with the revert data. */
  readonly failures: readonly (SeriesSeller & { readonly reason: Hex })[];
}

export interface CoreChain {
  readonly chainId: number;
  /** Sends publish, settle, upkeep and broadcast transactions. */
  readonly keeperAddress: Address;
  /** Lists series (needs LISTER_ROLE on CapacityToken); undefined without a lister key. */
  readonly listerAddress: Address | undefined;
  /** The deployment has a SettlementKeeper. */
  readonly hasUpkeep: boolean;
  /** The deployment has an IndexBroadcaster. */
  readonly hasBroadcaster: boolean;

  /** Chain time estimate, unix seconds (the time the next block would carry). */
  now(): Promise<bigint>;
  /** Records a block timestamp seen elsewhere (after time travel), so the estimate follows at once. */
  observeTime(timestamp: bigint): void;

  /** Whether the lister account holds LISTER_ROLE. */
  listerAllowed(): Promise<boolean>;
  /** CapacityToken.seriesIdOf: 0 when no such series exists. */
  seriesIdOf(grade: number, region: number, dataClass: number, window: number, start: bigint): Promise<bigint>;
  createSeries(grade: number, region: number, dataClass: number, window: number, start: bigint, end: bigint): Promise<CreatedSeries>;

  /** ComputePriceIndex.keys: every known key. */
  indexKeys(): Promise<readonly Hex[]>;
  keyProgress(key: Hex): Promise<KeyProgress>;
  periodLength(): Promise<bigint>;
  publish(key: Hex, period: bigint): Promise<PublishedPoint>;
  /** IndexBroadcaster.broadcast: sends latest(key) to the mirror over ICM. */
  broadcast(key: Hex): Promise<TxResult>;

  seriesCount(): Promise<bigint>;
  getSeries(seriesId: bigint): Promise<SeriesInfo>;
  seriesBook(seriesId: bigint): Promise<BookInfo>;
  /** CapacityExchange.params().reportGrace, seconds. */
  reportGrace(): Promise<bigint>;
  sellersOf(seriesId: bigint): Promise<readonly Address[]>;
  sellerSettled(seriesId: bigint, seller: Address): Promise<boolean>;
  /** The DeliveryOracle holds a report for the pair. */
  reportExists(seriesId: bigint, seller: Address): Promise<boolean>;
  settleSeller(seriesId: bigint, seller: Address): Promise<SettledSeller>;
  /** SettlementKeeper.checkUpkeep(abi.encode(from, to, maxItems)). */
  checkUpkeep(fromSeriesId: bigint, toSeriesId: bigint, maxItems: number): Promise<UpkeepCheck>;
  performUpkeep(performData: Hex): Promise<UpkeepResult>;
}

/** A MessageSent event of a messenger. */
export interface SentMessage {
  readonly messageID: Hex;
  readonly destinationBlockchainID: Hex;
  readonly destination: Address;
  readonly originSender: Address;
  readonly message: Hex;
  readonly blockNumber: bigint;
  readonly logIndex: number;
}

export interface MessengerEndpoint {
  readonly chainId: number;
  /** This chain's ICM blockchain ID. */
  readonly blockchainID: Hex;
  readonly messenger: Address;
  /** First block worth scanning (the deployment block). */
  readonly startBlock: bigint;
  latestBlock(): Promise<bigint>;
  messagesSent(fromBlock: bigint, toBlock: bigint): Promise<readonly SentMessage[]>;
  /** Whether the keeper account holds RELAYER_ROLE on this messenger. */
  relayerAllowed(): Promise<boolean>;
  deliver(sourceBlockchainID: Hex, messageID: Hex, originSender: Address, destination: Address, message: Hex): Promise<TxResult>;
}

export interface TimeMachine {
  readonly chainId: number;
  /** evm_increaseTime(seconds) then evm_mine; resolves with the new block's timestamp. */
  advance(seconds: number): Promise<bigint>;
  latestTimestamp(): Promise<bigint>;
}

// ── viem implementation ──────────────────────────────────────────────────────────────────────

export function createPublic(chain: Chain, rpcUrl: string): PublicClient {
  return createPublicClient({
    chain,
    transport: http(rpcUrl, { batch: { batchSize: 100, wait: 5 }, retryCount: 2, timeout: 30_000 }),
    pollingInterval: 500,
  });
}

const NONCE_RACE = /nonce too low|nonce has already been used|replacement transaction underpriced|already known/i;

/**
 * Reverts of IndexBroadcaster.broadcast beyond the SPEC §4.7 surface, so they carry a name even while
 * the SDK has the fallback ABI for the broadcaster. Entries the generated ABI also has are harmless.
 */
export const BROADCAST_ERRORS = parseAbi([
  'error NothingPublished(bytes32 key, uint64 period)',
  'error AlreadyBroadcast(bytes32 key, uint64 period, uint64 publishedAt)',
  'error DestinationNotSet()',
]);
const broadcasterAbi = [...abis.IndexBroadcaster, ...BROADCAST_ERRORS];

/**
 * Simulates, sends and confirms one transaction. A nonce race with another sender of the same
 * account (the seed script, the web app's demo accounts) is retried once.
 */
async function sendTx(
  client: PublicClient,
  wallet: WalletClient,
  action: string,
  simulate: () => Promise<{ readonly request: unknown }>,
): Promise<TransactionReceipt> {
  for (let attempt = 0; ; attempt++) {
    let hash: Hex | undefined;
    try {
      const { request } = await simulate();
      hash = await wallet.writeContract(request as Parameters<WalletClient['writeContract']>[0]);
      const receipt = await client.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') throw new TxError(`${action} reverted in ${hash}`, { hash });
      return receipt;
    } catch (error) {
      const txError = toTxError(error, action, hash);
      if (attempt === 0 && hash === undefined && NONCE_RACE.test(String((error as Error).message ?? ''))) continue;
      throw txError;
    }
  }
}

/**
 * Whether the node evaluates calls against the pending block (Hardhat, anvil). Falls back to the
 * latest block where `pending` is refused.
 */
async function pendingTag(client: PublicClient, probe: Address): Promise<BlockTag> {
  try {
    await client.getCode({ address: probe, blockTag: 'pending' });
    return 'pending';
  } catch {
    return 'latest';
  }
}

export interface ViemCoreChainOptions {
  readonly deployment: Deployment;
  readonly rpcUrl: string;
  readonly keeper: LocalAccount;
  readonly lister?: LocalAccount | undefined;
}

export async function createViemCoreChain(options: ViemCoreChainOptions): Promise<CoreChain & { readonly client: PublicClient }> {
  const { deployment, rpcUrl, keeper, lister } = options;
  const chain = chainForDeployment(deployment, rpcUrl);
  const client = createPublic(chain, rpcUrl);
  const keeperWallet = createWalletClient({ account: keeper, chain, transport: http(rpcUrl, { retryCount: 0, timeout: 60_000 }) });
  const listerWallet = lister ? createWalletClient({ account: lister, chain, transport: http(rpcUrl, { retryCount: 0, timeout: 60_000 }) }) : undefined;

  const token = contractAddress(deployment, 'CapacityToken');
  const index = contractAddress(deployment, 'ComputePriceIndex');
  const exchange = contractAddress(deployment, 'CapacityExchange');
  const oracle = contractAddress(deployment, 'DeliveryOracle');
  const upkeep = deployment.contracts['SettlementKeeper'];
  const broadcaster = deployment.contracts['IndexBroadcaster'];
  const blockTag = await pendingTag(client, token);
  const clock = new ChainClock({ readLatestTimestamp: async () => (await client.getBlock({ blockTag: 'latest' })).timestamp });
  let periodLength: bigint | undefined;

  return {
    client,
    chainId: deployment.chainId,
    keeperAddress: keeper.address,
    listerAddress: lister?.address,
    hasUpkeep: upkeep !== undefined,
    hasBroadcaster: broadcaster !== undefined,
    now: () => clock.now(),
    observeTime: (timestamp) => clock.observe(timestamp),

    async listerAllowed() {
      if (!lister) return false;
      return client.readContract({ address: token, abi: abis.CapacityToken, functionName: 'hasRole', args: [Roles.LISTER_ROLE, lister.address] });
    },
    seriesIdOf: (grade, region, dataClass, window, start) =>
      client.readContract({ address: token, abi: abis.CapacityToken, functionName: 'seriesIdOf', args: [grade, region, dataClass, window, start] }),
    async createSeries(grade, region, dataClass, window, start, end) {
      if (!lister || !listerWallet) throw new TxError('createSeries failed: no lister key configured');
      const receipt = await sendTx(client, listerWallet, `createSeries(${grade}, ${region}, ${dataClass}, ${window}, ${start})`, () =>
        client.simulateContract({
          account: lister,
          address: token,
          abi: abis.CapacityToken,
          functionName: 'createSeries',
          args: [grade, region, dataClass, window, start, end],
          blockTag,
        }),
      );
      const [created] = parseEventLogs({ abi: abis.CapacityToken, eventName: 'SeriesCreated', logs: receipt.logs });
      if (!created) throw new TxError(`createSeries: no SeriesCreated event in ${receipt.transactionHash}`, { hash: receipt.transactionHash });
      return { hash: receipt.transactionHash, blockNumber: receipt.blockNumber, seriesId: created.args.seriesId };
    },

    indexKeys: () => client.readContract({ address: index, abi: abis.ComputePriceIndex, functionName: 'keys' }),
    async keyProgress(key) {
      const info = await client.readContract({ address: index, abi: abis.ComputePriceIndex, functionName: 'keyInfo', args: [key] });
      return { key, known: info.known, nextPeriod: info.nextPeriod };
    },
    async periodLength() {
      periodLength ??= await client.readContract({ address: index, abi: abis.ComputePriceIndex, functionName: 'periodLength' });
      return periodLength;
    },
    async publish(key, period) {
      const receipt = await sendTx(client, keeperWallet, `publish(${key}, ${period})`, () =>
        client.simulateContract({ account: keeper, address: index, abi: abis.ComputePriceIndex, functionName: 'publish', args: [key, period], blockTag }),
      );
      const [point] = parseEventLogs({ abi: abis.ComputePriceIndex, eventName: 'PointPublished', logs: receipt.logs });
      if (!point) throw new TxError(`publish: no PointPublished event in ${receipt.transactionHash}`, { hash: receipt.transactionHash });
      return { hash: receipt.transactionHash, blockNumber: receipt.blockNumber, value: point.args.value, flags: point.args.flags, n: point.args.n };
    },
    async broadcast(key) {
      if (!broadcaster) throw new TxError('broadcast failed: the deployment has no IndexBroadcaster');
      const receipt = await sendTx(client, keeperWallet, `broadcast(${key})`, () =>
        client.simulateContract({ account: keeper, address: broadcaster, abi: broadcasterAbi, functionName: 'broadcast', args: [key], blockTag }),
      );
      return { hash: receipt.transactionHash, blockNumber: receipt.blockNumber };
    },

    seriesCount: () => client.readContract({ address: token, abi: abis.CapacityToken, functionName: 'seriesCount' }),
    async getSeries(seriesId) {
      const s = await client.readContract({ address: token, abi: abis.CapacityToken, functionName: 'getSeries', args: [seriesId] });
      return { grade: s.grade, region: s.region, dataClass: s.dataClass, window: s.window, start: s.start, end: s.end, indexKey: s.indexKey };
    },
    async seriesBook(seriesId) {
      const b = await client.readContract({ address: exchange, abi: abis.CapacityExchange, functionName: 'seriesBook', args: [seriesId] });
      return { sellerCount: b.sellerCount, settledSellers: b.settledSellers };
    },
    async reportGrace() {
      const p = await client.readContract({ address: exchange, abi: abis.CapacityExchange, functionName: 'params' });
      return p.reportGrace;
    },
    sellersOf: (seriesId) => client.readContract({ address: exchange, abi: abis.CapacityExchange, functionName: 'sellersOf', args: [seriesId] }),
    async sellerSettled(seriesId, seller) {
      const p = await client.readContract({ address: exchange, abi: abis.CapacityExchange, functionName: 'positionOf', args: [seriesId, seller] });
      return p.settled;
    },
    async reportExists(seriesId, seller) {
      const [exists] = await client.readContract({ address: oracle, abi: abis.DeliveryOracle, functionName: 'getReport', args: [seriesId, seller] });
      return exists;
    },
    async settleSeller(seriesId, seller) {
      const receipt = await sendTx(client, keeperWallet, `settleSeller(${seriesId}, ${seller})`, () =>
        client.simulateContract({
          account: keeper,
          address: exchange,
          abi: abis.CapacityExchange,
          functionName: 'settleSeller',
          args: [seriesId, seller],
          blockTag,
        }),
      );
      const [settled] = parseEventLogs({ abi: abis.CapacityExchange, eventName: 'SellerSettled', logs: receipt.logs });
      return {
        hash: receipt.transactionHash,
        blockNumber: receipt.blockNumber,
        deliveredBps: settled?.args.deliveredBps ?? 0,
        defaulted: settled?.args.defaulted ?? false,
      };
    },
    async checkUpkeep(fromSeriesId, toSeriesId, maxItems) {
      if (!upkeep) throw new TxError('checkUpkeep failed: the deployment has no SettlementKeeper');
      const checkData = encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }], [fromSeriesId, toSeriesId, BigInt(maxItems)]);
      const [needed, performData] = await client.readContract({
        address: upkeep,
        abi: abis.SettlementKeeper,
        functionName: 'checkUpkeep',
        args: [checkData],
        blockTag,
      });
      return { needed, performData, pairs: decodePerformData(performData) };
    },
    async performUpkeep(performData) {
      if (!upkeep) throw new TxError('performUpkeep failed: the deployment has no SettlementKeeper');
      const pairs = decodePerformData(performData).length;
      const receipt = await sendTx(client, keeperWallet, `performUpkeep(${pairs} pairs)`, () =>
        client.simulateContract({ account: keeper, address: upkeep, abi: abis.SettlementKeeper, functionName: 'performUpkeep', args: [performData], blockTag }),
      );
      const own = receipt.logs.filter((l) => l.address.toLowerCase() === upkeep.toLowerCase());
      const fromExchange = receipt.logs.filter((l) => l.address.toLowerCase() === exchange.toLowerCase());
      let settled = 0;
      let failed = 0;
      const failures: (SeriesSeller & { reason: Hex })[] = [];
      for (const e of parseEventLogs({ abi: abis.SettlementKeeper, logs: own })) {
        if (e.eventName === 'UpkeepPerformed') {
          settled = Number(e.args.settled);
          failed = Number(e.args.failed);
        } else if (e.eventName === 'SettlementFailed') {
          failures.push({ seriesId: e.args.seriesId, seller: e.args.seller, reason: e.args.reason });
        }
      }
      const settledPairs = parseEventLogs({ abi: abis.CapacityExchange, eventName: 'SellerSettled', logs: fromExchange }).map((e) => ({
        seriesId: e.args.seriesId,
        seller: e.args.seller,
      }));
      return { hash: receipt.transactionHash, blockNumber: receipt.blockNumber, settled, failed, settledPairs, failures };
    },
  };
}

/** performData = abi.encode(uint256[] seriesIds, address[] sellers), paired by position. */
export function decodePerformData(performData: Hex): SeriesSeller[] {
  const [ids, sellers] = decodeAbiParameters([{ type: 'uint256[]' }, { type: 'address[]' }], performData);
  if (ids.length !== sellers.length) throw new RangeError(`performData pairs ${ids.length} series ids with ${sellers.length} sellers`);
  return ids.map((seriesId, i) => ({ seriesId, seller: sellers[i]! }));
}

/** abi.encode(uint256[] seriesIds, address[] sellers). */
export function encodePerformData(pairs: readonly SeriesSeller[]): Hex {
  return encodeAbiParameters(
    [{ type: 'uint256[]' }, { type: 'address[]' }],
    [pairs.map((p) => p.seriesId), pairs.map((p) => p.seller)],
  );
}

export interface ViemMessengerOptions {
  readonly deployment: Deployment;
  readonly rpcUrl: string;
  /** Sends deliver transactions (needs RELAYER_ROLE on this messenger). */
  readonly relayer: LocalAccount;
}

export function createViemMessenger(options: ViemMessengerOptions): MessengerEndpoint {
  const { deployment, rpcUrl, relayer } = options;
  if (!deployment.icm) throw new TxError(`chain ${deployment.chainId} has no ICM messenger in its deployment`);
  const { messenger, blockchainID } = deployment.icm;
  const chain = chainForDeployment(deployment, rpcUrl);
  const client = createPublic(chain, rpcUrl);
  const wallet = createWalletClient({ account: relayer, chain, transport: http(rpcUrl, { retryCount: 0, timeout: 60_000 }) });
  return {
    chainId: deployment.chainId,
    blockchainID,
    messenger,
    startBlock: BigInt(deployment.blockNumber),
    latestBlock: () => client.getBlockNumber({ cacheTime: 0 }),
    async messagesSent(fromBlock, toBlock) {
      const logs = await client.getContractEvents({
        address: messenger,
        abi: abis.MockTeleporterMessenger,
        eventName: 'MessageSent',
        fromBlock,
        toBlock,
        strict: true,
      });
      return logs.map((l) => ({
        messageID: l.args.messageID,
        destinationBlockchainID: l.args.destinationBlockchainID,
        destination: l.args.destinationAddress,
        originSender: l.args.originSender,
        message: l.args.message,
        blockNumber: l.blockNumber,
        logIndex: l.logIndex,
      }));
    },
    relayerAllowed: () =>
      client.readContract({ address: messenger, abi: abis.MockTeleporterMessenger, functionName: 'hasRole', args: [Roles.RELAYER_ROLE, relayer.address] }),
    async deliver(sourceBlockchainID, messageID, originSender, destination, message) {
      const receipt = await sendTx(client, wallet, `deliver(${messageID})`, () =>
        client.simulateContract({
          account: relayer,
          address: messenger,
          abi: abis.MockTeleporterMessenger,
          functionName: 'deliver',
          args: [sourceBlockchainID, messageID, originSender, destination, message],
        }),
      );
      return { hash: receipt.transactionHash, blockNumber: receipt.blockNumber };
    },
  };
}

/** Time travel on a local Hardhat (or anvil) node. */
export function createViemTimeMachine(chainId: number, rpcUrl: string): TimeMachine {
  const transport = http(rpcUrl, { retryCount: 0, timeout: 30_000 })({});
  const latest = async (): Promise<bigint> => {
    const block = (await transport.request({ method: 'eth_getBlockByNumber', params: ['latest', false] })) as { timestamp: Hex };
    return BigInt(block.timestamp);
  };
  return {
    chainId,
    async advance(seconds) {
      await transport.request({ method: 'evm_increaseTime', params: [seconds] });
      await transport.request({ method: 'evm_mine', params: [] });
      return latest();
    },
    latestTimestamp: latest,
  };
}
