/**
 * Deploys Exchange of AI (SPEC §2, §4, §5, §9 step 1).
 *
 *   pnpm --filter @tne/contracts run deploy                       single mode on RPC_URL (default :8545)
 *   DEPLOY_MODE=l1 L1_RPC_URL=… CCHAIN_RPC_URL=… DEPLOYER_KEY=… pnpm --filter @tne/contracts run deploy
 *   tsx scripts/deploy.ts --mode multichain-local                 C-Chain on RPC_URL (:8545), L1 on L1_RPC_URL (:8546)
 *
 * Environment (.env.example): RPC_URL, DEPLOYER_KEY, DEPLOY_MODE, SETTLEMENT_TOKEN, INDEX_PERIOD,
 * REPORT_GRACE, SEED, CCHAIN_RPC_URL, L1_RPC_URL, TELEPORTER_MESSENGER, CCHAIN_BLOCKCHAIN_ID,
 * L1_BLOCKCHAIN_ID, FORCE, DEPLOYMENTS_OUT_DIR. A `.env` at the repository root is read when present.
 *
 * Writes packages/sdk/deployments/<chainId>.json and contracts/deployments/<network>.json for every chain
 * deployed to, then regenerates the SDK's deployments index and ABIs. A deployment record of a non-local
 * chain is never overwritten unless FORCE=1. SEED (default: true on local devnets, false elsewhere) runs
 * scripts/seed.ts afterwards (`--live` off local devnets).
 *
 * DEPLOYMENTS_OUT_DIR (or `--out-dir <dir>`; a relative path is taken from the repository root) writes
 * each document to <dir>/<chainId>.json instead and leaves the repository's records and the generated
 * SDK files untouched: throwaway local chains (`pnpm dev`, `pnpm e2e`) hand that file to the services
 * (DEPLOYMENTS_FILE) and the web app.
 *
 * Off local devnets a deployment keeps a journal (contracts/deployments/<network>.journal.json, or in
 * DEPLOYMENTS_OUT_DIR) of every step it completes. When a run stops half-way (out of gas, an RPC failure),
 * running it again with the same settings resumes it: contracts already deployed are reused and settings
 * already made are not sent again. The run that completes deletes the journal as it writes the record;
 * delete the journal yourself to start over instead.
 *
 *   tsx scripts/deploy.ts --preflight     reads the chain and sends nothing: the deployer's balance, the gas
 *                                         price, whether a deploy is due (no record yet, or FORCE) and the
 *                                         native gas the deploy and, with SEED=true, `seed -- --live` need.
 *                                         Exits with code 1 when the deployer cannot pay for the deploy;
 *                                         in GitHub Actions it writes the job summary and the step output
 *                                         `deploy` (true / false).
 */
import { fileURLToPath } from 'node:url';
import { appendFileSync, existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { formatEther, formatUnits, type Address, type Hex } from 'viem';
import { accountSource, at, demoAccounts, IDX, type DemoAccount } from './lib/accounts.js';
import { connect, errorSummary, type ChainContext } from './lib/chain.js';
import { deployAll, type DeployAccounts, type DeployResult, type DeployTarget } from './lib/deployAll.js';
import {
  FileDeployJournal,
  assertWritable,
  explorerFor,
  journalFile,
  networkName,
  regenerateSdk,
  sdkDeploymentFile,
  toDocument,
  writeDeployment,
  writeDeploymentFile,
} from './lib/deployments.js';
import { argValue, envAddress, envBool, envBytes32, envSeconds, envString, envUrl, hasFlag, loadDotEnv } from './lib/env.js';
import { DEPLOYMENT_MODES, REPO_ROOT, type Deployment, type DeploymentMode } from './lib/sdk.js';

export interface DeployConfig {
  readonly mode: DeploymentMode;
  /** single: the chain; l1 / multichain-local: C-Chain. */
  readonly rpcUrl: string;
  /** l1 / multichain-local: the T&E L1. */
  readonly l1RpcUrl?: string;
  readonly deployerKey?: string;
  readonly settlementToken?: Address;
  readonly indexPeriod: bigint;
  readonly reportGrace: bigint;
  readonly teleporterMessenger?: Address;
  readonly cchainBlockchainID?: Hex;
  readonly l1BlockchainID?: Hex;
  readonly force: boolean;
  /** Seed afterwards; undefined = on local devnets only. */
  readonly seed?: boolean;
  /** Write the documents to `<outDir>/<chainId>.json` only (no repository records, no SDK regeneration). */
  readonly outDir?: string;
  readonly log?: (line: string) => void;
}

export interface DeployOutcome {
  readonly result: DeployResult;
  /** Written documents: the exchange's chain first. */
  readonly documents: readonly Deployment[];
  readonly files: readonly string[];
  readonly accounts: readonly DemoAccount[];
  readonly core: ChainContext;
  readonly cchain?: ChainContext;
}

const DEFAULT_TELEPORTER: Address = '0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf';

/** Reads the deploy configuration from the environment and `argv` (`--mode`). */
export function configFromEnv(argv: readonly string[] = process.argv.slice(2)): DeployConfig {
  loadDotEnv();
  const modeRaw = argValue(argv, 'mode') ?? envString('DEPLOY_MODE') ?? 'single';
  if (!DEPLOYMENT_MODES.includes(modeRaw as DeploymentMode)) throw new Error(`unknown mode ${JSON.stringify(modeRaw)}: use ${DEPLOYMENT_MODES.join(' | ')}`);
  const mode = modeRaw as DeploymentMode;
  const seedRaw = envString('SEED');
  const deployerKey = envString('DEPLOYER_KEY');
  const settlementToken = envAddress('SETTLEMENT_TOKEN');
  const cchainBlockchainID = envBytes32('CCHAIN_BLOCKCHAIN_ID');
  const l1BlockchainID = envBytes32('L1_BLOCKCHAIN_ID');
  const outDir = argValue(argv, 'out-dir') ?? envString('DEPLOYMENTS_OUT_DIR');
  const config: DeployConfig = {
    mode,
    rpcUrl:
      mode === 'l1'
        ? (envUrl('CCHAIN_RPC_URL') ?? fail('l1 mode needs CCHAIN_RPC_URL (the C-Chain RPC)'))
        : (envUrl('RPC_URL', 'http://127.0.0.1:8545') as string),
    ...(mode === 'single'
      ? {}
      : {
          l1RpcUrl:
            mode === 'l1'
              ? (envUrl('L1_RPC_URL') ?? fail('l1 mode needs L1_RPC_URL (the T&E L1 RPC)'))
              : (envUrl('L1_RPC_URL', 'http://127.0.0.1:8546') as string),
        }),
    ...(deployerKey !== undefined ? { deployerKey } : {}),
    ...(settlementToken !== undefined ? { settlementToken } : {}),
    indexPeriod: envSeconds('INDEX_PERIOD', 3_600n),
    reportGrace: envSeconds('REPORT_GRACE', 3_600n),
    ...(mode === 'l1' ? { teleporterMessenger: envAddress('TELEPORTER_MESSENGER') ?? DEFAULT_TELEPORTER } : {}),
    ...(cchainBlockchainID !== undefined ? { cchainBlockchainID } : {}),
    ...(l1BlockchainID !== undefined ? { l1BlockchainID } : {}),
    force: envBool('FORCE', false),
    ...(seedRaw !== undefined ? { seed: envBool('SEED', false) } : {}),
    ...(outDir !== undefined ? { outDir: resolve(REPO_ROOT, outDir) } : {}),
  };
  return config;
}

function fail(message: string): never {
  throw new Error(message);
}

/** The accounts a deployment wires in, from the demo accounts (SPEC §9). */
function deployAccountsOf(accounts: readonly DemoAccount[]): DeployAccounts {
  return {
    attestors: [at(accounts, IDX.attestor).address],
    attestorThreshold: 1,
    consentAuthority: at(accounts, IDX.consentAuthority).address,
    treasury: at(accounts, IDX.treasury).address,
    relayers: [at(accounts, IDX.ops).address],
  };
}

/** The settings a deployment journal belongs to: a journal is only resumed by a deployment with the same ones. */
function deployPlan(config: DeployConfig, chainIds: readonly number[], deployer: Address, accounts: DeployAccounts): unknown {
  return {
    mode: config.mode,
    chainIds,
    deployer,
    indexPeriod: config.indexPeriod.toString(),
    reportGrace: config.reportGrace.toString(),
    settlementToken: config.settlementToken ?? null,
    teleporterMessenger: config.teleporterMessenger ?? null,
    accounts,
  };
}

/** The journal of a deployment to live networks (none on local devnets, whose state a restart discards). */
function openJournal(config: DeployConfig, core: ChainContext, cchain: ChainContext | undefined, deployer: Address, accounts: DeployAccounts): FileDeployJournal | undefined {
  if (core.local && (cchain?.local ?? true)) return undefined;
  const chainIds = [core.chainId, ...(cchain ? [cchain.chainId] : [])];
  return new FileDeployJournal(journalFile(networkName(core.chainId, core.local), config.outDir), deployPlan(config, chainIds, deployer, accounts));
}

const rel = (file: string): string => relative(REPO_ROOT, file) || file;

/** Deploys per `config`, writes the deployment documents and regenerates the SDK. */
export async function runDeploy(config: DeployConfig): Promise<DeployOutcome> {
  const log = config.log ?? ((line: string) => console.log(line));
  const first = await connect(config.rpcUrl);
  const second = config.mode === 'single' ? undefined : await connect(config.l1RpcUrl ?? fail(`${config.mode} mode needs the T&E L1 RPC`));
  const core = second ?? first;
  const cchain = second ? first : undefined;
  if (config.mode === 'multichain-local' && cchain && (cchain.chainId !== 31337 || core.chainId !== 202612)) {
    log(`note: multichain-local expects C-Chain 31337 and T&E L1 202612; got ${cchain.chainId} and ${core.chainId}`);
  }

  const local = core.local && (cchain?.local ?? true);
  const accounts = demoAccounts(accountSource(local, config.deployerKey));
  const deployer = at(accounts, IDX.ops);
  const wired = deployAccountsOf(accounts);

  // Refuse before spending anything when a record would be overwritten.
  if (config.outDir === undefined) for (const ctx of [core, cchain]) if (ctx) assertWritable(ctx.chainId, ctx.local, config.force);
  for (const ctx of [core, cchain]) {
    if (!ctx) continue;
    const balance = await ctx.publicClient.getBalance({ address: deployer.address });
    if (balance === 0n) throw new Error(`the deployer ${deployer.address} has no gas on chain ${ctx.chainId}; fund it first`);
  }
  const journal = openJournal(config, core, cchain, deployer.address, wired);

  log(`Deploying Exchange of AI (${config.mode}) as ${deployer.address}`);
  if (journal && journal.size > 0) {
    log(
      `Resuming the deployment that stopped half-way (${rel(journal.file)}): ${journal.contracts} contracts and ` +
        `${journal.size - journal.contracts} settings done earlier are not sent again`,
    );
  }
  const target = (ctx: ChainContext): DeployTarget => ({ ctx, wallet: ctx.wallet(deployer.account) });
  const started = Date.now();
  const result = await deployAll(
    { core: target(core), ...(cchain ? { cchain: target(cchain) } : {}) },
    {
      mode: config.mode,
      accounts: wired,
      indexPeriod: config.indexPeriod,
      reportGrace: config.reportGrace,
      ...(config.settlementToken ? { settlementToken: config.settlementToken } : {}),
      ...(config.teleporterMessenger ? { teleporterMessenger: config.teleporterMessenger } : {}),
      blockchainIDs: {
        ...(config.l1BlockchainID ? { core: config.l1BlockchainID } : {}),
        ...(config.cchainBlockchainID ? { cchain: config.cchainBlockchainID } : {}),
      },
      ...(journal ? { journal } : {}),
      log,
    },
  );

  const deployedAt = new Date();
  const documents: Deployment[] = [];
  const files: string[] = [];
  for (const [ctx, chain] of [
    [core, result.core],
    ...(cchain && result.cchain ? ([[cchain, result.cchain]] as const) : []),
  ] as const) {
    const doc = toDocument(result, chain, { network: networkName(ctx.chainId, ctx.local), deployedAt });
    files.push(...(config.outDir === undefined ? writeDeployment(doc, ctx.local, config.force) : [writeDeploymentFile(doc, config.outDir)]));
    documents.push(doc);
  }
  // the record now holds everything the journal did
  journal?.remove();
  const regenerated = config.outDir === undefined ? await regenerateSdk() : undefined;

  const txs = core.stats.txs + (cchain?.stats.txs ?? 0);
  log('');
  log(`Deployed in ${((Date.now() - started) / 1000).toFixed(1)} s (${txs} transactions).`);
  for (const doc of documents) {
    log('');
    log(`Chain ${doc.chainId} (${doc.network}, ${doc.mode}) from block ${doc.blockNumber}`);
    for (const [name, address] of Object.entries(doc.contracts)) log(`  ${name.padEnd(24)} ${address}`);
    for (const [label, address] of Object.entries(doc.feeds)) log(`  ${`IndexFeed ${label}`.padEnd(40)} ${address}`);
    if (doc.icm) log(`  ICM messenger ${doc.icm.messenger}, blockchain ID ${doc.icm.blockchainID}`);
  }
  log('');
  log(`Wrote ${files.join(', ')}`);
  log(
    regenerated
      ? `SDK: deployments index ${regenerated.deployments ? 'regenerated' : 'up to date'}, ABIs ${regenerated.abis ? 'regenerated' : 'up to date'}.`
      : 'SDK: not regenerated (DEPLOYMENTS_OUT_DIR): the repository deployment records are unchanged.',
  );
  return { result, documents, files, accounts, core, ...(cchain ? { cchain } : {}) };
}

// ── preflight ───────────────────────────────────────────────────────────────────────────

/** Gas of a single-mode deploy: 36 transactions, 26.2 million gas measured on a local node, with headroom. */
export const DEPLOY_GAS = 30_000_000n;
/** Contracts a single-mode deploy creates (they are most of its gas; a resumed deploy pays for the rest). */
export const DEPLOY_CONTRACTS = 14;
/**
 * What `seed -- --live` needs the deployer to hold when it starts, in gas at the seed's gas price, measured on
 * a local node: gas money for 25 demo accounts (twice their live budgets, 121.2 million gas) and the seed's
 * own reserve (15 million). The seed burns about 35.7 million of it; the rest stays with the demo accounts
 * and pays for their trades in the keeper's activity step later.
 */
export const LIVE_SEED_GAS = 140_000_000n;
/** The preflight asks for this share of its estimate (%): the gas price can rise before the seed runs. */
export const PREFLIGHT_MARGIN_PERCENT = 125n;

export interface PreflightReport {
  readonly chainId: number;
  readonly network: string;
  readonly deployer: Address;
  readonly balance: bigint;
  readonly symbol: string;
  /** Base fee of the latest block, and the priority fee the RPC suggests (undefined without EIP-1559). */
  readonly baseFee: bigint | undefined;
  readonly priorityFee: bigint | undefined;
  /** The gas price the scripts budget with: maxFeePerGas (1.2 × base fee + priority fee), else eth_gasPrice. */
  readonly gasPrice: bigint;
  /** A deploy is due: no record of this chain yet (or a local devnet), or FORCE. */
  readonly deploy: boolean;
  /** The record that makes a deploy unnecessary (repository-relative), when there is one. */
  readonly record?: string;
  /** Contracts and settings an earlier run that stopped half-way completed (the deploy resumes it). */
  readonly resumed: { readonly contracts: number; readonly steps: number; readonly file: string } | undefined;
  readonly seed: boolean;
  /** Gas budgeted for what will run, and the native amount that needs with the margin (wei). */
  readonly gas: { readonly deploy: bigint; readonly seed: bigint };
  readonly needed: bigint;
  /**
   * The deployer can pay for what will run. Only a due deploy can fail the preflight: `seed -- --live` checks
   * its own needs exactly before it sends anything.
   */
  readonly ok: boolean;
  /** The amount short (wei), 0 when ok. */
  readonly short: bigint;
}

/** A gas price in n<symbol> (1e-9 of the native token): "1.5 n" + "AVAX". */
const gwei = (wei: bigint): string => `${formatUnits(wei, 9)} n`;

/** A native amount for people: six decimals, or three significant digits below 0.000001. */
export function native(wei: bigint): string {
  const [whole, frac = ''] = formatEther(wei).split('.');
  const keep = whole !== '0' ? 6 : Math.max(6, frac.search(/[1-9]/) + 3);
  const digits = frac.slice(0, keep).replace(/0+$/, '');
  return digits ? `${whole}.${digits}` : whole!;
}

/**
 * Reads what a deploy (and, with `seed`, `seed -- --live`) would need from the chain, without sending
 * anything: the deployer's balance, the gas price, whether a record already exists and whether an earlier
 * run left a journal to resume. Single mode (the Fuji workflow).
 */
export async function preflight(config: DeployConfig, seed?: boolean, ctx?: ChainContext): Promise<PreflightReport> {
  if (config.mode !== 'single') throw new Error(`the preflight estimates single-mode deployments (the Fuji workflow), not ${config.mode}`);
  const chain = ctx ?? (await connect(config.rpcUrl));
  const client = chain.publicClient;
  const accounts = demoAccounts(accountSource(chain.local, config.deployerKey));
  const deployer = at(accounts, IDX.ops).address;
  const network = networkName(chain.chainId, chain.local);
  const [balance, block] = await Promise.all([client.getBalance({ address: deployer }), client.getBlock({ blockTag: 'latest' })]);
  const fees = await client.estimateFeesPerGas().catch(() => undefined);
  const gasPrice = fees?.maxFeePerGas ?? (await client.getGasPrice());
  const recordFile = config.outDir === undefined ? sdkDeploymentFile(chain.chainId) : join(config.outDir, `${chain.chainId}.json`);
  const recorded = !chain.local && existsSync(recordFile);
  const deploy = !recorded || config.force;
  // opening the journal also refuses one of a deployment with other settings, before anything is sent
  const journal = deploy ? openJournal(config, chain, undefined, deployer, deployAccountsOf(accounts)) : undefined;
  const resumed = journal && journal.size > 0 ? { contracts: journal.contracts, steps: journal.size, file: rel(journal.file) } : undefined;
  const seeding = seed ?? chain.local;
  const remaining = BigInt(Math.max(1, DEPLOY_CONTRACTS - (resumed?.contracts ?? 0)));
  const gas = { deploy: deploy ? (DEPLOY_GAS * remaining) / BigInt(DEPLOY_CONTRACTS) : 0n, seed: seeding ? LIVE_SEED_GAS : 0n };
  const needed = ((gas.deploy + gas.seed) * gasPrice * PREFLIGHT_MARGIN_PERCENT) / 100n;
  const short = balance >= needed ? 0n : needed - balance;
  return {
    chainId: chain.chainId,
    network,
    deployer,
    balance,
    symbol: chain.chain.nativeCurrency.symbol,
    baseFee: block.baseFeePerGas ?? undefined,
    priorityFee: fees?.maxPriorityFeePerGas,
    gasPrice,
    deploy,
    ...(recorded ? { record: rel(recordFile) } : {}),
    resumed,
    seed: seeding,
    gas,
    needed,
    ok: !deploy || short === 0n,
    short,
  };
}

/** The preflight as log lines. */
export function preflightLines(r: PreflightReport): string[] {
  const s = r.symbol;
  const what = [r.deploy ? `deploy ${(Number(r.gas.deploy) / 1e6).toFixed(1)}M` : '', r.seed ? `seed ${(Number(r.gas.seed) / 1e6).toFixed(0)}M` : ''].filter((x) => x).join(' + ');
  return [
    `Preflight on chain ${r.chainId} (${r.network}): nothing is sent`,
    `  deployer   ${r.deployer} holds ${native(r.balance)} ${s}`,
    `  gas price  ${r.baseFee !== undefined ? `base fee ${gwei(r.baseFee)}${s}` : 'no base fee'}${r.priorityFee !== undefined ? `, priority fee ${gwei(r.priorityFee)}${s}` : ''}; budgeting ${gwei(r.gasPrice)}${s} per gas`,
    `  deploy     ${r.deploy ? (r.record ? `yes (FORCE: replaces ${r.record})` : 'yes (no record of this chain yet)') : `no: ${r.record} records it (set FORCE to deploy again)`}`,
    ...(r.resumed ? [`  resume     ${r.resumed.contracts} contracts and ${r.resumed.steps - r.resumed.contracts} settings of an earlier run (${r.resumed.file}) are reused`] : []),
    `  seed       ${r.seed ? 'yes (seed -- --live)' : 'no'}`,
    `  needed     ${what ? `about ${native(r.needed)} ${s} (${what} gas × ${gwei(r.gasPrice)}${s} × ${Number(PREFLIGHT_MARGIN_PERCENT) / 100})` : `nothing (no deploy, no seed)`}`,
    r.short === 0n
      ? '  result     enough'
      : r.ok
        ? `  result     the seed may need up to ${native(r.short)} ${s} more; it checks before it sends anything (top up ${r.deployer})`
        : `  result     SHORT by ${native(r.short)} ${s}: send at least that to ${r.deployer} and run again`,
  ];
}

/** The preflight as a Markdown job summary. */
export function preflightMarkdown(r: PreflightReport): string {
  const s = r.symbol;
  const explorer = explorerFor(r.chainId);
  const who = explorer ? `[\`${r.deployer}\`](${explorer}/address/${r.deployer})` : `\`${r.deployer}\``;
  const result =
    r.short === 0n
      ? 'Enough'
      : r.ok
        ? `The seed may need up to ${native(r.short)} ${s} more (it checks before sending anything)`
        : `**Short by ${native(r.short)} ${s}**: send at least that to ${who} and run the workflow again`;
  return [
    `### Preflight · chain ${r.chainId} (${r.network})`,
    '',
    '| | |',
    '|---|---|',
    `| Deployer | ${who} |`,
    `| Balance | ${native(r.balance)} ${s} |`,
    `| Gas price | ${r.baseFee !== undefined ? `base fee ${gwei(r.baseFee)}${s}` : 'no base fee'}${r.priorityFee !== undefined ? `, priority fee ${gwei(r.priorityFee)}${s}` : ''}; budgeted at ${gwei(r.gasPrice)}${s} per gas |`,
    `| Deploy | ${r.deploy ? (r.record ? `yes, replacing ${r.record} (FORCE)` : 'yes') : `no: ${r.record} records it`}${r.resumed ? `; resumes ${r.resumed.contracts} contracts of an earlier run` : ''} |`,
    `| Seed | ${r.seed ? 'yes' : 'no'} |`,
    `| Needed | about ${native(r.needed)} ${s} (${((r.gas.deploy + r.gas.seed) / 1_000_000n).toString()} million gas, ${Number(PREFLIGHT_MARGIN_PERCENT) / 100}× margin) |`,
    `| Result | ${result} |`,
    '',
  ].join('\n');
}

async function main(): Promise<void> {
  const config = configFromEnv();
  if (hasFlag(process.argv.slice(2), 'preflight')) {
    const r = await preflight(config, config.seed);
    for (const line of preflightLines(r)) console.log(line);
    const summary = envString('GITHUB_STEP_SUMMARY');
    if (summary !== undefined) appendFileSync(summary, `${preflightMarkdown(r)}\n`);
    const output = envString('GITHUB_OUTPUT');
    if (output !== undefined) appendFileSync(output, `deploy=${r.deploy}\nseed=${r.seed}\n`);
    if (!r.ok) {
      const message =
        `The deployer ${r.deployer} holds ${native(r.balance)} ${r.symbol}; the deploy${r.seed ? ' and the live seed' : ''} need about ` +
        `${native(r.needed)} ${r.symbol} at the current gas price. Send at least ${native(r.short)} ${r.symbol} to ${r.deployer} and run again.`;
      if (envString('GITHUB_ACTIONS') === 'true') console.log(`::error title=Fund the deployer::${message}`);
      throw new Error(message);
    }
    if (r.short > 0n && envString('GITHUB_ACTIONS') === 'true') {
      console.log(`::warning title=Low balance::The live seed may need up to ${native(r.short)} ${r.symbol} more than ${r.deployer} holds; it stops before sending anything if so.`);
    }
    return;
  }
  const outcome = await runDeploy(config);
  const seed = config.seed ?? outcome.core.local;
  if (!seed) {
    console.log(outcome.core.local ? 'SEED=false: not seeding.' : 'Not seeding (set SEED=true, or run `pnpm --filter @tne/contracts seed -- --live`).');
    return;
  }
  const { runSeed } = await import('./seed.js');
  const [coreDoc, cchainDoc] = outcome.documents;
  await runSeed({
    core: outcome.core,
    ...(outcome.cchain ? { cchain: outcome.cchain } : {}),
    documents: { core: coreDoc!, ...(cchainDoc ? { cchain: cchainDoc } : {}) },
    ...(config.deployerKey !== undefined ? { deployerKey: config.deployerKey } : {}),
    live: !(outcome.core.local && (outcome.cchain?.local ?? true)),
  });
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().then(
    () => process.exit(0),
    (error: unknown) => {
      console.error(`deploy: ${error instanceof Error && error.name === 'ScriptTxError' ? error.message : errorSummary(error)}`);
      process.exit(1);
    },
  );
}
