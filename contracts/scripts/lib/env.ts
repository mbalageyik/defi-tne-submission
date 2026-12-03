/**
 * Environment for the contract scripts (variables documented in .env.example). A `.env` file at the
 * repository root is read when present; variables already set in the process environment win.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { getAddress, isAddress, isHex, size, type Address, type Hex } from 'viem';
import { REPO_ROOT } from './sdk.js';

let loaded = false;

/** Loads REPO_ROOT/.env once (never overriding variables that are already set). */
export function loadDotEnv(file: string = join(REPO_ROOT, '.env')): void {
  if (loaded) return;
  loaded = true;
  if (!existsSync(file)) return;
  const values = parseEnv(readFileSync(file, 'utf8'));
  for (const [k, v] of Object.entries(values)) {
    if (process.env[k] === undefined && v !== undefined) process.env[k] = v;
  }
}

/** A variable, trimmed; undefined when unset or empty. */
export function envString(name: string): string | undefined {
  const v = process.env[name]?.trim();
  return v === undefined || v === '' ? undefined : v;
}

export function envBool(name: string, fallback: boolean): boolean {
  const v = envString(name)?.toLowerCase();
  if (v === undefined) return fallback;
  if (['1', 'true', 'yes', 'on'].includes(v)) return true;
  if (['0', 'false', 'no', 'off'].includes(v)) return false;
  throw new Error(`${name} must be true or false, got ${JSON.stringify(v)}`);
}

export function envSeconds(name: string, fallback: bigint): bigint {
  const v = envString(name);
  if (v === undefined) return fallback;
  if (!/^\d+$/.test(v) || BigInt(v) === 0n) throw new Error(`${name} must be a positive whole number of seconds, got ${JSON.stringify(v)}`);
  return BigInt(v);
}

export function envAddress(name: string): Address | undefined {
  const v = envString(name);
  if (v === undefined) return undefined;
  if (!isAddress(v, { strict: false })) throw new Error(`${name} is not an address: ${v}`);
  return getAddress(v);
}

export function envBytes32(name: string): Hex | undefined {
  const v = envString(name);
  if (v === undefined) return undefined;
  if (!isHex(v, { strict: true }) || size(v) !== 32) throw new Error(`${name} must be a 0x-prefixed 32-byte hex value`);
  return v.toLowerCase() as Hex;
}

export function envUrl(name: string, fallback?: string): string | undefined {
  const v = envString(name) ?? fallback;
  if (v === undefined) return undefined;
  if (!/^https?:\/\//.test(v)) throw new Error(`${name} must be an http(s) URL, got ${JSON.stringify(v)}`);
  return v;
}

/** `--name value` or `--name=value` from argv. */
export function argValue(argv: readonly string[], name: string): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === `--${name}`) return argv[i + 1];
    if (a.startsWith(`--${name}=`)) return a.slice(name.length + 3);
  }
  return undefined;
}

export const hasFlag = (argv: readonly string[], name: string): boolean => argv.includes(`--${name}`);
