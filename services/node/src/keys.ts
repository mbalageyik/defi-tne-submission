/**
 * The provider key: TNE_PROVIDER_KEY when set, else `.tne/node/key.json` (created by `tne-node init`,
 * file mode 0600), or, on local development chains only, a dev account of the public Hardhat test
 * mnemonic chosen with `--dev-account <index>` (SPEC §9: 4–10 are the demo providers).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import type { LocalAccount } from 'viem';
import { DEV_ACCOUNTS, devAccount } from '@tne/sdk';
import { ConfigError, isPrivateKey } from '../../shared/env.js';

export type KeySource = 'env' | 'file' | 'dev';

export interface ProviderKey {
  readonly account: LocalAccount;
  readonly source: KeySource;
  /** The key file, for source 'file'. */
  readonly file?: string;
  /** The dev account index, for source 'dev'. */
  readonly devIndex?: number;
}

interface KeyFile {
  readonly version: 1;
  readonly address: string;
  readonly privateKey: string;
  readonly createdAt: string;
}

export const keyFilePath = (dataDir: string): string => join(dataDir, 'node', 'key.json');

/** Creates a key file with a fresh random key unless one exists (or `force`). */
export function initKeyFile(file: string, force = false): { readonly address: string; readonly created: boolean } {
  if (existsSync(file) && !force) return { address: readKeyFile(file).address, created: false };
  const privateKey = generatePrivateKey();
  const account = privateKeyToAccount(privateKey);
  const doc: KeyFile = { version: 1, address: account.address, privateKey, createdAt: new Date().toISOString() };
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
  return { address: account.address, created: true };
}

function readKeyFile(file: string): LocalAccount {
  let doc: Partial<KeyFile>;
  try {
    doc = JSON.parse(readFileSync(file, 'utf8')) as Partial<KeyFile>;
  } catch (error) {
    throw new ConfigError(`cannot read the key file ${file}: ${(error as Error).message}`);
  }
  if (typeof doc.privateKey !== 'string' || !isPrivateKey(doc.privateKey)) throw new ConfigError(`${file} holds no valid privateKey`);
  const account = privateKeyToAccount(doc.privateKey);
  if (typeof doc.address === 'string' && doc.address.toLowerCase() !== account.address.toLowerCase()) {
    throw new ConfigError(`${file}: address ${doc.address} does not match its private key`);
  }
  return account;
}

export interface LoadKeyOptions {
  /** TNE_PROVIDER_KEY. */
  readonly envKey?: string | undefined;
  readonly file: string;
  /** --dev-account index. */
  readonly devIndex?: number | undefined;
}

/** The provider key by precedence: --dev-account, TNE_PROVIDER_KEY, then the key file. */
export function loadProviderKey(options: LoadKeyOptions): ProviderKey {
  if (options.devIndex !== undefined) {
    const info = DEV_ACCOUNTS[options.devIndex];
    if (!info) throw new ConfigError(`--dev-account must be 0–${DEV_ACCOUNTS.length - 1}`);
    return { account: devAccount(options.devIndex), source: 'dev', devIndex: options.devIndex };
  }
  if (options.envKey) {
    const key = options.envKey.startsWith('0x') ? options.envKey : `0x${options.envKey}`;
    if (!isPrivateKey(key)) throw new ConfigError('TNE_PROVIDER_KEY must be a 32-byte hex private key');
    return { account: privateKeyToAccount(key), source: 'env' };
  }
  if (!existsSync(options.file)) {
    throw new ConfigError(`no provider key: run \`tne-node init\` (creates ${options.file}) or set TNE_PROVIDER_KEY`);
  }
  return { account: readKeyFile(options.file), source: 'file', file: options.file };
}
