/**
 * Deployment documents (SPEC §5) on disk:
 *  - packages/sdk/deployments/<chainId>.json — what the SDK, services and web app read;
 *  - contracts/deployments/<network>.json    — the same document, by network name.
 * Documents of non-local chains are records of real deployments: they are never overwritten unless
 * FORCE=1. After writing, the SDK's generated deployments index and ABIs are regenerated.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { DeployResult, ChainDeployment } from './deployAll.js';
import { CONTRACTS_ROOT, FUJI_CHAIN_ID, LOCALHOST_CHAIN_ID, REPO_ROOT, SDK_ROOT, TNE_L1_CHAIN_ID, parseDeployment, type Deployment } from './sdk.js';

export const SDK_DEPLOYMENTS_DIR = join(SDK_ROOT, 'deployments');
export const CONTRACTS_DEPLOYMENTS_DIR = join(CONTRACTS_ROOT, 'deployments');

const AVALANCHE_CHAIN_ID = 43114;

/** Network name of a chain, used in documents and as the contracts/deployments file name. */
export function networkName(chainId: number, local: boolean): string {
  if (chainId === LOCALHOST_CHAIN_ID) return 'localhost';
  if (chainId === FUJI_CHAIN_ID) return 'fuji';
  if (chainId === AVALANCHE_CHAIN_ID) return 'avalanche';
  if (chainId === TNE_L1_CHAIN_ID) return local ? 'tne-l1-local' : 'tne-l1';
  return `chain-${chainId}`;
}

/** Block explorer of a chain, null when it has none. */
export function explorerFor(chainId: number): string | null {
  if (chainId === FUJI_CHAIN_ID) return 'https://testnet.snowtrace.io';
  if (chainId === AVALANCHE_CHAIN_ID) return 'https://snowtrace.io';
  return null;
}

export const sdkDeploymentFile = (chainId: number): string => join(SDK_DEPLOYMENTS_DIR, `${chainId}.json`);
export const contractsDeploymentFile = (network: string): string => join(CONTRACTS_DEPLOYMENTS_DIR, `${network}.json`);

/** The SPEC §5 document of one chain of `result`. */
export function toDocument(
  result: DeployResult,
  chain: ChainDeployment,
  info: { readonly network: string; readonly deployedAt: Date },
): Deployment {
  const doc = {
    chainId: chain.chainId,
    network: info.network,
    mode: result.mode,
    deployedAt: info.deployedAt.toISOString(),
    blockNumber: chain.blockNumber,
    deployer: chain.deployer,
    explorer: explorerFor(chain.chainId),
    contracts: chain.contracts,
    feeds: chain.feeds,
    icm: chain.icm,
    accounts: {
      ops: result.accounts.ops,
      treasury: result.accounts.treasury,
      attestors: result.accounts.attestors,
      consentAuthority: result.accounts.consentAuthority,
    },
    params: { ...result.params },
  };
  // validate exactly what will be written
  return parseDeployment(JSON.parse(JSON.stringify(doc)), `chain ${chain.chainId} deployment`);
}

/** Throws when a document for `chainId` exists, the chain is not local and `force` is false. */
export function assertWritable(chainId: number, local: boolean, force: boolean): void {
  const file = sdkDeploymentFile(chainId);
  if (local || force || !existsSync(file)) return;
  throw new Error(
    `${relative(REPO_ROOT, file)} already records a deployment on chain ${chainId}; ` +
      'refusing to overwrite it (set FORCE=1 to deploy again and replace the record)',
  );
}

function writeJsonAtomic(file: string, value: unknown): void {
  mkdirSync(join(file, '..'), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, file);
}

/** Writes `doc` to both places; resolves to the two paths (repository-relative). */
export function writeDeployment(doc: Deployment, local: boolean, force: boolean): readonly string[] {
  assertWritable(doc.chainId, local, force);
  const files = [sdkDeploymentFile(doc.chainId), contractsDeploymentFile(doc.network)];
  for (const f of files) writeJsonAtomic(f, doc);
  return files.map((f) => relative(REPO_ROOT, f));
}

/**
 * Writes `doc` to `<dir>/<chainId>.json` only, leaving the repository's records alone (a throwaway local
 * deployment, e.g. `pnpm dev`); resolves to the path written.
 */
export function writeDeploymentFile(doc: Deployment, dir: string): string {
  const file = join(dir, `${doc.chainId}.json`);
  writeJsonAtomic(file, doc);
  return file;
}

/** Reads and validates the deployment of `chainId` from packages/sdk/deployments (or `file`). */
export function readDeployment(chainId: number, file?: string): Deployment {
  const path = file ?? sdkDeploymentFile(chainId);
  if (!existsSync(path)) {
    throw new Error(`no deployment for chain ${chainId} (${relative(REPO_ROOT, path)}): deploy first (pnpm --filter @tne/contracts run deploy)`);
  }
  const doc = parseDeployment(JSON.parse(readFileSync(path, 'utf8')) as unknown, relative(REPO_ROOT, path));
  if (doc.chainId !== chainId) throw new Error(`${relative(REPO_ROOT, path)} is for chain ${doc.chainId}, but the RPC serves chain ${chainId}`);
  return doc;
}

/**
 * Regenerates the SDK's deployments index (packages/sdk/src/deployments/index.ts) and ABIs
 * (packages/sdk/src/abis.ts) with the SDK's own generators.
 */
export async function regenerateSdk(): Promise<{ readonly deployments: boolean; readonly abis: boolean }> {
  const genDeployments = (await import('../../../packages/sdk/scripts/gen-deployments.js')) as typeof import('../../../packages/sdk/scripts/gen-deployments.js');
  const genAbis = (await import('../../../packages/sdk/scripts/gen-abis.js')) as typeof import('../../../packages/sdk/scripts/gen-abis.js');
  const d = genDeployments.generateDeploymentsIndex();
  const a = genAbis.generateAbis();
  return { deployments: d.changed, abis: a.changed };
}
