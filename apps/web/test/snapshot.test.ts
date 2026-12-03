/**
 * The Demo snapshot: the replay transport (lookup, batches, unknown requests, chain id, refused writes,
 * recorded errors, through a viem client), the service replay, the default-network rule, the build
 * settings that feed it and the snapshot network's place among the app's networks.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createPublicClient, custom, decodeFunctionResult, encodeFunctionData, encodeFunctionResult, type Address } from 'viem';
import { capacityTokenAbi, FUJI_CHAIN_ID, LOCALHOST_CHAIN_ID } from '@tne/sdk';
import { CHAINS, DESCRIBED_CHAIN_IDS, networkInfo } from '../src/lib/chains.js';
import { readEnv } from '../src/lib/env.js';
import { chainFromUrl } from '../src/lib/network.js';
import { activityDisclosure } from '../src/lib/disclosure.js';
import { chunkSizeFor } from '../src/lib/logs.js';
import { gzipSync } from 'node:zlib';
import {
  appDeployments,
  defaultNetwork,
  gatewayBaseFor,
  isDemoChain,
  liveGatewayBase,
  parseMaybeGzip,
  recordedDateText,
  setSnapshotMeta,
  snapshotChain,
  snapshotNowMs,
  snapshotTransport,
} from '../src/lib/snapshot.js';
import {
  answerJsonRpc,
  canonicalJson,
  createReplayProvider,
  indexHttp,
  indexRpc,
  isSnapshotChain,
  parseManifest,
  parseSnapshotUrl,
  replayHttp,
  requestKey,
  SNAPSHOT_CHAIN_ID,
  SNAPSHOT_READ_ONLY,
  SnapshotMissError,
  SnapshotReadOnlyError,
  type HttpRecording,
  type RpcRecording,
} from '../src/lib/snapshotReplay.js';
import { CONTRACTS, deployment } from './fixtures.js';

const TOKEN = CONTRACTS.CapacityToken as Address;
const countCall = encodeFunctionData({ abi: capacityTokenAbi, functionName: 'seriesCount' });
const countAnswer = encodeFunctionResult({ abi: capacityTokenAbi, functionName: 'seriesCount', result: 42n });

/** A small recording: the head, one contract read, and one recorded revert. */
const RECORDING: RpcRecording = {
  version: 1,
  chainId: SNAPSHOT_CHAIN_ID,
  entries: [
    ['eth_blockNumber', [], { result: '0x1194' }],
    ['eth_getBlockByNumber', ['latest', false], { result: { number: '0x1194', hash: `0x${'ab'.repeat(32)}`, parentHash: `0x${'cd'.repeat(32)}`, timestamp: '0x6932a1c0' } }],
    // recorded with the address in checksum case and the keys in another order than viem sends them
    ['eth_call', [{ to: TOKEN, data: countCall }, 'latest'], { result: countAnswer }],
    ['eth_call', [{ data: '0xdeadbeef', to: TOKEN }, 'latest'], { error: { code: 3, message: 'execution reverted', data: '0x' } }],
  ],
};

const provider = () => createReplayProvider({ chainId: SNAPSHOT_CHAIN_ID, load: async () => RECORDING });

describe('snapshot replay: keys', () => {
  it('matches calls whatever their key order, hex case or undefined members', () => {
    assert.equal(canonicalJson({ b: 1, a: '0xABCDEF', c: undefined }), '{"a":"0xabcdef","b":1}');
    assert.equal(
      requestKey('eth_call', [{ to: TOKEN, data: countCall }, 'latest']),
      requestKey('eth_call', [{ data: countCall.toUpperCase().replace('0X', '0x'), to: TOKEN.toLowerCase() }, 'latest']),
    );
    assert.equal(requestKey('eth_blockNumber', undefined), 'eth_blockNumber []');
    assert.notEqual(requestKey('eth_call', [{ to: TOKEN, data: countCall }, 'latest']), requestKey('eth_call', [{ to: TOKEN, data: countCall }, '0x1']));
  });
});

describe('snapshot replay: the EIP-1193 transport', () => {
  it('answers recorded calls, the chain id and no accounts', async () => {
    const p = provider();
    assert.equal(await p.request({ method: 'eth_blockNumber' }), '0x1194');
    assert.equal(await p.request({ method: 'eth_call', params: [{ data: countCall, to: TOKEN.toLowerCase() }, 'latest'] }), countAnswer);
    assert.equal(await p.request({ method: 'eth_chainId' }), `0x${SNAPSHOT_CHAIN_ID.toString(16)}`);
    assert.equal(await p.request({ method: 'net_version' }), String(SNAPSHOT_CHAIN_ID));
  });

  it('fails a request the recording does not hold with a message the page can show', async () => {
    await assert.rejects(provider().request({ method: 'eth_getCode', params: [TOKEN, 'latest'] }), (e: unknown) => {
      assert.ok(e instanceof SnapshotMissError);
      assert.match(e.shortMessage, /^Not in the demo snapshot/);
      return true;
    });
  });

  it('refuses every write, signature and wallet request without loading the recording', async () => {
    let loads = 0;
    const p = createReplayProvider({
      chainId: SNAPSHOT_CHAIN_ID,
      load: async () => {
        loads++;
        return RECORDING;
      },
    });
    for (const method of ['eth_sendTransaction', 'eth_sendRawTransaction', 'personal_sign', 'eth_signTypedData_v4', 'eth_estimateGas', 'wallet_switchEthereumChain', 'evm_increaseTime']) {
      await assert.rejects(p.request({ method, params: [] }), (e: unknown) => e instanceof SnapshotReadOnlyError && e.shortMessage === SNAPSHOT_READ_ONLY, method);
    }
    assert.equal(loads, 0);
  });

  it('raises a recorded error as the HTTP transport would, and loads the recording once', async () => {
    let loads = 0;
    const p = createReplayProvider({
      chainId: SNAPSHOT_CHAIN_ID,
      load: async () => {
        loads++;
        return RECORDING;
      },
    });
    await assert.rejects(p.request({ method: 'eth_call', params: [{ to: TOKEN, data: '0xdeadbeef' }, 'latest'] }), (e: unknown) => (e as { code?: number }).code === 3);
    await p.request({ method: 'eth_blockNumber' });
    assert.equal(loads, 1);
  });

  it('tries a failed load again on the next request', async () => {
    let calls = 0;
    const p = createReplayProvider({
      chainId: SNAPSHOT_CHAIN_ID,
      load: async () => {
        calls++;
        if (calls === 1) throw new Error('offline');
        return RECORDING;
      },
    });
    await assert.rejects(p.request({ method: 'eth_blockNumber' }), /offline/);
    assert.equal(await p.request({ method: 'eth_blockNumber' }), '0x1194');
  });

  it('serves a viem client: chain id, head, a decoded contract read, and a readable miss', async () => {
    const client = createPublicClient({ chain: snapshotChain(), transport: custom(provider(), { retryCount: 0 }) });
    assert.equal(await client.getChainId(), SNAPSHOT_CHAIN_ID);
    assert.equal(await client.getBlockNumber(), 4500n);
    const head = await client.getBlock({ blockTag: 'latest' });
    assert.equal(head.timestamp, 0x6932a1c0n);
    assert.equal(await client.readContract({ address: TOKEN, abi: capacityTokenAbi, functionName: 'seriesCount' }), 42n);
    await assert.rejects(client.readContract({ address: TOKEN, abi: capacityTokenAbi, functionName: 'exists', args: [7n] }), /Not in the demo snapshot/);
    assert.equal(decodeFunctionResult({ abi: capacityTokenAbi, functionName: 'seriesCount', data: countAnswer }), 42n);
  });
});

describe('snapshot replay: files', () => {
  it('reads the recording gzip-compressed, or already unpacked by the server', async () => {
    const json = JSON.stringify(RECORDING);
    assert.deepEqual(await parseMaybeGzip(new Uint8Array(gzipSync(json))), RECORDING);
    assert.deepEqual(await parseMaybeGzip(new TextEncoder().encode(json)), RECORDING);
  });
});

describe('snapshot replay: batches', () => {
  it('answers a JSON-RPC batch element by element, ids and order kept', () => {
    const index = indexRpc(RECORDING);
    const out = answerJsonRpc(index, [
      { jsonrpc: '2.0', id: 7, method: 'eth_blockNumber' },
      { jsonrpc: '2.0', id: 8, method: 'eth_getCode', params: [TOKEN, 'latest'] },
      { jsonrpc: '2.0', id: 9, method: 'eth_chainId' },
      { jsonrpc: '2.0', id: 10, method: 'eth_sendTransaction', params: [{}] },
      { jsonrpc: '2.0', id: 11, method: 'eth_call', params: [{ to: TOKEN, data: '0xdeadbeef' }, 'latest'] },
    ]);
    assert.ok(Array.isArray(out));
    assert.deepEqual(
      out.map((r) => r.id),
      [7, 8, 9, 10, 11],
    );
    assert.equal(out[0]!.result, '0x1194');
    assert.match(String(out[1]!.error?.message), /Not in the demo snapshot/);
    assert.equal(out[2]!.result, `0x${SNAPSHOT_CHAIN_ID.toString(16)}`);
    assert.equal(out[3]!.error?.message, SNAPSHOT_READ_ONLY);
    assert.equal(out[4]!.error?.code, 3);
    assert.deepEqual(answerJsonRpc(index, { jsonrpc: '2.0', id: 1, method: 'eth_blockNumber' }), { jsonrpc: '2.0', id: 1, result: '0x1194' });
  });
});

describe('snapshot replay: services', () => {
  const HTTP: HttpRecording = { version: 1, entries: [['gateway', 'GET', '/health', 200, { status: 'ok' }], ['gateway', 'GET', '/v1/providers', 200, { nodes: [] }]] };

  it('answers recorded GETs, 404 for others, 405 for anything that would change state', () => {
    const index = indexHttp(HTTP);
    assert.deepEqual(replayHttp(index, 'snapshot://gateway/health'), { status: 200, body: { status: 'ok' } });
    assert.equal(replayHttp(index, 'snapshot://gateway/v1/usage').status, 404);
    assert.equal(replayHttp(index, 'snapshot://keeper/dev/status').status, 404);
    const post = replayHttp(index, 'snapshot://gateway/v1/chat/completions', 'POST');
    assert.equal(post.status, 405);
    assert.deepEqual(post.body, { error: { message: SNAPSHOT_READ_ONLY } });
  });

  it('reads service and path from a snapshot URL', () => {
    assert.deepEqual(parseSnapshotUrl('snapshot://gateway/v1/series/3/delivery'), { service: 'gateway', path: '/v1/series/3/delivery' });
    assert.deepEqual(parseSnapshotUrl('snapshot://keeper'), { service: 'keeper', path: '/' });
    assert.equal(parseSnapshotUrl('http://127.0.0.1:8787/health'), undefined);
  });

  it('reads the gateway from the recording on the snapshot only, and offers none to point tools at', () => {
    const env = readEnv({});
    assert.equal(gatewayBaseFor(SNAPSHOT_CHAIN_ID, env), 'snapshot://gateway');
    assert.equal(gatewayBaseFor(LOCALHOST_CHAIN_ID, env), 'http://127.0.0.1:8787');
    assert.equal(gatewayBaseFor(FUJI_CHAIN_ID, readEnv({ VITE_GATEWAY_URL: 'https://gw.example' })), 'https://gw.example');
    assert.equal(gatewayBaseFor(SNAPSHOT_CHAIN_ID, readEnv({ VITE_GATEWAY_URL: 'https://gw.example' })), 'snapshot://gateway');
    assert.equal(liveGatewayBase(SNAPSHOT_CHAIN_ID, env), null);
    const recording = readEnv({ VITE_SNAPSHOT_RECORD_RPC: '/__snapshot/rpc', VITE_SNAPSHOT_RECORD_HTTP: '/__snapshot/http' });
    assert.equal(gatewayBaseFor(SNAPSHOT_CHAIN_ID, recording), '/__snapshot/http/gateway');
  });
});

describe('snapshot: default network', () => {
  const fuji = deployment(FUJI_CHAIN_ID);
  const local = deployment(LOCALHOST_CHAIN_ID);

  it('is the build setting when there is one', () => {
    assert.equal(defaultNetwork(LOCALHOST_CHAIN_ID, [fuji, local]), LOCALHOST_CHAIN_ID);
    assert.equal(defaultNetwork(SNAPSHOT_CHAIN_ID, [fuji]), SNAPSHOT_CHAIN_ID);
  });

  it('is Fuji when the build carries a Fuji deployment of the market, else the Demo snapshot', () => {
    assert.equal(defaultNetwork(null, [local, fuji]), FUJI_CHAIN_ID);
    assert.equal(defaultNetwork(null, [local]), SNAPSHOT_CHAIN_ID);
    assert.equal(defaultNetwork(null, []), SNAPSHOT_CHAIN_ID);
    // the C-Chain side of an l1 deployment carries no market
    assert.equal(defaultNetwork(null, [deployment(FUJI_CHAIN_ID, { USDC: CONTRACTS.USDC })]), SNAPSHOT_CHAIN_ID);
  });

  it('leaves the choice to the rule in a production build without a setting; the dev server starts on the local devnet', () => {
    assert.equal(readEnv({ PROD: true }).defaultChainId, null);
    assert.equal(readEnv({}).defaultChainId, LOCALHOST_CHAIN_ID);
    assert.equal(readEnv({ PROD: true, VITE_DEFAULT_CHAIN_ID: '43113' }).defaultChainId, FUJI_CHAIN_ID);
    assert.equal(readEnv({ VITE_DEFAULT_CHAIN_ID: String(SNAPSHOT_CHAIN_ID) }).defaultChainId, SNAPSHOT_CHAIN_ID);
  });

  it('opens the snapshot from a link: ?chain=snapshot or its chain id', () => {
    assert.equal(chainFromUrl('https://x.github.io/app/#/markets?chain=snapshot'), SNAPSHOT_CHAIN_ID);
    assert.equal(chainFromUrl(`http://x/#/?chain=${SNAPSHOT_CHAIN_ID}`), SNAPSHOT_CHAIN_ID);
    assert.equal(chainFromUrl('http://x/#/?chain=snapshots'), undefined);
  });
});

describe('snapshot: build settings', () => {
  it('reads the recorder proxies (URLs or paths on the page origin), set together', () => {
    assert.equal(readEnv({}).snapshotRecord, null);
    assert.deepEqual(readEnv({ VITE_SNAPSHOT_RECORD_RPC: '/__snapshot/rpc/', VITE_SNAPSHOT_RECORD_HTTP: 'http://127.0.0.1:9/__snapshot/http' }).snapshotRecord, {
      rpc: '/__snapshot/rpc',
      http: 'http://127.0.0.1:9/__snapshot/http',
    });
    assert.throws(() => readEnv({ VITE_SNAPSHOT_RECORD_RPC: '/__snapshot/rpc' }), /set together/);
    assert.throws(() => readEnv({ VITE_DEFAULT_CHAIN_ID: '313371' }), /Demo snapshot/);
  });
});

describe('snapshot: the network', () => {
  it('sits after Fuji in the selector, with its own chain id', () => {
    const ids = CHAINS.map((c) => c.id);
    // then the chains deployment records describe (our Avalanche L1, once its record is committed)
    assert.deepEqual(ids, [LOCALHOST_CHAIN_ID, FUJI_CHAIN_ID, SNAPSHOT_CHAIN_ID, 202612, ...DESCRIBED_CHAIN_IDS]);
    assert.notEqual(SNAPSHOT_CHAIN_ID, LOCALHOST_CHAIN_ID);
    assert.equal(networkInfo(SNAPSHOT_CHAIN_ID).name, 'Demo snapshot');
    assert.equal(networkInfo(SNAPSHOT_CHAIN_ID).short, `SNAPSHOT ${SNAPSHOT_CHAIN_ID}`);
    assert.equal(networkInfo(SNAPSHOT_CHAIN_ID).tokenSymbol, 'tUSDC');
    assert.equal(networkInfo(SNAPSHOT_CHAIN_ID).local, false);
  });

  it('reads like the devnet it recorded: demo names, its disclosure, whole-range log scans', () => {
    assert.ok(isSnapshotChain(SNAPSHOT_CHAIN_ID) && isDemoChain(SNAPSHOT_CHAIN_ID) && isDemoChain(LOCALHOST_CHAIN_ID) && !isDemoChain(FUJI_CHAIN_ID));
    assert.match(activityDisclosure(SNAPSHOT_CHAIN_ID) ?? '', /recording of a local devnet.*fictional demo accounts/);
    assert.equal(chunkSizeFor(SNAPSHOT_CHAIN_ID), chunkSizeFor(LOCALHOST_CHAIN_ID));
  });

  it('adds the recorded deployment and freezes the clock once the manifest is loaded', () => {
    const doc = deployment(SNAPSHOT_CHAIN_ID);
    const manifest = parseManifest({ version: 1, chainId: SNAPSHOT_CHAIN_ID, sourceChainId: LOCALHOST_CHAIN_ID, block: 4500, blockHash: '0xab', chainTime: 1_764_950_400, recordedAt: '2026-12-03T16:00:00.000Z', gitCommit: 'abc' });
    try {
      assert.equal(snapshotNowMs(), undefined);
      assert.equal(appDeployments([deployment(LOCALHOST_CHAIN_ID)]).length, 1);
      setSnapshotMeta({ manifest, deployment: doc });
      assert.equal(snapshotNowMs(), 1_764_950_400_000);
      assert.deepEqual(
        appDeployments([deployment(LOCALHOST_CHAIN_ID)]).map((d) => d.chainId),
        [LOCALHOST_CHAIN_ID, SNAPSHOT_CHAIN_ID],
      );
      assert.equal(recordedDateText(manifest), '3 Dec 2026');
    } finally {
      setSnapshotMeta(undefined);
    }
  });

  it('rejects a manifest that is not one', () => {
    assert.throws(() => parseManifest({ version: 2 }), /version/);
    assert.throws(() => parseManifest({ version: 1, chainId: 1, sourceChainId: 1, block: -1, blockHash: '0x', chainTime: 1, recordedAt: 'x', gitCommit: 'y' }), /block|recordedAt/);
  });

  it('reads through the recorder in a recording build, from the recording otherwise', () => {
    const recording = readEnv({ VITE_SNAPSHOT_RECORD_RPC: 'http://127.0.0.1:9/rpc', VITE_SNAPSHOT_RECORD_HTTP: 'http://127.0.0.1:9/http' });
    assert.equal(snapshotTransport(recording)({}).config.type, 'http');
    assert.equal(snapshotTransport(readEnv({}))({}).config.type, 'custom');
    assert.equal(snapshotChain(recording).rpcUrls.default.http[0], 'http://127.0.0.1:9/rpc');
  });
});
