/**
 * scripts/write-deployments-table.mjs: the deployments block of docs/DEPLOYMENTS.md and the README. Public
 * records only, explorer links where the record names an explorer, and for our Avalanche L1 (a record that
 * describes its chain) the chain itself: gas token, RPC, subnet and blockchain IDs linked to their P-Chain
 * records, and what to enter in a wallet. Text outside the markers is kept.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../write-deployments-table.mjs', import.meta.url));
const L1 = 20261205;
const SUBNET = 'MASi45ub7Qe4ZE36UT5G6cU4ud8Fhhe4deS4F3cw9KTAb8dLcu'; // CB58-shaped test values
const BLOCKCHAIN = 'kC7edhDQ7cn5d4gEYkbUrMWeWQLGsCmrG6dLaYyNoVKf58ZTB';
const RPC = `https://managed-nodes.example/ext/bc/${BLOCKCHAIN}/rpc`;
const addr = (n: number): string => `0x${n.toString(16).padStart(40, '0')}`;

function record(chainId: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    chainId,
    network: chainId === 43113 ? 'fuji' : chainId === 31337 ? 'localhost' : `chain-${chainId}`,
    mode: 'single',
    deployedAt: '2026-12-04T10:00:00.000Z',
    blockNumber: 12,
    deployer: '0xE7ad3169A3432e7FF4eD85F9b863A8b4F148f8b4',
    explorer: chainId === 43113 ? 'https://testnet.snowtrace.io' : null,
    contracts: { USDC: addr(1), CapacityExchange: addr(2) },
    feeds: { 'DGT.G2.EUW.D2': addr(3) },
    icm: null,
    accounts: {},
    params: { indexPeriod: 3600 },
    ...extra,
  };
}

const L1_CHAIN = {
  name: 'T&E Compute L1 (Fuji)',
  nativeCurrency: { name: 'T&E Gas', symbol: 'TNEG', decimals: 18 },
  rpcUrls: [RPC],
  testnet: true,
  avalanche: { network: 'fuji', subnetId: SUBNET, blockchainId: BLOCKCHAIN },
};

describe('write-deployments-table', () => {
  const root = mkdtempSync(join(tmpdir(), 'tne-deployments-table-'));
  after(() => rmSync(root, { recursive: true, force: true }));
  const run = (...args: string[]) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: root, encoding: 'utf8' });
  const records = (name: string, docs: readonly Record<string, unknown>[]): string => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    for (const d of docs) writeFileSync(join(dir, `${String(d['chainId'])}.json`), JSON.stringify(d));
    return dir;
  };

  it('lists Fuji and our L1 with the chain, P-Chain links and wallet values; leaves local devnets out', () => {
    const dir = records('both', [record(31337), record(202612), record(43113), record(L1, { chain: L1_CHAIN })]);
    const r = run('--dir', dir, '--print');
    assert.equal(r.status, 0, r.stderr);
    const out = r.stdout;
    assert.doesNotMatch(out, /chain (31337|202612)\b/);
    assert.ok(out.indexOf('### Avalanche Fuji C-Chain — chain 43113') < out.indexOf(`### T&E Compute L1 (Fuji) — chain ${L1}`));
    assert.match(out, new RegExp(`\\| USDC \\| \\[\`${addr(1)}\`\\]\\(https://testnet\\.snowtrace\\.io/address/${addr(1)}\\) \\|`));
    const l1 = out.slice(out.indexOf(`chain ${L1}`));
    assert.match(l1, new RegExp(`\\| Network \\| Avalanche L1 on Avalanche Fuji \\(test network\\), EVM chain id \`${L1}\` \\|`));
    assert.match(l1, /\| Gas token \| `TNEG` \(test token, no value\) \|/);
    assert.match(l1, new RegExp(`\\| RPC \\| \`${RPC.replace(/[.]/g, '\\.')}\` \\|`));
    assert.match(l1, new RegExp(`\\| Subnet ID \\| \\[\`${SUBNET}\`\\]\\(https://explorer-test\\.avax\\.network/subnets/${SUBNET}\\) \\|`));
    assert.match(l1, new RegExp(`\\| Blockchain ID \\| \\[\`${BLOCKCHAIN}\`\\]\\(https://build\\.avax\\.network/explorer/fuji/p-chain/chain/${BLOCKCHAIN}\\) \\|`));
    assert.match(l1, /\| Explorer \| none yet: contracts are listed below without links \|/);
    assert.match(l1, new RegExp(`Add it to a wallet: network name \`T&E Compute L1 \\(Fuji\\)\`, chain id \`${L1}\`, currency symbol \`TNEG\`, RPC \``));
    assert.match(l1, new RegExp(`\\| CapacityExchange \\| \`${addr(2)}\` \\|`), 'no explorer: plain addresses');
    assert.match(l1, new RegExp(`\\| IndexFeed DGT\\.G2\\.EUW\\.D2 \\(AggregatorV3\\) \\| \`${addr(3)}\` \\|`));
  });

  it('links the L1 contracts to its explorer once the record names one', () => {
    const dir = records('explorer', [record(L1, { chain: L1_CHAIN, explorer: 'https://explorer.example/' })]);
    const out = run('--dir', dir, '--print').stdout;
    assert.match(out, new RegExp(`\\| CapacityExchange \\| \\[\`${addr(2)}\`\\]\\(https://explorer\\.example/address/${addr(2)}\\) \\|`));
    assert.match(out, /\| Explorer \| https:\/\/explorer\.example\/ \|/);
    assert.match(out, /by \[`0xE7ad3169A3432e7FF4eD85F9b863A8b4F148f8b4`\]\(https:\/\/explorer\.example\/address\/0xE7ad3169A3432e7FF4eD85F9b863A8b4F148f8b4\)/);
  });

  it('rewrites only the block between the markers of the docs page and the README', () => {
    const dir = records('markers', [record(L1, { chain: L1_CHAIN })]);
    const docs = join(root, 'markers-docs.md');
    const readme = join(root, 'markers-readme.md');
    writeFileSync(docs, '# Deployments\n\n<!-- deployments:start -->\nold\n<!-- deployments:end -->\n\n## Deploy to Fuji\n\nguide text\n');
    writeFileSync(readme, '# Readme\n\n## Deployments\n<!-- deployments:start -->\nold\n<!-- deployments:end -->\n\n## Repository\n');
    const r = run('--dir', dir, '--docs', docs, '--readme', readme);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /deployments table: 1 network\(s\)/);
    const d = readFileSync(docs, 'utf8');
    assert.match(d, /^# Deployments\n\n<!-- deployments:start -->\n### T&E Compute L1 \(Fuji\) — chain 20261205\n/);
    assert.match(d, /\n<!-- deployments:end -->\n\n## Deploy to Fuji\n\nguide text\n$/);
    assert.doesNotMatch(d, /\nold\n/);
    const m = readFileSync(readme, 'utf8');
    assert.match(m, /## Deployments\n<!-- deployments:start -->\n### T&E Compute L1/);
    assert.match(m, /<!-- deployments:end -->\n\n## Repository\n$/);
  });

  it('writes a docs page without markers whole, with them; leaves a README without markers alone; "none" skips it', () => {
    const dir = records('empty', []);
    const docs = join(root, 'new', 'DEPLOYMENTS.md');
    const readme = join(root, 'plain-readme.md');
    writeFileSync(readme, '# Readme without markers\n');
    assert.equal(run('--dir', dir, '--docs', docs, '--readme', readme).status, 0);
    assert.equal(
      readFileSync(docs, 'utf8'),
      '# Deployments\n\n<!-- deployments:start -->\n_No public deployment recorded yet. Run the **Deploy to Fuji** GitHub Action (see README → Deploy)._\n<!-- deployments:end -->\n',
    );
    assert.equal(readFileSync(readme, 'utf8'), '# Readme without markers\n');
    assert.equal(run('--dir', dir, '--docs', docs, '--readme', 'none').status, 0);
  });

  it('refuses unknown arguments', () => {
    const r = run('--chain', '1');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /unknown argument --chain/);
  });
});
