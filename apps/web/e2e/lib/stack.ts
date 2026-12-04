/**
 * What a browser journey knows about the local stack it runs against: `pnpm e2e` writes
 * <run dir>/stack.json (scripts/lib/stack.ts) and passes its path in TNE_STACK_FILE. Chain state is read
 * (and, where the app has no screen for it, written) with viem against the stack's own RPC, and time
 * moves through the keeper's dev server. Ids are always discovered here, never assumed: the seed
 * changes.
 */
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, getAddress, http, type Address, type Hex } from 'viem';
import { capacityExchangeAbi, capacityTokenAbi, commitmentDeskAbi, contractAddress, type Deployment, DEV_ACCOUNTS, devAccount, parseDeployment, seriesName, seriesTicker, Side, Source } from '@tne/sdk';

/** The part of stack.json the journeys read. */
interface StackFile {
  readonly chainId: number;
  readonly urls: { readonly coreRpc: string; readonly gateway: string; readonly keeper: string; readonly web?: string };
  readonly deploymentFiles: readonly string[];
  readonly nodes: readonly { readonly index: number; readonly name: string; readonly address: string }[];
}

export interface StackInfo {
  readonly chainId: number;
  readonly rpc: string;
  readonly gateway: string;
  readonly keeper: string;
  readonly web: string;
  readonly deployment: Deployment;
  /** Providers a node serves: buyers of their units get answers from the gateway. */
  readonly servedProviders: ReadonlySet<string>;
}

let cached: StackInfo | undefined;

/** The stack of TNE_STACK_FILE. */
export function stack(): StackInfo {
  if (cached) return cached;
  const file = process.env['TNE_STACK_FILE'];
  if (!file) throw new Error('TNE_STACK_FILE is not set: run the journeys with `pnpm e2e`, which starts the stack and sets it');
  const s = JSON.parse(readFileSync(file, 'utf8')) as StackFile;
  const deploymentFile = s.deploymentFiles[0];
  if (!deploymentFile || !s.urls.web) throw new Error(`${file} names no deployment or web app`);
  cached = {
    chainId: s.chainId,
    rpc: s.urls.coreRpc,
    gateway: s.urls.gateway,
    keeper: s.urls.keeper,
    web: s.urls.web,
    deployment: parseDeployment(JSON.parse(readFileSync(deploymentFile, 'utf8')) as unknown, deploymentFile),
    servedProviders: new Set(s.nodes.map((n) => n.address.toLowerCase())),
  };
  return cached;
}

export const client = (): ReturnType<typeof createPublicClient> => createPublicClient({ transport: http(stack().rpc, { batch: true }) });

/** A wallet signing with the local key of demo account `index` (public test mnemonic). */
export function devWallet(index: number): ReturnType<typeof createWalletClient> {
  const account = devAccount(index);
  return createWalletClient({ account, transport: http(stack().rpc) });
}

/** A demo account by its fictional name (SPEC §9). */
export function persona(name: string): { readonly index: number; readonly name: string; readonly address: Address } {
  const info = DEV_ACCOUNTS.find((a) => a.name === name);
  if (!info) throw new Error(`no demo account is called ${JSON.stringify(name)}`);
  return { index: info.index, name: info.name, address: devAccount(info.index).address };
}

export const address = (name: Parameters<typeof contractAddress>[1]): Address => contractAddress(stack().deployment, name);

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Polls `probe` until it gives a value other than undefined; fails with `what` after `timeoutMs`. */
export async function eventually<T>(what: string, probe: () => Promise<T | undefined>, timeoutMs = 60_000, intervalMs = 500): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    try {
      const v = await probe();
      if (v !== undefined) return v;
    } catch (error) {
      last = error;
    }
    if (Date.now() > deadline) throw new Error(`timed out after ${Math.round(timeoutMs / 1000)} s waiting for ${what}${last instanceof Error ? ` (last error: ${last.message})` : ''}`);
    await sleep(intervalMs);
  }
}

/** Timestamp of the latest block. */
export async function chainNow(): Promise<bigint> {
  return (await client().getBlock({ blockTag: 'latest' })).timestamp;
}

/** Moves chain time forward through the keeper's dev server and waits for the keeper's tick. */
export async function advance(seconds: number): Promise<void> {
  const res = await fetch(`${stack().keeper}/dev/advance`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ seconds, wait: true }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`POST /dev/advance answered ${res.status}: ${await res.text()}`);
}

export interface SeriesView {
  readonly id: bigint;
  readonly ticker: string;
  /** The plain name the app shows (and names the series' links by): `@tne/sdk` seriesName(...).full. */
  readonly name: string;
  readonly start: bigint;
  readonly end: bigint;
  readonly window: number;
  readonly grade: number;
  readonly region: number;
  readonly dataClass: number;
  readonly label: string;
}

/** Every listed series. */
export async function allSeries(): Promise<SeriesView[]> {
  const c = client();
  const token = address('CapacityToken');
  const count = await c.readContract({ address: token, abi: capacityTokenAbi, functionName: 'seriesCount' });
  return Promise.all(
    Array.from({ length: Number(count) }, async (_, i) => {
      const id = BigInt(i + 1);
      const s = await c.readContract({ address: token, abi: capacityTokenAbi, functionName: 'getSeries', args: [id] });
      const terms = { grade: Number(s.grade), region: Number(s.region), dataClass: Number(s.dataClass), window: Number(s.window), start: BigInt(s.start) };
      const ticker = seriesTicker(terms as Parameters<typeof seriesTicker>[0]);
      return { id, ticker, name: seriesName({ ...terms, end: BigInt(s.end) }).full, start: BigInt(s.start), end: BigInt(s.end), window: terms.window, grade: terms.grade, region: terms.region, dataClass: terms.dataClass, label: ticker.split('.').slice(0, 4).join('.') };
    }),
  );
}

export interface AskView {
  readonly id: bigint;
  readonly maker: Address;
  readonly price: bigint;
  readonly remaining: bigint;
}

/** The resting primary asks of a series, cheapest first. */
export async function primaryAsks(seriesId: bigint): Promise<AskView[]> {
  const c = client();
  const exchange = address('CapacityExchange');
  const ids = await c.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'activeOrderIds', args: [seriesId] });
  const orders = await Promise.all(
    ids.map(async (id) => ({ id, o: await c.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'getOrder', args: [id] }) })),
  );
  return orders
    .filter(({ o }) => o.active && Number(o.side) === Side.Ask && Number(o.source) === Source.Primary && BigInt(o.remaining) > 0n)
    .map(({ id, o }) => ({ id, maker: getAddress(o.maker), price: BigInt(o.price), remaining: BigInt(o.remaining) }))
    .sort((a, b) => (a.price < b.price ? -1 : a.price > b.price ? 1 : 0));
}

/** Units of `seriesId` that `owner` holds. */
export async function unitsOf(owner: Address, seriesId: bigint): Promise<bigint> {
  return client().readContract({ address: address('CapacityToken'), abi: capacityTokenAbi, functionName: 'balanceOf', args: [owner, seriesId] });
}

/** Settlement-token balance of `owner`. */
export async function usdcOf(owner: Address): Promise<bigint> {
  const erc20 = [{ type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'a', type: 'address' }], outputs: [{ type: 'uint256' }] }] as const;
  return client().readContract({ address: address('USDC'), abi: erc20, functionName: 'balanceOf', args: [owner] });
}

/** The state of every desk slice (CommitmentDesk SliceState numbers), by id. */
export async function sliceStates(): Promise<Map<bigint, number>> {
  const c = client();
  const desk = address('CommitmentDesk');
  const count = await c.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'sliceCount' });
  const out = new Map<bigint, number>();
  await Promise.all(
    Array.from({ length: Number(count) }, async (_, i) => {
      const id = BigInt(i + 1);
      const s = await c.readContract({ address: desk, abi: commitmentDeskAbi, functionName: 'getSlice', args: [id] });
      out.set(id, Number(s.state));
    }),
  );
  return out;
}

/** Sends a contract call as demo account `index` and waits for it to succeed. */
export async function sendAs(index: number, request: { readonly address: Address; readonly abi: readonly unknown[]; readonly functionName: string; readonly args: readonly unknown[] }): Promise<Hex> {
  const wallet = devWallet(index);
  const c = client();
  const { request: simulated } = await c.simulateContract({ ...request, account: wallet.account! } as never);
  const hash = await wallet.writeContract(simulated as never);
  const receipt = await c.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`${request.functionName} reverted (tx ${hash})`);
  return hash;
}
