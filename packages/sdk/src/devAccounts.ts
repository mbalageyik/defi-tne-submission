/**
 * Local devnet accounts (SPEC §9): the public Hardhat test mnemonic and the role each index plays in
 * the deterministic demo seed. These keys are public knowledge; services accept them only on local
 * chains (31337, 202612) and never as a default anywhere else. Browser-safe.
 */
import type { HDAccount } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { isLocalChain } from './chains.js';

/** The Hardhat / Foundry default test mnemonic (public). */
export const HARDHAT_MNEMONIC = 'test test test test test test test test test test test junk';

export type DevAccountRole =
  | 'ops'
  | 'attestor'
  | 'consentAuthority'
  | 'treasury'
  | 'provider'
  | 'buyer'
  | 'liquidityProvider'
  | 'corporateSeller';

export interface DevAccountInfo {
  readonly index: number;
  readonly role: DevAccountRole;
  readonly name: string;
}

/**
 * SPEC §9 demo seed roles by mnemonic index (dense from 0). All names are fictional. #18–#27 are the
 * participants the index rules need: four more US East G1 data centers, two more buyers and four more
 * holders of unused commitments.
 */
export const DEV_ACCOUNTS: readonly DevAccountInfo[] = [
  { index: 0, role: 'ops', name: 'T&E Ops' },
  { index: 1, role: 'attestor', name: 'Attestor 1' },
  { index: 2, role: 'consentAuthority', name: 'Provider consent desk (simulated)' },
  { index: 3, role: 'treasury', name: 'T&E Treasury' },
  { index: 4, role: 'provider', name: 'Halden Compute' },
  { index: 5, role: 'provider', name: 'Brightwater DC' },
  { index: 6, role: 'provider', name: 'Kestrel Labs' },
  { index: 7, role: 'provider', name: 'Nordlys AI' },
  { index: 8, role: 'provider', name: 'Calder Cloud' },
  { index: 9, role: 'provider', name: 'Lisbon Homelab (RTX 4090)' },
  { index: 10, role: 'provider', name: 'Ostrava GPU Co-op (2× Mac Studio)' },
  { index: 11, role: 'buyer', name: 'Atlas Robotics' },
  { index: 12, role: 'buyer', name: 'Meridian Bank AI team' },
  { index: 13, role: 'buyer', name: 'Indie developer' },
  { index: 14, role: 'buyer', name: 'Kuzey Research Lab' },
  { index: 15, role: 'buyer', name: 'Fjord Health' },
  { index: 16, role: 'liquidityProvider', name: 'Assurance LP' },
  { index: 17, role: 'corporateSeller', name: 'Corporate holder of an unused commitment' },
  { index: 18, role: 'provider', name: 'Ashgrove Compute' },
  { index: 19, role: 'provider', name: 'Tidewater GPU Cloud' },
  { index: 20, role: 'provider', name: 'Cobalt Ridge AI' },
  { index: 21, role: 'provider', name: 'Harborline Inference' },
  { index: 22, role: 'buyer', name: 'Pinecrest Legal Tech' },
  { index: 23, role: 'buyer', name: 'Orbita Games' },
  { index: 24, role: 'corporateSeller', name: 'Brackenridge Insurance' },
  { index: 25, role: 'corporateSeller', name: 'Solenne Retail Group' },
  { index: 26, role: 'corporateSeller', name: 'Quarry Lane Logistics' },
  { index: 27, role: 'corporateSeller', name: 'Tamsin Media' },
];

/** Mnemonic index of the account that plays `role` first in the seed (e.g. 'ops' → 0, 'attestor' → 1). */
export function devAccountIndex(role: DevAccountRole): number {
  const info = DEV_ACCOUNTS.find((a) => a.role === role);
  if (!info) throw new RangeError(`no dev account plays ${role}`);
  return info.index;
}

const cache = new Map<number, HDAccount>();

/** The local devnet account at `index` of the public test mnemonic (m/44'/60'/0'/0/index). */
export function devAccount(index: number): HDAccount {
  if (!Number.isSafeInteger(index) || index < 0 || index > 1_000) throw new RangeError(`invalid dev account index ${index}`);
  let account = cache.get(index);
  if (!account) {
    account = mnemonicToAccount(HARDHAT_MNEMONIC, { addressIndex: index });
    cache.set(index, account);
  }
  return account;
}

/**
 * The dev account at `index`, but only on a local chain: services use this as their default key on
 * 31337 / 202612 and refuse to start without an explicit key anywhere else.
 */
export function devAccountForChain(chainId: number, index: number): HDAccount | undefined {
  return isLocalChain(chainId) ? devAccount(index) : undefined;
}
