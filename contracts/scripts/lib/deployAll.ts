/**
 * Deploys and wires the whole protocol with plain viem (bytecode from contracts/artifacts). Used by
 * scripts/deploy.ts and by test/e2e.lifecycle.test.ts.
 *
 * Modes (SPEC §2):
 *  - `single`: everything on one chain. Settlement token = MockUSDC ("tUSDC"), or an existing ERC-20.
 *  - `l1`: core contracts on the T&E L1 with SettlementTokenRemote (USDC bridged over ICM) as settlement
 *    token; on C-Chain the USDC (existing or MockUSDC on test networks), SettlementTokenHome, IndexMirror
 *    and its IndexFeeds. Both chains use the TeleporterMessenger at the same address.
 *  - `multichain-local`: `l1` on two local nodes (31337 = C-Chain, 202612 = T&E L1) with a
 *    MockTeleporterMessenger on each; the deployer (and `relayers`) hold RELAYER_ROLE on both.
 *
 * Roles (SPEC §4, §9): the deployer is the admin of every contract (DEFAULT_ADMIN_ROLE + GOVERNOR_ROLE)
 * and the Ops account: LISTER_ROLE on the token, KYB / OPERATOR / PAUSER on the desk, PAUSER on the
 * exchange. Attestors: the oracle committee, and ATTESTOR_ROLE on the registry and on the desk (the same
 * accounts unless `registryAttestors` / `deskAttestors` name others, which keeps the registry and desk
 * keys off the gateway host that holds the oracle key). The exchange
 * gets MINTER_ROLE on the token, RECORDER_ROLE on the index, LEVY_ROLE and COVER_ROLE on the vault; the
 * desk RECORDER_ROLE on the index. The consent authority signs for the instrument family
 * PTU.AZURE-OPENAI. Index keys of SPEC §9 are labelled (which makes them known to the index) and get an
 * IndexFeed each.
 *
 * Resuming: with a DeployJournal (deploy.ts keeps one in a file on live networks), a run that stopped
 * half-way (out of gas, an RPC failure) is simply run again: every contract it deployed is reused and every
 * write it completed is not sent again, so only the remaining steps cost gas.
 */
import {
  getAddress,
  keccak256,
  parseAbi,
  stringToBytes,
  zeroAddress,
  zeroHash,
  type Abi,
  type Address,
  type ContractConstructorArgs,
  type Hex,
} from 'viem';
import { abiOf, artifact, type Abis, type DeployableName } from './artifacts.js';
import { send, type ChainContext, type Wallet } from './chain.js';
import {
  DEFAULT_EXCHANGE_PARAMS,
  DataClass,
  Grade,
  Region,
  Roles,
  indexKey,
  instrumentId,
  keyLabel,
  sliceIndexKey,
  sliceKeyLabel,
  type DeploymentMode,
  type IcmInfo,
} from './sdk.js';

// ── fixed configuration ─────────────────────────────────────────────────────────────────

/** Instrument family of the demo commitment slices (SPEC §9 step 5). */
export const SLICE_INSTRUMENT = 'PTU.AZURE-OPENAI';

export interface IndexKeySpec {
  readonly label: string;
  readonly key: Hex;
  readonly description: string;
  /**
   * DGT keys: CapacityExchange reference price ($/M dTok) set at deploy, used for primary trading while the
   * index has no value for the key (SPEC §9 price levels).
   */
  readonly referencePrice?: bigint;
}

/** The index keys labelled at deploy and served by IndexFeeds (SPEC §9 step 1). */
export const INDEX_KEYS: readonly IndexKeySpec[] = [
  ...(
    [
      [Grade.G1, Region.USE, DataClass.D2, 4_800_000n],
      [Grade.G2, Region.EUW, DataClass.D2, 2_450_000n],
      [Grade.G3, Region.EUW, DataClass.D1, 1_150_000n],
      [Grade.G4, Region.EUW, DataClass.D0, 620_000n],
    ] as const
  ).map(([g, r, d, referencePrice]) => ({
    label: keyLabel(g, r, d),
    key: indexKey(g, r, d),
    description: `${keyLabel(g, r, d)} compute price, $ per 1M dTok`,
    referencePrice,
  })),
  {
    label: sliceKeyLabel(SLICE_INSTRUMENT),
    key: sliceIndexKey(instrumentId(SLICE_INSTRUMENT)),
    description: `${sliceKeyLabel(SLICE_INSTRUMENT)} assignment price per 1.000000 of face value`,
  },
];

/** Default metadata base URI of CapacityToken (`uri(id)` = base + id). */
export const DEFAULT_TOKEN_BASE_URI = 'tne://series/';

/** Address of the Avalanche Warp precompile, whose getBlockchainID() names the chain for ICM. */
export const WARP_PRECOMPILE: Address = '0x0200000000000000000000000000000000000005';
const warpAbi = parseAbi(['function getBlockchainID() view returns (bytes32)']);

/** Blockchain ID of a local chain behind a MockTeleporterMessenger (deterministic per chain id). */
export const localBlockchainID = (chainId: number): Hex => keccak256(stringToBytes(`tne.local-blockchain:${chainId}`));

// ── options and results ─────────────────────────────────────────────────────────────────

/** Accounts the deployment wires in. The admin / Ops account is the deployer of each chain. */
export interface DeployAccounts {
  /** DeliveryOracle attestors (the committee that signs delivery reports). */
  readonly attestors: readonly Address[];
  /** Oracle signatures required (default 1). */
  readonly attestorThreshold?: number;
  /** ATTESTOR_ROLE holders on ProviderRegistry (qualify, derank, suspend); default: `attestors`. */
  readonly registryAttestors?: readonly Address[];
  /** ATTESTOR_ROLE holders on CommitmentDesk (attest, reject slices); default: `attestors`. */
  readonly deskAttestors?: readonly Address[];
  readonly consentAuthority: Address;
  readonly treasury: Address;
  /** Extra RELAYER_ROLE holders on mock messengers (the deployer always has it). */
  readonly relayers?: readonly Address[];
}

/** A chain to deploy on: its context and the deployer's wallet there. */
export interface DeployTarget {
  readonly ctx: ChainContext;
  readonly wallet: Wallet;
}

/** A contract an earlier run deployed in a journaled step. */
export interface JournalDeployment {
  readonly address: Address;
  /** Block of its deployment transaction. */
  readonly blockNumber: number;
}

/**
 * The steps a deployment has completed, so that running it again after a failure resumes it. A step is
 * named by its chain, contract, bytecode (deployments) or address and function (writes), and arguments
 * (journalStep), so only the same step of the same plan matches; a changed contract or setting is deployed
 * or sent anew.
 */
export interface DeployJournal {
  /** The contract an earlier run deployed in `step`, if any. */
  deployed(step: string): JournalDeployment | undefined;
  /** Whether an earlier run completed the write `step`. */
  wrote(step: string): boolean;
  /** Records a completed step (with the contract, for a deployment). */
  record(step: string, deployed?: JournalDeployment): void;
}

/** A journal held in memory (tests; deploy.ts keeps a FileDeployJournal on live networks). */
export class MemoryDeployJournal implements DeployJournal {
  readonly steps = new Map<string, JournalDeployment | true>();

  deployed(step: string): JournalDeployment | undefined {
    const v = this.steps.get(step);
    return v === undefined || v === true ? undefined : v;
  }

  wrote(step: string): boolean {
    return this.steps.get(step) === true;
  }

  record(step: string, deployed?: JournalDeployment): void {
    this.steps.set(step, deployed ?? true);
  }
}

const stableJson = (value: unknown): string => JSON.stringify(value, (_, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));

/** The journal name of one step: "<chainId> <what> <hash of its code and arguments>". */
export function journalStep(chainId: number, what: string, ...parts: readonly unknown[]): string {
  return `${chainId} ${what} ${keccak256(stringToBytes(stableJson(parts))).slice(0, 18)}`;
}

export interface DeployOptions {
  readonly mode: DeploymentMode;
  readonly accounts: DeployAccounts;
  /** ComputePriceIndex period, seconds (default 3,600). */
  readonly indexPeriod?: bigint;
  /** CapacityExchange report grace, seconds (default 3,600). */
  readonly reportGrace?: bigint;
  /** An existing settlement token: on the single chain, or on C-Chain in l1 mode. Default: deploy MockUSDC. */
  readonly settlementToken?: Address;
  readonly tokenBaseURI?: string;
  /** l1 mode: the TeleporterMessenger (same address on both chains). */
  readonly teleporterMessenger?: Address;
  /**
   * l1 mode: the blockchain IDs the operator expects. The IDs are always read from each chain's Warp
   * precompile (they become immutable in the bridge and the mirror); one given here that differs stops
   * the deploy before anything is sent.
   */
  readonly blockchainIDs?: { readonly core?: Hex; readonly cchain?: Hex };
  /** Resume from (and record into) this journal: steps it holds are not sent again. */
  readonly journal?: DeployJournal;
  readonly log?: (line: string) => void;
}

/** What was deployed on one chain. */
export interface ChainDeployment {
  readonly chainId: number;
  readonly deployer: Address;
  /** Block of the first deployment transaction on this chain. */
  readonly blockNumber: number;
  readonly contracts: Readonly<Record<string, Address>>;
  readonly feeds: Readonly<Record<string, Address>>;
  readonly icm: IcmInfo | null;
}

export interface DeployResult {
  readonly mode: DeploymentMode;
  /** The chain of the exchange (the single chain, or the T&E L1). */
  readonly core: ChainDeployment;
  /** C-Chain in l1 / multichain-local mode. */
  readonly cchain?: ChainDeployment;
  readonly accounts: {
    readonly ops: Address;
    /** DeliveryOracle attestors. */
    readonly attestors: readonly Address[];
    /** ATTESTOR_ROLE holders on ProviderRegistry and on CommitmentDesk. */
    readonly registryAttestors: readonly Address[];
    readonly deskAttestors: readonly Address[];
    readonly consentAuthority: Address;
    readonly treasury: Address;
  };
  readonly params: {
    readonly indexPeriod: number;
    readonly reportGrace: number;
    /** What USDC is on the core chain: MockUSDC (mintable test token), SettlementTokenRemote or external. */
    readonly settlementToken: 'MockUSDC' | 'SettlementTokenRemote' | 'external';
  };
}

// ── deployment ──────────────────────────────────────────────────────────────────────────

/** Tracks one chain's deployment: addresses, first block, and a deploy helper. */
class ChainDeployer {
  readonly contracts: Record<string, Address> = {};
  readonly feeds: Record<string, Address> = {};
  firstBlock: bigint | undefined;

  readonly target: DeployTarget;
  readonly log: (line: string) => void;
  private readonly tag: string;
  private readonly journal: DeployJournal | undefined;

  constructor(target: DeployTarget, log: (line: string) => void, tag: string, journal?: DeployJournal) {
    this.target = target;
    this.log = log;
    this.tag = tag;
    this.journal = journal;
  }

  get ctx(): ChainContext {
    return this.target.ctx;
  }

  get wallet(): Wallet {
    return this.target.wallet;
  }

  get deployer(): Address {
    return this.target.wallet.account.address;
  }

  /**
   * Deploys `name` with `args`; records it under `record` (default: the contract name). With a journal, the
   * contract an earlier run deployed with the same bytecode and arguments is reused when it has code.
   */
  async deploy<N extends DeployableName>(name: N, args: ContractConstructorArgs<Abis[N]>, record: string | null = name): Promise<Address> {
    const { abi, bytecode } = artifact(name);
    const step = journalStep(this.ctx.chainId, `deploy ${name}`, keccak256(bytecode), args);
    const earlier = this.journal?.deployed(step);
    let address: Address;
    let block: bigint;
    let note = '';
    if (earlier !== undefined) {
      // a journal of another chain state (the steps it skips would be missing here): stop, never mix
      if (!(await this.hasCode(earlier.address))) {
        throw new Error(
          `the deployment journal names ${record ?? name} at ${earlier.address}, which has no code on chain ${this.ctx.chainId}: ` +
            'it does not belong to this chain; delete it to deploy from the start',
        );
      }
      address = getAddress(earlier.address);
      block = BigInt(earlier.blockNumber);
      note = ' (deployed by an earlier run)';
    } else {
      const receipt = await send(this.ctx, `deploy ${name} on chain ${this.ctx.chainId}`, () =>
        this.wallet.deployContract({ abi: abi as Abi, bytecode, args: args as readonly unknown[] }),
      );
      if (!receipt.contractAddress) throw new Error(`deploy ${name}: the receipt has no contract address`);
      address = getAddress(receipt.contractAddress);
      block = receipt.blockNumber;
      this.journal?.record(step, { address, blockNumber: Number(block) });
    }
    if (this.firstBlock === undefined || block < this.firstBlock) this.firstBlock = block;
    if (record) this.contracts[record] = address;
    this.log(`  ${this.tag} ${(record ?? name).padEnd(24)} ${address}${note}`);
    return address;
  }

  /**
   * Sends a write to a deployed contract, typed by the SDK ABI of `name`; skipped when the journal holds it
   * (every write of the deployment is idempotent, so one sent again after a lost journal entry is harmless).
   */
  async write<N extends DeployableName>(name: N, address: Address, functionName: string, args: readonly unknown[]): Promise<void> {
    const step = journalStep(this.ctx.chainId, `${name}.${functionName}`, address, args);
    if (this.journal?.wrote(step)) return;
    await send(this.ctx, `${name}.${functionName} on chain ${this.ctx.chainId}`, () =>
      this.wallet.writeContract({ address, abi: abiOf(name) as Abi, functionName, args }),
    );
    this.journal?.record(step);
  }

  private async hasCode(address: Address): Promise<boolean> {
    const code = await this.ctx.publicClient.getCode({ address });
    return code !== undefined && code !== '0x';
  }

  async grant<N extends DeployableName>(name: N, address: Address, role: keyof typeof Roles, to: Address): Promise<void> {
    await this.write(name, address, 'grantRole', [Roles[role], to]);
  }

  result(icm: IcmInfo | null): ChainDeployment {
    return {
      chainId: this.ctx.chainId,
      deployer: this.deployer,
      blockNumber: Number(this.firstBlock ?? 0n),
      contracts: { ...this.contracts },
      feeds: { ...this.feeds },
      icm,
    };
  }
}

async function readBlockchainID(target: DeployTarget): Promise<Hex> {
  try {
    const id = await target.ctx.publicClient.readContract({ address: WARP_PRECOMPILE, abi: warpAbi, functionName: 'getBlockchainID' });
    if (id === zeroHash) throw new Error('zero blockchain ID');
    return id;
  } catch (error) {
    throw new Error(
      `cannot read the blockchain ID of chain ${target.ctx.chainId} from the Warp precompile (${(error as Error).message.split('\n')[0]}); ` +
        'ICM needs Warp on both chains',
    );
  }
}

/**
 * The chain's own blockchain ID (Warp precompile). `expected` (an operator-supplied value) must match it:
 * a wrong ID would be frozen into the bridge and the mirror, and USDC sent over it could never arrive.
 */
async function blockchainIDOf(target: DeployTarget, expected: Hex | undefined, variable: string, what: string): Promise<Hex> {
  const id = await readBlockchainID(target);
  if (expected !== undefined && expected.toLowerCase() !== id.toLowerCase()) {
    throw new Error(`${variable} ${expected} is not the blockchain ID of ${what} (chain ${target.ctx.chainId}): its Warp precompile says ${id}; nothing was deployed`);
  }
  return id;
}

const decimalsAbi = parseAbi(['function decimals() view returns (uint8)']);

/** An existing settlement token must exist and have 6 decimals, as every price and amount assumes (SPEC §3). */
async function checkSettlementToken(target: DeployTarget, token: Address): Promise<void> {
  await requireCode(target, token, 'the settlement token');
  let decimals: number;
  try {
    decimals = await target.ctx.publicClient.readContract({ address: token, abi: decimalsAbi, functionName: 'decimals' });
  } catch (error) {
    throw new Error(`the settlement token at ${token} on chain ${target.ctx.chainId} has no decimals() (${(error as Error).message.split('\n')[0]})`);
  }
  if (decimals !== 6) {
    throw new Error(`the settlement token at ${token} on chain ${target.ctx.chainId} has ${decimals} decimals; prices and amounts assume 6 (USDC); nothing was deployed`);
  }
}

async function requireCode(target: DeployTarget, address: Address, what: string): Promise<void> {
  const code = await target.ctx.publicClient.getCode({ address });
  if (!code || code === '0x') throw new Error(`${what} has no code at ${address} on chain ${target.ctx.chainId}`);
}

/** Deploys the exchange's contracts on `d` with `usdc` as settlement token and wires their roles. */
async function deployCore(d: ChainDeployer, usdc: Address, opts: DeployOptions, indexPeriod: bigint, reportGrace: bigint): Promise<void> {
  const admin = d.deployer;
  const { accounts } = opts;
  if (accounts.attestors.length === 0) throw new Error('at least one attestor is required');
  const threshold = accounts.attestorThreshold ?? 1;
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > accounts.attestors.length) {
    throw new Error(`attestor threshold ${threshold} must be between 1 and ${accounts.attestors.length}`);
  }

  const registry = await d.deploy('ProviderRegistry', [admin]);
  const token = await d.deploy('CapacityToken', [admin, opts.tokenBaseURI ?? DEFAULT_TOKEN_BASE_URI]);
  const oracle = await d.deploy('DeliveryOracle', [admin, token, [...accounts.attestors], threshold]);
  const index = await d.deploy('ComputePriceIndex', [admin, registry, indexPeriod]);
  const vault = await d.deploy('AssuranceVault', [admin, usdc]);
  const params = { ...DEFAULT_EXCHANGE_PARAMS, reportGrace };
  const exchange = await d.deploy('CapacityExchange', [admin, usdc, token, registry, oracle, index, vault, accounts.treasury, params]);
  const desk = await d.deploy('CommitmentDesk', [admin, usdc, index, accounts.treasury]);
  await d.deploy('SettlementKeeper', [exchange, token]);

  d.log('  wiring roles');
  await d.grant('CapacityToken', token, 'LISTER_ROLE', admin);
  await d.grant('CapacityToken', token, 'MINTER_ROLE', exchange);
  await d.grant('ComputePriceIndex', index, 'RECORDER_ROLE', exchange);
  await d.grant('ComputePriceIndex', index, 'RECORDER_ROLE', desk);
  await d.grant('AssuranceVault', vault, 'LEVY_ROLE', exchange);
  await d.grant('AssuranceVault', vault, 'COVER_ROLE', exchange);
  await d.grant('CapacityExchange', exchange, 'PAUSER_ROLE', admin);
  for (const a of accounts.registryAttestors ?? accounts.attestors) await d.grant('ProviderRegistry', registry, 'ATTESTOR_ROLE', a);
  for (const a of accounts.deskAttestors ?? accounts.attestors) await d.grant('CommitmentDesk', desk, 'ATTESTOR_ROLE', a);
  await d.grant('CommitmentDesk', desk, 'KYB_ROLE', admin);
  await d.grant('CommitmentDesk', desk, 'OPERATOR_ROLE', admin);
  await d.grant('CommitmentDesk', desk, 'PAUSER_ROLE', admin);
  await d.write('CommitmentDesk', desk, 'setConsentAuthority', [instrumentId(SLICE_INSTRUMENT), accounts.consentAuthority]);

  d.log('  labelling index keys and deploying feeds');
  for (const k of INDEX_KEYS) {
    await d.write('ComputePriceIndex', index, 'setLabel', [k.key, k.label]);
    d.feeds[k.label] = await d.deploy('IndexFeed', [index, k.key, k.description], null);
    // primary trading needs a reference price until the index publishes a value for the key
    if (k.referencePrice !== undefined) await d.write('CapacityExchange', exchange, 'setReferencePrice', [k.key, k.referencePrice]);
  }
}

/** Deploys MockUSDC on `d` unless `existing` is given; resolves to the settlement token's address. */
async function settlementTokenOn(d: ChainDeployer, existing: Address | undefined): Promise<Address> {
  if (existing) {
    await requireCode(d.target, existing, 'the settlement token');
    d.contracts['USDC'] = getAddress(existing);
    d.log(`  ${'USDC (existing)'.padEnd(24)} ${existing}`);
    return getAddress(existing);
  }
  return d.deploy('MockUSDC', [], 'USDC');
}

/**
 * Deploys and wires everything for `opts.mode`. `core` is the chain of the exchange (the single chain,
 * or the T&E L1); `cchain` is required in l1 / multichain-local mode.
 */
export async function deployAll(targets: { readonly core: DeployTarget; readonly cchain?: DeployTarget }, opts: DeployOptions): Promise<DeployResult> {
  const log = opts.log ?? (() => undefined);
  const indexPeriod = opts.indexPeriod ?? 3_600n;
  const reportGrace = opts.reportGrace ?? 3_600n;
  if (indexPeriod <= 0n) throw new Error('indexPeriod must be positive');
  if (reportGrace > 30n * 86_400n) throw new Error('reportGrace must be at most 30 days');
  const core = new ChainDeployer(targets.core, log, `[${targets.core.ctx.chainId}]`, opts.journal);
  const accounts = {
    ops: core.deployer,
    attestors: [...opts.accounts.attestors],
    registryAttestors: [...(opts.accounts.registryAttestors ?? opts.accounts.attestors)],
    deskAttestors: [...(opts.accounts.deskAttestors ?? opts.accounts.attestors)],
    consentAuthority: opts.accounts.consentAuthority,
    treasury: opts.accounts.treasury,
  };
  const params = { indexPeriod: Number(indexPeriod), reportGrace: Number(reportGrace) };
  // an existing settlement token is checked before anything is sent
  if (opts.settlementToken) await checkSettlementToken(opts.mode === 'single' ? targets.core : (targets.cchain ?? targets.core), opts.settlementToken);

  if (opts.mode === 'single') {
    if (targets.cchain) throw new Error('single mode deploys on one chain; do not pass a C-Chain target');
    log(`single mode on chain ${core.ctx.chainId}`);
    const usdc = await settlementTokenOn(core, opts.settlementToken);
    await deployCore(core, usdc, opts, indexPeriod, reportGrace);
    return {
      mode: 'single',
      core: core.result(null),
      accounts,
      params: { ...params, settlementToken: opts.settlementToken ? 'external' : 'MockUSDC' },
    };
  }

  // ── l1 / multichain-local ──
  if (!targets.cchain) throw new Error(`${opts.mode} mode needs a C-Chain target`);
  const cchain = new ChainDeployer(targets.cchain, log, `[${targets.cchain.ctx.chainId}]`, opts.journal);
  if (cchain.ctx.chainId === core.ctx.chainId) throw new Error(`C-Chain and the T&E L1 must be different chains (both are ${core.ctx.chainId})`);
  const relayers = [...new Set([...(opts.accounts.relayers ?? [])].map((a) => getAddress(a)))];

  let coreMessenger: Address;
  let cchainMessenger: Address;
  let coreID: Hex;
  let cchainID: Hex;
  if (opts.mode === 'multichain-local') {
    if (!core.ctx.local || !cchain.ctx.local) throw new Error('multichain-local mode runs on local devnets only (31337 and 202612)');
    log(`multichain-local mode: C-Chain ${cchain.ctx.chainId}, T&E L1 ${core.ctx.chainId}`);
    coreID = localBlockchainID(core.ctx.chainId);
    cchainID = localBlockchainID(cchain.ctx.chainId);
    cchainMessenger = await cchain.deploy('MockTeleporterMessenger', [cchainID], null);
    coreMessenger = await core.deploy('MockTeleporterMessenger', [coreID], null);
    for (const r of relayers) {
      if (r !== cchain.deployer) await cchain.grant('MockTeleporterMessenger', cchainMessenger, 'RELAYER_ROLE', r);
      if (r !== core.deployer) await core.grant('MockTeleporterMessenger', coreMessenger, 'RELAYER_ROLE', r);
    }
  } else {
    const messenger = opts.teleporterMessenger;
    if (!messenger) throw new Error('l1 mode needs the TeleporterMessenger address (TELEPORTER_MESSENGER)');
    log(`l1 mode: C-Chain ${cchain.ctx.chainId}, T&E L1 ${core.ctx.chainId}, TeleporterMessenger ${messenger}`);
    await requireCode(targets.cchain, messenger, 'the TeleporterMessenger');
    await requireCode(targets.core, messenger, 'the TeleporterMessenger');
    coreMessenger = getAddress(messenger);
    cchainMessenger = getAddress(messenger);
    coreID = await blockchainIDOf(targets.core, opts.blockchainIDs?.core, 'L1_BLOCKCHAIN_ID', 'the T&E L1');
    cchainID = await blockchainIDOf(targets.cchain, opts.blockchainIDs?.cchain, 'CCHAIN_BLOCKCHAIN_ID', 'C-Chain');
  }
  if (coreID.toLowerCase() === cchainID.toLowerCase()) throw new Error('the two chains have the same ICM blockchain ID');

  // C-Chain: settlement token and its home contract
  const cUsdc = await settlementTokenOn(cchain, opts.settlementToken);
  const home = await cchain.deploy('SettlementTokenHome', [cchain.deployer, cchainMessenger, cUsdc]);

  // T&E L1: bridged settlement token, core contracts, broadcaster (destination set once the mirror exists)
  const remote = await core.deploy('SettlementTokenRemote', [core.deployer, coreMessenger, cchainID, home]);
  core.contracts['USDC'] = remote;
  await deployCore(core, remote, opts, indexPeriod, reportGrace);
  const index = core.contracts['ComputePriceIndex']!;
  const broadcaster = await core.deploy('IndexBroadcaster', [core.deployer, coreMessenger, index, zeroHash, zeroAddress]);

  // C-Chain: mirror, its feeds and labels; the home contract learns its remote
  const mirror = await cchain.deploy('IndexMirror', [cchain.deployer, cchainMessenger, coreID, broadcaster]);
  await cchain.write('SettlementTokenHome', home, 'setRemote', [coreID, remote]);
  for (const k of INDEX_KEYS) {
    await cchain.write('IndexMirror', mirror, 'setLabel', [k.key, k.label]);
    cchain.feeds[k.label] = await cchain.deploy('IndexFeed', [mirror, k.key, `${k.description}, mirrored from the T&E L1`], null);
  }

  // T&E L1: point the broadcaster at the mirror
  await core.write('IndexBroadcaster', broadcaster, 'setDestination', [cchainID, mirror]);

  const coreIcm: IcmInfo = {
    messenger: coreMessenger,
    blockchainID: coreID,
    peer: {
      chainId: cchain.ctx.chainId,
      blockchainID: cchainID,
      messenger: cchainMessenger,
      SettlementTokenHome: home,
      IndexMirror: mirror,
    },
  };
  const cchainIcm: IcmInfo = {
    messenger: cchainMessenger,
    blockchainID: cchainID,
    peer: {
      chainId: core.ctx.chainId,
      blockchainID: coreID,
      messenger: coreMessenger,
      SettlementTokenRemote: remote,
      IndexBroadcaster: broadcaster,
    },
  };
  return {
    mode: opts.mode,
    core: core.result(coreIcm),
    cchain: cchain.result(cchainIcm),
    accounts,
    params: { ...params, settlementToken: 'SettlementTokenRemote' },
  };
}
