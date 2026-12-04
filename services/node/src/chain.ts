/**
 * On-chain provider actions of the node agent (SPEC §5.2): register in ProviderRegistry, deposit or
 * withdraw collateral, place primary asks, and read a status summary. Every write is simulated first
 * so a revert comes back as the contract's custom error, and the common mistakes (series already
 * started, price off the tick, below the minimum order, not eligible, no reference price or below its
 * 70% floor, not enough collateral) are checked before anything is sent, with the fix in the message.
 * Resting orders are read in pages (./orders.ts), never with the unbounded activeOrderIds.
 */
import { createPublicClient, createWalletClient, decodeEventLog, http, type Address, type Hex, type LocalAccount, type PublicClient, type WalletClient, type Chain, type Transport, type Account } from 'viem';
import {
  ProviderKind,
  ProviderStatus,
  Source,
  abis,
  assertDeploymentLive,
  chainForDeployment,
  contractAddress,
  dataClassCode,
  encodeProviderMetadata,
  formatDecimal,
  formatIsoUtc,
  formatPrice,
  formatUsd,
  gradeCode,
  isValidPrice,
  keyLabel,
  minLots as minLotsOf,
  modelDigest,
  providerEntityId,
  regionCode,
  roundToTick,
  selectDeployment,
  seriesTicker,
  toTxError,
  type Deployment,
  type ExchangeParams,
} from '@tne/sdk';
import { readDeploymentDocument } from '../../shared/env.js';
import { askCollateral, clearsPriceFloor, primaryPriceFloor } from './collateral.js';
import { exchangePager, readActiveOrderIds } from './orders.js';

/** Contracts the provider commands use. */
export const NODE_CONTRACTS = ['USDC', 'ProviderRegistry', 'CapacityToken', 'CapacityExchange'] as const;

export interface NodeChain {
  readonly deployment: Deployment;
  readonly rpcUrl: string;
  readonly account: LocalAccount;
  readonly publicClient: PublicClient;
  readonly wallet: WalletClient<Transport, Chain, Account>;
}

/** Connects to the RPC, picks the deployment of its chain and checks the contracts are there. */
export async function connectChain(options: { readonly rpcUrl: string; readonly chainId?: number | undefined; readonly deploymentsFile?: string | undefined; readonly account: LocalAccount }): Promise<NodeChain> {
  const probe = createPublicClient({ transport: http(options.rpcUrl, { retryCount: 1, timeout: 10_000 }) });
  let rpcChainId: number;
  try {
    rpcChainId = await probe.getChainId();
  } catch (error) {
    throw new Error(`cannot reach the RPC at ${options.rpcUrl}: ${(error as Error).message.split('\n')[0]}. Start the chain or pass --rpc.`);
  }
  const chainId = options.chainId ?? rpcChainId;
  const deployment = selectDeployment(chainId, readDeploymentDocument(chainId, options.deploymentsFile ? { file: options.deploymentsFile } : {}));
  const chain = chainForDeployment(deployment, options.rpcUrl);
  const publicClient = createPublicClient({ chain, transport: http(options.rpcUrl, { batch: { batchSize: 100, wait: 5 } }) }) as PublicClient;
  await assertDeploymentLive(publicClient, deployment, NODE_CONTRACTS, options.rpcUrl);
  const wallet = createWalletClient({ account: options.account, chain, transport: http(options.rpcUrl) });
  return { deployment, rpcUrl: options.rpcUrl, account: options.account, publicClient, wallet };
}

const addr = (c: NodeChain, name: string): Address => contractAddress(c.deployment, name);

async function confirm(c: NodeChain, hash: Hex, action: string): Promise<Hex> {
  const receipt = await c.publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw toTxError(new Error(`reverted in ${hash}`), action, hash);
  return hash;
}

/** Chain time: the latest block's timestamp (the next block is at least this). */
async function chainNow(c: NodeChain): Promise<bigint> {
  return (await c.publicClient.getBlock({ blockTag: 'latest' })).timestamp;
}

export interface RegisterInput {
  readonly kind: 'local' | 'datacenter';
  readonly region: number;
  readonly name: string;
  readonly model: string;
  /** sha256 weights digest (hex, optionally "sha256:"-prefixed); else derived from the model id. */
  readonly digest?: string | undefined;
  /** Entity label shared by wallets of one operator. */
  readonly entity?: string | undefined;
  readonly hardware?: string | undefined;
  readonly contact?: string | undefined;
  readonly backend?: string | undefined;
}

export async function registerProvider(c: NodeChain, input: RegisterInput): Promise<{ readonly hash: Hex; readonly entityId: Hex; readonly modelDigest: Hex; readonly metadataURI: string }> {
  const registry = addr(c, 'ProviderRegistry');
  const current = await c.publicClient.readContract({ address: registry, abi: abis.ProviderRegistry, functionName: 'getProvider', args: [c.account.address] });
  if (current.status !== ProviderStatus.None) {
    throw new Error(`${c.account.address} is already registered (status ${current.status}); the attestor qualifies it, see \`tne-node status\``);
  }
  const kind = input.kind === 'datacenter' ? ProviderKind.DataCenter : ProviderKind.Local;
  const entityId = providerEntityId(c.account.address, input.entity);
  const digest = modelDigest(input.model, input.digest);
  const metadataURI = encodeProviderMetadata({
    name: input.name,
    models: [input.model],
    ...(input.hardware ? { hardware: input.hardware } : {}),
    ...(input.contact ? { contact: input.contact } : {}),
    ...(input.backend ? { backend: input.backend } : {}),
  });
  const action = 'ProviderRegistry.register';
  try {
    const { request } = await c.publicClient.simulateContract({
      account: c.account,
      address: registry,
      abi: abis.ProviderRegistry,
      functionName: 'register',
      args: [kind, input.region, entityId, digest, metadataURI],
    });
    const hash = await c.wallet.writeContract(request);
    return { hash: await confirm(c, hash, action), entityId, modelDigest: digest, metadataURI };
  } catch (error) {
    throw toTxError(error, action);
  }
}

/** Approves the exchange for `amount` (when the allowance is short) and deposits it as collateral. */
export async function depositCollateral(c: NodeChain, amount: bigint): Promise<{ readonly approveHash?: Hex; readonly hash: Hex }> {
  if (amount <= 0n) throw new Error('amount must be positive');
  const usdc = addr(c, 'USDC');
  const exchange = addr(c, 'CapacityExchange');
  const balance = await c.publicClient.readContract({ address: usdc, abi: abis.MockUSDC, functionName: 'balanceOf', args: [c.account.address] });
  if (balance < amount) throw new Error(`the wallet holds ${formatUsd(balance)}, less than ${formatUsd(amount)} (get test USDC from the faucet on the web app)`);
  let approveHash: Hex | undefined;
  const allowance = await c.publicClient.readContract({ address: usdc, abi: abis.MockUSDC, functionName: 'allowance', args: [c.account.address, exchange] });
  if (allowance < amount) {
    try {
      const { request } = await c.publicClient.simulateContract({ account: c.account, address: usdc, abi: abis.MockUSDC, functionName: 'approve', args: [exchange, amount] });
      approveHash = await confirm(c, await c.wallet.writeContract(request), 'USDC.approve');
    } catch (error) {
      throw toTxError(error, 'USDC.approve');
    }
  }
  const action = 'CapacityExchange.depositCollateral';
  try {
    const { request } = await c.publicClient.simulateContract({ account: c.account, address: exchange, abi: abis.CapacityExchange, functionName: 'depositCollateral', args: [amount] });
    const hash = await confirm(c, await c.wallet.writeContract(request), action);
    return approveHash ? { approveHash, hash } : { hash };
  } catch (error) {
    throw toTxError(error, action);
  }
}

export async function withdrawCollateral(c: NodeChain, amount: bigint): Promise<{ readonly hash: Hex }> {
  if (amount <= 0n) throw new Error('amount must be positive');
  const exchange = addr(c, 'CapacityExchange');
  const [deposited, required] = await c.publicClient.readContract({ address: exchange, abi: abis.CapacityExchange, functionName: 'collateralOf', args: [c.account.address] });
  const free = deposited > required ? deposited - required : 0n;
  if (amount > free) {
    throw new Error(`only ${formatUsd(free)} is free (deposited ${formatUsd(deposited)}, required ${formatUsd(required)} for open notional and default exposure)`);
  }
  const action = 'CapacityExchange.withdrawCollateral';
  try {
    const { request } = await c.publicClient.simulateContract({ account: c.account, address: exchange, abi: abis.CapacityExchange, functionName: 'withdrawCollateral', args: [amount] });
    return { hash: await confirm(c, await c.wallet.writeContract(request), action) };
  } catch (error) {
    throw toTxError(error, action);
  }
}

export interface AskInput {
  readonly seriesId: bigint;
  /** $/M dTok in settlement-token base units. */
  readonly price: bigint;
  readonly lots: bigint;
}

export interface PlacedAsk {
  readonly hash: Hex;
  readonly orderId: bigint | undefined;
  readonly ticker: string;
  readonly notional: bigint;
  /** Default exposure the whole ask adds once filled, at the key's reference price now. */
  readonly exposure: bigint;
  /** Set when the deposit cannot back every lot of the ask: buyers' fills beyond it revert until a top-up. */
  readonly warning?: string;
}

/**
 * Places a primary ask after checking the conditions CapacityExchange.placeAsk enforces (and, as a
 * warning, whether the deposit also backs the default exposure of every fill a buyer can make).
 */
export async function placeAsk(c: NodeChain, input: AskInput): Promise<PlacedAsk> {
  const token = addr(c, 'CapacityToken');
  const exchange = addr(c, 'CapacityExchange');
  const registry = addr(c, 'ProviderRegistry');
  const count = await c.publicClient.readContract({ address: token, abi: abis.CapacityToken, functionName: 'seriesCount' });
  if (input.seriesId < 1n || input.seriesId > count) throw new Error(`series ${input.seriesId} does not exist (there are ${count})`);
  const s = await c.publicClient.readContract({ address: token, abi: abis.CapacityToken, functionName: 'getSeries', args: [input.seriesId] });
  const ticker = seriesTicker(s);
  const now = await chainNow(c);
  if (now >= s.start) throw new Error(`series ${input.seriesId} (${ticker}) started at ${formatIsoUtc(s.start)}; primary asks close at the start`);
  if (!isValidPrice(input.price, s.grade)) {
    throw new Error(`price ${formatPrice(input.price)} is not a multiple of the ${gradeCode(s.grade)} tick ${formatPrice(s.tick)}; e.g. ${formatPrice(roundToTick(input.price, s.grade))}`);
  }
  const min = BigInt(minLotsOf(s.window));
  if (input.lots < min) throw new Error(`the minimum order of ${ticker} is ${min} lots`);
  const eligible = await c.publicClient.readContract({
    address: registry,
    abi: abis.ProviderRegistry,
    functionName: 'isEligible',
    args: [c.account.address, s.grade, s.region, s.dataClass],
  });
  if (!eligible) {
    const p = await c.publicClient.readContract({ address: registry, abi: abis.ProviderRegistry, functionName: 'getProvider', args: [c.account.address] });
    throw new Error(
      `not eligible for ${ticker}: the registry has this provider as ${describeProvider(p)}; ` +
        `a series needs status Qualified or Deranked, grade ≤ ${gradeCode(s.grade)}, region ${regionCode(s.region)}, data class ≥ ${dataClassCode(s.dataClass)}`,
    );
  }
  const key = keyLabel(s.grade, s.region, s.dataClass);
  const [[deposited, , openNotional], openExposure, params, provider, reference] = await Promise.all([
    c.publicClient.readContract({ address: exchange, abi: abis.CapacityExchange, functionName: 'collateralOf', args: [c.account.address] }),
    c.publicClient.readContract({ address: exchange, abi: abis.CapacityExchange, functionName: 'exposureOf', args: [c.account.address] }),
    c.publicClient.readContract({ address: exchange, abi: abis.CapacityExchange, functionName: 'params' }),
    c.publicClient.readContract({ address: registry, abi: abis.ProviderRegistry, functionName: 'getProvider', args: [c.account.address] }),
    c.publicClient.readContract({ address: exchange, abi: abis.CapacityExchange, functionName: 'referencePrice', args: [s.indexKey] }),
  ]);
  if (reference === 0n) {
    throw new Error(`${key} has no reference price yet (no index value and none set by governance): the exchange refuses primary asks on it until it has one`);
  }
  if (!clearsPriceFloor(input.price, reference)) {
    throw new Error(
      `price ${formatPrice(input.price)} is below 70% of the ${key} reference price ${formatPrice(reference)}; the lowest primary price is ${formatPrice(primaryPriceFloor(reference, s.tick))}`,
    );
  }
  const a = askCollateral({ deposited, openNotional, openExposure, kind: provider.kind, params: params as ExchangeParams, price: input.price, lots: input.lots, lotDTok: s.lotDTok, reference });
  const notional = a.notional;
  const depositHint = (needed: bigint): string => `tne-node collateral deposit ${formatDecimal(((needed - deposited + 9_999n) / 10_000n) * 10_000n, { dp: 2, grouping: false })}`;
  if (deposited < a.requiredToPlace) {
    const held = openExposure > 0n ? `, open default exposure ${formatUsd(openExposure)}` : '';
    throw new Error(
      `collateral: ${formatUsd(deposited)} deposited, ${formatUsd(a.requiredToPlace)} required with this ask (notional ${formatUsd(notional)}${held}); ` +
        `run \`${depositHint(a.requiredToPlace)}\``,
    );
  }
  const warning =
    a.fillableLots < input.lots
      ? `buyers can fill ${a.fillableLots} of its ${input.lots} lots until you deposit ${formatUsd(a.requiredToFill - deposited)} more: ` +
        `each fill adds its default exposure to your requirement (${formatUsd(a.exposure)} for the whole ask at the reference price ${formatPrice(reference)}); ` +
        `run \`${depositHint(a.requiredToFill)}\``
      : undefined;
  const action = `CapacityExchange.placeAsk(${input.seriesId})`;
  try {
    const { request } = await c.publicClient.simulateContract({
      account: c.account,
      address: exchange,
      abi: abis.CapacityExchange,
      functionName: 'placeAsk',
      args: [input.seriesId, input.price, input.lots, Source.Primary],
    });
    const hash = await c.wallet.writeContract(request);
    const receipt = await c.publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`reverted in ${hash}`);
    let orderId: bigint | undefined;
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== exchange.toLowerCase()) continue;
      try {
        const ev = decodeEventLog({ abi: abis.CapacityExchange, data: log.data, topics: log.topics });
        if (ev.eventName === 'OrderPlaced') orderId = ev.args.orderId;
      } catch {
        // another event
      }
    }
    return { hash, orderId, ticker, notional, exposure: a.exposure, ...(warning ? { warning } : {}) };
  } catch (error) {
    throw toTxError(error, action);
  }
}

const STATUS_NAMES = ['None', 'Provisional', 'Qualified', 'Deranked', 'Suspended'];

function describeProvider(p: { status: number; kind: number; grade: number; region: number; dataClass: number }): string {
  if (p.status === ProviderStatus.None) return 'not registered';
  const grade = p.grade >= 1 && p.grade <= 4 ? gradeCode(p.grade) : 'ungraded';
  return `${STATUS_NAMES[p.status] ?? p.status} · ${p.kind === ProviderKind.DataCenter ? 'DataCenter' : 'Local'} · ${regionCode(p.region)} · ${grade} · ${dataClassCode(p.dataClass)}`;
}

export interface ProviderStatusReport {
  readonly address: Address;
  readonly chainId: number;
  readonly network: string;
  readonly chainTime: bigint;
  readonly nativeBalance: bigint;
  readonly usdcBalance: bigint;
  readonly usdcSymbol: string;
  readonly registry: { readonly status: string; readonly description: string; readonly metadataURI: string; readonly modelDigest: Hex; readonly entityId: Hex };
  /** collateralOf, and exposureOf: the default exposure of unsettled primary fills (part of `required`). */
  readonly collateral: { readonly deposited: bigint; readonly required: bigint; readonly openNotional: bigint; readonly exposure: bigint };
  readonly openAsks: readonly { readonly orderId: bigint; readonly seriesId: bigint; readonly ticker: string; readonly price: bigint; readonly lots: bigint; readonly remaining: bigint }[];
  readonly positions: readonly {
    readonly seriesId: bigint;
    readonly ticker: string;
    readonly lots: bigint;
    readonly notional: bigint;
    readonly start: bigint;
    readonly end: bigint;
    readonly settled: boolean;
    readonly deliveredBps: number;
  }[];
}

/** Everything `tne-node status` shows. Scans series that have not ended or are not settled. */
export async function providerStatus(c: NodeChain): Promise<ProviderStatusReport> {
  const me = c.account.address;
  const token = addr(c, 'CapacityToken');
  const exchange = addr(c, 'CapacityExchange');
  const registry = addr(c, 'ProviderRegistry');
  const usdc = addr(c, 'USDC');
  const [now, nativeBalance, usdcBalance, usdcSymbol, provider, collateral, exposure, count] = await Promise.all([
    chainNow(c),
    c.publicClient.getBalance({ address: me }),
    c.publicClient.readContract({ address: usdc, abi: abis.MockUSDC, functionName: 'balanceOf', args: [me] }),
    c.publicClient.readContract({ address: usdc, abi: abis.MockUSDC, functionName: 'symbol' }),
    c.publicClient.readContract({ address: registry, abi: abis.ProviderRegistry, functionName: 'getProvider', args: [me] }),
    c.publicClient.readContract({ address: exchange, abi: abis.CapacityExchange, functionName: 'collateralOf', args: [me] }),
    c.publicClient.readContract({ address: exchange, abi: abis.CapacityExchange, functionName: 'exposureOf', args: [me] }),
    c.publicClient.readContract({ address: token, abi: abis.CapacityToken, functionName: 'seriesCount' }),
  ]);
  const pager = exchangePager(c.publicClient, exchange);
  const ids = Array.from({ length: Number(count) }, (_, i) => BigInt(i + 1));
  const series = await Promise.all(ids.map((id) => c.publicClient.readContract({ address: token, abi: abis.CapacityToken, functionName: 'getSeries', args: [id] })));
  const openAsks: ProviderStatusReport['openAsks'][number][] = [];
  const positions: ProviderStatusReport['positions'][number][] = [];
  await Promise.all(
    ids.map(async (id, i) => {
      const s = series[i]!;
      const ticker = seriesTicker(s);
      const [sellers, orderIds] = await Promise.all([
        c.publicClient.readContract({ address: exchange, abi: abis.CapacityExchange, functionName: 'sellersOf', args: [id] }),
        now < s.end ? readActiveOrderIds(pager, id) : Promise.resolve([] as readonly bigint[]),
      ]);
      if (sellers.some((x) => x.toLowerCase() === me.toLowerCase())) {
        const p = await c.publicClient.readContract({ address: exchange, abi: abis.CapacityExchange, functionName: 'positionOf', args: [id, me] });
        if (!(p.settled && now >= s.end + 7n * 86_400n)) {
          positions.push({ seriesId: id, ticker, lots: p.lots, notional: p.notional, start: s.start, end: s.end, settled: p.settled, deliveredBps: p.deliveredBps });
        }
      }
      const orders = await Promise.all(orderIds.map((oid) => c.publicClient.readContract({ address: exchange, abi: abis.CapacityExchange, functionName: 'getOrder', args: [oid] })));
      orders.forEach((o, j) => {
        if (o.active && o.side === 0 && o.maker.toLowerCase() === me.toLowerCase()) {
          openAsks.push({ orderId: orderIds[j]!, seriesId: id, ticker, price: o.price, lots: o.lots, remaining: o.remaining });
        }
      });
    }),
  );
  openAsks.sort((a, b) => (a.orderId < b.orderId ? -1 : 1));
  positions.sort((a, b) => (a.seriesId < b.seriesId ? -1 : 1));
  return {
    address: me,
    chainId: c.deployment.chainId,
    network: c.deployment.network,
    chainTime: now,
    nativeBalance,
    usdcBalance,
    usdcSymbol,
    registry: {
      status: STATUS_NAMES[provider.status] ?? String(provider.status),
      description: describeProvider(provider),
      metadataURI: provider.metadataURI,
      modelDigest: provider.modelDigest,
      entityId: provider.entityId,
    },
    collateral: { deposited: collateral[0], required: collateral[1], openNotional: collateral[2], exposure },
    openAsks,
    positions,
  };
}
