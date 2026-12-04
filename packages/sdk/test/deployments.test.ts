import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getAddress } from 'viem';
import {
  CORE_CONTRACT_NAMES,
  DeploymentError,
  ICM_CONTRACT_NAMES,
  contractAddress,
  createDeploymentRegistry,
  feedAddress,
  getDeployment,
  listDeployments,
  parseDeployment,
  requireDeployment,
} from '../src/deployments.js';
import {
  DEFAULT_DEPLOYMENTS_DIR,
  generateDeploymentsIndex,
  readDeploymentFiles,
  renderDeploymentsIndex,
} from '../scripts/gen-deployments.js';

const SDK_ROOT = fileURLToPath(new URL('..', import.meta.url));
const addr = (n: number): string => `0x${n.toString(16).padStart(40, '0')}`;
const checksummed = '0x5FbDB2315678afecb367f032d93F642f64180aa3';

function fullDocument(chainId = 31337): Record<string, unknown> {
  return {
    chainId,
    network: chainId === 43113 ? 'fuji' : 'localhost',
    mode: 'single',
    deployedAt: '2026-12-04T10:00:00.000Z',
    blockNumber: 1,
    deployer: '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266',
    explorer: chainId === 43113 ? 'https://testnet.snowtrace.io' : null,
    contracts: {
      USDC: checksummed.toLowerCase(),
      ProviderRegistry: addr(2),
      CapacityToken: addr(3),
      DeliveryOracle: addr(4),
      ComputePriceIndex: addr(5),
      AssuranceVault: addr(6),
      CapacityExchange: addr(7),
      CommitmentDesk: addr(8),
      SettlementKeeper: addr(9),
      Extra: addr(10),
    },
    feeds: { 'DGT.G2.EUW.D2': addr(11) },
    icm: {
      messenger: addr(12),
      blockchainID: `0x${'AB'.repeat(32)}`,
      peer: { chainId: 202612, blockchainID: `0x${'cd'.repeat(32)}`, broadcaster: addr(13) },
      relayer: 'local',
    },
    accounts: { treasury: addr(14), attestors: [addr(15), addr(16)], consentAuthority: addr(17), ops: addr(18) },
    params: { indexPeriod: 3_600, reportGrace: 3_600, label: 'demo', fastForward: true },
  };
}

const minimalDocument = {
  chainId: 31337,
  network: 'localhost',
  mode: 'single',
  deployedAt: '2026-12-04T10:00:00Z',
  blockNumber: 0,
  deployer: addr(1),
  contracts: {},
};

describe('parseDeployment (SPEC §5 schema)', () => {
  it('accepts the full document and checksums every address', () => {
    const d = parseDeployment(fullDocument());
    assert.equal(d.chainId, 31337);
    assert.equal(d.mode, 'single');
    assert.equal(d.explorer, null);
    assert.equal(d.deployer, '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');
    assert.equal(d.contracts.USDC, checksummed);
    assert.equal(d.contracts['Extra'], getAddress(addr(10)));
    assert.equal(d.feeds['DGT.G2.EUW.D2'], getAddress(addr(11)));
    assert.equal(d.icm?.blockchainID, `0x${'ab'.repeat(32)}`);
    assert.equal(d.icm?.peer?.chainId, 202612);
    assert.equal(d.icm?.peer?.['broadcaster'], addr(13), 'unknown peer fields are kept as-is');
    assert.equal(d.icm?.['relayer'], 'local');
    assert.deepEqual(d.accounts.attestors, [getAddress(addr(15)), getAddress(addr(16))]);
    assert.equal(d.icm?.messenger, getAddress(addr(12)));
    assert.deepEqual(d.params, { indexPeriod: 3_600, reportGrace: 3_600, label: 'demo', fastForward: true });
  });

  it('fills defaults for optional sections', () => {
    assert.deepEqual(parseDeployment(minimalDocument), {
      ...minimalDocument,
      deployer: '0x0000000000000000000000000000000000000001',
      explorer: null,
      feeds: {},
      icm: null,
      accounts: {},
      params: {},
    });
  });

  it('names the offending field', () => {
    const base = fullDocument();
    const cases: readonly [unknown, RegExp][] = [
      [null, /document is not a JSON object/],
      [[], /document is not a JSON object/],
      [{ ...base, chainId: 0 }, /chainId/],
      [{ ...base, chainId: '31337' }, /chainId/],
      [{ ...base, network: '' }, /network/],
      [{ ...base, mode: 'mainnet' }, /mode must be one of single, l1, multichain-local/],
      [{ ...base, deployedAt: 'yesterday' }, /deployedAt/],
      [{ ...base, blockNumber: -1 }, /blockNumber/],
      [{ ...base, deployer: '0x123' }, /deployer is not an address/],
      [{ ...base, explorer: 'ftp://example' }, /explorer/],
      [{ ...base, contracts: undefined }, /contracts is not an object/],
      [{ ...base, contracts: { USDC: 'nope' } }, /contracts\.USDC/],
      [{ ...base, feeds: [] }, /feeds is not an object/],
      [{ ...base, feeds: { 'DGT.G1.USE.D0': 1 } }, /feeds\.DGT\.G1\.USE\.D0/],
      [{ ...base, icm: 'x' }, /icm must be null or an object/],
      [{ ...base, icm: { blockchainID: `0x${'00'.repeat(32)}` } }, /icm\.messenger/],
      [{ ...base, icm: { messenger: addr(1), blockchainID: '0x1234' } }, /icm\.blockchainID/],
      [{ ...base, icm: { messenger: addr(1), blockchainID: `0x${'00'.repeat(32)}`, peer: 5 } }, /icm\.peer is not an object/],
      [{ ...base, icm: { messenger: addr(1), blockchainID: `0x${'00'.repeat(32)}`, peer: { chainId: 0 } } }, /icm\.peer\.chainId/],
      [{ ...base, accounts: { attestors: [addr(1), 'x'] } }, /accounts\.attestors\[1\]/],
      [{ ...base, params: { nested: {} } }, /params\.nested/],
      [{ ...base, params: { indexPeriod: 0 } }, /params\.indexPeriod/],
      [{ ...base, params: { reportGrace: '3600' } }, /params\.reportGrace/],
    ];
    for (const [doc, message] of cases) {
      assert.throws(() => parseDeployment(doc, '31337.json'), (e: unknown) => {
        assert.ok(e instanceof DeploymentError);
        assert.match(e.message, /^31337\.json: /);
        assert.match(e.message, message);
        return true;
      });
    }
  });

  it('contract name lists', () => {
    assert.equal(CORE_CONTRACT_NAMES.length, 9);
    assert.deepEqual([...ICM_CONTRACT_NAMES], ['IndexBroadcaster', 'IndexMirror', 'SettlementTokenHome', 'SettlementTokenRemote']);
  });
});

describe('deployment registry', () => {
  it('indexes documents by chain id', () => {
    const r = createDeploymentRegistry([fullDocument(43113), fullDocument(31337)]);
    assert.deepEqual(
      r.list().map((d) => d.chainId),
      [31337, 43113],
    );
    assert.equal(r.get(43113)?.network, 'fuji');
    assert.equal(r.get(1), undefined);
    assert.equal(r.require(31337).network, 'localhost');
    assert.throws(() => r.require(202612), /no deployment for chain 202612.*gen:deployments/);
    assert.throws(() => createDeploymentRegistry([fullDocument(), fullDocument()]), /duplicate deployment for chain 31337/);
  });

  it('contract and feed lookups', () => {
    const d = parseDeployment(fullDocument());
    assert.equal(contractAddress(d, 'USDC'), checksummed);
    assert.equal(contractAddress(d, 'Extra'), getAddress(addr(10)));
    assert.throws(() => contractAddress(d, 'IndexMirror'), /chain 31337 \(localhost\) has no IndexMirror deployment/);
    assert.equal(feedAddress(d, 'DGT.G2.EUW.D2'), getAddress(addr(11)));
    assert.equal(feedAddress(d, 'DGT.G1.USE.D0'), undefined);
  });

  it('the bundled index matches packages/sdk/deployments', () => {
    const files = readDeploymentFiles(DEFAULT_DEPLOYMENTS_DIR);
    assert.deepEqual(
      listDeployments().map((d) => d.chainId),
      files.map((f) => f.chainId),
    );
    for (const f of files) assert.equal(getDeployment(f.chainId)?.network, f.network);
    assert.equal(getDeployment(1), undefined);
    assert.throws(() => requireDeployment(1), DeploymentError);
    assert.equal(
      generateDeploymentsIndex({ check: true }).changed,
      false,
      'src/deployments/index.ts is stale: run `pnpm --filter @tne/sdk gen:deployments`',
    );
  });
});

describe('gen-deployments', () => {
  const root = mkdtempSync(join(tmpdir(), 'tne-sdk-deployments-'));
  after(() => rmSync(root, { recursive: true, force: true }));
  const deploymentsDir = join(root, 'deployments');
  const indexFile = join(root, 'src', 'deployments', 'index.ts');
  mkdirSync(deploymentsDir, { recursive: true });

  it('writes one static JSON import per <chainId>.json and the result imports under tsx', async () => {
    writeFileSync(join(deploymentsDir, '43113.json'), JSON.stringify(fullDocument(43113)));
    writeFileSync(join(deploymentsDir, '31337.json'), JSON.stringify(fullDocument(31337)));
    writeFileSync(join(deploymentsDir, 'notes.json'), '{}');
    writeFileSync(join(deploymentsDir, 'README.md'), 'not a deployment');

    const first = generateDeploymentsIndex({ deploymentsDir, indexFile });
    assert.equal(first.changed, true);
    assert.deepEqual(
      first.files.map((f) => [f.chainId, f.network, f.mode]),
      [
        [31337, 'localhost', 'single'],
        [43113, 'fuji', 'single'],
      ],
    );
    const source = readFileSync(indexFile, 'utf8');
    assert.equal(source, first.source);
    assert.match(source, /^import deployment31337 from '\.\.\/\.\.\/deployments\/31337\.json' with \{ type: 'json' \};$/m);
    assert.match(source, /^import deployment43113 from '\.\.\/\.\.\/deployments\/43113\.json' with \{ type: 'json' \};$/m);
    assert.match(source, /export const RAW_DEPLOYMENTS: readonly unknown\[\] = \[deployment31337, deployment43113\];/);
    assert.match(source, /Deployments: 31337 localhost \(single\), 43113 fuji \(single\)\./);

    const mod = (await import(pathToFileURL(indexFile).href)) as { RAW_DEPLOYMENTS: readonly unknown[] };
    assert.deepEqual(
      createDeploymentRegistry(mod.RAW_DEPLOYMENTS)
        .list()
        .map((d) => d.chainId),
      [31337, 43113],
    );

    assert.equal(generateDeploymentsIndex({ deploymentsDir, indexFile }).changed, false, 'idempotent');
  });

  it('--check reports staleness without writing', () => {
    writeFileSync(join(deploymentsDir, '202612.json'), JSON.stringify({ ...fullDocument(202612), mode: 'l1' }));
    const before = readFileSync(indexFile, 'utf8');
    const r = generateDeploymentsIndex({ deploymentsDir, indexFile, check: true });
    assert.equal(r.changed, true);
    assert.equal(readFileSync(indexFile, 'utf8'), before);
    assert.match(r.source, /202612 localhost \(l1\)/);
    rmSync(join(deploymentsDir, '202612.json'));
  });

  it('refuses invalid files', () => {
    const dir = join(root, 'bad');
    mkdirSync(dir);
    writeFileSync(join(dir, '1.json'), JSON.stringify({ ...minimalDocument, chainId: 2 }));
    assert.throws(() => readDeploymentFiles(dir), /1\.json: chainId 2 does not match the file name/);
    writeFileSync(join(dir, '1.json'), '{ not json');
    assert.throws(() => readDeploymentFiles(dir), /1\.json: invalid JSON/);
    writeFileSync(join(dir, '1.json'), JSON.stringify({ ...minimalDocument, chainId: 1, mode: 'x' }));
    assert.throws(() => readDeploymentFiles(dir), (e: unknown) => e instanceof DeploymentError && e.message.startsWith('1.json: mode'));
  });

  it('a missing directory means no deployments', () => {
    assert.deepEqual(readDeploymentFiles(join(root, 'missing')), []);
    const source = renderDeploymentsIndex([], indexFile);
    assert.match(source, /Deployments: none\./);
    assert.match(source, /export const RAW_DEPLOYMENTS: readonly unknown\[\] = \[\];/);
    assert.doesNotMatch(source, /^import /m);
  });

  it('the CLI --check passes on the committed index', () => {
    const r = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/gen-deployments.ts', '--check'], {
      cwd: SDK_ROOT,
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /up to date/);
  });
});
