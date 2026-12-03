/**
 * Which chain is which. In `single` and `l1` mode the keeper drives one chain: the one holding the
 * exchange. In `multichain-local` mode two local chains (31337 "C-Chain" and 202612 "T&E L1") each
 * carry a MockTeleporterMessenger and name each other as ICM peers; the keeper relays between them,
 * so it needs both. RPC_URL may point at either: the exchange's chain becomes the core chain.
 */
import { keccak256, stringToBytes } from 'viem';
import { DeploymentError, getChain, type Deployment } from '@tne/sdk';

export interface ChainEndpoint {
  readonly deployment: Deployment;
  readonly rpcUrl: string;
}

export interface Topology {
  /** The chain of the exchange (CapacityToken, CapacityExchange, ComputePriceIndex …). */
  readonly core: ChainEndpoint;
  /** The other chain of a multichain-local deployment. */
  readonly peer: ChainEndpoint | undefined;
  /** RPC_URL serves the peer chain, so core and peer were swapped. */
  readonly swapped: boolean;
}

/** The default RPC of a chain the SDK knows (31337 → :8545, 202612 → :8546), if any. */
export function defaultRpcUrl(chainId: number): string | undefined {
  return getChain(chainId)?.rpcUrls.default.http[0];
}

/** The ICM peer chain whose messages the keeper relays (multichain-local mode only). */
export function relayPeerChainId(deployment: Deployment): number | undefined {
  if (deployment.mode !== 'multichain-local') return undefined;
  const peer = deployment.icm?.peer;
  if (!peer) {
    throw new DeploymentError(`the chain ${deployment.chainId} deployment is multichain-local but has no icm.peer; redeploy with --mode multichain-local`);
  }
  return peer.chainId;
}

/** Throws unless the two deployments name each other as ICM peers (chain, blockchain ID, messenger). */
export function checkIcmPair(a: Deployment, b: Deployment): void {
  for (const [x, y] of [
    [a, b],
    [b, a],
  ] as const) {
    if (!x.icm) throw new DeploymentError(`the chain ${x.chainId} deployment has no icm section; it cannot be relayed to`);
    const peer = x.icm.peer;
    if (!peer || peer.chainId !== y.chainId) {
      throw new DeploymentError(`the chain ${x.chainId} deployment does not name chain ${y.chainId} as its ICM peer; redeploy both chains together`);
    }
    if (!y.icm) throw new DeploymentError(`the chain ${y.chainId} deployment has no icm section; it cannot be relayed to`);
    if (peer.blockchainID !== undefined && peer.blockchainID.toLowerCase() !== y.icm.blockchainID.toLowerCase()) {
      throw new DeploymentError(`chain ${x.chainId} expects peer blockchain ID ${peer.blockchainID}, but chain ${y.chainId} has ${y.icm.blockchainID}; redeploy both chains together`);
    }
    if (peer.messenger !== undefined && peer.messenger.toLowerCase() !== y.icm.messenger.toLowerCase()) {
      throw new DeploymentError(`chain ${x.chainId} expects the peer messenger at ${peer.messenger}, but chain ${y.chainId} has ${y.icm.messenger}; redeploy both chains together`);
    }
  }
}

const hasExchange = (d: Deployment): boolean => d.contracts['CapacityToken'] !== undefined && d.contracts['CapacityExchange'] !== undefined;

/** Picks the exchange's chain as core; throws when neither chain has the exchange. */
export function arrangeTopology(primary: ChainEndpoint, peer: ChainEndpoint | undefined): Topology {
  if (hasExchange(primary.deployment)) return { core: primary, peer, swapped: false };
  if (peer && hasExchange(peer.deployment)) return { core: peer, peer: primary, swapped: true };
  const where = peer ? `chains ${primary.deployment.chainId} and ${peer.deployment.chainId}` : `chain ${primary.deployment.chainId}`;
  throw new DeploymentError(
    `the exchange is not deployed on ${where}: the deployment has no CapacityToken / CapacityExchange. ` +
      `Point RPC_URL at the chain of the exchange (in l1 mode, the T&E L1).`,
  );
}

/**
 * File name of the relay state of a pair of deployments: new for every redeploy of either chain, so a
 * restarted devnet never resumes from a stale cursor.
 */
export function relayStateName(core: Deployment, peer: Deployment): string {
  const id = (d: Deployment): string => `${d.chainId}|${d.deployedAt}|${d.icm?.messenger ?? ''}|${d.blockNumber}`;
  const hash = keccak256(stringToBytes(`${id(core)}#${id(peer)}`)).slice(2, 10);
  return `relay-${core.chainId}-${peer.chainId}-${hash}.json`;
}
