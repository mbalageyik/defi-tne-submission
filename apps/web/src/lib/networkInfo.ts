/**
 * The Network page's facts and reads (docs/DESIGN.md §9.9): the deployment's contracts with what each
 * one does, the T&E Compute L1 as its genesis defines it (chain id 202612, precompiles, fee market,
 * Warp quorum), the wallet_addEthereumChain request for a network, and live reads of the selected
 * chain (head, whether each contract has code) and of the ICM link when the deployment has one.
 */
import type { Address, Hex, PublicClient } from 'viem';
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
  ComputePriceIndex: 'Compute Price Index: prints, sufficiency flags, published points',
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

export { addChainParams, addChainToWallet, injectedWallet, type AddChainParams, type Eip1193 } from './walletChain.js';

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
  /** Contract name -> whether its address holds code on this chain. */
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

// ── Words that follow the deployment ──────────────────────────────────────────────────────

/** The Network page's lede for the selected network's deployment: it never claims an L1 the deployment does not have. */
export function networkLede(deployment: Deployment | undefined, networkName: string): string {
  if (!deployment) {
    return `This build carries no deployment of the market on ${networkName}. Below are the chain itself and the T&E Compute L1 we are building, as its genesis defines it.`;
  }
  switch (deployment.mode) {
    case 'single': {
      const l1 = deployment.chain?.avalanche;
      const where = l1 ? `${networkName}, an Avalanche L1 on ${l1.network === 'mainnet' ? 'Avalanche Mainnet' : 'Avalanche Fuji'},` : 'one chain';
      return `Where the market runs: ${where} holds every contract of this deployment. Below are its contracts, the index feeds other contracts read, and the T&E Compute L1 we are building, as its genesis defines it.`;
    }
    case 'l1':
      return 'Where the market runs: the T&E Compute L1 holds the order book, escrow and settlement; C-Chain holds USDC and the index feeds; Interchain Messaging (ICM) links the two.';
    case 'multichain-local':
      return 'Where the market runs on this machine: two local chains stand in for C-Chain and the T&E Compute L1, linked by a mock ICM messenger that the keeper relays.';
  }
}

// ── The chain's Avalanche identity (an L1 described by its record) ──────────────────────────

/** The P-Chain records of an Avalanche L1, as the Builder Console links them (scripts/write-deployments-table.mjs). */
const P_CHAIN = {
  fuji: { subnet: 'https://explorer-test.avax.network/subnets/', chain: 'https://build.avax.network/explorer/fuji/p-chain/chain/' },
  mainnet: { subnet: 'https://explorer.avax.network/subnets/', chain: 'https://build.avax.network/explorer/mainnet/p-chain/chain/' },
} as const;

export interface AvalancheIdRow {
  readonly label: 'Subnet ID' | 'Blockchain ID';
  /** The CB58 ID. */
  readonly id: string;
  /** Its P-Chain record, when the network is known. */
  readonly href: string | null;
}

/**
 * The subnet and blockchain IDs of a deployment whose chain is an Avalanche L1 (`chain.avalanche`, written
 * by the deploy-l1 workflow), with links to their P-Chain records: Fuji unless the record says mainnet (or
 * says the chain is not a test network). Empty when the record has none.
 */
export function avalancheIds(deployment: Deployment | undefined): AvalancheIdRow[] {
  const chain = deployment?.chain;
  const a = chain?.avalanche;
  if (!a) return [];
  const network = a.network ?? (chain.testnet === false ? 'mainnet' : 'fuji');
  const links = P_CHAIN[network];
  return [
    ...(a.subnetId ? [{ label: 'Subnet ID' as const, id: a.subnetId, href: `${links.subnet}${a.subnetId}` }] : []),
    ...(a.blockchainId ? [{ label: 'Blockchain ID' as const, id: a.blockchainId, href: `${links.chain}${a.blockchainId}` }] : []),
  ];
}

// ── The deployment as a map: which chain holds which contracts ─────────────────────────────

export interface MapGroup {
  /** "Market", "Index", "Money". */
  readonly label: string;
  readonly items: readonly string[];
}

export interface MapChain {
  readonly chainId: number;
  readonly name: string;
  /** What this chain holds, in a few words. */
  readonly holds: string;
  readonly groups: readonly MapGroup[];
  /** The network selected in the app. */
  readonly current: boolean;
  /** The contracts come from a deployment record of this build; false: as SPEC places them. */
  readonly fromRecord: boolean;
}

export interface MapLink {
  /** "ICM · Teleporter" or "Mock ICM messenger". */
  readonly name: string;
  /** What crosses the link, one line each. */
  readonly carries: readonly { readonly what: string; readonly both: boolean }[];
}

export interface DeploymentMapModel {
  readonly mode: Deployment['mode'];
  /** One chain (single), or the L1 first and C-Chain second. */
  readonly chains: readonly MapChain[];
  readonly link: MapLink | null;
}

const GROUPS: readonly { readonly label: string; readonly names: readonly string[] }[] = [
  { label: 'Market', names: ['CapacityExchange', 'CapacityToken', 'ProviderRegistry', 'DeliveryOracle', 'SettlementKeeper', 'CommitmentDesk'] },
  { label: 'Index', names: ['ComputePriceIndex', 'IndexBroadcaster', 'IndexMirror'] },
  { label: 'Money', names: ['USDC', 'SettlementTokenHome', 'SettlementTokenRemote', 'AssuranceVault'] },
];

/** Where SPEC places the contracts of l1 mode (§2), for the side of the link this build has no record of. */
const SPEC_L1 = ['CapacityExchange', 'CapacityToken', 'ProviderRegistry', 'DeliveryOracle', 'SettlementKeeper', 'CommitmentDesk', 'ComputePriceIndex', 'IndexBroadcaster', 'SettlementTokenRemote', 'AssuranceVault'];
const SPEC_C_CHAIN = ['USDC', 'SettlementTokenHome', 'IndexMirror'];

/** The contract names grouped by what they do, an IndexFeed count with the index, anything unknown last. */
export function mapGroups(names: readonly string[], feeds: number): MapGroup[] {
  const groups = GROUPS.map((g) => ({
    label: g.label,
    items: [...g.names.filter((n) => names.includes(n)), ...(g.label === 'Index' && feeds > 0 ? [`IndexFeed × ${feeds}`] : [])],
  }));
  const known = GROUPS.flatMap((g) => g.names);
  const other = names.filter((n) => !known.includes(n)).sort((a, b) => a.localeCompare(b));
  return [...groups, { label: 'Other', items: other }].filter((g) => g.items.length > 0);
}

/** The market's side of a deployment: the chain whose record holds CapacityExchange. */
const isExecution = (d: Pick<Deployment, 'contracts'>): boolean => d.contracts['CapacityExchange'] !== undefined;

/**
 * Which chain holds which contracts, drawn from the selected network's record: one chain in `single` mode;
 * in `l1` and `multichain-local` the L1 (exchange, escrow and settlement) and C-Chain (USDC and the index
 * feeds) joined by ICM, the other side from its own record when this build has it, else as SPEC places it.
 */
export function deploymentMap(deployment: Deployment, deployments: readonly Deployment[], nameOf: (chainId: number) => string): DeploymentMapModel {
  const feedsOf = (d: Deployment) => Object.keys(d.feeds).length;
  const own: MapChain = {
    chainId: deployment.chainId,
    name: nameOf(deployment.chainId),
    holds:
      deployment.mode === 'single'
        ? 'every contract of the market'
        : isExecution(deployment)
          ? 'the market: order book, escrow and settlement'
          : 'USDC and the index feeds',
    groups: mapGroups(Object.keys(deployment.contracts).filter((n) => deployment.contracts[n] !== undefined), feedsOf(deployment)),
    current: true,
    fromRecord: true,
  };
  if (deployment.mode === 'single') return { mode: 'single', chains: [own], link: null };
  const peerId = deployment.icm?.peer?.chainId;
  const peerRecord = peerId === undefined ? undefined : deployments.find((d) => d.chainId === peerId);
  const execution = isExecution(deployment);
  const peerNames = peerRecord ? Object.keys(peerRecord.contracts).filter((n) => peerRecord.contracts[n] !== undefined) : execution ? SPEC_C_CHAIN : SPEC_L1;
  const peer: MapChain = {
    chainId: peerId ?? 0,
    name: peerId === undefined ? (execution ? 'C-Chain' : 'T&E Compute L1') : nameOf(peerId),
    holds: execution ? 'USDC and the index feeds' : 'the market: order book, escrow and settlement',
    groups: mapGroups(peerNames, peerRecord ? feedsOf(peerRecord) : 0),
    current: false,
    fromRecord: peerRecord !== undefined,
  };
  const link: MapLink = {
    name: deployment.mode === 'multichain-local' ? 'Mock ICM messenger' : 'ICM · Teleporter',
    carries: [
      { what: 'Published index points: IndexBroadcaster to IndexMirror', both: false },
      { what: 'USDC: locked on C-Chain, minted on the L1, and back', both: true },
    ],
  };
  return { mode: deployment.mode, chains: execution ? [own, peer] : [peer, own], link };
}
