/**
 * The parts of @tne/sdk the contract scripts use, imported from the SDK sources by path (the contracts
 * package does not depend on @tne/sdk, and these modules are plain TypeScript run by tsx). The bundled
 * deployments registry (`deployments.ts`) is deliberately not imported: the deploy script rewrites the
 * documents it bundles, so the scripts read deployment files from disk instead (see ./deployments.ts).
 */
export * from '../../../packages/sdk/src/chains.js';
export * from '../../../packages/sdk/src/devAccounts.js';
export * from '../../../packages/sdk/src/dgt.js';
export * from '../../../packages/sdk/src/eip712.js';
export * from '../../../packages/sdk/src/providerMetadata.js';
export * from '../../../packages/sdk/src/roles.js';
export * from '../../../packages/sdk/src/deployments/schema.js';
export type { abis, ContractName } from '../../../packages/sdk/src/abis.js';

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Repository root (…/defi-tne). */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
/** packages/sdk. */
export const SDK_ROOT = resolve(REPO_ROOT, 'packages', 'sdk');
/** contracts/. */
export const CONTRACTS_ROOT = resolve(REPO_ROOT, 'contracts');
