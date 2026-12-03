import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { LogFile, Service, groupAlive, stripAnsi } from '../lib/proc.js';
import { parseReaperLine, reap } from '../lib/reaper.js';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function until(what: string, check: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('stripAnsi', () => {
  it('removes colour and cursor sequences and keeps the text', () => {
    assert.equal(stripAnsi('\u001b[32meth_chainId\u001b[0m (2)'), 'eth_chainId (2)');
    assert.equal(stripAnsi('\u001b[2K\u001b[1Gready'), 'ready');
    assert.equal(stripAnsi('plain │ text'), 'plain │ text');
  });
});

describe('LogFile', () => {
  it('starts empty and rotates to <file>.1 once it passes its cap', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tne-log-'));
    try {
      const path = join(dir, 'svc.log');
      writeFileSync(path, 'old run\n');
      const log = new LogFile(path, 100);
      log.write('x'.repeat(60));
      assert.equal(readFileSync(path, 'utf8'), `${'x'.repeat(60)}\n`);
      log.write('y'.repeat(60));
      log.close();
      assert.equal(readFileSync(`${path}.1`, 'utf8'), `${'x'.repeat(60)}\n`);
      assert.equal(readFileSync(path, 'utf8'), `${'y'.repeat(60)}\n`);
      log.write('after close is ignored');
      assert.equal(readFileSync(path, 'utf8'), `${'y'.repeat(60)}\n`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Service', () => {
  it('logs both streams without colour codes, echoes them with its name and keeps the tail', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tne-svc-'));
    try {
      const echoed: string[] = [];
      const s = new Service({
        name: 'demo',
        command: 'sh',
        args: ['-c', "printf 'one\\n\\033[31mtwo\\033[0m\\n'; echo three >&2; exit 3"],
        cwd: dir,
        env: process.env,
        logDir: dir,
        echo: (name, line) => echoed.push(`${name}:${line}`),
      });
      const exit = await s.exited;
      assert.deepEqual(exit, { code: 3, signal: null });
      assert.equal(s.running, false);
      assert.deepEqual([...echoed].sort(), ['demo:one', 'demo:three', 'demo:two']);
      assert.deepEqual([...s.tail()].sort(), ['one', 'three', 'two']);
      const log = readFileSync(join(dir, 'demo.log'), 'utf8');
      assert.match(log, /^\$ sh -c /);
      assert.match(log, /\ntwo\n/);
      assert.match(log, /\[demo exited with code 3\]\n$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stop() ends the whole process group, grandchildren included', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tne-svc-'));
    try {
      const s = new Service({ name: 'tree', command: 'sh', args: ['-c', 'sleep 300 & echo "child $!"; wait'], cwd: dir, env: process.env, logDir: dir });
      await until('the grandchild pid', () => s.tail().some((l) => l.startsWith('child ')));
      const grandchild = Number(s.tail().find((l) => l.startsWith('child '))!.slice(6));
      assert.ok(pidAlive(grandchild));
      const exit = await s.stop(2_000);
      assert.equal(s.stopRequested, true);
      assert.ok(exit.signal !== null || exit.code !== 0);
      await until('the grandchild to exit', () => !pidAlive(grandchild), 5_000);
      assert.equal(groupAlive(s.pid!), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a command that cannot start ends with code 127 and says why in its log', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tne-svc-'));
    try {
      const s = new Service({ name: 'missing', command: join(dir, 'no-such-binary'), args: [], cwd: dir, env: process.env, logDir: dir });
      const exit = await s.exited;
      assert.equal(exit.code, 127);
      assert.match(s.tail().join('\n'), /ENOENT/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('reaper', () => {
  it('parses its stdin protocol', () => {
    assert.deepEqual(parseReaperLine('add 123'), { kind: 'add', pgid: 123 });
    assert.deepEqual(parseReaperLine(' remove 7 '), { kind: 'remove', pgid: 7 });
    assert.deepEqual(parseReaperLine('done'), { kind: 'done' });
    for (const bad of ['add 0', 'add -5', 'kill 12', 'add 1 2', '']) assert.equal(parseReaperLine(bad), undefined);
  });

  it('reap() stops groups that ignore SIGTERM with SIGKILL', async () => {
    const child = spawn('sh', ['-c', "trap '' TERM; while true; do sleep 1; done"], { detached: true, stdio: 'ignore' });
    const pgid = child.pid!;
    await sleep(200);
    await reap([pgid], 500);
    await until('the group to be gone', () => !groupAlive(pgid), 5_000);
  });

  it('stops the children of a stack process that was killed without stopping them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tne-reaper-'));
    try {
      const fixture = join(dir, 'parent.ts');
      writeFileSync(
        fixture,
        [
          `import { Reaper, Service } from ${JSON.stringify(join(REPO_ROOT, 'scripts', 'lib', 'proc.ts'))};`,
          `const reaper = new Reaper(${JSON.stringify(REPO_ROOT)}, ${JSON.stringify(join(REPO_ROOT, 'scripts', 'lib', 'reaper.ts'))});`,
          `const s = new Service({ name: 'sleeper', command: 'sleep', args: ['300'], cwd: ${JSON.stringify(dir)}, env: process.env, logDir: ${JSON.stringify(dir)} });`,
          'reaper.watch(s.pid);',
          'console.log(`pgid ${s.pid}`);',
          'setInterval(() => undefined, 1000);',
        ].join('\n'),
      );
      const parent = spawn(process.execPath, ['--import', 'tsx', fixture], { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'inherit'] });
      let out = '';
      parent.stdout.on('data', (d: Buffer) => {
        out += d.toString();
      });
      await until('the fixture to start its child', () => /pgid \d+/.test(out), 20_000);
      const pgid = Number(/pgid (\d+)/.exec(out)![1]);
      assert.ok(groupAlive(pgid));
      // give the reaper (a separate tsx process) time to read the registration
      await sleep(1_500);
      parent.kill('SIGKILL');
      await until('the reaper to stop the orphaned group', () => !groupAlive(pgid), 15_000);
      assert.ok(existsSync(join(dir, 'sleeper.log')));
      assert.ok(statSync(join(dir, 'sleeper.log')).size > 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
