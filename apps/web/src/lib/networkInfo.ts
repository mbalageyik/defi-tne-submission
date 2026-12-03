/**
 * The Network page's facts and reads (docs/DESIGN.md §9.9): the deployment's contracts with what each
 * one does, the T&E Compute L1 as its genesis defines it (chain id 202612, precompiles, fee market,
 * Warp quorum), the wallet_addEthereumChain request for a network, and live reads of the selected
 * chain (head, whether each contract has code) and of the ICM link when the deployment has one.
 */
import type { Address, Chain, Hex, PublicClient } from 'viem';
import {
  CORE_CONTRACT_NAMES,
  explorerUrl,
  ICM_CONTRACT_NAMES,
  indexBroadcasterAbi,
  indexMirrorAbi,
  settlementTokenHomeAbi,
  settlementTokenRemoteAbi,
  TNE_L1_CHAIN_ID,
  type Deployment,
} from '@tne/sdk';
import { readHead, type ChainHead } from './market.js';

// ── Contracts ─────────────────────────────────────────────────────────────────────────────

/** What each deployed contract is for, in one line. */
export const CONTRACT_ROLES: Readonly<Record<string, string>> = {
  USDC: 'Settlement token (MockUSDC on test networks: faucet, no value)',
  ProviderRegistry: 'Providers: kind, hub, data class, grade, entity and status',
  CapacityToken: 'ERC-1155 units of every DGT series',
  DeliveryOracle: 'Delivery reports signed by the attestors (EIP-712, threshold)',
  ComputePriceIndex: 'Compute price index: prints, sufficiency flags, published points',
  AssuranceVault: 'Delivery Assurance Fund (ERC-4626): levies in, cover out',
  CapacityExchange: 'Order book, collateral, settlement and redemption of DGT series',
  CommitmentDesk: 'Commitment slices from intake to print, with consent signatures',
  SettlementKeeper: 'Batch settlement upkeep the keeper calls',
  IndexBroadcaster: 'Sends published index points to C-Chain over ICM (L1 side)',
  IndexMirror: 'Keeps the index points received over ICM (C-Chain side)',
  SettlementTokenHome: 'Locks USDC on C-Chain for the L1 and releases it when tokens come back',
  SettlementTokenRemote: 'USDC on the L1, minted against USDC locked on C-Chain',
};

export interface ContractRow {
  readonly name: string;
  readonly address: Address;
  readonly role: string;
  readonly href: string | null;
}

/** The deployment's contracts: core first, then ICM, then anything else, each with its role and explorer link. */
export function contractRows(deployment: Deployment, explorer: string | null): ContractRow[] {
  const known: readonly string[] = [...CORE_CONTRACT_NAMES, ...ICM_CONTRACT_NAMES];
  const names = Object.keys(deployment.contracts).sort((a, b) => {
    const ia = known.indexOf(a);
    const ib = known.indexOf(b);
    return (ia === -1 ? known.length : ia) - (ib === -1 ? known.length : ib) || a.localeCompare(b);
  });
  return names.flatMap((name) => {
    const address = deployment.contracts[name];
    if (!address) return [];
    return [{ name, address, role: CONTRACT_ROLES[name] ?? 'Deployed with the protocol', href: explorerUrl(deployment.chainId, 'address', address, explorer) }];
  });
}

/** IndexFeed adapters of the deployment, by key label. */
export function feedRows(deployment: Deployment, explorer: string | null): ContractRow[] {
  return Object.entries(deployment.feeds)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([label, address]) => ({ name: label, address, role: 'IndexFeed (Chainlink AggregatorV3Interface)', href: explorerUrl(deployment.chainId, 'address', address, explorer) }));
}

// ── The T&E Compute L1 (l1/genesis.local.json) ────────────────────────────────────────────

export interface Precompile {
  readonly name: string;
  /** Genesis config key (subnet-evm). */
  readonly configKey: string;
  readonly address: Address;
  readonly what: string;
}

/** The precompiles the L1 genesis enables, at their fixed subnet-evm addresses. */
export const PRECOMPILES: readonly Precompile[] = [
  {
    name: 'Transaction allowlist',
    configKey: 'txAllowListConfig',
    address: '0x0200000000000000000000000000000000000002',
    what: 'Only listed, KYB-cleared addresses send transactions (institutional mode)',
  },
  {
    name: 'Contract deployer allowlist',
    configKey: 'contractDeployerAllowListConfig',
    address: '0x0200000000000000000000000000000000000000',
    what: 'Only the admin deploys contracts',
  },
  {
    name: 'Native minter',
    configKey: 'contractNativeMinterConfig',
    address: '0x0200000000000000000000000000000000000001',
    what: 'Allocates the TNEG gas token to participants (gas only, never traded)',
  },
  {
    name: 'Fee manager',
    configKey: 'feeManagerConfig',
    address: '0x0200000000000000000000000000000000000003',
    what: 'Sets the fee market so small metering transactions stay cheap and stable',
  },
  {
    name: 'Warp messenger',
    configKey: 'warpConfig',
    address: '0x0200000000000000000000000000000000000005',
    what: 'Signs Interchain Messaging (ICM) messages with the validator set',
  },
];

/** The L1's genesis parameters (mirrored from l1/genesis.local.json; a test keeps them equal). */
export const L1_FACTS = {
  chainId: TNE_L1_CHAIN_ID,
  vm: 'subnet-evm',
  gasToken: 'TNEG',
  validators: 'Proof of authority: T&E plus qualified data-center providers (ACP-77 validator manager)',
  admin: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as Address,
  txAllowListEnabled: 18,
  feeConfig: {
    gasLimit: 15_000_000,
    targetBlockRate: 2,
    minBaseFee: 1_000_000_000,
    targetGas: 60_000_000,
    baseFeeChangeDenominator: 36,
    minBlockGasCost: 0,
    maxBlockGasCost: 1_000_000,
    blockGasCostStep: 200_000,
  },
  warp: { quorumNumerator: 67, requirePrimaryNetworkSigners: true },
} as const;

// ── Adding a network to a wallet ──────────────────────────────────────────────────────────

export interface AddChainParams {
  readonly chainId: Hex;
  readonly chainName: string;
  readonly nativeCurrency: { readonly name: string; readonly symbol: string; readonly decimals: number };
  readonly rpcUrls: readonly string[];
  readonly blockExplorerUrls?: readonly string[];
}

/** EIP-3085 wallet_addEthereumChain parameters for `chain` (its RPC as this build reads it). */
export function addChainParams(chain: Chain): AddChainParams {
  const explorer = chain.blockExplorers?.default.url;
  return {
    chainId: `0x${chain.id.toString(16)}`,
    chainName: chain.name,
    nativeCurrency: { name: chain.nativeCurrency.name, symbol: chain.nativeCurrency.symbol, decimals: chain.nativeCurrency.decimals },
    rpcUrls: [...chain.rpcUrls.default.http],
    ...(explorer ? { blockExplorerUrls: [explorer] } : {}),
  };
}

/** The EIP-1193 surface the add-network button needs. */
export interface Eip1193 {
  request(args: { method: string; params?: readonly unknown[] }): Promise<unknown>;
}

/** The browser wallet (window.ethereum), when one is injected. */
export function injectedWallet(): Eip1193 | undefined {
  const w = (globalThis as { ethereum?: unknown }).ethereum;
  return typeof w === 'object' && w !== null && typeof (w as Eip1193).request === 'function' ? (w as Eip1193) : undefined;
}

/** Asks `wallet` to add (or switch to) `chain`. */
export async function addChainToWallet(wallet: Eip1193, chain: Chain): Promise<void> {
  await wallet.request({ method: 'wallet_addEthereumChain', params: [addChainParams(chain)] });
}

// ── Live reads ────────────────────────────────────────────────────────────────────────────

export interface IcmBroadcasterView {
  readonly address: Address;
  readonly destinationBlockchainID: Hex;
  readonly mirror: Address;
  readonly destinationEpoch: bigint;
}

export interface IcmMirrorView {
  readonly address: Address;
  readonly sourceBlockchainID: Hex;
  readonly broadcaster: Address;
  readonly keys: number;
}

export interface IcmHomeView {
  readonly address: Address;
  readonly locked: bigint;
  readonly remote: Address;
  readonly remoteBlockchainID: Hex;
}

export interface IcmRemoteView {
  readonly address: Address;
  readonly totalSupply: bigint;
  readonly home: Address;
  readonly homeBlockchainID: Hex;
}

export interface IcmView {
  readonly messenger: Address;
  readonly blockchainID: Hex;
  readonly messengerHasCode: boolean;
  readonly peerChainId: number | undefined;
  readonly broadcaster: IcmBroadcasterView | null;
  readonly mirror: IcmMirrorView | null;
  readonly home: IcmHomeView | null;
  readonly remote: IcmRemoteView | null;
}

export interface NetworkLive {
  readonly head: ChainHead;
  /** The chain id the RPC reports (should equal the selected network's). */
  readonly rpcChainId: number;
  /** Contract name → whether its address holds code on this chain. */
  readonly code: Readonly<Record<string, boolean>>;
  readonly icm: IcmView | null;
}

const hasCode = async (client: PublicClient, address: Address): Promise<boolean> => {
  const code = await client.getCode({ address });
  return code !== undefined && code !== '0x';
};

/** Head, RPC chain id, code presence of every contract, and the ICM link's state when the deployment has one. */
export async function loadNetworkLive(client: PublicClient, deployment: Deployment | undefined): Promise<NetworkLive> {
  const [head, rpcChainId] = await Promise.all([readHead(client), client.getChainId()]);
  if (!deployment) return { head, rpcChainId, code: {}, icm: null };
  const entries = Object.entries(deployment.contracts).filter((e): e is [string, Address] => e[1] !== undefined);
  const code = Object.fromEntries(await Promise.all(entries.map(async ([name, address]) => [name, await hasCode(client, address)] as const)));
  let icm: IcmView | null = null;
  if (deployment.icm) {
    const c = deployment.contracts;
    const live = (name: string): Address | undefined => (code[name] ? c[name] : undefined);
    const broadcasterAt = live('IndexBroadcaster');
    const mirrorAt = live('IndexMirror');
    const homeAt = live('SettlementTokenHome');
    const remoteAt = live('SettlementTokenRemote');
    const [messengerHasCode, broadcaster, mirror, home, remote] = await Promise.all([
      hasCode(client, deployment.icm.messenger),
      broadcasterAt
        ? Promise.all([
            client.readContract({ address: broadcasterAt, abi: indexBroadcasterAbi, functionName: 'destinationBlockchainID' }),
            client.readContract({ address: broadcasterAt, abi: indexBroadcasterAbi, functionName: 'mirror' }),
            client.readContract({ address: broadcasterAt, abi: indexBroadcasterAbi, functionName: 'destinationEpoch' }),
          ]).then(([destinationBlockchainID, mirror_, destinationEpoch]): IcmBroadcasterView => ({ address: broadcasterAt, destinationBlockchainID, mirror: mirror_, destinationEpoch }))
        : null,
      mirrorAt
        ? Promise.all([
            client.readContract({ address: mirrorAt, abi: indexMirrorAbi, functionName: 'sourceBlockchainID' }),
            client.readContract({ address: mirrorAt, abi: indexMirrorAbi, functionName: 'broadcaster' }),
            client.readContract({ address: mirrorAt, abi: indexMirrorAbi, functionName: 'keys' }),
          ]).then(([sourceBlockchainID, broadcaster_, keys]): IcmMirrorView => ({ address: mirrorAt, sourceBlockchainID, broadcaster: broadcaster_, keys: keys.length }))
        : null,
      homeAt
        ? Promise.all([
            client.readContract({ address: homeAt, abi: settlementTokenHomeAbi, functionName: 'locked' }),
            client.readContract({ address: homeAt, abi: settlementTokenHomeAbi, functionName: 'remote' }),
            client.readContract({ address: homeAt, abi: settlementTokenHomeAbi, functionName: 'remoteBlockchainID' }),
          ]).then(([locked, remote_, remoteBlockchainID]): IcmHomeView => ({ address: homeAt, locked, remote: remote_, remoteBlockchainID }))
        : null,
      remoteAt
        ? Promise.all([
            client.readContract({ address: remoteAt, abi: settlementTokenRemoteAbi, functionName: 'totalSupply' }),
            client.readContract({ address: remoteAt, abi: settlementTokenRemoteAbi, functionName: 'home' }),
            client.readContract({ address: remoteAt, abi: settlementTokenRemoteAbi, functionName: 'homeBlockchainID' }),
          ]).then(([totalSupply, home_, homeBlockchainID]): IcmRemoteView => ({ address: remoteAt, totalSupply, home: home_, homeBlockchainID }))
        : null,
    ]);
    icm = {
      messenger: deployment.icm.messenger,
      blockchainID: deployment.icm.blockchainID,
      messengerHasCode,
      peerChainId: deployment.icm.peer?.chainId,
      broadcaster,
      mirror,
      home,
      remote,
    };
  }
  return { head, rpcChainId, code, icm };
}

/** "single": C-Chain only; "l1": the L1 plus C-Chain over ICM; "multichain-local": both chains on this machine. */
export const MODE_TEXT: Readonly<Record<Deployment['mode'], string>> = {
  single: 'Single chain: every contract on this network, no ICM',
  l1: 'T&E Compute L1 with C-Chain over ICM',
  'multichain-local': 'Two local chains standing in for C-Chain and the L1, linked by a mock ICM messenger',
};
