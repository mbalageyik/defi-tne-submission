import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { privateKeyToAccount } from 'viem/accounts';
import {
  NODE_CONNECT_PATH,
  NodeProtocolError,
  encodeNodeMessage,
  gatewayOrigin,
  isLoopbackOrigin,
  newNodeLoginNonce,
  nodeLoginMessage,
  parseGatewayToNodeMessage,
  parseNodeJobRequest,
  parseNodeToGatewayMessage,
  verifyNodeLogin,
} from '../src/nodeProtocol.js';

const KEY = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
const provider = privateKeyToAccount(KEY);
const nonce = 'a'.repeat(32);
const login = { gateway: 'wss://gw.example', chainId: 43113, nonce };

describe('node protocol', () => {
  it('login message is the exact SPEC text, names the gateway and chain, and verifies only for them', async () => {
    assert.equal(NODE_CONNECT_PATH, '/v1/nodes/connect');
    assert.equal(nodeLoginMessage(login), `Exchange of AI node login\ngateway: wss://gw.example\nchain: 43113\nnonce: ${nonce}`);
    const signature = await provider.signMessage({ message: nodeLoginMessage(login) });
    assert.equal(await verifyNodeLogin(provider.address, login, signature), true);
    assert.equal(await verifyNodeLogin(provider.address, { ...login, nonce: 'b'.repeat(32) }, signature), false);
    // a signature for one gateway or chain is worthless at another
    assert.equal(await verifyNodeLogin(provider.address, { ...login, gateway: 'wss://evil.example' }, signature), false);
    assert.equal(await verifyNodeLogin(provider.address, { ...login, chainId: 202612 }, signature), false);
    const other = privateKeyToAccount(`0x${'11'.repeat(32)}`);
    assert.equal(await verifyNodeLogin(other.address, login, signature), false);
    assert.equal(await verifyNodeLogin(provider.address, login, '0x1234'), false);
    assert.throws(() => nodeLoginMessage({ ...login, nonce: 'not-hex' }), NodeProtocolError);
    assert.throws(() => nodeLoginMessage({ ...login, gateway: 'wss://gw.example/v1/nodes/connect' }), NodeProtocolError);
    assert.throws(() => nodeLoginMessage({ ...login, chainId: 0 }), NodeProtocolError);
  });

  it('gateway origins: ws(s) scheme, lowercase host, default ports dropped; loopback recognised', () => {
    assert.equal(gatewayOrigin('wss://GW.Example:443/v1/nodes/connect'), 'wss://gw.example');
    assert.equal(gatewayOrigin('https://gw.example'), 'wss://gw.example');
    assert.equal(gatewayOrigin('http://127.0.0.1:8787/'), 'ws://127.0.0.1:8787');
    assert.equal(gatewayOrigin('ws://[::1]:8787'), 'ws://[::1]:8787');
    assert.throws(() => gatewayOrigin('ftp://x'), NodeProtocolError);
    assert.throws(() => gatewayOrigin('nonsense'), NodeProtocolError);
    assert.deepEqual(
      ['ws://127.0.0.1:8787', 'ws://localhost:1', 'ws://[::1]:8787', 'ws://127.9.9.9', 'wss://gw.example', 'ws://10.0.0.1:8787', 'ws://127.0.0.1.evil.example'].map(isLoopbackOrigin),
      [true, true, true, true, false, false, false],
    );
  });

  it('nonces are 32 lowercase hex characters and unique', () => {
    const a = newNodeLoginNonce();
    assert.match(a, /^[0-9a-f]{32}$/);
    assert.notEqual(a, newNodeLoginNonce());
  });

  it('parses hello, chunk, done, error, ping from nodes', async () => {
    const signature = await provider.signMessage({ message: nodeLoginMessage(login) });
    const hello = parseNodeToGatewayMessage(
      encodeNodeMessage({
        type: 'hello',
        provider: provider.address,
        gateway: login.gateway,
        signature,
        models: [{ id: 'qwen2.5:7b', digest: `0x${'AB'.repeat(32)}` }, { id: 'mock', digest: null }],
        backend: 'ollama',
        version: '0.1.0',
      }),
    );
    assert.equal(hello.type, 'hello');
    if (hello.type === 'hello') {
      assert.equal(hello.gateway, 'wss://gw.example');
      assert.equal(hello.models[0]!.digest, `0x${'ab'.repeat(32)}`);
      assert.equal(hello.models[1]!.digest, null);
    }
    assert.deepEqual(parseNodeToGatewayMessage('{"type":"chunk","jobId":"j1","delta":"Hi"}'), { type: 'chunk', jobId: 'j1', delta: 'Hi' });
    assert.deepEqual(
      parseNodeToGatewayMessage(
        '{"type":"done","jobId":"j1","usage":{"prompt_tokens":5,"completion_tokens":7,"reasoning_tokens":2},"finish_reason":"stop","metrics":{"tokPerSec":600}}',
      ),
      {
        type: 'done',
        jobId: 'j1',
        usage: { prompt_tokens: 5, completion_tokens: 7, reasoning_tokens: 2 },
        finish_reason: 'stop',
        metrics: { tokPerSec: 600 },
      },
    );
    assert.deepEqual(parseNodeToGatewayMessage('{"type":"error","jobId":"j1","message":"boom"}'), {
      type: 'error',
      jobId: 'j1',
      message: 'boom',
    });
    assert.deepEqual(parseNodeToGatewayMessage('{"type":"error","jobId":"j1","message":"HTTP 400: too long","reason":"rejected"}'), {
      type: 'error',
      jobId: 'j1',
      message: 'HTTP 400: too long',
      reason: 'rejected',
    });
    assert.deepEqual(parseNodeToGatewayMessage('{"type":"ping","t":5}'), { type: 'ping', t: 5 });
  });

  it('rejects malformed node frames', () => {
    const bad = [
      'not json',
      '[]',
      '{"type":"nope"}',
      '{"type":"chunk","jobId":"has space","delta":"x"}',
      '{"type":"chunk","jobId":"j","delta":"x","extra":1}',
      '{"type":"error","jobId":"j","message":"x","reason":"blame-the-buyer"}',
      '{"type":"done","jobId":"j","usage":{"prompt_tokens":1,"completion_tokens":2,"reasoning_tokens":3},"finish_reason":"stop"}',
      '{"type":"done","jobId":"j","usage":{"prompt_tokens":-1,"completion_tokens":2},"finish_reason":"stop"}',
      '{"type":"hello","provider":"0x1","signature":"0x00","models":[],"backend":"x","version":"1"}',
      `{"type":"hello","provider":"${provider.address}","gateway":"wss://gw.example/path","signature":"0x${'11'.repeat(65)}","models":[{"id":"m"}],"backend":"x","version":"1"}`,
      `{"type":"hello","provider":"${provider.address}","signature":"0x${'11'.repeat(65)}","models":[{"id":"m"}],"backend":"x","version":"1"}`,
    ];
    for (const raw of bad) assert.throws(() => parseNodeToGatewayMessage(raw), NodeProtocolError, raw);
  });

  it('parses gateway frames, including a validated job request', () => {
    const job = parseGatewayToNodeMessage(
      JSON.stringify({
        type: 'job',
        jobId: 'job_1',
        probe: true,
        request: { model: 'm', messages: [{ role: 'user', content: 'Hello' }], max_tokens: 16, temperature: 0, stop: ['\n\n'] },
      }),
    );
    // an earlier gateway's probe flag is accepted and dropped: nothing in a job tells a probe apart
    assert.deepEqual(job, {
      type: 'job',
      jobId: 'job_1',
      request: { model: 'm', messages: [{ role: 'user', content: 'Hello' }], max_tokens: 16, temperature: 0, stop: ['\n\n'] },
    });
    assert.throws(() => parseGatewayToNodeMessage('{"type":"job","jobId":"j","probe":1,"request":{"model":"m","messages":[{"role":"user","content":"x"}]}}'), NodeProtocolError);
    assert.deepEqual(parseGatewayToNodeMessage(`{"type":"challenge","nonce":"${nonce}","protocol":1,"chainId":31337}`), {
      type: 'challenge',
      nonce,
      protocol: 1,
      chainId: 31337,
    });
    assert.deepEqual(parseGatewayToNodeMessage('{"type":"cancel","jobId":"job_1"}'), { type: 'cancel', jobId: 'job_1' });
    assert.throws(() => parseGatewayToNodeMessage('{"type":"challenge","nonce":"XYZ","protocol":1}'), NodeProtocolError);
    assert.throws(() => parseNodeJobRequest({ model: 'm', messages: [] }), NodeProtocolError);
    assert.throws(() => parseNodeJobRequest({ model: 'm', messages: [{ role: 'robot', content: 'x' }] }), NodeProtocolError);
    assert.throws(() => parseNodeJobRequest({ model: 'm', messages: [{ role: 'user', content: 'x' }], max_tokens: 0 }), NodeProtocolError);
    assert.throws(() => parseNodeJobRequest({ model: 'm', messages: [{ role: 'user', content: 'x' }], top_p: 2 }), NodeProtocolError);
  });
});
