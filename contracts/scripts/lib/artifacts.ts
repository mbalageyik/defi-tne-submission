/**
 * Compiled contracts, read from the Hardhat 3 artifacts in contracts/artifacts
 * (`artifacts/contracts/<area>/<Name>.sol/<Name>.json`, format "hh3-artifact-1"). The ABI used at run
 * time is always the artifact's, so a stale generated SDK can never make a script call the wrong
 * function; it is typed with the SDK's generated `as const` ABI, which `pnpm --filter @tne/sdk gen`
 * keeps in step with the same artifacts.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isHex, type Abi, type Hex } from 'viem';
import { CONTRACTS_ROOT, type abis } from './sdk.js';

export type Abis = typeof abis;
export type DeployableName = keyof Abis;

/** Where each deployable contract's source lives (contracts/contracts/<area>/<Name>.sol). */
export const SOURCE_AREA: Readonly<Record<DeployableName, string>> = {
  MockUSDC: 'mocks',
  ProviderRegistry: 'registry',
  CapacityToken: 'exchange',
  DeliveryOracle: 'oracle',
  ComputePriceIndex: 'index',
  IndexFeed: 'index',
  AssuranceVault: 'vault',
  CapacityExchange: 'exchange',
  CommitmentDesk: 'desk',
  SettlementKeeper: 'keeper',
  MockTeleporterMessenger: 'icm',
  IndexBroadcaster: 'icm',
  IndexMirror: 'icm',
  SettlementTokenHome: 'icm',
  SettlementTokenRemote: 'icm',
};

export interface Artifact<N extends DeployableName> {
  readonly contractName: N;
  readonly sourceName: string;
  readonly abi: Abis[N];
  readonly bytecode: Hex;
}

export class ArtifactError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArtifactError';
  }
}

export const DEFAULT_ARTIFACTS_DIR = join(CONTRACTS_ROOT, 'artifacts');

const cache = new Map<string, Artifact<DeployableName>>();

/** The artifact of `name` (throws an ArtifactError naming the fix when it is missing or unusable). */
export function artifact<N extends DeployableName>(name: N, artifactsDir: string = DEFAULT_ARTIFACTS_DIR): Artifact<N> {
  const key = `${artifactsDir}#${name}`;
  const hit = cache.get(key);
  if (hit) return hit as Artifact<N>;
  const file = join(artifactsDir, 'contracts', SOURCE_AREA[name], `${name}.sol`, `${name}.json`);
  if (!existsSync(file)) {
    throw new ArtifactError(`no artifact for ${name} at ${file}: compile first (cd contracts && npx hardhat build)`);
  }
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch (error) {
    throw new ArtifactError(`${file}: invalid JSON (${(error as Error).message})`);
  }
  if (raw['_format'] !== 'hh3-artifact-1') throw new ArtifactError(`${file}: unsupported artifact format ${String(raw['_format'])}`);
  const bytecode = raw['bytecode'];
  if (typeof bytecode !== 'string' || !isHex(bytecode) || bytecode.length <= 2) {
    throw new ArtifactError(`${file}: no deployable bytecode (is ${name} abstract?)`);
  }
  const links = raw['linkReferences'];
  if (links && typeof links === 'object' && Object.keys(links).length > 0) {
    throw new ArtifactError(`${file}: needs library linking, which the deploy scripts do not do`);
  }
  if (!Array.isArray(raw['abi'])) throw new ArtifactError(`${file}: no ABI`);
  const result: Artifact<N> = {
    contractName: name,
    sourceName: String(raw['sourceName']),
    abi: raw['abi'] as Abi as unknown as Abis[N],
    bytecode,
  };
  cache.set(key, result as Artifact<DeployableName>);
  return result;
}

/** The run-time ABI of `name` (the artifact's), typed as the SDK's generated ABI. */
export const abiOf = <N extends DeployableName>(name: N): Abis[N] => artifact(name).abi;
