/**
 * Deployed contract addresses per chain (SPEC §5). The documents live in
 * `packages/sdk/deployments/<chainId>.json`; `scripts/gen-deployments.ts` writes
 * `src/deployments/index.ts`, which imports each one statically so the same code works in Node (tsx)
 * and in the browser (Vite). Documents are validated on first use.
 */
import type { Address, Chain } from 'viem';
import { deploymentChain, getChain } from './chains.js';
import { RAW_DEPLOYMENTS } from './deployments/index.js';
import { DeploymentError, parseDeployment, type Deployment, type DeploymentContractName } from './deployments/schema.js';

export * from './deployments/schema.js';

export interface DeploymentRegistry {
  /** The deployment on `chainId`, or undefined. */
  get(chainId: number): Deployment | undefined;
  /** The deployment on `chainId`; throws a DeploymentError naming the fix when there is none. */
  require(chainId: number): Deployment;
  /** Every deployment, ascending by chain id. */
  list(): readonly Deployment[];
}

/** A registry over raw deployment documents (validated eagerly; one document per chain). */
export function createDeploymentRegistry(documents: readonly unknown[]): DeploymentRegistry {
  const byChain = new Map<number, Deployment>();
  documents.forEach((doc, i) => {
    const d = parseDeployment(doc, `deployment #${i}`);
    if (byChain.has(d.chainId)) throw new DeploymentError(`duplicate deployment for chain ${d.chainId}`);
    byChain.set(d.chainId, d);
  });
  const sorted = [...byChain.values()].sort((a, b) => a.chainId - b.chainId);
  return {
    get: (chainId) => byChain.get(chainId),
    require: (chainId) => {
      const d = byChain.get(chainId);
      if (!d) {
        throw new DeploymentError(
          `no deployment for chain ${chainId}: deploy (contracts/scripts/deploy.ts), then run \`pnpm --filter @tne/sdk gen:deployments\``,
        );
      }
      return d;
    },
    list: () => sorted,
  };
}

let bundled: DeploymentRegistry | undefined;
const registry = (): DeploymentRegistry => (bundled ??= createDeploymentRegistry(RAW_DEPLOYMENTS));

/** The bundled deployment on `chainId`, or undefined. */
export const getDeployment = (chainId: number): Deployment | undefined => registry().get(chainId);

/** The bundled deployment on `chainId`; throws when there is none. */
export const requireDeployment = (chainId: number): Deployment => registry().require(chainId);

/** Every bundled deployment, ascending by chain id. */
export const listDeployments = (): readonly Deployment[] => registry().list();

/**
 * The chains that only deployment records describe (`Deployment.chain`, e.g. our Avalanche L1 on Fuji):
 * every record of `deployments` (default: the bundled ones) with a chain description whose chain id the
 * SDK does not define itself, as viem chains, ascending by chain id. Apps list these next to the built-in
 * networks, so a new L1 appears once its record is committed.
 */
export function listDeploymentChains(deployments: readonly Deployment[] = listDeployments()): readonly Chain[] {
  return [...deployments]
    .sort((a, b) => a.chainId - b.chainId)
    .flatMap((d) => {
      if (getChain(d.chainId)) return [];
      const chain = deploymentChain(d);
      return chain ? [chain] : [];
    });
}

/** Address of a named contract in a deployment; throws when that chain does not have it. */
export function contractAddress(deployment: Deployment, name: DeploymentContractName | (string & {})): Address {
  const address = deployment.contracts[name];
  if (!address) throw new DeploymentError(`chain ${deployment.chainId} (${deployment.network}) has no ${name} deployment`);
  return address;
}

/** IndexFeed address for a key label such as "DGT.G2.EUW.D2", or undefined. */
export const feedAddress = (deployment: Deployment, keyLabel: string): Address | undefined => deployment.feeds[keyLabel];
