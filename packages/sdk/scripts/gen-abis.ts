/**
 * Writes src/abis.ts: `as const` ABIs of every contract the services and the web app talk to, read
 * from the Hardhat 3 artifacts (contracts/artifacts/contracts/<area>/<Name>.sol/<Name>.json).
 *
 * While an implementation is not written yet (no artifact), its ABI falls back to the normative
 * interface artifact(s) merged with the OpenZeppelin ABI pieces the implementation inherits (read from
 * @openzeppelin/contracts/build/contracts) and the signatures docs/SPEC.md §4 names. The header of the
 * generated file lists every fallback. Re-run after `cd contracts && npx hardhat build` to pick up
 * implementations as they land.
 *
 *   tsx scripts/gen-abis.ts            regenerate
 *   tsx scripts/gen-abis.ts --build    run `npx hardhat build` in contracts/ first
 *   tsx scripts/gen-abis.ts --check    exit 1 if src/abis.ts is out of date
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAbi } from 'viem';

const SDK_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_ROOT = resolve(SDK_ROOT, '..', '..');
export const CONTRACTS_DIR = join(REPO_ROOT, 'contracts');
export const DEFAULT_ARTIFACTS_DIR = join(CONTRACTS_DIR, 'artifacts');
export const DEFAULT_OUT_FILE = join(SDK_ROOT, 'src', 'abis.ts');

// ── ABI model ────────────────────────────────────────────────────────────────────────────────

export interface AbiParam {
  readonly name?: string;
  readonly type: string;
  readonly internalType?: string;
  readonly indexed?: boolean;
  readonly components?: readonly AbiParam[];
}

export interface AbiEntry {
  readonly type: string;
  readonly name?: string;
  readonly inputs?: readonly AbiParam[];
  readonly outputs?: readonly AbiParam[];
  readonly stateMutability?: string;
  readonly anonymous?: boolean;
}

export type Abi = readonly AbiEntry[];

const canonicalType = (p: AbiParam): string =>
  p.type.startsWith('tuple') ? `(${(p.components ?? []).map(canonicalType).join(',')})${p.type.slice(5)}` : p.type;

/** Identity of an ABI entry: kind + name + canonical input types (outputs and names excluded). */
export function abiEntryKey(entry: AbiEntry): string {
  if (entry.type === 'constructor' || entry.type === 'fallback' || entry.type === 'receive') return entry.type;
  return `${entry.type} ${entry.name ?? ''}(${(entry.inputs ?? []).map(canonicalType).join(',')})`;
}

const TYPE_RANK: Readonly<Record<string, number>> = { constructor: 0, function: 1, event: 2, error: 3, fallback: 4, receive: 5 };

/** Stable order: constructor, functions, events, errors; then by name and signature. */
export function sortAbi(abi: Abi): AbiEntry[] {
  return [...abi].sort((a, b) => {
    const r = (TYPE_RANK[a.type] ?? 9) - (TYPE_RANK[b.type] ?? 9);
    if (r !== 0) return r;
    const na = a.name ?? '';
    const nb = b.name ?? '';
    if (na !== nb) return na < nb ? -1 : 1;
    const ka = abiEntryKey(a);
    const kb = abiEntryKey(b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
}

export interface MergeResult {
  readonly abi: AbiEntry[];
  /** Same key, different definition (outputs, mutability, indexed flags): the first one was kept. */
  readonly conflicts: string[];
}

/** Shape of an entry for conflict detection: parameter names and internal types do not matter. */
const entryShape = (e: AbiEntry): string =>
  JSON.stringify(normalizeEntry(e), (k, v: unknown) => (k === 'name' || k === 'internalType' ? undefined : v));

/** Union of ABIs; the first definition of each key wins. */
export function mergeAbis(parts: readonly Abi[]): MergeResult {
  const byKey = new Map<string, AbiEntry>();
  const conflicts: string[] = [];
  for (const part of parts) {
    for (const entry of part) {
      const key = abiEntryKey(entry);
      const existing = byKey.get(key);
      if (!existing) byKey.set(key, entry);
      else if (entryShape(existing) !== entryShape(entry)) conflicts.push(key);
    }
  }
  return { abi: [...byKey.values()], conflicts };
}

function normalizeParam(p: AbiParam, eventInput = false): AbiParam {
  const indexed = eventInput ? (p.indexed ?? false) : p.indexed;
  return {
    name: p.name ?? '',
    type: p.type,
    ...(p.internalType !== undefined ? { internalType: p.internalType } : {}),
    ...(indexed !== undefined ? { indexed } : {}),
    ...(p.components !== undefined ? { components: p.components.map((c) => normalizeParam(c)) } : {}),
  };
}

/** Rebuilds an entry with a fixed key order so the generated file is stable and diff-friendly. */
export function normalizeEntry(e: AbiEntry): AbiEntry {
  const isEvent = e.type === 'event';
  const anonymous = isEvent ? (e.anonymous ?? false) : e.anonymous;
  return {
    type: e.type,
    ...(e.name !== undefined ? { name: e.name } : {}),
    ...(e.inputs !== undefined ? { inputs: e.inputs.map((p) => normalizeParam(p, isEvent)) } : {}),
    ...(e.outputs !== undefined ? { outputs: e.outputs.map((p) => normalizeParam(p)) } : {}),
    ...(e.stateMutability !== undefined ? { stateMutability: e.stateMutability } : {}),
    ...(anonymous !== undefined ? { anonymous } : {}),
  };
}

// ── Targets ──────────────────────────────────────────────────────────────────────────────────

export interface FallbackSpec {
  /** Interface artifacts (contracts/interfaces/**) the implementation conforms to. */
  readonly interfaces?: readonly string[];
  /** Libraries whose custom errors the implementation can revert with (contracts/libraries/**). */
  readonly libraries?: readonly string[];
  /** OpenZeppelin contracts the implementation inherits or uses (their build artifacts). */
  readonly openzeppelin?: readonly string[];
  /** Human-readable signatures named in docs/SPEC.md §4 that no interface declares. */
  readonly spec?: readonly string[];
}

export interface ContractTarget {
  readonly name: string;
  readonly exportName: string;
  /** Source path under contracts/contracts per SPEC §4. */
  readonly source: string;
  readonly fallback: FallbackSpec;
}

const ACCESS = 'AccessControl';
const TOKEN_MOVER = ['ReentrancyGuard', 'SafeERC20'] as const;

export const TARGETS: readonly ContractTarget[] = [
  {
    name: 'MockUSDC',
    exportName: 'mockUsdcAbi',
    source: 'mocks/MockUSDC.sol',
    fallback: {
      openzeppelin: ['ERC20', 'ERC20Permit', ACCESS],
      spec: ['function faucet(uint256 amount)', 'function mint(address to, uint256 amount)'],
    },
  },
  {
    name: 'ProviderRegistry',
    exportName: 'providerRegistryAbi',
    source: 'registry/ProviderRegistry.sol',
    fallback: { interfaces: ['IProviderRegistry'], openzeppelin: [ACCESS] },
  },
  {
    name: 'CapacityToken',
    exportName: 'capacityTokenAbi',
    source: 'exchange/CapacityToken.sol',
    fallback: {
      interfaces: ['ICapacityToken'],
      libraries: ['DGT'],
      openzeppelin: ['ERC1155Supply', ACCESS],
      spec: ['function setBaseURI(string baseURI)'],
    },
  },
  {
    name: 'DeliveryOracle',
    exportName: 'deliveryOracleAbi',
    source: 'oracle/DeliveryOracle.sol',
    fallback: { interfaces: ['IDeliveryOracle'], openzeppelin: [ACCESS, 'EIP712', 'ECDSA'] },
  },
  {
    name: 'ComputePriceIndex',
    exportName: 'computePriceIndexAbi',
    source: 'index/ComputePriceIndex.sol',
    fallback: { interfaces: ['IComputePriceIndex'], openzeppelin: [ACCESS] },
  },
  {
    name: 'IndexFeed',
    exportName: 'indexFeedAbi',
    source: 'index/IndexFeed.sol',
    fallback: { interfaces: ['AggregatorV3Interface'], spec: ['error NoData()'] },
  },
  {
    name: 'AssuranceVault',
    exportName: 'assuranceVaultAbi',
    source: 'vault/AssuranceVault.sol',
    fallback: { interfaces: ['IAssuranceVault'], openzeppelin: ['ERC4626', ACCESS, ...TOKEN_MOVER] },
  },
  {
    name: 'CapacityExchange',
    exportName: 'capacityExchangeAbi',
    source: 'exchange/CapacityExchange.sol',
    fallback: {
      interfaces: ['ICapacityExchange'],
      openzeppelin: [ACCESS, 'Pausable', 'ERC1155Holder', ...TOKEN_MOVER],
      spec: ['function pause()', 'function unpause()'],
    },
  },
  {
    name: 'CommitmentDesk',
    exportName: 'commitmentDeskAbi',
    source: 'desk/CommitmentDesk.sol',
    fallback: {
      interfaces: ['ICommitmentDesk'],
      openzeppelin: ['ERC721', ACCESS, 'Pausable', 'EIP712', 'ECDSA', ...TOKEN_MOVER],
      spec: ['function pause()', 'function unpause()'],
    },
  },
  {
    name: 'SettlementKeeper',
    exportName: 'settlementKeeperAbi',
    source: 'keeper/SettlementKeeper.sol',
    fallback: { interfaces: ['AutomationCompatibleInterface'], spec: ['event UpkeepPerformed(uint256 settled, uint256 failed)'] },
  },
  {
    name: 'MockTeleporterMessenger',
    exportName: 'mockTeleporterMessengerAbi',
    source: 'icm/MockTeleporterMessenger.sol',
    fallback: {
      interfaces: ['ITeleporterMessenger'],
      openzeppelin: [ACCESS],
      spec: [
        'event MessageSent(bytes32 indexed messageID, bytes32 indexed destinationBlockchainID, address indexed destinationAddress, address originSender, bytes message)',
        'function deliver(bytes32 sourceBlockchainID, bytes32 messageID, address originSender, address destination, bytes message)',
      ],
    },
  },
  {
    name: 'IndexBroadcaster',
    exportName: 'indexBroadcasterAbi',
    source: 'icm/IndexBroadcaster.sol',
    fallback: { openzeppelin: [ACCESS], spec: ['function broadcast(bytes32 key)'] },
  },
  {
    name: 'IndexMirror',
    exportName: 'indexMirrorAbi',
    source: 'icm/IndexMirror.sol',
    fallback: { interfaces: ['ITeleporterReceiver', 'IIndexSource'], openzeppelin: [ACCESS] },
  },
  {
    name: 'SettlementTokenHome',
    exportName: 'settlementTokenHomeAbi',
    source: 'icm/SettlementTokenHome.sol',
    fallback: {
      interfaces: ['ITeleporterReceiver'],
      openzeppelin: [ACCESS, ...TOKEN_MOVER],
      spec: ['function send(address recipient, uint256 amount)', 'function setRemote(bytes32 chainId, address remote)'],
    },
  },
  {
    name: 'SettlementTokenRemote',
    exportName: 'settlementTokenRemoteAbi',
    source: 'icm/SettlementTokenRemote.sol',
    fallback: {
      interfaces: ['ITeleporterReceiver'],
      openzeppelin: ['ERC20', ACCESS],
      spec: ['function send(address recipient, uint256 amount)'],
    },
  },
];

// ── Artifact discovery ───────────────────────────────────────────────────────────────────────

export interface ArtifactRef {
  readonly contractName: string;
  /** e.g. "contracts/interfaces/ICapacityToken.sol" */
  readonly sourceName: string;
  readonly path: string;
  readonly abi: Abi;
  readonly deployable: boolean;
}

/** Every Hardhat 3 artifact under <artifactsDir>/contracts, by contract name. */
export function indexArtifacts(artifactsDir: string): Map<string, ArtifactRef[]> {
  const root = join(artifactsDir, 'contracts');
  const out = new Map<string, ArtifactRef[]>();
  if (!existsSync(root)) return out;
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir).sort()) {
      const p = join(dir, entry);
      if (statSync(p).isDirectory()) walk(p);
      else if (entry.endsWith('.json') && !entry.endsWith('.dbg.json')) {
        const a = JSON.parse(readFileSync(p, 'utf8')) as {
          contractName?: string;
          sourceName?: string;
          abi?: Abi;
          bytecode?: string;
        };
        if (typeof a.contractName !== 'string' || typeof a.sourceName !== 'string' || !Array.isArray(a.abi)) continue;
        const ref: ArtifactRef = {
          contractName: a.contractName,
          sourceName: a.sourceName,
          path: p,
          abi: a.abi,
          deployable: typeof a.bytecode === 'string' && a.bytecode.length > 2,
        };
        out.set(a.contractName, [...(out.get(a.contractName) ?? []), ref]);
      }
    }
  };
  walk(root);
  return out;
}

export function openZeppelinBuildDir(contractsDir = CONTRACTS_DIR): { dir: string; version: string } {
  const require = createRequire(join(contractsDir, 'package.json'));
  const pkgPath = require.resolve('@openzeppelin/contracts/package.json');
  const version = (JSON.parse(readFileSync(pkgPath, 'utf8')) as { version: string }).version;
  return { dir: join(dirname(pkgPath), 'build', 'contracts'), version };
}

export interface ResolvedAbi {
  readonly target: ContractTarget;
  readonly kind: 'implementation' | 'fallback';
  /** Where the ABI came from: the artifact source, or the fallback parts. */
  readonly parts: readonly string[];
  readonly abi: readonly AbiEntry[];
  readonly conflicts: readonly string[];
}

export interface ResolveContext {
  readonly artifacts: Map<string, ArtifactRef[]>;
  readonly ozDir: string;
}

function implementationArtifact(target: ContractTarget, artifacts: Map<string, ArtifactRef[]>): ArtifactRef | undefined {
  const candidates = (artifacts.get(target.name) ?? []).filter(
    (a) => a.deployable && !a.sourceName.startsWith('contracts/interfaces/'),
  );
  const expected = candidates.find((a) => a.sourceName === `contracts/${target.source}`);
  if (expected) return expected;
  if (candidates.length > 1) {
    throw new Error(`ambiguous artifacts for ${target.name}: ${candidates.map((c) => c.sourceName).join(', ')}`);
  }
  return candidates[0];
}

/** The ABI of one target: its implementation artifact when present, else the fallback composition. */
export function resolveTarget(target: ContractTarget, ctx: ResolveContext): ResolvedAbi {
  const impl = implementationArtifact(target, ctx.artifacts);
  if (impl) {
    return { target, kind: 'implementation', parts: [impl.sourceName], abi: sortAbi(impl.abi.map(normalizeEntry)), conflicts: [] };
  }
  const f = target.fallback;
  const parts: string[] = [];
  const abis: Abi[] = [];
  const fromProject = (name: string, prefix: string, errorsOnly: boolean): void => {
    const ref = (ctx.artifacts.get(name) ?? []).find((a) => a.sourceName.startsWith(prefix));
    if (!ref) throw new Error(`${target.name} fallback: no artifact for ${name} under ${prefix} (run \`cd contracts && npx hardhat build\`)`);
    abis.push(errorsOnly ? ref.abi.filter((e) => e.type === 'error') : ref.abi);
    parts.push(errorsOnly ? `${name} errors` : name);
  };
  for (const name of f.interfaces ?? []) fromProject(name, 'contracts/interfaces/', false);
  for (const name of f.libraries ?? []) fromProject(name, 'contracts/libraries/', true);
  const oz = f.openzeppelin ?? [];
  for (const name of oz) {
    const p = join(ctx.ozDir, `${name}.json`);
    if (!existsSync(p)) throw new Error(`${target.name} fallback: OpenZeppelin artifact ${name} not found at ${p}`);
    abis.push((JSON.parse(readFileSync(p, 'utf8')) as { abi: Abi }).abi);
  }
  if (oz.length > 0) parts.push(`OZ ${oz.join(', ')}`);
  if (f.spec && f.spec.length > 0) {
    abis.push(parseAbi(f.spec) as unknown as Abi);
    parts.push(`SPEC §4: ${f.spec.map((s) => s.replace(/^(function|event|error) /, '').replace(/\(.*$/, '')).join(', ')}`);
  }
  const merged = mergeAbis(abis);
  return { target, kind: 'fallback', parts, abi: sortAbi(merged.abi.map(normalizeEntry)), conflicts: merged.conflicts };
}

// ── Rendering ────────────────────────────────────────────────────────────────────────────────

export function renderAbisModule(resolved: readonly ResolvedAbi[], ozVersion: string): string {
  const width = Math.max(...resolved.map((r) => r.target.name.length));
  const impls = resolved.filter((r) => r.kind === 'implementation');
  const fallbacks = resolved.filter((r) => r.kind === 'fallback');
  const lines: string[] = [
    '// Generated by packages/sdk/scripts/gen-abis.ts. Do not edit by hand.',
    '// Regenerate after `cd contracts && npx hardhat build`: pnpm --filter @tne/sdk gen',
    `// Sources: Hardhat 3 artifacts in contracts/artifacts; OpenZeppelin Contracts ${ozVersion} build artifacts.`,
    '//',
    `// Implementation artifacts (${impls.length}):`,
    ...(impls.length === 0 ? ['//   none yet'] : impls.map((r) => `//   ${r.target.name.padEnd(width)}  ${r.parts.join(', ')}`)),
    '//',
    `// Fallbacks (${fallbacks.length}): no implementation artifact at generation time, so the ABI is the`,
    '// interface merged with the OpenZeppelin pieces the implementation inherits and the signatures',
    '// docs/SPEC.md §4 names. They are replaced by the real ABI the next time this runs after the',
    '// implementation compiles.',
    ...(fallbacks.length === 0 ? ['//   none'] : fallbacks.map((r) => `//   ${r.target.name.padEnd(width)}  ${r.parts.join(' + ')}`)),
    '',
  ];
  for (const r of resolved) {
    lines.push(
      `/** ${r.target.name}: ${r.kind === 'implementation' ? `implementation (${r.parts.join(', ')})` : `fallback (${r.parts.join(' + ')})`}. */`,
      `export const ${r.target.exportName} = [`,
      ...r.abi.map((e) => `  ${JSON.stringify(normalizeEntry(e))},`),
      '] as const;',
      '',
    );
  }
  lines.push(
    '/** Every ABI by contract name. */',
    'export const abis = {',
    ...resolved.map((r) => `  ${r.target.name}: ${r.target.exportName},`),
    '} as const;',
    '',
    'export type ContractName = keyof typeof abis;',
    '',
    `export const CONTRACT_NAMES: readonly ContractName[] = [${resolved.map((r) => `'${r.target.name}'`).join(', ')}];`,
    '',
    'export interface AbiSource {',
    "  readonly kind: 'implementation' | 'fallback';",
    '  readonly parts: readonly string[];',
    '}',
    '',
    '/** Provenance of each ABI at generation time. */',
    'export const abiSources: Readonly<Record<ContractName, AbiSource>> = {',
    ...resolved.map((r) => `  ${r.target.name}: { kind: '${r.kind}', parts: ${JSON.stringify(r.parts)} },`),
    '};',
    '',
  );
  return lines.join('\n');
}

export interface GenerateAbisOptions {
  readonly artifactsDir?: string;
  readonly outFile?: string;
  readonly check?: boolean;
}

export interface GenerateAbisResult {
  readonly resolved: readonly ResolvedAbi[];
  readonly source: string;
  readonly changed: boolean;
}

export function generateAbis(options: GenerateAbisOptions = {}): GenerateAbisResult {
  const artifactsDir = options.artifactsDir ?? DEFAULT_ARTIFACTS_DIR;
  const outFile = options.outFile ?? DEFAULT_OUT_FILE;
  if (!existsSync(join(artifactsDir, 'contracts'))) {
    throw new Error(`no artifacts in ${artifactsDir}: run \`cd contracts && npx hardhat build\` (or pass --build)`);
  }
  const artifacts = indexArtifacts(artifactsDir);
  const oz = openZeppelinBuildDir();
  const resolved = TARGETS.map((t) => resolveTarget(t, { artifacts, ozDir: oz.dir }));
  const source = renderAbisModule(resolved, oz.version);
  const current = existsSync(outFile) ? readFileSync(outFile, 'utf8') : null;
  const changed = current !== source;
  if (changed && !options.check) writeFileSync(outFile, source);
  return { resolved, source, changed };
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const args = process.argv.slice(2);
  try {
    if (args.includes('--build')) {
      const r = spawnSync('npx', ['hardhat', 'build'], { cwd: CONTRACTS_DIR, stdio: 'inherit' });
      if (r.status !== 0) throw new Error('`npx hardhat build` failed');
    }
    const check = args.includes('--check');
    const { resolved, changed } = generateAbis({ check });
    const where = relative(process.cwd(), DEFAULT_OUT_FILE) || DEFAULT_OUT_FILE;
    for (const r of resolved) {
      for (const c of r.conflicts) console.warn(`warning: ${r.target.name}: conflicting definitions of ${c}; kept the first`);
    }
    const fallbacks = resolved.filter((r) => r.kind === 'fallback').map((r) => r.target.name);
    const summary = `${resolved.length - fallbacks.length} implementation(s), ${fallbacks.length} fallback(s)${fallbacks.length ? `: ${fallbacks.join(', ')}` : ''}`;
    if (check && changed) {
      console.error(`${where} is out of date (${summary}); run: pnpm --filter @tne/sdk gen`);
      process.exitCode = 1;
    } else {
      console.log(`${where}: ${changed && !check ? 'written' : 'up to date'} (${summary})`);
    }
  } catch (error) {
    console.error(`gen-abis: ${(error as Error).message}`);
    process.exitCode = 1;
  }
}
