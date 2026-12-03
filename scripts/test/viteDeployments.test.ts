import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deploymentsOverride } from '../../apps/web/vite.config.js';
import { REPO_ROOT } from '../lib/stack.js';

type Hook = (this: unknown, ...args: unknown[]) => unknown;
const hook = (h: unknown): Hook => {
  if (typeof h === 'function') return h as Hook;
  return (h as { handler: Hook }).handler;
};

const SDK_DEPLOYMENTS = join(REPO_ROOT, 'packages', 'sdk', 'src', 'deployments.ts');

describe('the web build deployments override (TNE_DEPLOYMENTS_FILE)', () => {
  it('is off unless files are named', () => {
    assert.equal(deploymentsOverride(undefined), undefined);
    assert.equal(deploymentsOverride(' , '), undefined);
  });

  it('replaces only the SDK deployments index, merging the given documents over the bundled ones', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tne-vite-'));
    try {
      const a = join(dir, '31337.json');
      const b = join(dir, '202612.json');
      writeFileSync(a, JSON.stringify({ chainId: 31337, contracts: { USDC: '0x1' } }));
      writeFileSync(b, JSON.stringify({ chainId: 202612, contracts: {} }));
      const plugin = deploymentsOverride(`${a}, ${b}`)!;
      assert.equal(plugin.enforce, 'pre');
      const resolveId = hook(plugin.resolveId);
      const id = resolveId.call({}, './deployments/index.js', SDK_DEPLOYMENTS, {});
      assert.equal(typeof id, 'string');
      assert.equal(resolveId.call({}, './deployments/index.js', join(REPO_ROOT, 'apps', 'web', 'src', 'x.ts'), {}), null);
      assert.equal(resolveId.call({}, './other.js', SDK_DEPLOYMENTS, {}), null);

      const watched: string[] = [];
      const load = hook(plugin.load);
      assert.equal(load.call({ addWatchFile: (f: string) => watched.push(f) }, '/some/other/module.ts'), null);
      const code = String(load.call({ addWatchFile: (f: string) => watched.push(f) }, id));
      assert.deepEqual(watched, [a, b]);
      assert.ok(code.includes(`from ${JSON.stringify(join(REPO_ROOT, 'packages', 'sdk', 'src', 'deployments', 'index.ts'))}`));
      assert.ok(code.includes('{"chainId":31337,"contracts":{"USDC":"0x1"}}'));
      assert.ok(code.includes('{"chainId":202612,"contracts":{}}'));
      assert.match(code, /export const RAW_DEPLOYMENTS = \[\.\.\.bundled\.filter\(\(d\) => !replaced\.has\(d\.chainId\)\), \.\.\.overrides\];/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails the build naming the setting when a file is missing or not a deployment', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tne-vite-'));
    try {
      const bad = join(dir, 'bad.json');
      writeFileSync(bad, JSON.stringify({ network: 'localhost' }));
      const ctx = { addWatchFile: () => undefined };
      for (const [setting, message] of [
        [join(dir, 'missing.json'), /TNE_DEPLOYMENTS_FILE: cannot read .*missing\.json/],
        [bad, /TNE_DEPLOYMENTS_FILE: .*bad\.json is not a deployment document/],
      ] as const) {
        const plugin = deploymentsOverride(setting)!;
        const id = hook(plugin.resolveId).call(ctx, './deployments/index.js', SDK_DEPLOYMENTS, {});
        assert.throws(() => hook(plugin.load).call(ctx, id), message);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
