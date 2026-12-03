import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isPortFree } from '../lib/ports.js';
import { groupAlive } from '../lib/proc.js';
import { getJson, rpcChainId } from '../lib/ready.js';
import { REPO_ROOT, STACK_CONTROLLED_ENV, StackError, assertSupportedPlatform, childEnv, consoleEcho, loadDotEnv, readStackFile, stackAccounts, stackFilePath, start, takeLock, webEnv } from '../lib/stack.js';

const sha = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');

/** Files a throwaway local deployment must leave alone. */
const COMMITTED = [
  'packages/sdk/deployments/31337.json',
  'packages/sdk/src/deployments/index.ts',
  'contracts/deployments/localhost.json',
].map((f) => join(REPO_ROOT, f));

describe('child environment', () => {
  it('clears every stack-controlled variable from the base and applies the given ones', () => {
    const base = { PATH: '/bin', DEPLOYER_KEY: '0xsecret', RPC_URL: 'https://api.avax-test.network/ext/bc/C/rpc', VITE_GATEWAY_URL: 'https://x', LOG_LEVEL: 'debug', UNSET: undefined };
    const env = childEnv(base, { RPC_URL: 'http://127.0.0.1:1234' });
    assert.equal(env['PATH'], '/bin');
    assert.equal(env['LOG_LEVEL'], 'debug');
    assert.equal(env['DEPLOYER_KEY'], '');
    assert.equal(env['VITE_GATEWAY_URL'], '');
    assert.equal(env['RPC_URL'], 'http://127.0.0.1:1234');
    assert.equal('UNSET' in env, false);
    for (const k of STACK_CONTROLLED_ENV) assert.equal(typeof env[k], 'string', k);
  });

  it('points the web app at the stack: chain, RPCs, gateway, keeper and deployment files', () => {
    assert.deepEqual(webEnv({ mode: 'single', rpc: 'http://127.0.0.1:1', gateway: 'http://127.0.0.1:2', keeper: 'http://127.0.0.1:3', deploymentFiles: ['/d/31337.json'] }), {
      VITE_DEFAULT_CHAIN_ID: '31337',
      VITE_LOCAL_RPC_URL: 'http://127.0.0.1:1',
      VITE_GATEWAY_URL: 'http://127.0.0.1:2',
      VITE_KEEPER_URL: 'http://127.0.0.1:3',
      TNE_DEPLOYMENTS_FILE: '/d/31337.json',
    });
    const multi = webEnv({
      mode: 'multichain-local',
      rpc: 'http://127.0.0.1:1',
      l1Rpc: 'http://127.0.0.1:4',
      gateway: 'http://127.0.0.1:2',
      keeper: 'http://127.0.0.1:3',
      deploymentFiles: ['/d/202612.json', '/d/31337.json'],
    });
    assert.equal(multi['VITE_DEFAULT_CHAIN_ID'], '202612');
    assert.equal(multi['VITE_L1_RPC_URL'], 'http://127.0.0.1:4');
    assert.equal(multi['TNE_DEPLOYMENTS_FILE'], '/d/202612.json,/d/31337.json');
  });
});

describe('loadDotEnv', () => {
  it('reads a .env file without overriding what the shell set, and is quiet without one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tne-env-'));
    const keys = ['TNE_TEST_FROM_FILE', 'TNE_TEST_FROM_SHELL'] as const;
    try {
      writeFileSync(join(dir, '.env'), 'TNE_TEST_FROM_FILE=file\nTNE_TEST_FROM_SHELL=file\n');
      process.env['TNE_TEST_FROM_SHELL'] = 'shell';
      assert.equal(loadDotEnv(join(dir, '.env')), join(dir, '.env'));
      assert.equal(process.env['TNE_TEST_FROM_FILE'], 'file');
      assert.equal(process.env['TNE_TEST_FROM_SHELL'], 'shell');
      assert.equal(loadDotEnv(join(dir, 'missing.env')), undefined);
    } finally {
      for (const k of keys) delete process.env[k];
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('assertSupportedPlatform', () => {
  it('runs on Linux and macOS and points Windows to WSL', () => {
    assertSupportedPlatform('linux');
    assertSupportedPlatform('darwin');
    assert.throws(() => assertSupportedPlatform('win32'), (e: unknown) => e instanceof StackError && /inside WSL/.test(e.message));
  });
});

describe('stackAccounts', () => {
  it('lists the 18 demo accounts with their roles and local addresses', () => {
    const accounts = stackAccounts();
    assert.equal(accounts.length, 18);
    assert.deepEqual(accounts[0], { index: 0, role: 'ops', name: 'T&E Ops', address: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' });
    assert.equal(accounts[2]!.name, 'Provider consent desk (simulated)');
    assert.equal(accounts.filter((a) => a.role === 'buyer').length, 5);
  });
});

describe('takeLock', () => {
  it('refuses a directory a live process holds, and takes over a stale lock', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tne-lock-'));
    const holder = spawn('sleep', ['30'], { stdio: 'ignore' });
    try {
      writeFileSync(join(dir, 'stack.lock'), `${holder.pid}\n`);
      assert.throws(() => takeLock(dir), (e: unknown) => e instanceof StackError && e.message.includes(`another stack (pid ${holder.pid}) is running`));
      holder.kill('SIGKILL');
      await new Promise((r) => holder.once('exit', r));
      const file = takeLock(dir);
      assert.equal(readFileSync(file, 'utf8'), `${process.pid}\n`);
      assert.equal(takeLock(dir), file);
    } finally {
      holder.kill('SIGKILL');
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('consoleEcho', () => {
  it('prefixes each line with the padded service name and hides the services it is told to', () => {
    const out: string[] = [];
    const echo = consoleEcho({ write: (t) => out.push(t), hide: ['chain'], width: 7 });
    echo('gateway', 'listening');
    echo('chain', 'eth_call');
    echo('node-5', 'connected');
    assert.deepEqual(out, ['gateway │ listening\n', 'node-5  │ connected\n']);
    const coloured: string[] = [];
    consoleEcho({ write: (t) => coloured.push(t), color: true })('web', 'ready');
    assert.match(coloured[0]!, /^\u001b\[36mweb {6}\u001b\[0m \u001b\[2m│\u001b\[0m ready\n$/);
  });
});

describe('start() on a local chain', { timeout: 240_000 }, () => {
  it('runs chain, deploy, gateway and keeper on free ports, leaves the committed deployments alone and stops cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tne-stack-'));
    const before = COMMITTED.map(sha);
    const progress: string[] = [];
    let stack: Awaited<ReturnType<typeof start>> | undefined;
    try {
      stack = await start({ dir, ports: 'random', seed: false, sim: false, web: 'none', providerScanSeconds: 0, progress: (l) => progress.push(l) });
      assert.equal(stack.chainId, 31337);
      assert.equal(await rpcChainId(stack.urls.rpc), 31337);
      const health = await getJson<{ status: string; chainId: number }>(`${stack.urls.gateway}/health`);
      assert.deepEqual([health?.status, health?.chainId], ['ok', 31337]);
      assert.deepEqual(await getJson(`${stack.urls.keeper}/health`), { ok: true });
      assert.deepEqual(stack.deploymentFiles, [join(dir, 'deployments', '31337.json')]);
      assert.equal(stack.deployment.contracts['CapacityExchange'], JSON.parse(readFileSync(stack.deploymentFiles[0]!, 'utf8')).contracts.CapacityExchange);
      assert.deepEqual(stack.nodes(), []);
      assert.deepEqual(
        stack.processes().map((p) => p.name),
        ['chain', 'gateway', 'keeper'],
      );
      const file = readStackFile(stackFilePath(dir));
      assert.equal(file.urls.gateway, stack.urls.gateway);
      assert.equal(file.seeded, false);
      assert.ok(existsSync(join(dir, 'logs', 'deploy.log')));
      assert.match(readFileSync(join(dir, 'logs', 'deploy.log'), 'utf8'), /SDK: not regenerated \(DEPLOYMENTS_OUT_DIR\)/);
      assert.ok(progress.some((l) => l.startsWith('gateway ready at')));
      assert.deepEqual(COMMITTED.map(sha), before);

      const pids = stack.processes().map((p) => p.pid);
      await stack.stop();
      await stack.stop();
      for (const pid of pids) assert.equal(groupAlive(pid), false);
      for (const port of [stack.ports.rpc, stack.ports.gateway, stack.ports.keeper]) assert.equal(await isPortFree(port), true);
      assert.equal(existsSync(join(dir, 'stack.lock')), false);
    } finally {
      await stack?.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stops everything and reports the service when one dies', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tne-stack-'));
    let stack: Awaited<ReturnType<typeof start>> | undefined;
    try {
      stack = await start({ dir, ports: 'random', seed: false, sim: false, web: 'none', compile: false, providerScanSeconds: 0 });
      const gateway = stack.processes().find((p) => p.name === 'gateway')!;
      process.kill(-gateway.pid, 'SIGKILL');
      const failure = await stack.failure;
      assert.equal(failure.service, 'gateway');
      assert.match(failure.message, /^gateway was killed by SIGKILL; stopping the stack$/);
      assert.equal(failure.logFile, join(dir, 'logs', 'gateway.log'));
      assert.match(failure.report(), /last lines of gateway:\n {2}.*gateway listening/);
      assert.deepEqual(stack.processes(), []);
      assert.equal(await rpcChainId(stack.urls.rpc).catch(() => undefined), undefined);
    } finally {
      await stack?.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses taken ports before starting anything', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tne-stack-'));
    const { createServer } = await import('node:net');
    const server = createServer();
    const port = await new Promise<number>((r) => server.listen(0, '127.0.0.1', () => r((server.address() as { port: number }).port)));
    try {
      await assert.rejects(
        start({ dir, ports: { rpc: port, l1Rpc: port + 1, gateway: port + 2, keeper: port + 3, web: port + 4 }, web: 'none', portHint: 'Try --port-base.' }),
        new RegExp(`port ${port} \\(C-Chain RPC \\(chain 31337\\)\\) is in use\\. Try --port-base\\.`),
      );
      assert.equal(existsSync(join(dir, 'logs', 'chain.log')), false);
      assert.equal(existsSync(join(dir, 'stack.lock')), false);
    } finally {
      await new Promise((r) => server.close(r));
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
