/** The node agent's gateway client against a scripted gateway (a bare WebSocket server). */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { WebSocketServer, type WebSocket } from 'ws';
import { NODE_PROTOCOL_VERSION, NodeCloseCode, devAccount, gatewayOrigin, verifyNodeLogin, type NodeToGatewayMessage } from '@tne/sdk';
import { silentLogger } from '../../shared/log.js';
import { MockBackend } from '../src/backends/mock.js';
import { BackendError, type Backend } from '../src/backends/types.js';
import { NodeClient, backoffDelay, gatewayUrl } from '../src/client.js';

const PROVIDER = devAccount(4);
const NONCE = '0123456789abcdef0123456789abcdef';

/** One accepted connection: what the node sent, and a way to talk back. */
class Peer {
  readonly received: NodeToGatewayMessage[] = [];
  private waiters: { match: (m: NodeToGatewayMessage) => boolean; resolve: (m: NodeToGatewayMessage) => void }[] = [];
  readonly closed: Promise<{ code: number; reason: string }>;
  readonly ws: WebSocket;
  /** Origin of the URL the node dialed. */
  readonly origin: string;

  constructor(ws: WebSocket, origin: string) {
    this.ws = ws;
    this.origin = origin;
    ws.on('message', (data) => {
      const m = JSON.parse(data.toString()) as NodeToGatewayMessage;
      this.received.push(m);
      for (const w of [...this.waiters]) {
        if (w.match(m)) {
          this.waiters = this.waiters.filter((x) => x !== w);
          w.resolve(m);
        }
      }
    });
    this.closed = new Promise((resolve) => ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() })));
  }

  send(message: object): void {
    this.ws.send(JSON.stringify(message));
  }

  next<T extends NodeToGatewayMessage['type']>(type: T, match: (m: Extract<NodeToGatewayMessage, { type: T }>) => boolean = () => true): Promise<Extract<NodeToGatewayMessage, { type: T }>> {
    const seen = this.received.find((m) => m.type === type && match(m as Extract<NodeToGatewayMessage, { type: T }>));
    if (seen) return Promise.resolve(seen as Extract<NodeToGatewayMessage, { type: T }>);
    return new Promise((resolve) => this.waiters.push({ match: (m) => m.type === type && match(m as Extract<NodeToGatewayMessage, { type: T }>), resolve: resolve as (m: NodeToGatewayMessage) => void }));
  }

  /** Challenge → hello (checked: it signs the origin the node dialed and the chain) → welcome. */
  async login(chainId = 31337): Promise<void> {
    this.send({ type: 'challenge', nonce: NONCE, protocol: NODE_PROTOCOL_VERSION, chainId });
    const hello = await this.next('hello');
    assert.equal(hello.provider, PROVIDER.address);
    assert.equal(hello.gateway, this.origin);
    assert.ok(await verifyNodeLogin(hello.provider, { gateway: this.origin, chainId, nonce: NONCE }, hello.signature));
    this.send({ type: 'welcome', provider: hello.provider, connectionId: 'node_test', protocol: NODE_PROTOCOL_VERSION });
  }
}

describe('node client', () => {
  let wss: WebSocketServer;
  let url: string;
  const peers: Peer[] = [];
  let arrivals: ((p: Peer) => void)[] = [];
  const nextPeer = (): Promise<Peer> => new Promise((resolve) => arrivals.push(resolve));
  const clients: NodeClient[] = [];

  before(async () => {
    wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => wss.once('listening', () => resolve()));
    url = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/v1/nodes/connect`;
    wss.on('connection', (ws) => {
      const peer = new Peer(ws, gatewayOrigin(url));
      peers.push(peer);
      const waiting = arrivals;
      arrivals = [];
      for (const w of waiting) w(peer);
    });
  });
  after(async () => {
    await Promise.all(clients.map((c) => c.stop()));
    for (const c of wss.clients) c.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  });

  const client = (extra: Partial<ConstructorParameters<typeof NodeClient>[0]> = {}, backend: Backend = new MockBackend({ tokPerSec: 5_000, ttftMs: 1 })): NodeClient => {
    const c = new NodeClient({
      url,
      account: PROVIDER,
      backend,
      models: [{ id: 'mock-1', digest: null }],
      version: 'tne-node/test',
      logger: silentLogger,
      initialBackoffMs: 20,
      maxBackoffMs: 50,
      ...extra,
    });
    clients.push(c);
    return c;
  };

  test('gateway URLs: http(s) become ws(s) and the connect path is added', () => {
    assert.equal(gatewayUrl('http://127.0.0.1:8787'), 'ws://127.0.0.1:8787/v1/nodes/connect');
    assert.equal(gatewayUrl('https://gw.example'), 'wss://gw.example/v1/nodes/connect');
    assert.equal(gatewayUrl('ws://127.0.0.1:8787/custom/path'), 'ws://127.0.0.1:8787/custom/path');
    assert.equal(gatewayUrl('ws://localhost:8787'), 'ws://localhost:8787/v1/nodes/connect');
    assert.throws(() => gatewayUrl('ftp://x'), /must be ws:\/\/ or wss:\/\//);
    assert.throws(() => gatewayUrl('nonsense'), /not a gateway URL/);
    // a gateway on another machine is reached over TLS unless plain ws:// is allowed explicitly
    assert.throws(() => gatewayUrl('ws://gw.example:8787'), /wss:\/\//);
    assert.throws(() => gatewayUrl('http://192.168.1.5:8787'), /wss:\/\//);
    assert.equal(gatewayUrl('ws://192.168.1.5:8787', { allowInsecure: true }), 'ws://192.168.1.5:8787/v1/nodes/connect');
  });

  test('backoff doubles from the initial delay up to the cap, with ±20% jitter', () => {
    assert.deepEqual([0, 1, 2, 3, 10].map((n) => backoffDelay(n, 1_000, 30_000, () => 0.5)), [1_000, 2_000, 4_000, 8_000, 30_000]);
    assert.equal(backoffDelay(0, 1_000, 30_000, () => 0), 800);
    assert.equal(backoffDelay(0, 1_000, 30_000, () => 0.999_999), 1_200);
  });

  test('logs in with a signature for the gateway nonce, then serves jobs as chunks and done', async () => {
    const arrival = nextPeer();
    const c = client();
    c.start();
    const peer = await arrival;
    await peer.login();
    const welcome = await c.ready(2_000);
    assert.equal(welcome.connectionId, 'node_test');
    assert.equal(c.state, 'ready');
    const hello = await peer.next('hello');
    assert.deepEqual([hello.backend, hello.version, hello.models], ['mock', 'tne-node/test', [{ id: 'mock-1', digest: null }]]);

    peer.send({ type: 'job', jobId: 'job_1', request: { model: 'mock-1', messages: [{ role: 'user', content: 'hi' }], max_tokens: 5 } });
    const done = await peer.next('done', (m) => m.jobId === 'job_1');
    const text = peer.received.filter((m): m is Extract<NodeToGatewayMessage, { type: 'chunk' }> => m.type === 'chunk' && m.jobId === 'job_1').map((m) => m.delta).join('');
    assert.equal(text.split(' ').length, 5);
    assert.equal(done.usage.completion_tokens, 5);
    assert.equal(done.finish_reason, 'length');
    assert.equal(done.metrics?.tokPerSec, 5_000);

    peer.send({ type: 'job', jobId: 'job_2', request: { model: 'gpt-9', messages: [{ role: 'user', content: 'hi' }] } });
    const error = await peer.next('error', (m) => m.jobId === 'job_2');
    assert.match(error.message, /model "gpt-9" is not served by this node/);

    peer.send({ type: 'ping', t: 42 });
    const pong = await peer.next('pong');
    assert.equal(pong.t, 42);
    assert.deepEqual([c.jobsDone, c.jobsFailed], [1, 1]);
    await c.stop();
    assert.equal((await peer.closed).code, 1000);
    assert.equal(c.state, 'stopped');
  });

  test('a request the backend refuses (HTTP 400) is reported as rejected; other failures are not', async () => {
    let status = 400;
    const refusing: Backend = {
      name: 'openai',
      listModels: async () => [{ id: 'mock-1', digest: null }],
      chat: async () => {
        throw new BackendError(`HTTP ${status}: no`, status);
      },
    };
    const arrival = nextPeer();
    const c = client({}, refusing);
    c.start();
    const peer = await arrival;
    await peer.login();
    await c.ready(2_000);
    peer.send({ type: 'job', jobId: 'job_400', request: { model: 'mock-1', messages: [{ role: 'user', content: 'hi' }], max_tokens: 5 } });
    const refused = await peer.next('error', (m) => m.jobId === 'job_400');
    assert.equal(refused.reason, 'rejected');
    status = 503;
    peer.send({ type: 'job', jobId: 'job_503', request: { model: 'mock-1', messages: [{ role: 'user', content: 'hi' }], max_tokens: 5 } });
    const failed = await peer.next('error', (m) => m.jobId === 'job_503');
    assert.equal(failed.reason, undefined);
    assert.equal(new BackendError('x', 422).rejected, true);
    assert.equal(new BackendError('x', 429).rejected, false);
    assert.equal(new BackendError('x').rejected, false);
    await c.stop();
  });

  test('a cancelled job sends nothing more', async () => {
    const arrival = nextPeer();
    const c = client({}, new MockBackend({ tokPerSec: 20, ttftMs: 1 }));
    c.start();
    const peer = await arrival;
    await peer.login();
    await c.ready(2_000);
    peer.send({ type: 'job', jobId: 'job_slow', request: { model: 'mock-1', messages: [{ role: 'user', content: 'hi' }], max_tokens: 100 } });
    await peer.next('chunk', (m) => m.jobId === 'job_slow');
    peer.send({ type: 'cancel', jobId: 'job_slow' });
    await new Promise((r) => setTimeout(r, 150));
    const after = peer.received.length;
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(peer.received.length, after);
    assert.ok(!peer.received.some((m) => (m.type === 'done' || m.type === 'error') && m.jobId === 'job_slow'));
    await c.stop();
  });

  test('reconnects with backoff after the gateway drops the connection', async () => {
    const first = nextPeer();
    const disconnects: number[] = [];
    const c = client({ onDisconnect: (code) => disconnects.push(code) });
    c.start();
    const peer = await first;
    await peer.login();
    await c.ready(2_000);
    const second = nextPeer();
    peer.ws.close(NodeCloseCode.Shutdown, 'gateway shutting down');
    const again = await second;
    await again.login();
    await c.ready(2_000);
    assert.deepEqual(disconnects, [NodeCloseCode.Shutdown]);
    await c.stop();
  });

  test('a development key refuses to log in to a gateway on another chain', async () => {
    const arrival = nextPeer();
    const c = client({ allowedChainIds: [31337, 202612] });
    c.start();
    const peer = await arrival;
    const ready = c.ready(2_000);
    peer.send({ type: 'challenge', nonce: NONCE, protocol: NODE_PROTOCOL_VERSION, chainId: 43113 });
    await assert.rejects(ready, /node client stopped/);
    assert.equal(c.state, 'stopped');
    assert.ok(!peer.received.some((m) => m.type === 'hello'));
  });

  test('a gateway speaking another protocol version is refused', async () => {
    const arrival = nextPeer();
    const c = client();
    c.start();
    const peer = await arrival;
    peer.send({ type: 'challenge', nonce: NONCE, protocol: NODE_PROTOCOL_VERSION + 1, chainId: 31337 });
    const closed = await peer.closed;
    assert.equal(closed.code, NodeCloseCode.ProtocolError);
    await c.stop();
  });
});
