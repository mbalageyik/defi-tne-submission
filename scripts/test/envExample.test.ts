import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { REPO_ROOT } from '../lib/stack.js';

/** Where configuration is read: the scripts, the contract scripts, the services, the web app and the SDK. */
const SOURCES = ['scripts/lib', 'scripts/dev.ts', 'scripts/e2e.ts', 'contracts/scripts', 'contracts/hardhat.config.ts', 'services', 'apps/web/src', 'apps/web/vite.config.ts', 'apps/web/e2e', 'packages/sdk/src'];

/**
 * Read through the environment but not settings of this project: Node's, the terminal's and Vite's built-in
 * flags, and the ones GitHub Actions sets for a job (the deploy and keeper scripts write job summaries).
 */
const NOT_PROJECT_SETTINGS = new Set(['NODE_PATH', 'FORCE_COLOR', 'PATH', 'HOME', 'CI', 'MODE', 'BASE_URL', 'PROD', 'DEV', 'SSR', 'GITHUB_ACTIONS', 'GITHUB_OUTPUT', 'GITHUB_STEP_SUMMARY']);

const PATTERNS = [
  // process.env.X, process.env['X'], env['X'], source['X']
  /\bprocess\.env\.([A-Z][A-Z0-9_]+)\b/g,
  /\b(?:process\.env|env|source)\[['"]([A-Z][A-Z0-9_]+)['"]\]/g,
  // the services' Env reader: env.get('X'), env.int('X', ...), ctx.env.url('X', ...)
  /\benv\.(?:get|str|int|optionalInt|num|bool|list|url|oneOf|privateKey|privateKeys)\(['"]([A-Z][A-Z0-9_]+)['"]/g,
  // the contract scripts' readers: envString('X'), envBool('X', ...)
  /\benv(?:String|Bool|Seconds|Address|Bytes32|Url)\(['"]([A-Z][A-Z0-9_]+)['"]/g,
  // hardhat configuration variables and positive-integer helpers
  /\b(?:configVariable|positiveInt)\(['"]([A-Z][A-Z0-9_]+)['"]/g,
  // the web app's build settings
  /\b(VITE_[A-Z0-9_]+)\b/g,
];

function files(path: string): string[] {
  const full = join(REPO_ROOT, path);
  if (statSync(full).isFile()) return [full];
  return readdirSync(full, { withFileTypes: true }).flatMap((e) => {
    if (e.name === 'node_modules' || e.name === 'test' || e.name.startsWith('.')) return [];
    const p = join(path, e.name);
    return e.isDirectory() ? files(p) : /\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(e.name) ? [join(REPO_ROOT, p)] : [];
  });
}

describe('.env.example', () => {
  const documented = new Set(
    readFileSync(join(REPO_ROOT, '.env.example'), 'utf8')
      .split('\n')
      .map((l) => /^([A-Z][A-Z0-9_]+)=/.exec(l)?.[1])
      .filter((n): n is string => n !== undefined),
  );

  it('documents every variable the code reads', () => {
    const read = new Map<string, string>();
    for (const file of SOURCES.flatMap(files)) {
      const text = readFileSync(file, 'utf8');
      for (const re of PATTERNS) for (const m of text.matchAll(re)) if (!read.has(m[1]!)) read.set(m[1]!, relative(REPO_ROOT, file));
    }
    // the stack's port overrides are names in a table (scripts/lib/ports.ts)
    for (const m of readFileSync(join(REPO_ROOT, 'scripts/lib/ports.ts'), 'utf8').matchAll(/'(TNE_[A-Z0-9_]+)'/g)) read.set(m[1]!, 'scripts/lib/ports.ts');
    // a family read by its prefix (VITE_RPC_URL_<chainId>) is documented by an example of the family
    const isDocumented = (name: string): boolean => documented.has(name) || (name.endsWith('_') && [...documented].some((d) => d.startsWith(name)));
    const missing = [...read].filter(([name]) => !isDocumented(name) && !NOT_PROJECT_SETTINGS.has(name)).map(([name, file]) => `${name} (${file})`);
    assert.deepEqual(missing, []);
    assert.ok(read.size > 60, `found only ${read.size} variables: the patterns no longer match the code`);
  });

  it('holds no key material', () => {
    const text = readFileSync(join(REPO_ROOT, '.env.example'), 'utf8');
    for (const line of text.split('\n')) {
      if (!/^[A-Z][A-Z0-9_]*(KEY|SECRET|TOKEN|PASSWORD)S?=/.test(line)) continue;
      assert.match(line, /=$/, `${line.split('=')[0]} must be empty in the example`);
    }
    assert.doesNotMatch(text, /\b0x[0-9a-fA-F]{64}\b/, 'no 32-byte hex values (private keys) in the example');
  });
});
