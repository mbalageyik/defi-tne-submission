/**
 * Chain metadata next to a deployment record (`Deployment.chain`, see src/deployments/schema.ts): the name,
 * gas token, RPC URLs, Multicall3 and Avalanche L1 IDs of a chain the SDK does not define, plus the
 * record's block explorer. With it the SDK (`deploymentChain`, `listDeploymentChains`), the services and
 * the web app treat the chain as a network of their own: our Avalanche L1 on Fuji appears once its record
 * is committed. The deploy-l1 workflow runs `set` right after deploying; `list` and `rpc` read records back.
 *
 *   tsx scripts/chain-meta.ts set --chain-id 20261205 --name "T&E Compute L1 (Fuji)" --symbol TNEG \
 *       --rpc https://…/ext/bc/<blockchainId>/rpc [--currency-name "T&E Gas"] [--explorer <url> | --explorer ""] \
 *       [--subnet-id <CB58>] [--blockchain-id <CB58>] [--network fuji|mainnet] \
 *       [--multicall3 <address> | --detect-multicall3] [--dir <records>] [--contracts-dir <records by network>]
 *   tsx scripts/chain-meta.ts check <the options of set> [--force]   sends nothing: checks the options, that the
 *                                                                    RPC serves the chain id, and whether a deploy
 *                                                                    is due (writes deploy=true|false to GITHUB_OUTPUT)
 *   tsx scripts/chain-meta.ts list [--dir <records>]                 one JSON line per described chain
 *   tsx scripts/chain-meta.ts rpc --chain-id <id> [--dir <records>]  the chain's first http(s) RPC URL
 *
 * `set` keeps every other field of the record as it is, refuses chains the SDK defines (31337, 43113,
 * 202612) and validates the result against the SPEC §5 schema before writing. Optional values left out
 * (or empty) keep what the record already says; `--explorer ""` clears the explorer. `--detect-multicall3`
 * asks the RPC (which must serve the chain id) whether Multicall3 is at its canonical address, as the
 * Builder Console's genesis can preinstall it.
 * The record is also mirrored to contracts/deployments/<network>.json, as the deploy script writes it
 * (only with the default `--dir`, or with `--contracts-dir`). Relative paths are taken from the directory
 * the command was started in (pnpm's INIT_CWD).
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, getAddress, http, isAddress, type Address } from 'viem';
import { getChain } from '../src/chains.js';
import { CB58_ID_RE, NATIVE_SYMBOL_RE, parseDeployment, type DeploymentChain } from '../src/deployments/schema.js';
import { DEFAULT_DEPLOYMENTS_DIR, readDeploymentFiles } from './gen-deployments.js';

const SDK_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_CONTRACTS_DEPLOYMENTS_DIR = resolve(SDK_ROOT, '..', '..', 'contracts', 'deployments');
/** Multicall3's address on every chain that has it (the Builder Console preinstalls it there). */
export const MULTICALL3_ADDRESS: Address = '0xcA11bde05977b3631167028862bE2a173976CA11';

export class ChainMetaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChainMetaError';
  }
}

export interface ChainMetaInput {
  readonly chainId: number;
  readonly name: string;
  readonly symbol: string;
  /** Gas token name; default: the symbol. */
  readonly currencyName?: string;
  readonly rpcUrls: readonly string[];
  /** undefined keeps the record's explorer, null clears it. */
  readonly explorer?: string | null;
  readonly subnetId?: string;
  readonly blockchainId?: string;
  /** Default fuji (a test network). */
  readonly network?: 'fuji' | 'mainnet';
  /** undefined keeps the recorded one, null records none (the chain was asked and has none). */
  readonly multicall3?: Address | null;
}

/** Checks the input the way the record's schema will, naming the option at fault. */
export function checkChainMetaInput(input: ChainMetaInput): void {
  const fail = (what: string): never => {
    throw new ChainMetaError(what);
  };
  if (!Number.isSafeInteger(input.chainId) || input.chainId < 1 || input.chainId > 0xffffffff) fail(`--chain-id must be an integer from 1 to ${0xffffffff}`);
  if (getChain(input.chainId)) fail(`chain ${input.chainId} is one the SDK defines itself (src/chains.ts); chain metadata is for other chains`);
  const name = input.name.trim();
  if (name.length === 0 || name.length > 64) fail('--name must be 1 to 64 characters');
  if (!NATIVE_SYMBOL_RE.test(input.symbol)) fail('--symbol must be 1 to 10 letters or digits');
  if (input.currencyName !== undefined && input.currencyName.trim() === '') fail('--currency-name must not be empty');
  if (input.rpcUrls.length === 0) fail('give the RPC URL with --rpc');
  for (const u of input.rpcUrls) if (!/^(https?|wss?):\/\/[^\s]+$/.test(u)) fail(`--rpc ${JSON.stringify(u)} is not an http(s) or ws(s) URL`);
  if (!input.rpcUrls.some((u) => /^https?:\/\//.test(u))) fail('--rpc needs at least one http(s) URL');
  if (input.explorer !== undefined && input.explorer !== null && !/^https?:\/\/[^\s]+$/.test(input.explorer)) fail('--explorer must be an http(s) URL (or empty)');
  if (input.subnetId !== undefined && !CB58_ID_RE.test(input.subnetId)) fail('--subnet-id must be a CB58 ID, as the Builder Console shows it');
  if (input.blockchainId !== undefined && !CB58_ID_RE.test(input.blockchainId)) fail('--blockchain-id must be a CB58 ID, as the Builder Console shows it');
  if (input.multicall3 !== undefined && input.multicall3 !== null && !isAddress(input.multicall3, { strict: false })) fail('--multicall3 must be an address');
}

/** The `chain` section for `input`. */
export function chainSection(input: ChainMetaInput): DeploymentChain {
  checkChainMetaInput(input);
  const network = input.network ?? 'fuji';
  return {
    name: input.name.trim(),
    nativeCurrency: { name: (input.currencyName ?? input.symbol).trim(), symbol: input.symbol, decimals: 18 },
    rpcUrls: [...input.rpcUrls],
    testnet: network !== 'mainnet',
    ...(input.multicall3 !== undefined && input.multicall3 !== null ? { multicall3: getAddress(input.multicall3) } : {}),
    avalanche: {
      network,
      ...(input.subnetId !== undefined ? { subnetId: input.subnetId } : {}),
      ...(input.blockchainId !== undefined ? { blockchainId: input.blockchainId } : {}),
    },
  };
}

/**
 * `raw` (a parsed record file) with `chain` (and `explorer`, when given) set; every other field keeps its
 * value and place. Optional values `input` leaves out (gas token name, subnet and blockchain IDs, Multicall3)
 * keep what the record already says, so running `set` again with only the required options changes nothing
 * else. Throws a ChainMetaError when the record is for another chain or the result is invalid.
 */
export function withChainMeta(raw: unknown, input: ChainMetaInput, source = 'record'): Record<string, unknown> {
  const doc = parseDeployment(raw, source);
  if (doc.chainId !== input.chainId) throw new ChainMetaError(`${source} is for chain ${doc.chainId}, not ${input.chainId}`);
  const was = doc.chain;
  const keep = {
    ...(input.currencyName === undefined && was ? { currencyName: was.nativeCurrency.name } : {}),
    ...(input.subnetId === undefined && was?.avalanche?.subnetId !== undefined ? { subnetId: was.avalanche.subnetId } : {}),
    ...(input.blockchainId === undefined && was?.avalanche?.blockchainId !== undefined ? { blockchainId: was.avalanche.blockchainId } : {}),
    ...(input.multicall3 === undefined && was?.multicall3 !== undefined ? { multicall3: was.multicall3 } : {}),
  };
  const chain = chainSection({ ...input, ...keep });
  const next: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  if (input.explorer !== undefined) next['explorer'] = input.explorer === null ? null : input.explorer.replace(/\/+$/, '');
  delete next['chain'];
  next['chain'] = JSON.parse(JSON.stringify(chain)) as unknown;
  parseDeployment(next, source); // what is written stays valid
  return next;
}

function writeJsonAtomic(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, file);
}

export interface SetChainMetaOptions {
  /** Directory of <chainId>.json records (default packages/sdk/deployments). */
  readonly dir?: string;
  /** Directory of <network>.json copies (default contracts/deployments with the default `dir`, else none). */
  readonly contractsDir?: string | null;
}

/** Writes the chain metadata into the record of `input.chainId` (and its contracts/deployments copy); resolves to the files written. */
export function setChainMeta(input: ChainMetaInput, options: SetChainMetaOptions = {}): string[] {
  const dir = options.dir ?? DEFAULT_DEPLOYMENTS_DIR;
  const contractsDir = options.contractsDir !== undefined ? options.contractsDir : options.dir === undefined ? DEFAULT_CONTRACTS_DEPLOYMENTS_DIR : null;
  const file = join(dir, `${input.chainId}.json`);
  if (!existsSync(file)) throw new ChainMetaError(`no deployment record for chain ${input.chainId} at ${file}: deploy first`);
  const next = withChainMeta(JSON.parse(readFileSync(file, 'utf8')) as unknown, input, `${input.chainId}.json`);
  writeJsonAtomic(file, next);
  const written = [file];
  if (contractsDir) {
    const copy = join(contractsDir, `${String(next['network'])}.json`);
    writeJsonAtomic(copy, next);
    written.push(copy);
  }
  return written;
}

/** Whether Multicall3 has code at its canonical address on the chain at `rpcUrl`; throws when the RPC serves another chain. */
export async function detectMulticall3(rpcUrl: string, chainId: number): Promise<boolean> {
  const client = createPublicClient({ transport: http(rpcUrl, { retryCount: 2, timeout: 20_000 }) });
  const served = await client.getChainId();
  if (served !== chainId) throw new ChainMetaError(`the RPC at ${rpcUrl} serves chain ${served}, not ${chainId}`);
  const code = await client.getCode({ address: MULTICALL3_ADDRESS });
  return code !== undefined && code !== '0x';
}

export interface ChainCheck {
  readonly chainId: number;
  /** Latest block of the chain at the RPC. */
  readonly blockNumber: bigint;
  readonly multicall3: boolean;
  /** A deploy is due: no record of the chain yet, or `force`. */
  readonly deploy: boolean;
  /** The existing record (its exchange has code on the chain), when there is one and no deploy is due. */
  readonly record?: string;
}

/**
 * Before a deploy, sending nothing: the RPC answers and serves `input.chainId`, and either no record of the
 * chain exists (or `force`), so a deploy is due, or the recorded CapacityExchange has code there, so the
 * record is still good. A record whose contracts the chain does not have (the L1 was created again with the
 * same chain id) is refused: only `force` replaces it.
 */
export async function checkChain(input: ChainMetaInput, options: { readonly dir?: string; readonly force?: boolean } = {}): Promise<ChainCheck> {
  checkChainMetaInput(input);
  const rpc = input.rpcUrls.find((u) => /^https?:\/\//.test(u))!;
  const client = createPublicClient({ transport: http(rpc, { retryCount: 2, timeout: 20_000 }) });
  let served: number;
  let blockNumber: bigint;
  try {
    [served, blockNumber] = await Promise.all([client.getChainId(), client.getBlockNumber()]);
  } catch (error) {
    throw new ChainMetaError(`cannot reach the RPC at ${rpc} (${(error as Error).message.split('\n')[0]}): check the URL, and that the L1's node is running`);
  }
  if (served !== input.chainId) throw new ChainMetaError(`the RPC at ${rpc} serves chain ${served}, not ${input.chainId}: check the RPC URL and the chain id`);
  const hasCode = async (address: Address): Promise<boolean> => {
    const code = await client.getCode({ address });
    return code !== undefined && code !== '0x';
  };
  const multicall3 = await hasCode(MULTICALL3_ADDRESS);
  const file = join(options.dir ?? DEFAULT_DEPLOYMENTS_DIR, `${input.chainId}.json`);
  if (options.force || !existsSync(file)) return { chainId: input.chainId, blockNumber, multicall3, deploy: true };
  const doc = parseDeployment(JSON.parse(readFileSync(file, 'utf8')) as unknown, `${input.chainId}.json`);
  const exchange = doc.contracts.CapacityExchange;
  if (!exchange || !(await hasCode(exchange))) {
    throw new ChainMetaError(
      `${relative(process.cwd(), file) || file} records a deployment whose CapacityExchange (${exchange ?? 'none'}) has no code on chain ${input.chainId}: ` +
        'was the L1 created again with the same chain id? Run with force to deploy anew and replace the record',
    );
  }
  return { chainId: input.chainId, blockNumber, multicall3, deploy: false, record: file };
}

export interface DescribedChain {
  readonly chainId: number;
  readonly name: string;
  readonly symbol: string;
  readonly rpc: string;
  readonly explorer: string | null;
}

/** The records in `dir` that describe their chain, ascending by chain id. */
export function listDescribedChains(dir: string = DEFAULT_DEPLOYMENTS_DIR): DescribedChain[] {
  return readDeploymentFiles(dir).flatMap((f) => {
    const d = parseDeployment(JSON.parse(readFileSync(f.path, 'utf8')) as unknown, relative(process.cwd(), f.path));
    const rpc = d.chain?.rpcUrls.find((u) => /^https?:\/\//.test(u));
    if (!d.chain || !rpc) return [];
    return [{ chainId: d.chainId, name: d.chain.name, symbol: d.chain.nativeCurrency.symbol, rpc, explorer: d.explorer }];
  });
}

// ── CLI ─────────────────────────────────────────────────────────────────────────────────

const VALUE_OPTIONS = [
  'chain-id',
  'name',
  'symbol',
  'currency-name',
  'rpc',
  'explorer',
  'subnet-id',
  'blockchain-id',
  'network',
  'multicall3',
  'dir',
  'contracts-dir',
] as const;
const FLAG_OPTIONS = ['detect-multicall3', 'force'] as const;

type ValueOption = (typeof VALUE_OPTIONS)[number];

export interface ParsedArgs {
  readonly command: string | undefined;
  readonly values: Partial<Record<ValueOption, string[]>>;
  readonly flags: ReadonlySet<string>;
}

/** `set|list|rpc` and `--option value` / `--option=value` pairs (repeatable); a lone `--` is skipped. */
export function parseArgs(argv: readonly string[]): ParsedArgs {
  const values: Partial<Record<ValueOption, string[]>> = {};
  const flags = new Set<string>();
  let command: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--') continue;
    if (!a.startsWith('--')) {
      if (command !== undefined) throw new ChainMetaError(`unexpected argument ${JSON.stringify(a)}`);
      command = a;
      continue;
    }
    const eq = a.indexOf('=');
    const name = eq >= 0 ? a.slice(2, eq) : a.slice(2);
    if ((FLAG_OPTIONS as readonly string[]).includes(name)) {
      flags.add(name);
      continue;
    }
    if (!(VALUE_OPTIONS as readonly string[]).includes(name)) throw new ChainMetaError(`unknown option --${name}`);
    const value = eq >= 0 ? a.slice(eq + 1) : argv[++i];
    if (value === undefined) throw new ChainMetaError(`--${name} needs a value`);
    (values[name as ValueOption] ??= []).push(value);
  }
  return { command, values, flags };
}

const base = (): string => process.env['INIT_CWD'] ?? process.cwd();
/** A path as the caller sees it: relative to where the command started, unless that climbs out of it. */
const shown = (file: string): string => {
  const r = relative(base(), file);
  return r === '' || r.startsWith('..') ? file : r;
};
const one = (p: ParsedArgs, name: ValueOption): string | undefined => p.values[name]?.at(-1);
const nonEmpty = (p: ParsedArgs, name: ValueOption): string | undefined => {
  const v = one(p, name)?.trim();
  return v === undefined || v === '' ? undefined : v;
};

/** The `set` input from parsed arguments (empty optional values count as absent, except `--explorer ""`, which clears). */
export function inputFromArgs(p: ParsedArgs): ChainMetaInput {
  const chainIdText = nonEmpty(p, 'chain-id');
  if (chainIdText === undefined) throw new ChainMetaError('give the chain id with --chain-id');
  const chainId = /^\d+$/.test(chainIdText) ? Number(chainIdText) : Number.NaN;
  const name = one(p, 'name');
  if (name === undefined) throw new ChainMetaError('give the network name with --name');
  const symbol = nonEmpty(p, 'symbol');
  if (symbol === undefined) throw new ChainMetaError('give the gas token symbol with --symbol');
  const rpcUrls = (p.values.rpc ?? []).flatMap((v) => v.split(',')).map((v) => v.trim()).filter((v) => v !== '');
  const explorerRaw = one(p, 'explorer');
  const network = nonEmpty(p, 'network');
  if (network !== undefined && network !== 'fuji' && network !== 'mainnet') throw new ChainMetaError('--network must be fuji or mainnet');
  const currencyName = nonEmpty(p, 'currency-name');
  const subnetId = nonEmpty(p, 'subnet-id');
  const blockchainId = nonEmpty(p, 'blockchain-id');
  const multicall3 = nonEmpty(p, 'multicall3');
  const input: ChainMetaInput = {
    chainId,
    name,
    symbol,
    rpcUrls,
    ...(currencyName !== undefined ? { currencyName } : {}),
    ...(explorerRaw !== undefined ? { explorer: explorerRaw.trim() === '' ? null : explorerRaw.trim() } : {}),
    ...(subnetId !== undefined ? { subnetId } : {}),
    ...(blockchainId !== undefined ? { blockchainId } : {}),
    ...(network !== undefined ? { network } : {}),
    ...(multicall3 !== undefined ? { multicall3: multicall3 as Address } : {}),
  };
  checkChainMetaInput(input);
  return input;
}

async function main(argv: readonly string[]): Promise<void> {
  const p = parseArgs(argv);
  const dirArg = nonEmpty(p, 'dir');
  const dir = dirArg !== undefined ? resolve(base(), dirArg) : undefined;
  switch (p.command) {
    case 'set': {
      let input = inputFromArgs(p);
      if (p.flags.has('detect-multicall3') && input.multicall3 === undefined) {
        const rpc = input.rpcUrls.find((u) => /^https?:\/\//.test(u))!;
        try {
          const found = await detectMulticall3(rpc, input.chainId);
          input = { ...input, multicall3: found ? MULTICALL3_ADDRESS : null };
          console.log(`Multicall3 at ${MULTICALL3_ADDRESS}: ${found ? 'yes' : 'no'}`);
        } catch (error) {
          if (error instanceof ChainMetaError) throw error;
          console.warn(`could not ask ${rpc} for Multicall3 (${(error as Error).message.split('\n')[0]}); recording the chain without it`);
        }
      }
      const contractsDirArg = nonEmpty(p, 'contracts-dir');
      const files = setChainMeta(input, {
        ...(dir !== undefined ? { dir } : {}),
        ...(contractsDirArg !== undefined ? { contractsDir: resolve(base(), contractsDirArg) } : {}),
      });
      console.log(`chain ${input.chainId} (${input.name.trim()}, gas ${input.symbol}) recorded in ${files.map(shown).join(', ')}`);
      return;
    }
    case 'check': {
      const input = inputFromArgs(p);
      const r = await checkChain(input, { ...(dir !== undefined ? { dir } : {}), force: p.flags.has('force') });
      console.log(`chain ${r.chainId} answers at ${input.rpcUrls[0]}: block ${r.blockNumber}, Multicall3 ${r.multicall3 ? 'yes' : 'no'}`);
      console.log(
        r.deploy
          ? `deploy: yes (${p.flags.has('force') ? 'force' : 'no record of this chain yet'})`
          : `deploy: no, ${shown(r.record!)} records it and its contracts are on the chain (force deploys anew)`,
      );
      const output = process.env['GITHUB_OUTPUT'];
      if (output) appendFileSync(output, `deploy=${r.deploy}\nmulticall3=${r.multicall3}\n`);
      return;
    }
    case 'list':
      for (const c of listDescribedChains(dir)) console.log(JSON.stringify(c));
      return;
    case 'rpc': {
      const id = Number(nonEmpty(p, 'chain-id'));
      const c = listDescribedChains(dir).find((x) => x.chainId === id);
      if (!c) throw new ChainMetaError(`no record describes chain ${nonEmpty(p, 'chain-id') ?? '(give --chain-id)'}`);
      console.log(c.rpc);
      return;
    }
    default:
      throw new ChainMetaError('usage: chain-meta.ts set|check|list|rpc [options] (see the header of scripts/chain-meta.ts)');
  }
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(`chain-meta: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
