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
}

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
  };
}
