/**
 * Which contracts the app talks to: the bundled deployment (@tne/sdk) of the selected network, or an
 * explicit "not deployed on this network" state that names where the market is deployed instead.
 */
import { useMemo } from 'react';
import type { Address } from 'viem';
import type { Deployment } from '@tne/sdk';
import { CHAINS, networkInfo, type NetworkInfo } from './chains.js';
import { useSelectedChainId } from './network.js';
import { appDeployments, useSnapshotMeta } from './snapshot.js';

/** Contracts the market pages need on the chain they read. */
export const MARKET_CONTRACTS = [
  'USDC',
  'ProviderRegistry',
  'CapacityToken',
  'DeliveryOracle',
  'ComputePriceIndex',
  'AssuranceVault',
  'CapacityExchange',
] as const;

export interface ProtocolAddresses {
  readonly usdc: Address;
  readonly registry: Address;
  readonly token: Address;
  readonly oracle: Address;
  readonly index: Address;
  readonly vault: Address;
  readonly exchange: Address;
  readonly desk: Address | undefined;
  readonly keeper: Address | undefined;
}

export interface DeployedProtocol {
  readonly status: 'deployed';
  readonly chainId: number;
  readonly network: NetworkInfo;
  readonly deployment: Deployment;
  readonly addresses: ProtocolAddresses;
  /** First block worth scanning for logs. */
  readonly fromBlock: bigint;
  /** Explorer base URL, or null (local chains). */
  readonly explorer: string | null;
}

export interface MissingProtocol {
  readonly status: 'not-deployed';
  readonly chainId: number;
  readonly network: NetworkInfo;
  /** A deployment that exists on this chain but lacks market contracts (e.g. the C-Chain side of l1 mode). */
  readonly deployment: Deployment | undefined;
  /** Market contracts the chain's deployment does not list (all of them when there is none). */
  readonly missing: readonly string[];
  /** Networks of this build that do carry the market. */
  readonly elsewhere: readonly NetworkInfo[];
}

export type Protocol = DeployedProtocol | MissingProtocol;

const marketGaps = (d: Deployment | undefined): readonly string[] =>
  MARKET_CONTRACTS.filter((name) => !d?.contracts[name]);

/** The protocol on `chainId` given the bundled `deployments`. */
export function resolveProtocol(chainId: number, deployments: readonly Deployment[]): Protocol {
  const network = networkInfo(chainId);
  const deployment = deployments.find((d) => d.chainId === chainId);
  const missing = marketGaps(deployment);
  if (!deployment || missing.length > 0) {
    const elsewhere = deployments
      .filter((d) => d.chainId !== chainId && marketGaps(d).length === 0 && CHAINS.some((c) => c.id === d.chainId))
      .map((d) => networkInfo(d.chainId));
    return { status: 'not-deployed', chainId, network, deployment, missing, elsewhere };
  }
  const c = deployment.contracts;
  return {
    status: 'deployed',
    chainId,
    network,
    deployment,
    addresses: {
      usdc: c.USDC!,
      registry: c.ProviderRegistry!,
      token: c.CapacityToken!,
      oracle: c.DeliveryOracle!,
      index: c.ComputePriceIndex!,
      vault: c.AssuranceVault!,
      exchange: c.CapacityExchange!,
      desk: c.CommitmentDesk,
      keeper: c.SettlementKeeper,
    },
    fromBlock: BigInt(deployment.blockNumber),
    explorer: deployment.explorer ?? CHAINS.find((x) => x.id === chainId)?.blockExplorers?.default.url ?? null,
  };
}

/** The protocol on the selected network (the Demo snapshot's deployment counts once it has loaded). */
export function useProtocol(): Protocol {
  const chainId = useSelectedChainId();
  const snapshot = useSnapshotMeta();
  return useMemo(() => resolveProtocol(chainId, appDeployments()), [chainId, snapshot]);
}
