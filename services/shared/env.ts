/**
 * Runtime helpers shared by the gateway, the node agent and the keeper (Node only, no dependencies
 * beyond Node built-ins, so every service can import this folder by relative path):
 *
 *  - the repository root and the local state directory (`<repo>/.tne`, or TNE_DATA_DIR),
 *  - loading `<repo>/.env` without overriding variables already set,
 *  - typed reads of environment variables with error messages that name the variable,
 *  - reading a deployments document (DEPLOYMENTS_FILE, else `packages/sdk/deployments/<chainId>.json`).
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** A configuration problem the operator must fix; the message names the variable and the fix. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** The nearest ancestor of `start` holding pnpm-workspace.yaml (the repository root), if any. */
export function findRepoRoot(start: string = process.cwd()): string | undefined {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * Loads `<repo>/.env` into process.env when it exists. Variables already set in the environment win
 * (Node's loadEnvFile never overrides them). Gives the path of the file loaded, if any.
 */
export function loadDotEnv(root: string | undefined = findRepoRoot()): string | undefined {
  if (!root) return undefined;
  const file = join(root, '.env');
  if (!existsSync(file)) return undefined;
  process.loadEnvFile(file);
  return file;
}

/** Local state directory: TNE_DATA_DIR, else `<repo>/.tne`, else `./.tne`. */
export function dataDir(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): string {
  const configured = env['TNE_DATA_DIR']?.trim();
  if (configured) return isAbsolute(configured) ? configured : resolve(cwd, configured);
  return join(findRepoRoot(cwd) ?? cwd, '.tne');
}

const PRIVATE_KEY_RE = /^0x[0-9a-fA-F]{64}$/;

/** Typed, validated reads of environment variables. An empty value counts as unset. */
export class Env {
  private readonly source: Readonly<Record<string, string | undefined>>;

  constructor(source: Readonly<Record<string, string | undefined>> = process.env) {
    this.source = source;
  }

  /** The trimmed value, or undefined when unset or empty. */
  get(name: string): string | undefined {
    const v = this.source[name]?.trim();
    return v ? v : undefined;
  }

  str(name: string, fallback: string): string {
    return this.get(name) ?? fallback;
  }

  /** An integer in [min, max]. */
  int(name: string, fallback: number, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER): number {
    const raw = this.get(name);
    if (raw === undefined) return fallback;
    if (!/^-?\d+$/.test(raw)) throw new ConfigError(`${name} must be an integer, got ${JSON.stringify(raw)}`);
    const v = Number(raw);
    if (!Number.isSafeInteger(v) || v < min || v > max) throw new ConfigError(`${name} must be an integer in [${min}, ${max}], got ${raw}`);
    return v;
  }

  /** An optional integer in [min, max]. */
  optionalInt(name: string, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER): number | undefined {
    return this.get(name) === undefined ? undefined : this.int(name, 0, min, max);
  }

  /** A finite number in [min, max]. */
  num(name: string, fallback: number, min = -Infinity, max = Infinity): number {
    const raw = this.get(name);
    if (raw === undefined) return fallback;
    const v = Number(raw);
    if (!Number.isFinite(v) || v < min || v > max) throw new ConfigError(`${name} must be a number in [${min}, ${max}], got ${JSON.stringify(raw)}`);
    return v;
  }

  /** true/false, 1/0, yes/no, on/off. */
  bool(name: string, fallback: boolean): boolean {
    const raw = this.get(name);
    if (raw === undefined) return fallback;
    const v = raw.toLowerCase();
    if (['1', 'true', 'yes', 'on'].includes(v)) return true;
    if (['0', 'false', 'no', 'off'].includes(v)) return false;
    throw new ConfigError(`${name} must be true or false, got ${JSON.stringify(raw)}`);
  }

  /** Comma-separated values, trimmed, empty entries dropped. */
  list(name: string): string[] {
    return (this.get(name) ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }

  /** A URL with one of `protocols` (e.g. ['http:', 'https:']). */
  url(name: string, fallback: string, protocols: readonly string[]): string {
    const raw = this.get(name) ?? fallback;
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      throw new ConfigError(`${name} is not a URL: ${JSON.stringify(raw)}`);
    }
    if (!protocols.includes(u.protocol)) throw new ConfigError(`${name} must be a ${protocols.join(' or ')} URL, got ${raw}`);
    return raw;
  }

  /** One of `values`. */
  oneOf<T extends string>(name: string, values: readonly T[], fallback: T): T {
    const raw = this.get(name);
    if (raw === undefined) return fallback;
    if (!(values as readonly string[]).includes(raw)) throw new ConfigError(`${name} must be one of ${values.join(', ')}, got ${JSON.stringify(raw)}`);
    return raw as T;
  }

  /** A 0x-prefixed 32-byte private key (never echoed in errors). */
  privateKey(name: string): `0x${string}` | undefined {
    const raw = this.get(name);
    if (raw === undefined) return undefined;
    const key = raw.startsWith('0x') ? raw : `0x${raw}`;
    if (!PRIVATE_KEY_RE.test(key)) throw new ConfigError(`${name} must be a 32-byte hex private key`);
    return key as `0x${string}`;
  }

  /** Comma-separated private keys. */
  privateKeys(name: string): `0x${string}`[] {
    return this.list(name).map((raw, i) => {
      const key = raw.startsWith('0x') ? raw : `0x${raw}`;
      if (!PRIVATE_KEY_RE.test(key)) throw new ConfigError(`${name} entry ${i + 1} must be a 32-byte hex private key`);
      return key as `0x${string}`;
    });
  }
}

/** Whether `value` is a 0x-prefixed 32-byte private key. */
export const isPrivateKey = (value: string): value is `0x${string}` => PRIVATE_KEY_RE.test(value);

export interface DeploymentDocument {
  /** Parsed JSON (validate with @tne/sdk parseDeployment). */
  readonly document: unknown;
  /** Where it came from, for messages. */
  readonly source: string;
}

/**
 * The deployments document for `chainId`: the explicit `file` (DEPLOYMENTS_FILE) when given, else
 * `<repo>/packages/sdk/deployments/<chainId>.json` when present (fresher than the copy bundled into the
 * SDK at generation time). Undefined when neither exists; the caller then falls back to the bundled
 * registry. Throws ConfigError for an unreadable or invalid JSON file. `variable` names the setting
 * that gave `file`, for the message.
 */
export function readDeploymentDocument(
  chainId: number,
  options: { readonly file?: string; readonly root?: string; readonly variable?: string } = {},
): DeploymentDocument | undefined {
  const candidates: string[] = [];
  if (options.file) candidates.push(resolve(options.file));
  else {
    const root = options.root ?? findRepoRoot();
    if (root) candidates.push(join(root, 'packages', 'sdk', 'deployments', `${chainId}.json`));
  }
  for (const file of candidates) {
    if (!existsSync(file)) {
      if (options.file) throw new ConfigError(`${options.variable ?? 'DEPLOYMENTS_FILE'} ${file} does not exist`);
      continue;
    }
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      throw new ConfigError(`cannot read ${file}: ${(error as Error).message}`);
    }
    try {
      return { document: JSON.parse(text) as unknown, source: file };
    } catch {
      throw new ConfigError(`${file} is not valid JSON`);
    }
  }
  return undefined;
}

/** Whether the module at `importMetaUrl` is the script Node was started with (not imported by a test). */
export function isMainModule(importMetaUrl: string): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(fileURLToPath(importMetaUrl)) === realpathSync(resolve(entry));
  } catch {
    return false;
  }
}
