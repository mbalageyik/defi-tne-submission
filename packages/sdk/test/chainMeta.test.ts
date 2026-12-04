/**
 * Chain metadata next to a deployment record (`Deployment.chain`): the schema, the viem chain it becomes,
 * the chains apps list from deployments, and scripts/chain-meta.ts, which the deploy-l1 workflow runs to
 * record our Avalanche L1 (name, gas token, RPC, explorer, Avalanche IDs) next to its deployment.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deploymentChain } from '../src/chains.js';
import { DeploymentError, createDeploymentRegistry, listDeploymentChains, parseDeployment } from '../src/deployments.js';
import { chainForDeployment } from '../src/tx.js';
import {
  ChainMetaError,
  MULTICALL3_ADDRESS,
  chainSection,
  checkChain,
  detectMulticall3,
  inputFromArgs,
  listDescribedChains,
  parseArgs,
  setChainMeta,
  withChainMeta,
  type ChainMetaInput,
} from '../scripts/chain-meta.js';
import { generateDeploymentsIndex } from '../scripts/gen-deployments.js';

const SDK_ROOT = fileURLToPath(new URL('..', import.meta.url));
const addr = (n: number): string => `0x${n.toString(16).padStart(40, '0')}`;
const L1 = 20261205;
const SUBNET = 'MASi45ub7Qe4ZE36UT5G6cU4ud8Fhhe4deS4F3cw9KTAb8dLcu'; // CB58-shaped test values
const BLOCKCHAIN = 'kC7edhDQ7cn5d4gEYkbUrMWeWQLGsCmrG6dLaYyNoVKf58ZTB';
const RPC = `https://managed-nodes.example/ext/bc/${BLOCKCHAIN}/rpc`;

/** A record as the deploy script writes it on a chain it does not know (network chain-<id>, no explorer). */
function record(chainId = L1): Record<string, unknown> {
  return {
    chainId,
    network: `chain-${chainId}`,
    mode: 'single',
    deployedAt: '2026-12-04T10:00:00.000Z',
    blockNumber: 3,
    deployer: '0xe7ad3169a3432e7ff4ed85f9b863a8b4f148f8b4',
    explorer: null,
    contracts: { USDC: addr(1), CapacityExchange: addr(2) },
    feeds: { 'DGT.G2.EUW.D2': addr(3) },
    icm: null,
    accounts: { ops: '0xE7ad3169A3432e7FF4eD85F9b863A8b4F148f8b4' },
    params: { indexPeriod: 3600, reportGrace: 3600, settlementToken: 'MockUSDC' },
  };
}

const chain = {
  name: 'T&E Compute L1 (Fuji)',
  nativeCurrency: { name: 'T&E Gas', symbol: 'TNEG', decimals: 18 },
  rpcUrls: [RPC, `wss://managed-nodes.example/ext/bc/${BLOCKCHAIN}/ws`],
  testnet: true,
  multicall3: MULTICALL3_ADDRESS.toLowerCase(),
  avalanche: { network: 'fuji', subnetId: SUBNET, blockchainId: BLOCKCHAIN },
};

const input: ChainMetaInput = {
  chainId: L1,
  name: 'T&E Compute L1 (Fuji)',
  symbol: 'TNEG',
  currencyName: 'T&E Gas',
  rpcUrls: [RPC],
  explorer: 'https://explorer.example/',
  subnetId: SUBNET,
  blockchainId: BLOCKCHAIN,
};

describe('Deployment.chain (schema)', () => {
  it('keeps a valid description, checksums Multicall3 and leaves other records alone', () => {
    const d = parseDeployment({ ...record(), chain });
    assert.deepEqual(d.chain, { ...chain, multicall3: MULTICALL3_ADDRESS, avalanche: { network: 'fuji', subnetId: SUBNET, blockchainId: BLOCKCHAIN } });
    assert.equal('chain' in parseDeployment(record()), false, 'no chain key without a description');
    assert.equal('chain' in parseDeployment({ ...record(), chain: null }), false, 'null means none');
    const minimal = parseDeployment({ ...record(), chain: { name: 'X', nativeCurrency: { name: 'X gas', symbol: 'XG' }, rpcUrls: ['http://127.0.0.1:9650/ext/bc/x/rpc'] } });
    assert.deepEqual(minimal.chain, { name: 'X', nativeCurrency: { name: 'X gas', symbol: 'XG', decimals: 18 }, rpcUrls: ['http://127.0.0.1:9650/ext/bc/x/rpc'], testnet: false });
  });

  it('names the offending field', () => {
    const cases: readonly [unknown, RegExp][] = [
      ['x', /chain must be null or an object/],
      [{ ...chain, name: '' }, /chain\.name/],
      [{ ...chain, name: 'x'.repeat(65) }, /chain\.name is longer than 64/],
      [{ ...chain, nativeCurrency: 'TNEG' }, /chain\.nativeCurrency is not an object/],
      [{ ...chain, nativeCurrency: { name: 'T&E Gas', symbol: 'T-NEG' } }, /chain\.nativeCurrency\.symbol/],
      [{ ...chain, nativeCurrency: { name: 'T&E Gas', symbol: 'TNEG', decimals: 40 } }, /chain\.nativeCurrency\.decimals/],
      [{ ...chain, rpcUrls: [] }, /chain\.rpcUrls is not a non-empty array/],
      [{ ...chain, rpcUrls: ['managed-nodes.example'] }, /chain\.rpcUrls\[0\]/],
      [{ ...chain, rpcUrls: ['wss://only.example/ws'] }, /chain\.rpcUrls has no http\(s\) URL/],
      [{ ...chain, testnet: 'yes' }, /chain\.testnet/],
      [{ ...chain, multicall3: '0x12' }, /chain\.multicall3/],
      [{ ...chain, avalanche: { network: 'devnet' } }, /chain\.avalanche\.network/],
      [{ ...chain, avalanche: { subnetId: 'not-an-id' } }, /chain\.avalanche\.subnetId/],
      [{ ...chain, avalanche: { blockchainId: `0x${'ab'.repeat(32)}` } }, /chain\.avalanche\.blockchainId/],
    ];
    for (const [c, message] of cases) {
      assert.throws(() => parseDeployment({ ...record(), chain: c }, `${L1}.json`), (e: unknown) => {
        assert.ok(e instanceof DeploymentError);
        assert.match(e.message, message);
        return true;
      });
    }
  });
});

describe('chains from deployment records', () => {
  it('deploymentChain: name, gas token, RPC (http and ws), explorer and Multicall3', () => {
    const d = parseDeployment({ ...record(), explorer: 'https://explorer.example/', chain });
    const c = deploymentChain(d);
    assert.ok(c);
    assert.equal(c.id, L1);
    assert.equal(c.name, 'T&E Compute L1 (Fuji)');
    assert.deepEqual(c.nativeCurrency, { name: 'T&E Gas', symbol: 'TNEG', decimals: 18 });
    assert.deepEqual(c.rpcUrls.default.http, [RPC]);
    assert.deepEqual(c.rpcUrls.default.webSocket, [`wss://managed-nodes.example/ext/bc/${BLOCKCHAIN}/ws`]);
    assert.equal(c.blockExplorers?.default.url, 'https://explorer.example');
    assert.equal(c.contracts?.multicall3?.address, MULTICALL3_ADDRESS);
    assert.equal(c.testnet, true);
    const bare = deploymentChain(parseDeployment({ ...record(), chain: { ...chain, multicall3: undefined } }));
    assert.equal(bare?.blockExplorers, undefined, 'no explorer without one in the record');
    assert.equal(bare?.contracts, undefined, 'no Multicall3 unless recorded');
    assert.equal(deploymentChain(parseDeployment(record())), undefined);
  });

  it('listDeploymentChains: records that describe a chain the SDK does not define, ascending', () => {
    const docs = createDeploymentRegistry([
      { ...record(L1 + 1), chain: { ...chain, name: 'Second L1' } },
      { ...record(L1), chain },
      record(777), // no description: not listed
      { ...record(43113), network: 'fuji', chain: { ...chain, name: 'Not Fuji' } }, // the SDK defines Fuji
      { ...record(31337), network: 'localhost' },
    ]).list();
    assert.deepEqual(
      listDeploymentChains(docs).map((c) => [c.id, c.name]),
      [
        [L1, 'T&E Compute L1 (Fuji)'],
        [L1 + 1, 'Second L1'],
      ],
    );
    assert.deepEqual(listDeploymentChains([]), []);
  });

  it('chainForDeployment uses the description for a chain the SDK does not know', () => {
    const d = parseDeployment({ ...record(), explorer: 'https://explorer.example', chain });
    const c = chainForDeployment(d, 'http://127.0.0.1:8745');
    assert.equal(c.name, 'T&E Compute L1 (Fuji)');
    assert.equal(c.nativeCurrency.symbol, 'TNEG');
    assert.deepEqual(c.rpcUrls.default.http, ['http://127.0.0.1:8745']);
    assert.equal(chainForDeployment(parseDeployment(record()), 'http://127.0.0.1:8745').name, `chain-${L1}`);
  });
});

describe('scripts/chain-meta.ts', () => {
  const root = mkdtempSync(join(tmpdir(), 'tne-chain-meta-'));
  after(() => rmSync(root, { recursive: true, force: true }));

  it('builds the chain section: Fuji by default, the symbol as gas token name unless given', () => {
    const { currencyName: _c, ...rest } = input;
    assert.deepEqual(chainSection(rest), {
      name: 'T&E Compute L1 (Fuji)',
      nativeCurrency: { name: 'TNEG', symbol: 'TNEG', decimals: 18 },
      rpcUrls: [RPC],
      testnet: true,
      avalanche: { network: 'fuji', subnetId: SUBNET, blockchainId: BLOCKCHAIN },
    });
    assert.equal(chainSection({ ...input, network: 'mainnet' }).testnet, false);
  });

  it('refuses bad input, naming the option', () => {
    const cases: readonly [Partial<ChainMetaInput>, RegExp][] = [
      [{ chainId: 0 }, /--chain-id/],
      [{ chainId: 43113 }, /one the SDK defines itself/],
      [{ chainId: 202612 }, /one the SDK defines itself/],
      [{ name: '  ' }, /--name/],
      [{ symbol: 'T-NEG' }, /--symbol/],
      [{ rpcUrls: [] }, /--rpc/],
      [{ rpcUrls: ['ftp://x'] }, /--rpc "ftp:\/\/x"/],
      [{ rpcUrls: ['wss://x/ws'] }, /at least one http\(s\) URL/],
      [{ explorer: 'explorer.example' }, /--explorer/],
      [{ subnetId: 'nope' }, /--subnet-id/],
      [{ blockchainId: '0x1234' }, /--blockchain-id/],
      [{ multicall3: '0x12' as never }, /--multicall3/],
    ];
    for (const [patch, message] of cases) assert.throws(() => chainSection({ ...input, ...patch }), (e: unknown) => e instanceof ChainMetaError && message.test(e.message));
  });

  it('sets chain and explorer and keeps every other field in place', () => {
    const raw = record();
    const next = withChainMeta(raw, input);
    assert.deepEqual(Object.keys(next), [...Object.keys(raw), 'chain']);
    assert.equal(next['explorer'], 'https://explorer.example', 'trailing slash dropped');
    assert.equal(next['deployer'], raw['deployer'], 'untouched fields keep their text');
    assert.deepEqual(parseDeployment(next).chain?.avalanche, { network: 'fuji', subnetId: SUBNET, blockchainId: BLOCKCHAIN });
    const { explorer: _e, ...keep } = input;
    assert.equal(withChainMeta(next, keep)['explorer'], 'https://explorer.example', 'absent --explorer keeps it');
    assert.equal(withChainMeta(next, { ...input, explorer: null })['explorer'], null, 'empty --explorer clears it');
    assert.throws(() => withChainMeta(record(L1 + 1), input), /is for chain 20261206, not 20261205/);
    assert.throws(() => withChainMeta({ ...record(), mode: 'x' }, input), DeploymentError);
  });

  it('running set again with only the required options keeps the recorded optional values', () => {
    const first = withChainMeta(record(), { ...input, multicall3: MULTICALL3_ADDRESS });
    const again = withChainMeta(first, { chainId: L1, name: 'T&E Compute L1 (Fuji)', symbol: 'TNEG', rpcUrls: ['https://new-node.example/rpc'] });
    const c = parseDeployment(again).chain;
    assert.deepEqual(c?.rpcUrls, ['https://new-node.example/rpc'], 'the RPC follows the input');
    assert.equal(c?.nativeCurrency.name, 'T&E Gas');
    assert.deepEqual(c?.avalanche, { network: 'fuji', subnetId: SUBNET, blockchainId: BLOCKCHAIN });
    assert.equal(c?.multicall3, MULTICALL3_ADDRESS);
    assert.equal(again['explorer'], 'https://explorer.example');
    assert.equal(parseDeployment(withChainMeta(first, { ...input, multicall3: null })).chain?.multicall3, undefined, 'null: asked, none');
  });

  it('writes the record and its contracts/deployments copy; refuses a chain without a record', () => {
    const dir = join(root, 'set', 'sdk');
    const contractsDir = join(root, 'set', 'contracts');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${L1}.json`), `${JSON.stringify(record(), null, 2)}\n`);
    const files = setChainMeta(input, { dir, contractsDir });
    assert.deepEqual(files, [join(dir, `${L1}.json`), join(contractsDir, `chain-${L1}.json`)]);
    const written = readFileSync(files[0]!, 'utf8');
    assert.equal(readFileSync(files[1]!, 'utf8'), written);
    assert.match(written, /\n$/);
    assert.equal(parseDeployment(JSON.parse(written)).chain?.name, 'T&E Compute L1 (Fuji)');
    assert.deepEqual(setChainMeta(input, { dir }), [join(dir, `${L1}.json`)], 'no copy with another --dir and no --contracts-dir');
    assert.throws(() => setChainMeta({ ...input, chainId: L1 + 7 }, { dir }), /no deployment record for chain 20261212/);
    assert.deepEqual(listDescribedChains(dir), [{ chainId: L1, name: 'T&E Compute L1 (Fuji)', symbol: 'TNEG', rpc: RPC, explorer: 'https://explorer.example' }]);
  });

  it('reads options as the workflow passes them: empty optional values are absent, an empty --explorer clears', () => {
    const p = parseArgs(['--', 'set', '--chain-id', String(L1), '--name=T&E Compute L1 (Fuji)', '--symbol', 'TNEG', '--rpc', RPC, '--explorer', '', '--subnet-id', '', '--blockchain-id', BLOCKCHAIN, '--detect-multicall3']);
    assert.equal(p.command, 'set');
    assert.ok(p.flags.has('detect-multicall3'));
    const parsed = inputFromArgs(p);
    assert.equal(parsed.explorer, null);
    assert.equal(parsed.subnetId, undefined);
    assert.equal(parsed.blockchainId, BLOCKCHAIN);
    assert.deepEqual(parsed.rpcUrls, [RPC]);
    assert.equal(inputFromArgs(parseArgs(['set', '--chain-id', String(L1), '--name', 'X', '--symbol', 'XG', '--rpc', RPC])).explorer, undefined);
    assert.throws(() => parseArgs(['set', '--colour', 'red']), /unknown option --colour/);
    assert.throws(() => parseArgs(['set', 'extra']), /unexpected argument "extra"/);
    assert.throws(() => parseArgs(['set', '--name']), /--name needs a value/);
    assert.throws(() => inputFromArgs(parseArgs(['set', '--chain-id', '12a', '--name', 'X', '--symbol', 'XG', '--rpc', RPC])), /--chain-id/);
    assert.throws(() => inputFromArgs(parseArgs(['set', '--name', 'X'])), /--chain-id/);
  });

  it('CLI: set, list and rpc against a records directory', () => {
    const dir = join(root, 'cli');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${L1}.json`), JSON.stringify(record()));
    const run = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', 'scripts/chain-meta.ts', ...args], { cwd: SDK_ROOT, encoding: 'utf8', env: { ...process.env, INIT_CWD: root } });
    const set = run('set', '--chain-id', String(L1), '--name', 'T&E Compute L1 (Fuji)', '--symbol', 'TNEG', '--rpc', RPC, '--dir', 'cli');
    assert.equal(set.status, 0, set.stderr);
    assert.match(set.stdout, /chain 20261205 \(T&E Compute L1 \(Fuji\), gas TNEG\) recorded in/);
    const list = run('list', '--dir', dir);
    assert.equal(list.status, 0, list.stderr);
    assert.deepEqual(JSON.parse(list.stdout.trim()), { chainId: L1, name: 'T&E Compute L1 (Fuji)', symbol: 'TNEG', rpc: RPC, explorer: null });
    const rpc = run('rpc', '--chain-id', String(L1), '--dir', dir);
    assert.equal(rpc.stdout.trim(), RPC);
    const missing = run('rpc', '--chain-id', '5', '--dir', dir);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /no record describes chain 5/);
    const bad = run('set', '--chain-id', '43113', '--name', 'Fuji', '--symbol', 'AVAX', '--rpc', RPC, '--dir', dir);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /chain-meta: chain 43113 is one the SDK defines itself/);
  });

  it('gen-deployments --dir/--out indexes a records directory, and the L1 comes back as a chain', async () => {
    const dir = join(root, 'cli');
    const out = join(root, 'index', 'index.ts');
    const r = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/gen-deployments.ts', '--dir', 'cli', '--out', 'index/index.ts'], {
      cwd: SDK_ROOT,
      encoding: 'utf8',
      env: { ...process.env, INIT_CWD: root },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /written \(20261205 \(chain-20261205, single\)\)/);
    assert.equal(generateDeploymentsIndex({ deploymentsDir: dir, indexFile: out, check: true }).changed, false);
    const mod = (await import(pathToFileURL(out).href)) as { RAW_DEPLOYMENTS: readonly unknown[] };
    const chains = listDeploymentChains(createDeploymentRegistry(mod.RAW_DEPLOYMENTS).list());
    assert.deepEqual(
      chains.map((c) => [c.id, c.name, c.nativeCurrency.symbol, c.rpcUrls.default.http[0]]),
      [[L1, 'T&E Compute L1 (Fuji)', 'TNEG', RPC]],
    );
  });
});

describe('talking to the L1 RPC (a stub node)', () => {
  let server: Server;
  let url = '';
  /** Code by lower-case address. */
  const code = new Map<string, string>([[MULTICALL3_ADDRESS.toLowerCase(), '0x6080']]);
  before(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString()));
      req.on('end', () => {
        type Call = { id: number; method: string; params: unknown[] };
        const calls = JSON.parse(body) as Call | Call[];
        const result = (c: Call): unknown =>
          c.method === 'eth_chainId' ? `0x${L1.toString(16)}` : c.method === 'eth_blockNumber' ? '0x10' : c.method === 'eth_getCode' ? (code.get(String(c.params[0]).toLowerCase()) ?? '0x') : null;
        const answer = (c: Call) => ({ jsonrpc: '2.0', id: c.id, result: result(c) });
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(Array.isArray(calls) ? calls.map(answer) : answer(calls)));
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => new Promise<void>((done) => server.close(() => done())));
  const root = mkdtempSync(join(tmpdir(), 'tne-chain-check-'));
  after(() => rmSync(root, { recursive: true, force: true }));

  it('detectMulticall3 finds Multicall3 at its canonical address, and refuses an RPC of another chain', async () => {
    assert.equal(await detectMulticall3(url, L1), true);
    code.delete(MULTICALL3_ADDRESS.toLowerCase());
    assert.equal(await detectMulticall3(url, L1), false);
    await assert.rejects(detectMulticall3(url, L1 + 1), /serves chain 20261205, not 20261206/);
    code.set(MULTICALL3_ADDRESS.toLowerCase(), '0x6080');
  });

  it('checkChain: a deploy is due without a record, or with force; a good record skips it', async () => {
    const dir = join(root, 'records');
    mkdirSync(dir, { recursive: true });
    const at = { ...input, rpcUrls: [url] };
    assert.deepEqual(await checkChain(at, { dir }), { chainId: L1, blockNumber: 16n, multicall3: true, deploy: true });
    writeFileSync(join(dir, `${L1}.json`), JSON.stringify(record()));
    await assert.rejects(checkChain(at, { dir }), /records a deployment whose CapacityExchange \(0x0000000000000000000000000000000000000002\) has no code on chain 20261205: .*force/);
    assert.equal((await checkChain(at, { dir, force: true })).deploy, true);
    code.set(addr(2), '0x6080');
    const kept = await checkChain(at, { dir });
    assert.equal(kept.deploy, false);
    assert.equal(kept.record, join(dir, `${L1}.json`));
    await assert.rejects(checkChain({ ...at, chainId: L1 + 1 }, { dir }), /serves chain 20261205, not 20261206: check the RPC URL and the chain id/);
    await assert.rejects(checkChain({ ...at, rpcUrls: ['http://127.0.0.1:9/rpc'] }, { dir }), /cannot reach the RPC at http:\/\/127\.0\.0\.1:9\/rpc/);
  });
});
