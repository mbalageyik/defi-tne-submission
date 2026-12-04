/**
 * The package typechecks in two configurations: tsconfig.json (src, scripts and tests, Node types) and
 * tsconfig.src.json (src only, NodeNext resolution, no Node types), which proves that every module the
 * web app imports resolves without a bundler and uses no Node API.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SDK_ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC = join(SDK_ROOT, 'src');
const tsc = createRequire(join(SDK_ROOT, 'package.json')).resolve('typescript/bin/tsc');

function typecheck(project: string): void {
  const r = spawnSync(process.execPath, [tsc, '--noEmit', '-p', project], { cwd: SDK_ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, `tsc -p ${project} failed:\n${r.stdout}${r.stderr}`);
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sourceFiles(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : [],
  );
}

describe('typecheck', () => {
  it('tsconfig.json (src, scripts, tests)', () => typecheck('tsconfig.json'));
  it('tsconfig.src.json (src only, NodeNext, no Node types)', () => typecheck('tsconfig.src.json'));
});

describe('browser safety of src/', () => {
  const files = sourceFiles(SRC);

  it('imports only viem and relative modules', () => {
    assert.ok(files.length >= 10);
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      const specifiers = [...text.matchAll(/(?:^|\s)(?:import|export)\s[^'"]*?from\s+'([^']+)'|import\(\s*'([^']+)'\s*\)/gm)].map(
        (m) => m[1] ?? m[2]!,
      );
      for (const s of specifiers) {
        assert.ok(s.startsWith('./') || s.startsWith('../') || s === 'viem' || s.startsWith('viem/'), `${relative(SDK_ROOT, file)} imports ${s}`);
        assert.ok(!s.startsWith('.') || /\.(js|json)$/.test(s), `${relative(SDK_ROOT, file)}: relative import ${s} needs a .js extension`);
      }
    }
  });

  it('uses no Node globals', () => {
    for (const file of files) {
      const code = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      for (const re of [/\bprocess\./, /\bBuffer\b/, /\brequire\(\s*['"`]/, /\b__dirname\b/, /\b__filename\b/, /import\.meta\.(dirname|filename)/]) {
        assert.doesNotMatch(code, re, `${relative(SDK_ROOT, file)} uses ${re.source}`);
      }
    }
  });
});
