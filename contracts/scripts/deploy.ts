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
 */
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import type { Address, Hex } from 'viem';
import { accountSource, at, demoAccounts, IDX, type DemoAccount } from './lib/accounts.js';
import { connect, errorSummary, type ChainContext } from './lib/chain.js';
import { deployAll, type DeployResult, type DeployTarget } from './lib/deployAll.js';
import { networkName, regenerateSdk, toDocument, writeDeployment, writeDeploymentFile, assertWritable } from './lib/deployments.js';
import { argValue, envAddress, envBool, envBytes32, envSeconds, envString, envUrl, loadDotEnv } from './lib/env.js';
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

  // Refuse before spending anything when a record would be overwritten.
  if (config.outDir === undefined) for (const ctx of [core, cchain]) if (ctx) assertWritable(ctx.chainId, ctx.local, config.force);
  for (const ctx of [core, cchain]) {
    if (!ctx) continue;
    const balance = await ctx.publicClient.getBalance({ address: deployer.address });
    if (balance === 0n) throw new Error(`the deployer ${deployer.address} has no gas on chain ${ctx.chainId}; fund it first`);
  }

  log(`Deploying Exchange of AI (${config.mode}) as ${deployer.address}`);
  const target = (ctx: ChainContext): DeployTarget => ({ ctx, wallet: ctx.wallet(deployer.account) });
  const started = Date.now();
  const result = await deployAll(
    { core: target(core), ...(cchain ? { cchain: target(cchain) } : {}) },
    {
      mode: config.mode,
      accounts: {
        attestors: [at(accounts, IDX.attestor).address],
        attestorThreshold: 1,
        consentAuthority: at(accounts, IDX.consentAuthority).address,
        treasury: at(accounts, IDX.treasury).address,
        relayers: [deployer.address],
      },
      indexPeriod: config.indexPeriod,
      reportGrace: config.reportGrace,
      ...(config.settlementToken ? { settlementToken: config.settlementToken } : {}),
      ...(config.teleporterMessenger ? { teleporterMessenger: config.teleporterMessenger } : {}),
      blockchainIDs: {
        ...(config.l1BlockchainID ? { core: config.l1BlockchainID } : {}),
        ...(config.cchainBlockchainID ? { cchain: config.cchainBlockchainID } : {}),
      },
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

async function main(): Promise<void> {
  const config = configFromEnv();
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
