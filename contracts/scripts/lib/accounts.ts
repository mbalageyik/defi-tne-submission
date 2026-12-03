/**
 * The demo accounts of SPEC §9 (indices 0–27) as signing accounts. All names are fictional.
 *
 * - Local devnets (31337, 202612) without DEPLOYER_KEY: the public Hardhat test mnemonic, index i
 *   (`devAccount(i)`). These keys are public and only ever used on local chains.
 * - Any chain with DEPLOYER_KEY: index 0 is the deployer key itself and index i ≥ 1 is the child key
 *   `keccak256(abi.encodePacked(bytes32 deployerKey, uint256 i))`, so one secret recreates every
 *   demo account (the Fuji workflows hold only FUJI_DEPLOYER_KEY).
 *
 * Indices 0–17 are the SDK's DEV_ACCOUNTS (the web app's demo-account switcher); 18–27 are the extra
 * participants the index rules need: four more US East G1 data centers (DGT.G1.USE.D2 had a single
 * eligible seller), two more buyers (so no buyer has to hold exactly 20% of a period's volume) and
 * four more holders of unused commitments (a SUFFICIENT commitment-slice point needs five sellers).
 */
import { concat, isHex, keccak256, numberToHex, size, type Address, type Hex, type LocalAccount } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { DEV_ACCOUNTS, devAccount, type DevAccountInfo, type DevAccountRole } from './sdk.js';

/** The demo participants beyond the SDK's DEV_ACCOUNTS (SPEC §9 #18–#27). */
export const EXTRA_DEMO_ACCOUNTS: readonly DevAccountInfo[] = [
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

/** Every demo account in index order: DEV_ACCOUNTS, then the extra ones (an index the SDK defines wins). */
export const DEMO_ACCOUNT_INFO: readonly DevAccountInfo[] = [
  ...DEV_ACCOUNTS,
  ...EXTRA_DEMO_ACCOUNTS.filter((e) => !DEV_ACCOUNTS.some((d) => d.index === e.index)),
].sort((a, b) => a.index - b.index);

export const ACCOUNT_COUNT = DEMO_ACCOUNT_INFO.length;

/** SPEC §9 indices by role. */
export const IDX = {
  ops: 0,
  attestor: 1,
  consentAuthority: 2,
  treasury: 3,
  halden: 4,
  brightwater: 5,
  kestrel: 6,
  nordlys: 7,
  calder: 8,
  lisbon: 9,
  ostrava: 10,
  atlas: 11,
  meridian: 12,
  indie: 13,
  kuzey: 14,
  fjord: 15,
  lp: 16,
  corporate: 17,
  ashgrove: 18,
  tidewater: 19,
  cobalt: 20,
  harborline: 21,
  pinecrest: 22,
  orbita: 23,
  brackenridge: 24,
  solenne: 25,
  quarry: 26,
  tamsin: 27,
} as const;

export interface DemoAccount extends DevAccountInfo {
  readonly account: LocalAccount;
  readonly address: Address;
}

/** A 32-byte private key from user input ("0x…" or bare hex); throws without echoing the value. */
export function parsePrivateKey(value: string, name: string): Hex {
  const v = value.trim();
  const hex = (v.startsWith('0x') ? v : `0x${v}`) as Hex;
  if (!isHex(hex, { strict: true }) || size(hex) !== 32 || /^0x0+$/.test(hex)) {
    throw new Error(`${name} is not a 32-byte hex private key`);
  }
  return hex.toLowerCase() as Hex;
}

/** Child key `index` of `deployerKey`: keccak256(abi.encodePacked(bytes32 key, uint256 index)); index 0 is the key itself. */
export function childKey(deployerKey: Hex, index: number): Hex {
  if (!Number.isSafeInteger(index) || index < 0) throw new RangeError(`invalid account index ${index}`);
  if (index === 0) return deployerKey;
  return keccak256(concat([deployerKey, numberToHex(BigInt(index), { size: 32 })]));
}

/** Where the demo accounts come from. */
export type AccountSource = { readonly kind: 'mnemonic' } | { readonly kind: 'derived'; readonly deployerKey: Hex };

/** The demo accounts (SPEC §9, #0–#27) from `source`. */
export function demoAccounts(source: AccountSource): readonly DemoAccount[] {
  return DEMO_ACCOUNT_INFO.map((info) => {
    const account: LocalAccount = source.kind === 'mnemonic' ? devAccount(info.index) : privateKeyToAccount(childKey(source.deployerKey, info.index));
    return { ...info, account, address: account.address };
  });
}

/**
 * The account source for a chain: DEPLOYER_KEY when given (required off local devnets), otherwise the
 * public test mnemonic on a local devnet.
 */
export function accountSource(local: boolean, deployerKey: string | undefined): AccountSource {
  if (deployerKey !== undefined && deployerKey.trim() !== '') {
    return { kind: 'derived', deployerKey: parsePrivateKey(deployerKey, 'DEPLOYER_KEY') };
  }
  if (!local) throw new Error('DEPLOYER_KEY is required on this chain (the public test keys are only used on local devnets 31337 / 202612)');
  return { kind: 'mnemonic' };
}

/** The demo account playing `role` first (e.g. 'ops' → #0). */
export function byRole(accounts: readonly DemoAccount[], role: DevAccountRole): DemoAccount {
  const a = accounts.find((x) => x.role === role);
  if (!a) throw new RangeError(`no demo account plays ${role}`);
  return a;
}

/** Demo account by SPEC §9 index. */
export function at(accounts: readonly DemoAccount[], index: number): DemoAccount {
  const a = accounts[index];
  if (!a || a.index !== index) throw new RangeError(`no demo account #${index}`);
  return a;
}
