import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { privateKeyToAccount } from 'viem/accounts';
import { runCli } from '../src/cli.js';

const DEV_KEY_9 = '0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6';

/** Runs the CLI and captures its output. */
async function run(...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(argv, { out: (l) => out.push(l), err: (l) => err.push(l) });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

describe('tne-node CLI', () => {
  let dir: string;
  const saved: Record<string, string | undefined> = {};
  const vars = ['TNE_DATA_DIR', 'TNE_PROVIDER_KEY', 'TNE_BACKEND', 'RPC_URL', 'CHAIN_ID', 'DEPLOYMENTS_FILE', 'LOG_LEVEL'];
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'tne-node-cli-'));
    for (const v of vars) saved[v] = process.env[v];
  });
  afterEach(() => {
    for (const v of vars) {
      if (saved[v] === undefined) delete process.env[v];
      else process.env[v] = saved[v];
    }
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  const isolate = (name: string): string => {
    for (const v of vars) delete process.env[v];
    process.env['TNE_DATA_DIR'] = join(dir, name);
    return join(dir, name);
  };

  test('--help prints every command and exits 0; command help too', async () => {
    const r = await run('--help');
    assert.equal(r.code, 0);
    for (const c of ['init', 'register', 'collateral', 'ask', 'status', 'serve']) assert.match(r.out, new RegExp(`^  ${c}`, 'm'));
    const ask = await run('ask', '--help');
    assert.equal(ask.code, 0);
    assert.match(ask.out, /--lots <n>/);
  });

  test('usage errors exit 2 with a hint', async () => {
    const r = await run('launch');
    assert.equal(r.code, 2);
    assert.match(r.err, /unknown command "launch"/);
    assert.match(r.err, /tne-node --help/);
    const missing = await run('ask', '--series', '1');
    assert.equal(missing.code, 2);
    assert.match(missing.err, /ask needs --price/);
  });

  test('init creates a private key file once, and reports TNE_PROVIDER_KEY when set', async () => {
    const data = isolate('init');
    const first = await run('init');
    assert.equal(first.code, 0);
    const file = join(data, 'node', 'key.json');
    assert.match(first.out, new RegExp(`Created ${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const address = /Provider address: (0x[0-9a-fA-F]{40})/.exec(first.out)?.[1];
    assert.ok(address);
    const second = await run('init');
    assert.match(second.out, /Key file exists/);
    assert.match(second.out, new RegExp(`Provider address: ${address}`));
    const replaced = await run('init', '--force');
    assert.match(replaced.out, /Created/);
    assert.doesNotMatch(replaced.out, new RegExp(address));

    const envData = isolate('init-env');
    process.env['TNE_PROVIDER_KEY'] = DEV_KEY_9;
    const fromEnv = await run('init');
    assert.equal(fromEnv.code, 0);
    assert.match(fromEnv.out, new RegExp(`TNE_PROVIDER_KEY is set: provider ${privateKeyToAccount(DEV_KEY_9).address}`));
    assert.equal(existsSync(join(envData, 'node', 'key.json')), false);
  });

  test('commands that need a key say how to get one', async () => {
    isolate('no-key');
    const r = await run('status');
    assert.equal(r.code, 2);
    assert.match(r.err, /no provider key: run `tne-node init`/);
  });

  test('argument values are validated before anything touches the chain', async () => {
    isolate('values');
    process.env['TNE_PROVIDER_KEY'] = DEV_KEY_9;
    const cases: [string[], RegExp][] = [
      [['collateral', 'deposit', 'lots'], /not a USD amount: lots/],
      [['collateral', 'deposit', '0'], /the amount must be positive/],
      [['collateral', 'borrow', '5'], /usage: tne-node collateral deposit\|withdraw <usd>/],
      [['register', '--kind', 'cloud', '--region', 'EUW', '--name', 'n', '--model', 'm'], /--kind must be one of local, datacenter/],
      [['register', '--kind', 'local', '--region', 'APAC', '--name', 'n', '--model', 'm'], /--region must be USE, EUW or TRC/],
      [['ask', '--series', 'one', '--price', '2', '--lots', '1'], /--series must be a series id/],
      [['ask', '--series', '1', '--price', 'cheap', '--lots', '1'], /--price/],
      [['ask', '--series', '1', '--price', '2', '--lots', '0'], /--lots must be between 1/],
      [['status', '--dev-account', '99'], /--dev-account must be between 0 and 17/],
      [['serve'], /serve needs --backend ollama\|openai\|mock \(or TNE_BACKEND\)/],
      [['serve', '--backend', 'mock', '--tok-per-sec', '0'], /--tok-per-sec must be a number/],
      [['serve', '--backend', 'mock', '--log-level', 'loud'], /log level|LOG_LEVEL|loud/],
    ];
    for (const [argv, message] of cases) {
      const r = await run(...argv);
      assert.equal(r.code, 2, `${argv.join(' ')} → ${r.code} ${r.err}`);
      assert.match(r.err, message, argv.join(' '));
    }
  });

  test('an unreachable RPC is a runtime failure (exit 1) that names the RPC', async () => {
    isolate('rpc');
    process.env['TNE_PROVIDER_KEY'] = DEV_KEY_9;
    const r = await run('status', '--rpc', 'http://127.0.0.1:9');
    assert.equal(r.code, 1);
    assert.match(r.err, /cannot reach the RPC at http:\/\/127\.0\.0\.1:9/);
  });
});
