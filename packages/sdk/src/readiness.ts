/**
 * Is a deployment live on the RPC we are talking to? A deployments file can outlive its chain (a local
 * devnet restarted without redeploying) or point at another network than the RPC URL. Services check
 * before they start and the web app before it renders contract data, so a missing deployment is a
 * clear message instead of a stream of failed calls. Browser-safe (any viem public client works).
 */
import type { Address, Hex } from 'viem';
import { DeploymentError, getDeployment, parseDeployment, type Deployment, type DeploymentContractName } from './deployments.js';

/**
 * The deployment a service runs against: `local` (a document read from disk, e.g. DEPLOYMENTS_FILE or
 * `packages/sdk/deployments/<chainId>.json`, fresher than the bundled copy) when given, else the one
 * bundled into the SDK. Throws a DeploymentError naming the fix when there is none or the document is
 * for another chain.
 */
export function selectDeployment(chainId: number, local?: { readonly document: unknown; readonly source: string }): Deployment {
  if (local) {
    const deployment = parseDeployment(local.document, local.source);
    if (deployment.chainId !== chainId) {
      throw new DeploymentError(`${local.source} is for chain ${deployment.chainId}, but the RPC serves chain ${chainId}; set CHAIN_ID / RPC_URL consistently`);
    }
    return deployment;
  }
  const bundled = getDeployment(chainId);
  if (!bundled) {
    throw new DeploymentError(
      `contracts are not deployed on chain ${chainId}: no deployments file for it. ` +
        `Deploy first (\`pnpm dev\` does it for the local chain, or \`pnpm --filter @tne/contracts run deploy\`), or set DEPLOYMENTS_FILE.`,
    );
  }
  return bundled;
}

/** The two RPC reads the check needs; a viem PublicClient satisfies it. */
export interface DeploymentProbeClient {
  getChainId(): Promise<number>;
  getCode(args: { address: Address }): Promise<Hex | undefined>;
}

export interface DeploymentLiveness {
  /** Chain id the RPC reports. */
  readonly rpcChainId: number;
  /** Named contracts that the deployment lists but that have no code on the RPC. */
  readonly missingCode: readonly { readonly name: string; readonly address: Address }[];
  /** Names that the deployment does not list at all. */
  readonly unlisted: readonly string[];
  readonly ok: boolean;
}

/** Checks chain id, listing and bytecode of `names` (default: every contract the deployment lists). */
export async function checkDeploymentLiveness(
  client: DeploymentProbeClient,
  deployment: Deployment,
  names?: readonly (DeploymentContractName | (string & {}))[],
): Promise<DeploymentLiveness> {
  const rpcChainId = await client.getChainId();
  const wanted = names ?? Object.keys(deployment.contracts);
  const unlisted = wanted.filter((n) => !deployment.contracts[n]);
  const listed = wanted.filter((n) => deployment.contracts[n]).map((n) => ({ name: n, address: deployment.contracts[n]! }));
  const missingCode =
    rpcChainId === deployment.chainId
      ? (
          await Promise.all(
            listed.map(async (c) => {
              const code = await client.getCode({ address: c.address });
              return code && code !== '0x' ? undefined : c;
            }),
          )
        ).filter((c): c is { name: string; address: Address } => c !== undefined)
      : [];
  return { rpcChainId, missingCode, unlisted, ok: rpcChainId === deployment.chainId && missingCode.length === 0 && unlisted.length === 0 };
}

/**
 * Throws a DeploymentError that says what is wrong and how to fix it when the deployment is not live
 * on the RPC (`rpcUrl` only labels the message).
 */
export async function assertDeploymentLive(
  client: DeploymentProbeClient,
  deployment: Deployment,
  names?: readonly (DeploymentContractName | (string & {}))[],
  rpcUrl?: string,
): Promise<void> {
  const where = rpcUrl ? ` at ${rpcUrl}` : '';
  let result: DeploymentLiveness;
  try {
    result = await checkDeploymentLiveness(client, deployment, names);
  } catch (error) {
    const reason = error instanceof Error ? error.message.split('\n')[0] : String(error);
    throw new DeploymentError(`cannot reach the RPC${where}: ${reason}. Start the chain or set RPC_URL.`);
  }
  if (result.rpcChainId !== deployment.chainId) {
    throw new DeploymentError(
      `the RPC${where} serves chain ${result.rpcChainId}, but the deployment is for chain ${deployment.chainId} (${deployment.network}); set CHAIN_ID / RPC_URL consistently`,
    );
  }
  if (result.unlisted.length > 0) {
    throw new DeploymentError(
      `the chain ${deployment.chainId} deployment has no ${result.unlisted.join(', ')}; redeploy with a deploy script that includes ${result.unlisted.length === 1 ? 'it' : 'them'}`,
    );
  }
  if (result.missingCode.length > 0) {
    const list = result.missingCode.map((c) => `${c.name} (${c.address})`).join(', ');
    throw new DeploymentError(
      `contracts are not deployed on chain ${deployment.chainId}${where}: no code at ${list}. ` +
        `The deployments file is stale (was the local chain restarted?): redeploy with \`pnpm --filter @tne/contracts run deploy\` or \`pnpm dev\`.`,
    );
  }
}
