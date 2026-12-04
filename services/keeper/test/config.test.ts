/** Keeper configuration, chain topology and the start-up checks that run before the loop. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { type Address, type Hex } from 'viem';
import { DeploymentError, devAccount, parseDeployment, type Deployment } from '@tne/sdk';
import { ConfigError } from '../../shared/env.js';
import { silentLogger } from '../../shared/log.js';
import { decodePerformData, encodePerformData } from '../src/chain.js';
import { DEFAULT_LIST_KEYS, parseKeeperArgs, readKeeperEnv, type KeeperEnv } from '../src/config.js';
import { buildKeeper, formatSummary } from '../src/index.js';
import { arrangeTopology, checkIcmPair, defaultRpcUrl, relayPeerChainId, relayStateName } from '../src/topology.js';
import { SELLER_A, SELLER_B, T0 } from './fakes.js';

const addr = (i: number): Address => devAccount(i).address;
const L1_ID = `0x${'aa'.repeat(32)}` as Hex;
const C_ID = `0x${'cc'.repeat(32)}` as Hex;

const CORE = { USDC: addr(30), ProviderRegistry: addr(31), CapacityToken: addr(32), DeliveryOracle: addr(33), ComputePriceIndex: addr(34), AssuranceVault: addr(35), CapacityExchange: addr(36), SettlementKeeper: addr(37) };

function doc(chainId: number, mode: string, contracts: Record<string, Address>, icm: unknown = null): Record<string, unknown> {
  return { chainId, network: `net-${chainId}`, mode, deployedAt: '2026-12-01T00:00:00Z', blockNumber: 7, deployer: addr(0), explorer: null, contracts, feeds: {}, icm, accounts: {}, params: {} };
}

/** A multichain-local pair: the exchange on 202612, the C-Chain side on 31337. */
function pair(): { l1: Record<string, unknown>; c: Record<string, unknown> } {
  const l1Messenger = addr(40);
  const cMessenger = addr(41);
  return {
    l1: doc(202612, 'multichain-local', { ...CORE, IndexBroadcaster: addr(42) }, { messenger: l1Messenger, blockchainID: L1_ID, peer: { chainId: 31337, blockchainID: C_ID, messenger: cMessenger } }),
    c: doc(31337, 'multichain-local', { USDC: addr(43), IndexMirror: addr(44), SettlementTokenHome: addr(45) }, { messenger: cMessenger, blockchainID: C_ID, peer: { chainId: 202612, blockchainID: L1_ID, messenger: l1Messenger } }),
  };
}

const parse = (d: Record<string, unknown>): Deployment => parseDeployment(d, 'test');

describe('keeper environment', () => {
  test('defaults', () => {
    const env = readKeeperEnv({}, '/tmp/somewhere');
    assert.equal(env.rpcUrl, 'http://127.0.0.1:8545');
    assert.equal(env.chainId, undefined);
    assert.equal(env.intervalSeconds, 15);
    assert.equal(env.listAhead, 3);
    assert.equal(env.listKeys.length, DEFAULT_LIST_KEYS.length);
    assert.deepEqual(env.listKeys[1], { grade: 2, region: 1, dataClass: 2 });
    assert.equal(env.settleVia, 'auto');
    assert.equal(env.upkeepMaxItems, 20);
    assert.equal(env.relay, true);
    assert.equal(env.broadcast, true);
    assert.equal(env.devPort, 8788);
    assert.equal(env.keeperKey, undefined);
    assert.equal(env.logLevel, 'info');
    assert.equal(env.dataDir, join('/tmp/somewhere', '.tne', 'keeper'));
  });

  test('every setting is read and validated', () => {
    const env = readKeeperEnv({
      RPC_URL: 'http://127.0.0.1:8546',
      CHAIN_ID: '202612',
      PEER_RPC_URL: 'http://127.0.0.1:8545',
      KEEPER_KEY: '2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6',
      KEEPER_LIST_KEYS: 'DGT.G4.EUW.D0, DGT.G4.EUW.D0,DGT.G1.USE.D2',
      KEEPER_LIST_AHEAD: '0',
      KEEPER_SETTLE_VIA: 'direct',
      KEEPER_RELAY: 'false',
      KEEPER_INTERVAL_SECONDS: '2',
      TNE_DATA_DIR: '/var/tne',
      LOG_LEVEL: 'debug',
    });
    assert.equal(env.chainId, 202612);
    assert.equal(env.peerRpcUrl, 'http://127.0.0.1:8545');
    assert.equal(env.keeperKey, '0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6');
    assert.deepEqual(env.listKeys, [
      { grade: 4, region: 1, dataClass: 0 },
      { grade: 1, region: 0, dataClass: 2 },
    ]);
    assert.equal(env.listAhead, 0);
    assert.equal(env.settleVia, 'direct');
    assert.equal(env.relay, false);
    assert.equal(env.dataDir, '/var/tne/keeper');
    const bad: [Record<string, string>, RegExp][] = [
      [{ KEEPER_LIST_KEYS: 'DGT.G9.EUW.D0' }, /KEEPER_LIST_KEYS: "DGT.G9.EUW.D0" is not a DGT index key label/],
      [{ KEEPER_SETTLE_VIA: 'chainlink' }, /KEEPER_SETTLE_VIA must be one of auto, direct, upkeep/],
      [{ KEEPER_KEY: '0x1234' }, /KEEPER_KEY must be a 32-byte hex private key/],
      [{ KEEPER_INTERVAL_SECONDS: '0' }, /KEEPER_INTERVAL_SECONDS must be an integer in \[1, 3600\]/],
      [{ KEEPER_LIST_AHEAD: '500' }, /KEEPER_LIST_AHEAD/],
      [{ PEER_RPC_URL: 'ws://x' }, /PEER_RPC_URL must be a http: or https: URL/],
      [{ LOG_LEVEL: 'loud' }, /LOG_LEVEL/],
    ];
    for (const [source, message] of bad) assert.throws(() => readKeeperEnv(source), (e: unknown) => e instanceof ConfigError && message.test(e.message), JSON.stringify(source));
  });

  test('flags', () => {
    assert.deepEqual(parseKeeperArgs([]), { timeTravel: false, once: false, help: false });
    assert.deepEqual(parseKeeperArgs(['--', '--time-travel', '--once']), { timeTravel: true, once: true, help: false });
    assert.equal(parseKeeperArgs(['-h']).help, true);
    assert.throws(() => parseKeeperArgs(['--fast']), /unknown argument "--fast"; run with --help/);
  });
});

describe('chain topology', () => {
  test('single mode: the RPC chain is the core, nothing to relay', () => {
    const d = parse(doc(31337, 'single', CORE));
    assert.equal(relayPeerChainId(d), undefined);
    const t = arrangeTopology({ deployment: d, rpcUrl: 'http://a' }, undefined);
    assert.equal(t.core.deployment.chainId, 31337);
    assert.equal(t.swapped, false);
  });

  test('multichain-local: either chain may be given; the exchange chain becomes the core', () => {
    const { l1, c } = pair();
    const L1 = parse(l1);
    const C = parse(c);
    assert.equal(relayPeerChainId(C), 202612);
    checkIcmPair(L1, C);
    const fromC = arrangeTopology({ deployment: C, rpcUrl: 'http://c' }, { deployment: L1, rpcUrl: 'http://l1' });
    assert.deepEqual([fromC.core.rpcUrl, fromC.peer?.rpcUrl, fromC.swapped], ['http://l1', 'http://c', true]);
    const fromL1 = arrangeTopology({ deployment: L1, rpcUrl: 'http://l1' }, { deployment: C, rpcUrl: 'http://c' });
    assert.equal(fromL1.swapped, false);
    assert.throws(() => arrangeTopology({ deployment: C, rpcUrl: 'http://c' }, undefined), /the exchange is not deployed on chain 31337/);
  });

  test('ICM peers must name each other', () => {
    const { l1, c } = pair();
    const wrongId = { ...c, icm: { ...(c['icm'] as object), blockchainID: `0x${'dd'.repeat(32)}` } };
    assert.throws(() => checkIcmPair(parse(l1), parse(wrongId)), /expects peer blockchain ID 0xcc.*but chain 31337 has 0xdd/);
    const wrongMessenger = { ...c, icm: { ...(c['icm'] as object), messenger: addr(50) } };
    assert.throws(() => checkIcmPair(parse(l1), parse(wrongMessenger)), /expects the peer messenger/);
    const noPeer = { ...c, icm: { messenger: addr(41), blockchainID: C_ID } };
    assert.throws(() => checkIcmPair(parse(l1), parse(noPeer)), /does not name chain 202612 as its ICM peer/);
    assert.throws(() => checkIcmPair(parse(l1), parse(doc(31337, 'single', CORE))), /has no icm section/);
    assert.throws(() => relayPeerChainId(parse(doc(31337, 'multichain-local', CORE))), /has no icm.peer/);
  });

  test('relay state names change with either deployment', () => {
    const { l1, c } = pair();
    const name = relayStateName(parse(l1), parse(c));
    assert.match(name, /^relay-202612-31337-[0-9a-f]{8}\.json$/);
    assert.equal(relayStateName(parse(l1), parse(c)), name);
    assert.notEqual(relayStateName(parse(l1), parse({ ...c, deployedAt: '2026-12-02T00:00:00Z' })), name);
  });

  test('default RPCs of the local chains', () => {
    assert.equal(defaultRpcUrl(31337), 'http://127.0.0.1:8545');
    assert.equal(defaultRpcUrl(202612), 'http://127.0.0.1:8546');
    assert.equal(defaultRpcUrl(1), undefined);
  });
});

describe('start-up checks', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tne-keeper-config-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (name: string, d: unknown): string => {
    const file = join(dir, name);
    writeFileSync(file, JSON.stringify(d));
    return file;
  };
  const env = (source: Record<string, string>): KeeperEnv => readKeeperEnv({ TNE_DATA_DIR: dir, ...source });
  const args = { timeTravel: false, once: false, help: false };
  const DEAD_RPC = 'http://127.0.0.1:9';

  test('an unreachable RPC is named in the error', async () => {
    await assert.rejects(buildKeeper(env({ RPC_URL: DEAD_RPC }), args, silentLogger), (e: unknown) => e instanceof DeploymentError && /cannot reach the RPC at http:\/\/127\.0\.0\.1:9/.test(e.message));
  });

  test('a chain without a deployment says how to deploy', async () => {
    await assert.rejects(buildKeeper(env({ RPC_URL: DEAD_RPC, CHAIN_ID: '999999' }), args, silentLogger), /contracts are not deployed on chain 999999: no deployments file for it/);
  });

  test('a deployment whose contracts have no code is refused before the loop starts', async () => {
    const file = write('local.json', doc(31337, 'single', CORE));
    await assert.rejects(
      buildKeeper(env({ RPC_URL: DEAD_RPC, CHAIN_ID: '31337', DEPLOYMENTS_FILE: file }), args, silentLogger),
      (e: unknown) => e instanceof DeploymentError && /cannot reach the RPC at http:\/\/127\.0\.0\.1:9/.test(e.message),
    );
  });

  test('outside local chains a keeper key is required', async () => {
    const file = write('fuji.json', doc(43113, 'single', CORE));
    await assert.rejects(
      buildKeeper(env({ RPC_URL: DEAD_RPC, CHAIN_ID: '43113', DEPLOYMENTS_FILE: file }), args, silentLogger),
      (e: unknown) => e instanceof ConfigError && /set KEEPER_KEY: a funded key is required on chain 43113/.test(e.message),
    );
  });

  test('multichain-local needs the peer deployment, and RPC_URL may name the C-Chain side', async () => {
    const { l1, c } = pair();
    const cFile = write('c.json', c);
    await assert.rejects(
      buildKeeper(env({ RPC_URL: DEAD_RPC, CHAIN_ID: '31337', DEPLOYMENTS_FILE: cFile, PEER_DEPLOYMENTS_FILE: join(dir, 'missing.json') }), args, silentLogger),
      /PEER_DEPLOYMENTS_FILE .*missing\.json does not exist/,
    );
    const l1File = write('l1.json', l1);
    // the exchange is on the peer: its RPC (PEER_RPC_URL) is the one checked first
    await assert.rejects(
      buildKeeper(env({ RPC_URL: DEAD_RPC, CHAIN_ID: '31337', DEPLOYMENTS_FILE: cFile, PEER_DEPLOYMENTS_FILE: l1File, PEER_RPC_URL: 'http://127.0.0.1:10' }), args, silentLogger),
      /cannot reach the RPC at http:\/\/127\.0\.0\.1:10/,
    );
  });

  test('KEEPER_SETTLE_VIA=upkeep without a SettlementKeeper is refused', async () => {
    const { SettlementKeeper: _omit, ...withoutUpkeep } = CORE;
    const file = write('no-upkeep.json', doc(31337, 'single', withoutUpkeep));
    await assert.rejects(
      buildKeeper(env({ RPC_URL: DEAD_RPC, CHAIN_ID: '31337', DEPLOYMENTS_FILE: file, KEEPER_SETTLE_VIA: 'upkeep' }), args, silentLogger),
      (e: unknown) => e instanceof ConfigError && /KEEPER_SETTLE_VIA=upkeep needs a SettlementKeeper, and the chain 31337 deployment has none/.test(e.message),
    );
  });
});

describe('helpers', () => {
  test('performData round trip', () => {
    const pairs = [
      { seriesId: 3n, seller: SELLER_A },
      { seriesId: 9n, seller: SELLER_B },
    ];
    assert.deepEqual(decodePerformData(encodePerformData(pairs)), pairs);
    assert.deepEqual(decodePerformData(encodePerformData([])), []);
  });

  test('--once prints one line per action and a total', () => {
    const lines = formatSummary({
      startedAtMs: 0,
      durationMs: 5,
      chainTime: T0,
      listed: [{ seriesId: 7n, label: 'DGT.G2.EUW.D2', start: T0 + 3_600n, hash: '0x01' }],
      published: [{ key: '0x02', label: 'DGT.G4.EUW.D0', period: 500_000n, value: 620_000n, flags: 1, hash: '0x03' }],
      broadcasts: 1,
      settled: [{ seriesId: 2n, seller: SELLER_A, via: 'upkeep' }],
      upkeeps: 1,
      upkeepFailures: 0,
      relay: { queued: 1, delivered: [{ messageID: '0x04', fromChainId: 202612, toChainId: 31337, destination: SELLER_B, hash: '0x05' }], failures: [], pending: 0, more: false },
      errors: [{ stage: 'settle', message: 'boom' }],
      more: true,
    });
    assert.deepEqual(lines, [
      'listed   series 7 DGT.G2.EUW.D2 H 2027-01-15T09:00:00.000Z',
      'published DGT.G4.EUW.D0 period 500000 value 620000 flags 1',
      `settled  series 2 seller ${SELLER_A} (upkeep)`,
      'relayed  0x04 chain 202612 → 31337',
      'error    [settle] boom',
      'done: 1 listed, 1 published, 1 broadcast, 1 settled, 1 relayed, 1 errors (more work remains)',
    ]);
  });
});
