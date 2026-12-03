/**
 * Schema of `packages/sdk/deployments/<chainId>.json` (SPEC §5), written by
 * `contracts/scripts/deploy.ts`, with a validating parser. Kept free of the generated index so the
 * generator can validate files before it rewrites the index.
 */
import { getAddress, isAddress, isHex, size, type Address, type Hex } from 'viem';

export const DEPLOYMENT_MODES = ['single', 'l1', 'multichain-local'] as const;
export type DeploymentMode = (typeof DEPLOYMENT_MODES)[number];

/** Contracts of the execution chain (`single` mode, or the T&E L1 in `l1` mode). `USDC` is the settlement token. */
export const CORE_CONTRACT_NAMES = [
  'USDC',
  'ProviderRegistry',
  'CapacityToken',
  'DeliveryOracle',
  'ComputePriceIndex',
  'AssuranceVault',
  'CapacityExchange',
  'CommitmentDesk',
  'SettlementKeeper',
] as const;

/** ICM contracts (`l1` and `multichain-local` modes). The messenger itself is under `icm.messenger`. */
export const ICM_CONTRACT_NAMES = ['IndexBroadcaster', 'IndexMirror', 'SettlementTokenHome', 'SettlementTokenRemote'] as const;

export type CoreContractName = (typeof CORE_CONTRACT_NAMES)[number];
export type IcmContractName = (typeof ICM_CONTRACT_NAMES)[number];
export type DeploymentContractName = CoreContractName | IcmContractName;

/**
 * Deployed addresses by name. Which names are present depends on the mode and chain (in `l1` mode the
 * C-Chain file holds USDC, SettlementTokenHome and IndexMirror only); extra names are kept as-is.
 */
export type DeploymentContracts = { readonly [K in DeploymentContractName]?: Address } & {
  readonly [name: string]: Address | undefined;
};

export interface IcmPeer {
  readonly chainId: number;
  readonly blockchainID?: Hex;
  readonly messenger?: Address;
  readonly [key: string]: unknown;
}

export interface IcmInfo {
  /** TeleporterMessenger (or MockTeleporterMessenger) on this chain. */
  readonly messenger: Address;
  /** This chain's ICM blockchain ID. */
  readonly blockchainID: Hex;
  /** The chain on the other side of the ICM link. */
  readonly peer?: IcmPeer;
  readonly [key: string]: unknown;
}

export interface DeploymentAccounts {
  readonly treasury?: Address;
  readonly attestors?: readonly Address[];
  readonly consentAuthority?: Address;
  readonly ops?: Address;
  readonly [role: string]: Address | readonly Address[] | undefined;
}

export interface DeploymentParams {
  /** ComputePriceIndex period length, seconds. */
  readonly indexPeriod?: number;
  /** CapacityExchange report grace, seconds. */
  readonly reportGrace?: number;
  readonly [name: string]: number | string | boolean | undefined;
}

/** Avalanche identity of a chain that is an Avalanche L1 (CB58 IDs, as the P-Chain and the Builder Console show them). */
export interface AvalancheL1Info {
  /** The Avalanche network the L1 is registered on. */
  readonly network?: 'fuji' | 'mainnet';
  readonly subnetId?: string;
  readonly blockchainId?: string;
}

/**
 * The chain itself, for a chain the SDK does not define (`chains.ts`): our Avalanche L1 on Fuji, recorded
 * next to its deployment by the deploy-l1 workflow (`scripts/chain-meta.ts`). The SDK and the web app
 * turn it into a viem chain (`deploymentChain`), so the network appears without a code change. The block
 * explorer is the document's `explorer`.
 */
export interface DeploymentChain {
  /** Display name, e.g. "T&E Compute L1 (Fuji)". */
  readonly name: string;
  /** The gas token. */
  readonly nativeCurrency: { readonly name: string; readonly symbol: string; readonly decimals: number };
  /** Public JSON-RPC URLs (http(s) or ws(s)); the first http(s) one is the default. */
  readonly rpcUrls: readonly string[];
  /** A test network: its tokens have no value. */
  readonly testnet: boolean;
  /** Multicall3, when the chain has it (e.g. preinstalled by the genesis). */
  readonly multicall3?: Address;
  readonly avalanche?: AvalancheL1Info;
}

export interface Deployment {
  readonly chainId: number;
  readonly network: string;
  readonly mode: DeploymentMode;
  /** ISO-8601 time of deployment. */
  readonly deployedAt: string;
  /** Block of the first deployment transaction (log scans start here). */
  readonly blockNumber: number;
  readonly deployer: Address;
  /** Explorer base URL, null for local chains. */
  readonly explorer: string | null;
  readonly contracts: DeploymentContracts;
  /** IndexFeed (AggregatorV3Interface) addresses by key label, e.g. "DGT.G2.EUW.D2". */
  readonly feeds: Readonly<Record<string, Address>>;
  readonly icm: IcmInfo | null;
  readonly accounts: DeploymentAccounts;
  readonly params: DeploymentParams;
  /** The chain's own description, for a chain the SDK does not define (absent otherwise). */
  readonly chain?: DeploymentChain;
}

/** CB58 text of an Avalanche ID (subnet, blockchain): base58 alphabet, the length of a 32-byte ID with its checksum. */
export const CB58_ID_RE = /^[1-9A-HJ-NP-Za-km-z]{40,60}$/;
/** Gas token symbols the chain metadata accepts (the Builder Console allows up to 10 upper-case letters and digits). */
export const NATIVE_SYMBOL_RE = /^[A-Za-z0-9]{1,10}$/;

export class DeploymentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeploymentError';
  }
}

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Validates a parsed deployment document; in the result every address is EIP-55 checksummed.
 * `source` names the file in error messages.
 */
export function parseDeployment(input: unknown, source = 'deployment'): Deployment {
  const fail = (path: string, what: string): never => {
    throw new DeploymentError(`${source}: ${path} ${what}`);
  };
  const address = (v: unknown, path: string): Address =>
    typeof v === 'string' && isAddress(v, { strict: false }) ? getAddress(v) : fail(path, 'is not an address');
  const bytes32 = (v: unknown, path: string): Hex =>
    typeof v === 'string' && isHex(v, { strict: true }) && size(v) === 32 ? (v.toLowerCase() as Hex) : fail(path, 'is not a bytes32 hex string');
  const int = (v: unknown, path: string, min = 0): number =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= min ? v : fail(path, `is not an integer ≥ ${min}`);
  const str = (v: unknown, path: string): string => (typeof v === 'string' && v.length > 0 ? v : fail(path, 'is not a non-empty string'));

  if (!isObject(input)) return fail('document', 'is not a JSON object');
  const d = input;

  const mode = d['mode'];
  if (!DEPLOYMENT_MODES.includes(mode as DeploymentMode)) fail('mode', `must be one of ${DEPLOYMENT_MODES.join(', ')}`);

  const deployedAt = str(d['deployedAt'], 'deployedAt');
  if (Number.isNaN(Date.parse(deployedAt))) fail('deployedAt', 'is not an ISO-8601 time');

  const explorerRaw = d['explorer'] ?? null;
  if (explorerRaw !== null && (typeof explorerRaw !== 'string' || !/^https?:\/\//.test(explorerRaw))) {
    fail('explorer', 'must be null or an http(s) URL');
  }

  if (!isObject(d['contracts'])) fail('contracts', 'is not an object');
  const contracts: Record<string, Address> = {};
  for (const [name, value] of Object.entries(d['contracts'] as Json)) contracts[name] = address(value, `contracts.${name}`);

  const feedsRaw = d['feeds'] ?? {};
  if (!isObject(feedsRaw)) fail('feeds', 'is not an object');
  const feeds: Record<string, Address> = {};
  for (const [label, value] of Object.entries(feedsRaw as Json)) feeds[label] = address(value, `feeds.${label}`);

  const without = (obj: Json, keys: readonly string[]): Json =>
    Object.fromEntries(Object.entries(obj).filter(([k]) => !keys.includes(k)));

  let icm: IcmInfo | null = null;
  const icmRaw = d['icm'] ?? null;
  if (icmRaw !== null) {
    if (!isObject(icmRaw)) fail('icm', 'must be null or an object');
    const raw = icmRaw as Json;
    let peer: IcmPeer | undefined;
    if (raw['peer'] !== undefined && raw['peer'] !== null) {
      if (!isObject(raw['peer'])) fail('icm.peer', 'is not an object');
      const p = raw['peer'] as Json;
      peer = {
        ...without(p, ['chainId', 'blockchainID', 'messenger']),
        chainId: int(p['chainId'], 'icm.peer.chainId', 1),
        ...(p['blockchainID'] !== undefined ? { blockchainID: bytes32(p['blockchainID'], 'icm.peer.blockchainID') } : {}),
        ...(p['messenger'] !== undefined ? { messenger: address(p['messenger'], 'icm.peer.messenger') } : {}),
      };
    }
    icm = {
      ...without(raw, ['messenger', 'blockchainID', 'peer']),
      messenger: address(raw['messenger'], 'icm.messenger'),
      blockchainID: bytes32(raw['blockchainID'], 'icm.blockchainID'),
      ...(peer ? { peer } : {}),
    };
  }

  const accountsRaw = d['accounts'] ?? {};
  if (!isObject(accountsRaw)) fail('accounts', 'is not an object');
  const accounts: Record<string, Address | Address[]> = {};
  for (const [role, value] of Object.entries(accountsRaw as Json)) {
    accounts[role] = Array.isArray(value)
      ? value.map((v, i) => address(v, `accounts.${role}[${i}]`))
      : address(value, `accounts.${role}`);
  }

  const paramsRaw = d['params'] ?? {};
  if (!isObject(paramsRaw)) fail('params', 'is not an object');
  const params: Record<string, number | string | boolean> = {};
  for (const [name, value] of Object.entries(paramsRaw as Json)) {
    if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') params[name] = value;
    else fail(`params.${name}`, 'must be a number, string or boolean');
  }
  for (const name of ['indexPeriod', 'reportGrace']) {
    if (params[name] !== undefined) int(params[name], `params.${name}`, 1);
  }

  const chainRaw = d['chain'] ?? null;
  const chain = chainRaw === null ? undefined : parseChain(chainRaw, fail, address, str);

  return {
    chainId: int(d['chainId'], 'chainId', 1),
    network: str(d['network'], 'network'),
    mode: mode as DeploymentMode,
    deployedAt,
    blockNumber: int(d['blockNumber'], 'blockNumber'),
    deployer: address(d['deployer'], 'deployer'),
    explorer: explorerRaw as string | null,
    contracts,
    feeds,
    icm,
    accounts: accounts as DeploymentAccounts,
    params: params as DeploymentParams,
    ...(chain ? { chain } : {}),
  };
}

/** Validates the `chain` section (see DeploymentChain). */
function parseChain(
  input: unknown,
  fail: (path: string, what: string) => never,
  address: (v: unknown, path: string) => Address,
  str: (v: unknown, path: string) => string,
): DeploymentChain {
  if (!isObject(input)) return fail('chain', 'must be null or an object');
  const c = input;
  const name = str(c['name'], 'chain.name');
  if (name.length > 64) fail('chain.name', 'is longer than 64 characters');

  if (!isObject(c['nativeCurrency'])) fail('chain.nativeCurrency', 'is not an object');
  const cur = c['nativeCurrency'] as Json;
  const symbol = str(cur['symbol'], 'chain.nativeCurrency.symbol');
  if (!NATIVE_SYMBOL_RE.test(symbol)) fail('chain.nativeCurrency.symbol', 'must be 1 to 10 letters or digits');
  const currencyName = str(cur['name'], 'chain.nativeCurrency.name');
  const decimals = cur['decimals'] ?? 18;
  if (typeof decimals !== 'number' || !Number.isSafeInteger(decimals) || decimals < 0 || decimals > 36) {
    fail('chain.nativeCurrency.decimals', 'is not an integer from 0 to 36');
  }

  const rpcRaw = c['rpcUrls'];
  if (!Array.isArray(rpcRaw) || rpcRaw.length === 0) fail('chain.rpcUrls', 'is not a non-empty array');
  const rpcUrls = (rpcRaw as unknown[]).map((u, i) =>
    typeof u === 'string' && /^(https?|wss?):\/\/[^\s]+$/.test(u) ? u : fail(`chain.rpcUrls[${i}]`, 'is not an http(s) or ws(s) URL'),
  );
  if (!rpcUrls.some((u) => /^https?:\/\//.test(u))) fail('chain.rpcUrls', 'has no http(s) URL');

  const testnet = c['testnet'] ?? false;
  if (typeof testnet !== 'boolean') fail('chain.testnet', 'must be true or false');

  const multicall3 = c['multicall3'] === undefined || c['multicall3'] === null ? undefined : address(c['multicall3'], 'chain.multicall3');

  let avalanche: AvalancheL1Info | undefined;
  if (c['avalanche'] !== undefined && c['avalanche'] !== null) {
    if (!isObject(c['avalanche'])) fail('chain.avalanche', 'is not an object');
    const a = c['avalanche'] as Json;
    const network = a['network'];
    if (network !== undefined && network !== 'fuji' && network !== 'mainnet') fail('chain.avalanche.network', 'must be fuji or mainnet');
    const id = (v: unknown, path: string): string => (typeof v === 'string' && CB58_ID_RE.test(v) ? v : fail(path, 'is not a CB58 ID'));
    avalanche = {
      ...(network !== undefined ? { network: network as 'fuji' | 'mainnet' } : {}),
      ...(a['subnetId'] !== undefined ? { subnetId: id(a['subnetId'], 'chain.avalanche.subnetId') } : {}),
      ...(a['blockchainId'] !== undefined ? { blockchainId: id(a['blockchainId'], 'chain.avalanche.blockchainId') } : {}),
    };
  }

  return {
    name,
    nativeCurrency: { name: currencyName, symbol, decimals: decimals as number },
    rpcUrls,
    testnet: testnet as boolean,
    ...(multicall3 ? { multicall3 } : {}),
    ...(avalanche ? { avalanche } : {}),
  };
}
