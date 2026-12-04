import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEV_USAGE, ROLE_GUIDE, UsageError, devBanner, parseDevArgs } from '../lib/devCli.js';
import { stackAccounts, type ServedNode, type StackUrls } from '../lib/stack.js';

describe('parseDevArgs', () => {
  it('defaults to one seeded chain, mock nodes, simulator and web app on', () => {
    assert.deepEqual(parseDevArgs([]), { multichain: false, web: true, seed: true, sim: true, backend: 'mock', portBase: undefined, help: false });
  });

  it('reads every flag, with values inline or separate, and ignores the -- pnpm passes on', () => {
    assert.deepEqual(parseDevArgs(['--', '--multichain', '--no-web', '--no-seed', '--no-sim', '--backend', 'ollama', '--port-base=9000']), {
      multichain: true,
      web: false,
      seed: false,
      sim: false,
      backend: 'ollama',
      portBase: '9000',
      help: false,
    });
    assert.equal(parseDevArgs(['--backend=openai']).backend, 'openai');
    assert.equal(parseDevArgs(['-h']).help, true);
  });

  it('rejects unknown options, unknown backends and missing values', () => {
    assert.throws(() => parseDevArgs(['--web']), (e: unknown) => e instanceof UsageError && /unknown option "--web"/.test(e.message));
    assert.throws(() => parseDevArgs(['--backend', 'vllm']), /--backend must be mock, ollama, openai; got "vllm"/);
    assert.throws(() => parseDevArgs(['--port-base']), /--port-base needs a value/);
    assert.throws(() => parseDevArgs(['--port-base', '--no-web']), /--port-base needs a value/);
  });

  it('documents every flag in the usage text', () => {
    for (const flag of ['--multichain', '--backend', '--no-web', '--no-seed', '--no-sim', '--port-base', '--help']) assert.ok(DEV_USAGE.includes(flag), flag);
  });
});

describe('devBanner', () => {
  const urls: StackUrls = {
    rpc: 'http://127.0.0.1:8545',
    coreRpc: 'http://127.0.0.1:8545',
    gateway: 'http://127.0.0.1:8787',
    gatewayWs: 'ws://127.0.0.1:8787/v1/nodes/connect',
    keeper: 'http://127.0.0.1:8788',
    web: 'http://127.0.0.1:5173',
  };
  const node: ServedNode = { index: 5, name: 'Brightwater DC', address: '0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc', service: 'node-5' };
  const base = {
    mode: 'single' as const,
    urls,
    chainId: 31337,
    deploymentFiles: ['/repo/.tne/dev/deployments/31337.json'],
    logDir: '/repo/.tne/logs',
    seeded: true,
    backend: 'mock' as const,
    simulator: true,
    nodes: () => [node],
  };
  const accounts = stackAccounts();

  it('lists the URLs, files, nodes, every persona with what it can do, a tour and the real-model options', () => {
    const text = devBanner(base, { accounts, cwd: '/repo', simAvailable: true, simRequested: true }).join('\n');
    for (const expected of [
      'Web app          http://127.0.0.1:5173/',
      'Chain RPC        http://127.0.0.1:8545 (chain 31337',
      'Gateway          http://127.0.0.1:8787',
      'Keeper           http://127.0.0.1:8788',
      'Deployment       .tne/dev/deployments/31337.json',
      'Logs             .tne/logs/<service>.log',
      'Brightwater DC (#5): mock backend, model mock-1 (simulated answers)',
      'running: demo accounts trade on their own (simulated activity)',
      'Indie developer #13',
      'Provider consent desk (simulated) #2',
      'Try this:',
      'pnpm dev --backend ollama',
      'pnpm dev --backend openai',
      'Ctrl-C stops everything.',
    ]) {
      assert.ok(text.includes(expected), expected);
    }
    for (const g of ROLE_GUIDE) assert.ok(text.includes(g.can), g.label);
    for (const a of accounts) assert.ok(text.includes(`${a.name} #${a.index}`), a.name);
  });

  it('describes the two chains of multichain-local mode, a run without seed or simulator, and no nodes yet', () => {
    const text = devBanner(
      {
        ...base,
        mode: 'multichain-local',
        chainId: 202612,
        urls: { ...urls, l1Rpc: 'http://127.0.0.1:8546', coreRpc: 'http://127.0.0.1:8546' },
        seeded: false,
        simulator: false,
        nodes: () => [],
      },
      { accounts, cwd: '/repo', simAvailable: false, simRequested: true },
    ).join('\n');
    assert.ok(text.includes('T&E L1 RPC       http://127.0.0.1:8546 (chain 202612'));
    assert.ok(text.includes('C-Chain RPC      http://127.0.0.1:8545 (chain 31337'));
    assert.ok(text.includes('none yet: a node starts for each seeded provider that sells capacity'));
    assert.ok(text.includes('not in this checkout'));
    assert.ok(text.includes('No seed: the contracts are deployed and empty'));
    assert.ok(!text.includes('Try this:'));
    const off = devBanner({ ...base, simulator: false }, { accounts, cwd: '/repo', simAvailable: true, simRequested: false }).join('\n');
    assert.ok(off.includes('off (--no-sim)'));
  });

  it('keeps to the product copy rules', () => {
    const text = [DEV_USAGE, ...devBanner(base, { accounts, cwd: '/repo', simAvailable: true, simRequested: true })].join('\n');
    assert.doesNotMatch(text, /\b(returns|ROI|investment|yield|APY|guaranteed savings|democrati[sz]e|seamless|revolutionary|unlock)\b/i);
  });
});
