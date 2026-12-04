import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { encodeFunctionData, toEventSelector, toFunctionSelector, type Abi as ViemAbi } from 'viem';
import { formatAbiItem } from 'viem/utils';
import { CONTRACT_NAMES, abiSources, abis, type ContractName } from '../src/abis.js';
import {
  DEFAULT_ARTIFACTS_DIR,
  TARGETS,
  abiEntryKey,
  generateAbis,
  indexArtifacts,
  mergeAbis,
  normalizeEntry,
  openZeppelinBuildDir,
  renderAbisModule,
  resolveTarget,
  sortAbi,
  type Abi,
  type AbiEntry,
  type ContractTarget,
} from '../scripts/gen-abis.js';

const EXPECTED_NAMES = [
  'MockUSDC',
  'ProviderRegistry',
  'CapacityToken',
  'DeliveryOracle',
  'ComputePriceIndex',
  'IndexFeed',
  'AssuranceVault',
  'CapacityExchange',
  'CommitmentDesk',
  'SettlementKeeper',
  'MockTeleporterMessenger',
  'IndexBroadcaster',
  'IndexMirror',
  'SettlementTokenHome',
  'SettlementTokenRemote',
] as const;

const entries = (name: ContractName): readonly AbiEntry[] => abis[name] as unknown as readonly AbiEntry[];
const has = (name: ContractName, type: string, member: string): boolean =>
  entries(name).some((e) => e.type === type && e.name === member);

describe('generated ABIs (src/abis.ts)', () => {
  it('cover every contract the services and the web app use', () => {
    assert.deepEqual([...CONTRACT_NAMES], [...EXPECTED_NAMES]);
    assert.deepEqual(
      TARGETS.map((t) => t.name),
      [...EXPECTED_NAMES],
    );
    for (const name of CONTRACT_NAMES) {
      assert.ok(entries(name).length > 0, name);
      assert.ok(['implementation', 'fallback'].includes(abiSources[name].kind), name);
    }
  });

  it('are well-formed: unique entries in a stable order, every selector computable', () => {
    for (const name of CONTRACT_NAMES) {
      const abi = entries(name);
      const keys = abi.map(abiEntryKey);
      assert.equal(new Set(keys).size, keys.length, `${name}: duplicate entries`);
      assert.deepEqual(sortAbi(abi), abi, `${name}: not in canonical order`);
      for (const e of abi) {
        if (e.type === 'function') assert.match(toFunctionSelector(formatAbiItem(e as never)), /^0x[0-9a-f]{8}$/);
        if (e.type === 'error') assert.match(toFunctionSelector(formatAbiItem(e as never)), /^0x[0-9a-f]{8}$/);
        if (e.type === 'event') assert.match(toEventSelector(formatAbiItem(e as never)), /^0x[0-9a-f]{64}$/);
      }
    }
  });

  it('encode calls with viem', () => {
    const to = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
    assert.equal(encodeFunctionData({ abi: abis.MockUSDC, functionName: 'transfer', args: [to, 1n] }).slice(0, 10), '0xa9059cbb');
    assert.equal(encodeFunctionData({ abi: abis.MockUSDC, functionName: 'balanceOf', args: [to] }).slice(0, 10), '0x70a08231');
    assert.equal(
      encodeFunctionData({ abi: abis.AssuranceVault as ViemAbi, functionName: 'deposit', args: [1n, to] }).slice(0, 10),
      '0x6e553f65',
    );
  });

  it('carry the members the SPEC names', () => {
    const expected: readonly [ContractName, string, string][] = [
      ['MockUSDC', 'function', 'faucet'],
      ['MockUSDC', 'function', 'permit'],
      ['ProviderRegistry', 'function', 'isEligible'],
      ['ProviderRegistry', 'function', 'hasRole'],
      ['CapacityToken', 'function', 'createSeries'],
      ['CapacityToken', 'function', 'balanceOf'],
      ['CapacityToken', 'event', 'TransferSingle'],
      ['DeliveryOracle', 'function', 'submitReport'],
      ['DeliveryOracle', 'function', 'reportDigest'],
      ['ComputePriceIndex', 'function', 'publish'],
      ['ComputePriceIndex', 'function', 'latest'],
      ['IndexFeed', 'function', 'latestRoundData'],
      ['IndexFeed', 'error', 'NoData'],
      ['AssuranceVault', 'function', 'cover'],
      ['AssuranceVault', 'function', 'totalAssets'],
      ['CapacityExchange', 'function', 'placeAsk'],
      ['CapacityExchange', 'function', 'settleSeller'],
      ['CapacityExchange', 'function', 'redeem'],
      ['CapacityExchange', 'event', 'Trade'],
      ['CommitmentDesk', 'function', 'submitConsent'],
      ['CommitmentDesk', 'function', 'corridor'],
      ['CommitmentDesk', 'event', 'SliceTransition'],
      ['SettlementKeeper', 'function', 'checkUpkeep'],
      ['SettlementKeeper', 'event', 'UpkeepPerformed'],
      ['MockTeleporterMessenger', 'function', 'sendCrossChainMessage'],
      ['MockTeleporterMessenger', 'function', 'deliver'],
      ['MockTeleporterMessenger', 'event', 'MessageSent'],
      ['IndexBroadcaster', 'function', 'broadcast'],
      ['IndexMirror', 'function', 'receiveTeleporterMessage'],
      ['IndexMirror', 'function', 'pointAt'],
      ['SettlementTokenHome', 'function', 'send'],
      ['SettlementTokenHome', 'function', 'setRemote'],
      ['SettlementTokenRemote', 'function', 'send'],
      ['SettlementTokenRemote', 'function', 'totalSupply'],
    ];
    for (const [name, type, member] of expected) assert.ok(has(name, type, member), `${name} ${type} ${member}`);
  });

  it('contain every member of the normative interfaces', (t) => {
    if (!existsSync(join(DEFAULT_ARTIFACTS_DIR, 'contracts'))) {
      t.skip('no Hardhat artifacts: run `cd contracts && npx hardhat build`');
      return;
    }
    const artifacts = indexArtifacts(DEFAULT_ARTIFACTS_DIR);
    for (const target of TARGETS) {
      for (const iface of target.fallback.interfaces ?? []) {
        const ref = (artifacts.get(iface) ?? []).find((a) => a.sourceName.startsWith('contracts/interfaces/'));
        assert.ok(ref, `interface artifact ${iface}`);
        const keys = new Set(entries(target.name as ContractName).map(abiEntryKey));
        const missing = ref.abi.map(abiEntryKey).filter((k) => !keys.has(k));
        assert.deepEqual(missing, [], `${target.name} lacks ${iface} members (regenerate: pnpm --filter @tne/sdk gen)`);
      }
    }
  });

  it('reports when src/abis.ts is behind the artifacts', (t) => {
    if (!existsSync(join(DEFAULT_ARTIFACTS_DIR, 'contracts'))) {
      t.skip('no Hardhat artifacts');
      return;
    }
    const r = generateAbis({ check: true });
    for (const x of r.resolved) {
      assert.deepEqual(x.conflicts, [], `${x.target.name}: conflicting ABI definitions`);
    }
    if (r.changed) {
      const now = r.resolved.filter((x) => x.kind === 'implementation').map((x) => x.target.name);
      t.diagnostic(`src/abis.ts differs from the current artifacts (implementations now: ${now.join(', ')}); run pnpm --filter @tne/sdk gen`);
    }
  });
});

const fn = (name: string, inputs: AbiEntry['inputs'] = [], extra: Partial<AbiEntry> = {}): AbiEntry => ({
  type: 'function',
  name,
  inputs,
  outputs: [],
  stateMutability: 'nonpayable',
  ...extra,
});

describe('gen-abis helpers', () => {
  it('abiEntryKey uses kind, name and canonical input types', () => {
    const tupleArray = fn('f', [
      { name: 'xs', type: 'tuple[]', components: [{ name: 'a', type: 'uint256' }, { name: 'b', type: 'address' }] },
      { name: 'k', type: 'bytes32' },
    ]);
    assert.equal(abiEntryKey(tupleArray), 'function f((uint256,address)[],bytes32)');
    assert.equal(abiEntryKey({ type: 'constructor', inputs: [{ name: 'a', type: 'address' }] }), 'constructor');
    assert.equal(abiEntryKey({ type: 'receive', stateMutability: 'payable' }), 'receive');
    assert.equal(abiEntryKey({ type: 'event', name: 'E', inputs: [{ name: 'x', type: 'uint8', indexed: true }] }), 'event E(uint8)');
  });

  it('sortAbi: constructor, functions, events, errors, then by name and signature', () => {
    const abi: Abi = [
      { type: 'error', name: 'A', inputs: [] },
      { type: 'event', name: 'B', inputs: [] },
      fn('b', [{ type: 'uint256' }]),
      fn('b'),
      { type: 'receive', stateMutability: 'payable' },
      fn('a'),
      { type: 'constructor', inputs: [] },
    ];
    assert.deepEqual(
      sortAbi(abi).map((e) => abiEntryKey(e)),
      ['constructor', 'function a()', 'function b()', 'function b(uint256)', 'event B()', 'error A()', 'receive'],
    );
  });

  it('mergeAbis keeps the first definition and reports real conflicts only', () => {
    const a: Abi = [fn('x', [{ name: 'amount', type: 'uint256', internalType: 'uint256' }])];
    const renamed: Abi = [fn('x', [{ name: 'value', type: 'uint256' }])];
    const different: Abi = [fn('x', [{ name: 'amount', type: 'uint256' }], { stateMutability: 'view' })];
    assert.deepEqual(mergeAbis([a, renamed]), { abi: [...a], conflicts: [] });
    const merged = mergeAbis([a, different, [fn('y')]]);
    assert.deepEqual(merged.abi.map(abiEntryKey), ['function x(uint256)', 'function y()']);
    assert.deepEqual(merged.conflicts, ['function x(uint256)']);
  });

  it('normalizeEntry fixes the key order and event defaults', () => {
    const e = normalizeEntry({ name: 'E', inputs: [{ type: 'uint256' }], type: 'event' } as AbiEntry);
    assert.equal(JSON.stringify(e), '{"type":"event","name":"E","inputs":[{"name":"","type":"uint256","indexed":false}],"anonymous":false}');
    const f = normalizeEntry({ stateMutability: 'view', outputs: [], inputs: [], name: 'f', type: 'function' });
    assert.equal(JSON.stringify(f), '{"type":"function","name":"f","inputs":[],"outputs":[],"stateMutability":"view"}');
  });
});

describe('gen-abis resolution and rendering', () => {
  const root = mkdtempSync(join(tmpdir(), 'tne-sdk-abis-'));
  after(() => rmSync(root, { recursive: true, force: true }));
  const artifactsDir = join(root, 'artifacts');

  /** Writes <artifacts>/<sourceName>/<contractName>.json like Hardhat 3 does. */
  const writeArtifact = (sourceName: string, contractName: string, abi: Abi, bytecode = '0x6080'): void => {
    const dir = join(artifactsDir, sourceName);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, `${contractName}.json`),
      JSON.stringify({ _format: 'hh3-artifact-1', contractName, sourceName, abi, bytecode }),
    );
  };

  const target: ContractTarget = {
    name: 'Widget',
    exportName: 'widgetAbi',
    source: 'widgets/Widget.sol',
    fallback: { interfaces: ['IWidget'], libraries: ['WidgetLib'], openzeppelin: ['Pausable'], spec: ['function extra(uint256 a)'] },
  };

  it('indexArtifacts reads Hardhat 3 artifacts and skips everything else', () => {
    writeArtifact('contracts/interfaces/IWidget.sol', 'IWidget', [fn('spin', [{ name: 'n', type: 'uint256' }])], '0x');
    writeArtifact('contracts/libraries/WidgetLib.sol', 'WidgetLib', [
      { type: 'error', name: 'Jammed', inputs: [] },
      fn('helper'),
    ]);
    const dbgDir = join(artifactsDir, 'contracts/interfaces/IWidget.sol');
    writeFileSync(join(dbgDir, 'IWidget.dbg.json'), JSON.stringify({ buildInfo: 'x' }));
    writeFileSync(join(dbgDir, 'notes.json'), JSON.stringify({ hello: 'world' }));
    const index = indexArtifacts(artifactsDir);
    assert.deepEqual([...index.keys()].sort(), ['IWidget', 'WidgetLib']);
    assert.equal(index.get('IWidget')![0]!.deployable, false);
    assert.equal(index.get('WidgetLib')![0]!.deployable, true);
    assert.deepEqual(indexArtifacts(join(root, 'nothing')).size, 0);
  });

  it('falls back to interface + library errors + OpenZeppelin + SPEC signatures', () => {
    const { dir } = openZeppelinBuildDir();
    const r = resolveTarget(target, { artifacts: indexArtifacts(artifactsDir), ozDir: dir });
    assert.equal(r.kind, 'fallback');
    assert.deepEqual(r.parts, ['IWidget', 'WidgetLib errors', 'OZ Pausable', 'SPEC §4: extra']);
    const keys = r.abi.map(abiEntryKey);
    for (const k of ['function spin(uint256)', 'error Jammed()', 'function paused()', 'event Paused(address)', 'function extra(uint256)']) {
      assert.ok(keys.includes(k), k);
    }
    assert.ok(!keys.includes('function helper()'), 'only errors come from libraries');
    assert.deepEqual(sortAbi(r.abi), r.abi);
  });

  it('prefers the implementation artifact at the SPEC path', () => {
    writeArtifact('contracts/widgets/Widget.sol', 'Widget', [fn('spin', [{ name: 'n', type: 'uint256' }]), fn('own')]);
    const { dir } = openZeppelinBuildDir();
    const r = resolveTarget(target, { artifacts: indexArtifacts(artifactsDir), ozDir: dir });
    assert.equal(r.kind, 'implementation');
    assert.deepEqual(r.parts, ['contracts/widgets/Widget.sol']);
    assert.deepEqual(r.abi.map(abiEntryKey), ['function own()', 'function spin(uint256)']);

    writeArtifact('contracts/mocks/Widget.sol', 'Widget', [fn('mock')]);
    assert.equal(resolveTarget(target, { artifacts: indexArtifacts(artifactsDir), ozDir: dir }).parts[0], 'contracts/widgets/Widget.sol');
    rmSync(join(artifactsDir, 'contracts/widgets'), { recursive: true });
    writeArtifact('contracts/other/Widget.sol', 'Widget', [fn('other')]);
    assert.throws(() => resolveTarget(target, { artifacts: indexArtifacts(artifactsDir), ozDir: dir }), /ambiguous artifacts for Widget/);
    rmSync(join(artifactsDir, 'contracts/other'), { recursive: true });
    rmSync(join(artifactsDir, 'contracts/mocks'), { recursive: true });
  });

  it('names the missing artifact when a fallback cannot be built', () => {
    const { dir } = openZeppelinBuildDir();
    const missing: ContractTarget = { ...target, fallback: { interfaces: ['INope'] } };
    assert.throws(() => resolveTarget(missing, { artifacts: indexArtifacts(artifactsDir), ozDir: dir }), /no artifact for INope.*hardhat build/);
    const badOz: ContractTarget = { ...target, fallback: { openzeppelin: ['NoSuchContract'] } };
    assert.throws(() => resolveTarget(badOz, { artifacts: indexArtifacts(artifactsDir), ozDir: dir }), /OpenZeppelin artifact NoSuchContract/);
  });

  it('renders a module that imports and lists its provenance', async () => {
    const { dir, version } = openZeppelinBuildDir();
    const resolved = [resolveTarget(target, { artifacts: indexArtifacts(artifactsDir), ozDir: dir })];
    const source = renderAbisModule(resolved, version);
    assert.match(source, /^\/\/ Implementation artifacts \(0\):\n\/\/ {3}none yet$/m);
    assert.match(source, /^\/\/ {3}Widget {2}IWidget \+ WidgetLib errors \+ OZ Pausable \+ SPEC §4: extra$/m);
    const file = join(root, 'abis.ts');
    writeFileSync(file, source);
    const mod = (await import(pathToFileURL(file).href)) as {
      abis: Record<string, Abi>;
      CONTRACT_NAMES: readonly string[];
      abiSources: Record<string, { kind: string }>;
      widgetAbi: Abi;
    };
    assert.deepEqual(mod.CONTRACT_NAMES, ['Widget']);
    assert.equal(mod.abis['Widget'], mod.widgetAbi);
    assert.equal(mod.abiSources['Widget']!.kind, 'fallback');
    assert.deepEqual(mod.widgetAbi, resolved[0]!.abi.map(normalizeEntry));
  });

  it('generateAbis needs artifacts', () => {
    assert.throws(() => generateAbis({ artifactsDir: join(root, 'missing'), check: true }), /no artifacts in .*hardhat build/);
  });
});
