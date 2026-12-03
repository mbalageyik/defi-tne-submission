/**
 * Shared test fixtures: a series, exchange params, a deployment and protocol on the local devnet, book
 * orders and ticket accounts. Addresses are the public Hardhat test accounts.
 */
import { DEFAULT_EXCHANGE_PARAMS, indexKey, lotDTok, parseDeployment, ProviderKind, ProviderStatus, Side, Source, type Deployment, type Series } from '@tne/sdk';
import type { Address } from 'viem';
import type { BookOrder } from '../src/lib/book.js';
import { resolveProtocol, type DeployedProtocol } from '../src/lib/protocol.js';
import type { TicketAccount, TicketEnv } from '../src/lib/ticket.js';

/** 4 Dec 2026 11:00 UTC. */
export const START = BigInt(Date.UTC(2026, 11, 4, 11) / 1000);
export const END = START + 3_600n;
export const HOUR = 3_600n;

export const ADDR = {
  ops: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
  brightwater: '0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc',
  kestrel: '0x976EA74026E726554dB657fA54763abd0C3a0aa9',
  lisbon: '0xa0Ee7A142d267C1f36714E4a8F75612F20a79720',
  atlas: '0x71bE63f3384f5fb98995898A86B02Fb2426c5788',
  indie: '0x1CBd3b2770909D4e10f157cABC84C7264073C9Ec',
  fjord: '0xcd3B766CCDd6AE721141F452C550Ca635964ce71',
} as const satisfies Record<string, Address>;

/** DGT.G2.EUW.D2.H.2026-12-04T11: lot 10,000 dTPM = 600,000 dTok, tick $0.005. */
export const SERIES: Series = {
  grade: 2,
  region: 1,
  dataClass: 2,
  window: 0,
  start: START,
  end: END,
  lotDTPM: 10_000,
  minLots: 1,
  tick: 5_000n,
  lotDTok: lotDTok(START, END),
  indexKey: indexKey(2, 1, 2),
};

export const PARAMS = DEFAULT_EXCHANGE_PARAMS;

export const CONTRACTS = {
  USDC: '0x5FbDB2315678afecb367f032d93F642f64180aa3',
  ProviderRegistry: '0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512',
  CapacityToken: '0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0',
  DeliveryOracle: '0xCf7Ed3AccA5a467e9e704C703E8D87F634fB0Fc9',
  ComputePriceIndex: '0xDc64a140Aa3E981100a9becA4E685f962f0cF6C9',
  AssuranceVault: '0x5FC8d32690cc91D4c39d9d3abcBD16989F875707',
  CapacityExchange: '0x0165878A594ca255338adfa4d48449f69242Eb8F',
  CommitmentDesk: '0xa513E6E4b8f2a923D98304ec87F64353C4D5C853',
  SettlementKeeper: '0x2279B7A0a67DB372996a5FaB50D91eAA73d2eBe6',
} as const satisfies Record<string, Address>;

/** A single-mode deployment document on `chainId` (validated by the SDK's schema). */
export function deployment(chainId = 31337, contracts: Readonly<Record<string, Address>> = CONTRACTS, blockNumber = 1): Deployment {
  return parseDeployment(
    {
      chainId,
      network: chainId === 31337 ? 'localhost' : chainId === 43113 ? 'fuji' : 'tne-l1-local',
      mode: 'single',
      deployedAt: '2026-12-03T11:38:34.830Z',
      blockNumber,
      deployer: ADDR.ops,
      explorer: chainId === 43113 ? 'https://testnet.snowtrace.io' : null,
      contracts,
      feeds: {},
      icm: null,
      accounts: {
        ops: ADDR.ops,
        treasury: '0x90F79bf6EB2c4f870365E785982E1f101E93b906',
        attestors: ['0x70997970C51812dc3A010C7d01b50e0d17dc79C8'],
        consentAuthority: '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC',
      },
      params: { indexPeriod: 3600, reportGrace: 3600, settlementToken: 'MockUSDC' },
    },
    'test deployment',
  );
}

export function protocol(chainId = 31337): DeployedProtocol {
  const p = resolveProtocol(chainId, [deployment(chainId)]);
  if (p.status !== 'deployed') throw new Error('fixture protocol is not deployed');
  return p;
}

let nextId = 1n;
export function order(o: Partial<BookOrder> & Pick<BookOrder, 'side' | 'price'>): BookOrder {
  const id = o.id ?? nextId++;
  return {
    id,
    seriesId: 1n,
    maker: ADDR.brightwater,
    source: Source.Primary,
    lots: o.remaining ?? 6n,
    remaining: 6n,
    createdAt: START - HOUR,
    active: true,
    ...o,
  };
}

export const ask = (price: bigint, extra: Partial<BookOrder> = {}): BookOrder => order({ side: Side.Ask, price, ...extra });
export const bid = (price: bigint, extra: Partial<BookOrder> = {}): BookOrder =>
  order({ side: Side.Bid, price, maker: ADDR.atlas, ...extra });

/** A funded buyer with no allowance and no units. */
export function buyer(extra: Partial<TicketAccount> = {}): TicketAccount {
  return {
    address: ADDR.indie,
    balance: 1_000_000_000n,
    allowance: 0n,
    units: 0n,
    approvedForAll: false,
    eligible: false,
    provider: undefined,
    collateral: { deposited: 0n, required: 0n, openNotional: 0n },
    ...extra,
  };
}

/** A qualified data-center provider eligible for SERIES with ample collateral. */
export function provider(extra: Partial<TicketAccount> = {}): TicketAccount {
  return {
    address: ADDR.brightwater,
    balance: 2_000_000_000n,
    allowance: 0n,
    units: 0n,
    approvedForAll: false,
    eligible: true,
    provider: { kind: ProviderKind.DataCenter, status: ProviderStatus.Qualified, grade: 2, region: 1, dataClass: 2 },
    collateral: { deposited: 10_000_000_000n, required: 5_000_000_000n, openNotional: 0n },
    ...extra,
  };
}

export function env(extra: Partial<TicketEnv> = {}): TicketEnv {
  return { now: START - HOUR, series: SERIES, params: PARAMS, paused: false, account: buyer(), tokenSymbol: 'tUSDC', ...extra };
}
