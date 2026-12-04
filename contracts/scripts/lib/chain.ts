/**
 * RPC plumbing shared by deploy.ts, seed.ts and fuji-keeper.ts: clients for one chain, a transaction
 * helper that confirms every write and names the custom error of a revert, and time travel on local
 * Hardhat nodes.
 */
import {
  BaseError,
  ContractFunctionRevertedError,
  TransactionReceiptNotFoundError,
  createPublicClient,
  createTestClient,
  createWalletClient,
  custom,
  defineChain,
  http,
  type Account,
  type Chain,
  type Hash,
  type PublicClient,
  type TestClient,
  type TransactionReceipt,
  type Transport,
  type WalletClient,
} from 'viem';
import { getChain, isLocalChain, withRpcUrl } from './sdk.js';

export type Wallet = WalletClient<Transport, Chain, Account>;
export type Reader = PublicClient<Transport, Chain>;

/** One chain as the scripts see it. */
export interface ChainContext {
  readonly chainId: number;
  /** The RPC URL, or a label for an in-process provider (tests). */
  readonly rpcUrl: string;
  readonly chain: Chain;
  /** The transport every client of this context uses. */
  readonly transport: Transport;
  readonly publicClient: Reader;
  /** 31337 or 202612: dev accounts and time travel are allowed (SDK `isLocalChain`). */
  readonly local: boolean;
  /** A wallet client for `account` on this chain (cached per address). */
  wallet(account: Account): Wallet;
  /** Transactions sent through {@link send} so far, their gas and the native fees they paid (wei). */
  readonly stats: { txs: number; gasUsed: bigint; fees: bigint };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The viem chain for `chainId` with `rpcUrl` as its RPC (a minimal definition for unknown ids). */
export function chainFor(chainId: number, rpcUrl: string): Chain {
  const isUrl = /^https?:\/\//.test(rpcUrl);
  const known = getChain(chainId);
  if (known) return isUrl ? withRpcUrl(known, rpcUrl) : known;
  return defineChain({
    id: chainId,
    name: `Chain ${chainId}`,
    nativeCurrency: { name: 'Native', symbol: 'NATIVE', decimals: 18 },
    rpcUrls: { default: { http: isUrl ? [rpcUrl] : [] } },
  });
}

/** Connects to `rpcUrl` and reads its chain id. Throws a readable error when the RPC is unreachable. */
export async function connect(rpcUrl: string): Promise<ChainContext> {
  const probe = createPublicClient({ transport: http(rpcUrl, { retryCount: 2, timeout: 20_000 }) });
  let chainId: number;
  try {
    chainId = await probe.getChainId();
  } catch (error) {
    throw new Error(`cannot reach the RPC at ${rpcUrl}: ${errorSummary(error)}. Start the chain or set the RPC URL.`);
  }
  const local = isLocalChain(chainId);
  const transport = http(rpcUrl, { batch: { batchSize: 100, wait: 0 }, retryCount: local ? 0 : 4, timeout: local ? 30_000 : 60_000 });
  return context(chainId, rpcUrl, transport);
}

/**
 * A context over an EIP-1193 provider, e.g. Hardhat's in-process network in tests (`label` stands in
 * for the RPC URL in messages).
 */
export async function connectProvider(provider: Parameters<typeof custom>[0], label: string): Promise<ChainContext> {
  const transport = custom(provider);
  const chainId = await createPublicClient({ transport }).getChainId();
  return context(chainId, label, transport);
}

function context(chainId: number, rpcUrl: string, transport: Transport): ChainContext {
  const local = isLocalChain(chainId);
  const chain = chainFor(chainId, rpcUrl);
  const pollingInterval = local ? 50 : 1_000;
  const publicClient = createPublicClient({ chain, transport, pollingInterval }) as Reader;
  const wallets = new Map<string, Wallet>();
  return {
    chainId,
    rpcUrl,
    chain,
    transport,
    publicClient,
    local,
    stats: { txs: 0, gasUsed: 0n, fees: 0n },
    wallet(account: Account): Wallet {
      const k = account.address.toLowerCase();
      let w = wallets.get(k);
      if (!w) {
        w = createWalletClient({ account, chain, transport, pollingInterval });
        wallets.set(k, w);
      }
      return w;
    },
  };
}

// ── errors ──────────────────────────────────────────────────────────────────────────────

/** The custom error a call reverted with, e.g. "InsufficientCollateral", if viem decoded one. */
export function revertName(error: unknown): string | undefined {
  if (!(error instanceof BaseError)) return undefined;
  const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
  return revert instanceof ContractFunctionRevertedError ? revert.data?.errorName : undefined;
}

/** First line of an error (viem's short message when there is one). */
export function errorSummary(error: unknown): string {
  if (error instanceof BaseError) {
    const name = revertName(error);
    const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
    const args = revert instanceof ContractFunctionRevertedError ? revert.data?.args : undefined;
    if (name) return `${name}(${(args ?? []).map((a) => String(a)).join(', ')})`;
    return error.shortMessage.split('\n')[0] ?? error.name;
  }
  if (error instanceof Error) return error.message.split('\n')[0] ?? error.name;
  return String(error);
}

/** A failed script transaction: `action` names what was being done, `errorName` the custom error. */
export class ScriptTxError extends Error {
  readonly errorName: string | undefined;
  readonly hash: Hash | undefined;
  constructor(action: string, error: unknown, hash?: Hash) {
    super(`${action} failed: ${errorSummary(error)}${hash ? ` (tx ${hash})` : ''}`, { cause: error });
    this.name = 'ScriptTxError';
    this.errorName = revertName(error);
    this.hash = hash;
  }
}

// ── transactions ────────────────────────────────────────────────────────────────────────

/**
 * Waits for the receipt of `hash` (polls quickly on local nodes, which mine on submission). On live
 * networks an RPC error while polling (rate limit, timeout, a node restart) does not end the wait: the
 * transaction is already sent, and giving up would stop a deploy or seed half-way for a hiccup.
 */
export async function waitReceipt(ctx: ChainContext, hash: Hash, timeoutMs: number = ctx.local ? 60_000 : 300_000): Promise<TransactionReceipt> {
  const deadline = Date.now() + timeoutMs;
  const pause = ctx.local ? 10 : 1_000;
  let lastError: unknown;
  for (;;) {
    try {
      return await ctx.publicClient.getTransactionReceipt({ hash });
    } catch (error) {
      if (!(error instanceof TransactionReceiptNotFoundError)) {
        if (ctx.local) throw error;
        lastError = error;
      }
    }
    if (Date.now() > deadline) {
      throw new Error(`no receipt for ${hash} after ${Math.round(timeoutMs / 1000)} s${lastError === undefined ? '' : ` (last RPC error: ${errorSummary(lastError)})`}`);
    }
    await sleep(pause);
  }
}

/**
 * Sends one transaction (`submit` calls writeContract / deployContract / sendTransaction), waits for
 * its receipt and throws a ScriptTxError naming `action` when it cannot be sent or reverts.
 */
export async function send(ctx: ChainContext, action: string, submit: (() => Promise<Hash>)): Promise<TransactionReceipt> {
  let hash: Hash;
  for (let attempt = 1; ; attempt++) {
    try {
      hash = await submit();
      break;
    } catch (error) {
      // a public RPC behind a load balancer can hand out a nonce from a node a block behind: the
      // transaction was refused, not sent, so ask again for a fresh nonce after the nodes catch up
      if (ctx.local || attempt >= 4 || !/nonce/i.test(errorSummary(error))) throw new ScriptTxError(action, error);
      await sleep(5_000 * attempt);
    }
  }
  let receipt = await waitReceipt(ctx, hash);
  ctx.stats.txs += 1;
  ctx.stats.gasUsed += receipt.gasUsed;
  ctx.stats.fees += receipt.gasUsed * (receipt.effectiveGasPrice ?? 0n);
  if (receipt.status !== 'success' && !ctx.local) {
    // a public RPC behind a load balancer can estimate on a node that has not seen the previous block yet;
    // a reverted transaction changed nothing, so send it once more after the nodes catch up
    await sleep(10_000);
    for (let attempt = 1; ; attempt++) {
      try {
        hash = await submit();
        break;
      } catch (error) {
        if (attempt >= 4 || !/nonce/i.test(errorSummary(error))) throw new ScriptTxError(action, error);
        await sleep(5_000 * attempt);
      }
    }
    receipt = await waitReceipt(ctx, hash);
    ctx.stats.txs += 1;
    ctx.stats.gasUsed += receipt.gasUsed;
    ctx.stats.fees += receipt.gasUsed * (receipt.effectiveGasPrice ?? 0n);
  }
  if (receipt.status !== 'success') throw new ScriptTxError(action, new Error('reverted on chain'), hash);
  return receipt;
}

// ── time ────────────────────────────────────────────────────────────────────────────────

/** Timestamp of the latest block. */
export async function chainNow(ctx: ChainContext): Promise<bigint> {
  return (await ctx.publicClient.getBlock({ blockTag: 'latest' })).timestamp;
}

/** Time travel on a local Hardhat node. */
export interface TimeMachine {
  /** Mines a block at exactly `timestamp` (must be later than the latest block). */
  mineAt(timestamp: bigint): Promise<void>;
  /** Moves the clock forward by `seconds` and mines a block. */
  advance(seconds: bigint): Promise<void>;
}

/** A TimeMachine for a local chain; throws when the node does not support Hardhat's evm_* methods. */
export async function timeMachine(ctx: ChainContext): Promise<TimeMachine> {
  if (!ctx.local) throw new Error(`chain ${ctx.chainId} is not a local devnet: time travel is only available on 31337 / 202612`);
  const test: TestClient = createTestClient({ chain: ctx.chain, mode: 'hardhat', transport: ctx.transport });
  try {
    await test.request({ method: 'evm_increaseTime', params: [0] } as never);
  } catch (error) {
    throw new Error(`the node at ${ctx.rpcUrl} does not support evm_increaseTime (${errorSummary(error)}); use a Hardhat node or seed with --live`);
  }
  return {
    async mineAt(timestamp) {
      const now = await chainNow(ctx);
      if (timestamp <= now) throw new Error(`cannot move the clock back: ${timestamp} ≤ latest block ${now}`);
      await test.setNextBlockTimestamp({ timestamp });
      await test.mine({ blocks: 1 });
    },
    async advance(seconds) {
      await test.increaseTime({ seconds: Number(seconds) });
      await test.mine({ blocks: 1 });
    },
  };
}
