import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { DEFAULT_PORTS, PortError, assertPortsFree, freePort, isPortFree, planPorts, randomPorts } from '../lib/ports.js';

describe('planPorts', () => {
  it('uses the documented defaults', () => {
    assert.deepEqual(planPorts(), { rpc: 8545, l1Rpc: 8546, gateway: 8787, keeper: 8788, web: 5173 });
    assert.deepEqual(planPorts({ env: {} }), DEFAULT_PORTS);
  });

  it('moves every port as a block from --port-base, or else TNE_PORT_BASE', () => {
    const block = { rpc: 9100, l1Rpc: 9101, gateway: 9102, keeper: 9103, web: 9104 };
    assert.deepEqual(planPorts({ base: 9100 }), block);
    assert.deepEqual(planPorts({ base: '9100', env: { TNE_PORT_BASE: '7000' } }), block);
    assert.deepEqual(planPorts({ env: { TNE_PORT_BASE: '9100' } }), block);
  });

  it('applies single TNE_*_PORT overrides last', () => {
    assert.deepEqual(planPorts({ base: 9100, env: { TNE_WEB_PORT: '3000', TNE_GATEWAY_PORT: '' } }), { rpc: 9100, l1Rpc: 9101, gateway: 9102, keeper: 9103, web: 3000 });
    assert.equal(planPorts({ env: { TNE_RPC_PORT: '18545' } }).rpc, 18545);
  });

  it('rejects malformed values naming the setting, and two services on one port', () => {
    assert.throws(() => planPorts({ base: 'abc' }), (e: unknown) => e instanceof PortError && /--port-base must be a port number/.test(e.message));
    assert.throws(() => planPorts({ env: { TNE_PORT_BASE: '70000' } }), /TNE_PORT_BASE must be a port number from 1 to 65535/);
    assert.throws(() => planPorts({ base: 65_534 }), /leaves no room/);
    assert.throws(() => planPorts({ env: { TNE_KEEPER_PORT: '0' } }), /TNE_KEEPER_PORT/);
    assert.throws(() => planPorts({ env: { TNE_WEB_PORT: '8787' } }), /web app and the gateway would both use port 8787/);
  });
});

describe('port checks', () => {
  it('sees a port in use, and frees are distinct', async () => {
    const server = createServer();
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as { port: number }).port;
    try {
      assert.equal(await isPortFree(port), false);
      await assert.rejects(
        assertPortsFree({ ...DEFAULT_PORTS, gateway: port }, ['gateway'], 'Use --port-base.'),
        (e: unknown) => e instanceof PortError && e.message === `port ${port} (gateway) is in use. Use --port-base.`,
      );
    } finally {
      await new Promise((r) => server.close(r));
    }
    assert.equal(await isPortFree(port), true);
    const free = await freePort();
    assert.ok(free > 0);
    const ports = await randomPorts();
    assert.equal(new Set(Object.values(ports)).size, 5);
  });

  it('names every busy port at once', async () => {
    const servers = [createServer(), createServer()];
    const ports = await Promise.all(servers.map((s) => new Promise<number>((r) => s.listen(0, '127.0.0.1', () => r((s.address() as { port: number }).port)))));
    try {
      await assert.rejects(
        assertPortsFree({ ...DEFAULT_PORTS, rpc: ports[0]!, web: ports[1]! }, ['rpc', 'web'], 'Hint.'),
        new RegExp(`ports ${ports[0]} \\(C-Chain RPC \\(chain 31337\\)\\), ${ports[1]} \\(web app\\) are in use\\. Hint\\.`),
      );
    } finally {
      await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
    }
  });
});
