/**
 * AccessControl role identifiers, mirroring contracts/contracts/libraries/Roles.sol
 * (keccak256 of the role name; DEFAULT_ADMIN_ROLE is 0x00).
 */
import { keccak256, stringToBytes, type Hex } from 'viem';

const role = (name: string): Hex => keccak256(stringToBytes(name));

export const ROLE_NAMES = [
  'GOVERNOR_ROLE',
  'PAUSER_ROLE',
  'ATTESTOR_ROLE',
  'KYB_ROLE',
  'OPERATOR_ROLE',
  'LISTER_ROLE',
  'MINTER_ROLE',
  'RECORDER_ROLE',
  'LEVY_ROLE',
  'COVER_ROLE',
  'RELAYER_ROLE',
] as const;
export type RoleName = (typeof ROLE_NAMES)[number] | 'DEFAULT_ADMIN_ROLE';

export const Roles: Readonly<Record<RoleName, Hex>> = Object.freeze({
  DEFAULT_ADMIN_ROLE: `0x${'00'.repeat(32)}` as Hex,
  GOVERNOR_ROLE: role('GOVERNOR_ROLE'),
  PAUSER_ROLE: role('PAUSER_ROLE'),
  ATTESTOR_ROLE: role('ATTESTOR_ROLE'),
  KYB_ROLE: role('KYB_ROLE'),
  OPERATOR_ROLE: role('OPERATOR_ROLE'),
  LISTER_ROLE: role('LISTER_ROLE'),
  MINTER_ROLE: role('MINTER_ROLE'),
  RECORDER_ROLE: role('RECORDER_ROLE'),
  LEVY_ROLE: role('LEVY_ROLE'),
  COVER_ROLE: role('COVER_ROLE'),
  RELAYER_ROLE: role('RELAYER_ROLE'),
});

/** Name of a role id, e.g. for RoleGranted event rows; undefined for unknown ids. */
export function roleName(id: Hex): RoleName | undefined {
  const k = id.toLowerCase();
  return (Object.keys(Roles) as RoleName[]).find((name) => Roles[name] === k);
}
