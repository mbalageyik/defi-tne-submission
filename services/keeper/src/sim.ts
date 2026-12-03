/**
 * Market-activity simulator: `pnpm --filter @tne/keeper sim` (add `-- --once` for a single pass).
 *
 * Keeps the demo market alive: in every index period it makes the fictional demo accounts (SPEC §9)
 * trade each DGT key until the period's point will be SUFFICIENT (enough arm's-length prints from enough
 * unrelated providers and buyers for every concentration limit), at prices on a bounded, seeded random
 * walk inside the 30% outlier band, and keeps resting asks and bids on the next hourly series. It tops
 * the demo accounts up with tUSDC from the faucet and with gas from the Ops account as they need it.
 * Everything it does is simulated activity by demo accounts and is disclosed as such.
 *
 * It follows chain time: it polls the time the next block will carry, so a fast-forward by the keeper's
 * dev server (`POST /dev/advance`) and the wall clock both move it into the next period. What it trades
 * is decided from the chain alone (the prints already recorded in the period, the resting orders), so a
 * restart or a second simulator never trades twice for the same need. The engine is shared with the
 * Fuji keeper's activity step (contracts/scripts/lib/activityRunner.ts).
 *
 * It connects like the keeper (RPC_URL, CHAIN_ID, DEPLOYMENTS_FILE; in multichain-local mode the chain
 * of the exchange) and runs beside it as a separate process; series are listed by the keeper.
 */
import { abis, assertDeploymentLive, chainForDeployment, checkDeploymentLiveness, DeploymentError, isLocalChain, selectDeployment, type Deployment } from '@tne/sdk';
import { createPublicClient, http } from 'viem';
import { accountSource, at, demoAccounts, IDX } from '../../../contracts/scripts/lib/accounts.js';
import { selectMarkets } from '../../../contracts/scripts/lib/activity.js';
import {
  FUJI_ACTIVITY_DEFAULTS,
  MarketActivity,
  SIM_ACTIVITY_DEFAULTS,
  formatActivityPass,
  type ActivityConfig,
  type ActivityPass,
} from '../../../contracts/scripts/lib/activityRunner.js';
import { connect } from '../../../contracts/scripts/lib/chain.js';
import { Protocol } from '../../../contracts/scripts/lib/protocol.js';
import { ConfigError, isMainModule, loadDotEnv, readDeploymentDocument } from '../../shared/env.js';
import { createLogger, errorMessage, type Logger } from '../../shared/log.js';
import { createPublic } from './chain.js';
import { parseSimArgs, readSimEnv, SIM_USAGE, type SimArgs, type SimEnv } from './simConfig.js';
import { arrangeTopology, checkIcmPair, defaultRpcUrl, relayPeerChainId, type ChainEndpoint } from './topology.js';

/** Contracts the simulator uses; startup fails when any of them has no code. */
export const SIM_CONTRACTS = ['USDC', 'ProviderRegistry', 'CapacityToken', 'CapacityExchange', 'ComputePriceIndex'] as const;

/** What the simulator loop needs from the engine (MarketActivity, or a fake in tests). */
export interface SimEngine {
  /** Chain time as the next block will carry it. */
  now(): Promise<bigint>;
  periodLength(): Promise<bigint>;
  pass(): Promise<ActivityPass>;
}

export interface SimulatorOptions {
  /** Chain-time poll interval, ms. */
  readonly intervalMs: number;
  /** A full pass at least this often within a period, ms (catches prints by others that broke a limit). */
  readonly recheckMs: number;
  /** After a pass that left work undone, the next one waits at least this long, ms (default 15 s). */
  readonly retryMs?: number;
  readonly logger: Logger;
  readonly wallNowMs?: () => number;
}

/** A pass left something to do: an action failed or a key was not brought to SUFFICIENT. */
export const passIncomplete = (p: ActivityPass): boolean => p.errors.length > 0 || p.keys.some((k) => !k.reached || k.skipped !== undefined);

/**
 * The loop: polls chain time and runs a pass when the index period changes, when the last pass in the
 * period left work undone (after retryMs), or every recheckMs. Logs one summary line per period (and one
 * more whenever a later pass in the same period trades or fails).
 */
export class Simulator {
  private readonly engine: SimEngine;
  private readonly o: SimulatorOptions;
  private readonly wallNowMs: () => number;
  private lastPeriod: bigint | undefined;
  private lastPassMs = Number.NEGATIVE_INFINITY;
  private lastIncomplete = false;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> | undefined;
  private stopped = false;
  /** Passes run so far, and the last one. */
  passes = 0;
  last: ActivityPass | undefined;

  constructor(engine: SimEngine, options: SimulatorOptions) {
    this.engine = engine;
    this.o = options;
    this.wallNowMs = options.wallNowMs ?? Date.now;
  }

  /** One poll; resolves to the pass it ran, if any. */
  async poll(): Promise<ActivityPass | undefined> {
    const [now, length] = await Promise.all([this.engine.now(), this.engine.periodLength()]);
    const period = now / length;
    const wall = this.wallNowMs();
    const newPeriod = period !== this.lastPeriod;
    const due =
      newPeriod ||
      (this.lastIncomplete && wall - this.lastPassMs >= (this.o.retryMs ?? 15_000)) ||
      wall - this.lastPassMs >= this.o.recheckMs;
    if (!due) return undefined;
    const pass = await this.engine.pass();
    this.passes++;
    this.last = pass;
    this.lastPassMs = this.wallNowMs();
    this.lastIncomplete = passIncomplete(pass);
    const firstOfPeriod = pass.period !== this.lastPeriod;
    this.lastPeriod = pass.period;
    const line = formatActivityPass(pass);
    if (pass.errors.length > 0) {
      this.o.logger.warn(line);
      for (const e of pass.errors) this.o.logger.warn('activity action failed', { period: pass.period, error: e });
    } else if (firstOfPeriod || pass.txs > 0) this.o.logger.info(line);
    else this.o.logger.debug(line);
    return pass;
  }

  /** Polls every intervalMs; after failed polls (an RPC that does not answer) it backs off, up to a minute. */
  start(): void {
    if (this.timer || this.stopped) return;
    let failures = 0;
    const loop = (): void => {
      this.timer = undefined;
      this.running = this.poll()
        .then(
          () => {
            if (failures > 0) this.o.logger.info('simulator recovered', { failedPolls: failures });
            failures = 0;
          },
          (error: unknown) => {
            failures++;
            this.o.logger.error('simulator pass failed', { error: errorMessage(error), failures });
          },
        )
        .finally(() => {
          this.running = undefined;
          const delay = failures === 0 ? this.o.intervalMs : Math.min(60_000, this.o.intervalMs * 2 ** Math.min(failures, 16));
          if (!this.stopped) this.timer = setTimeout(loop, delay);
        });
    };
    this.timer = setTimeout(loop, 0);
  }

  /** Stops the loop and waits for a pass in progress. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await this.running;
  }
}

/** The activity settings of a chain from the environment: the simulator's on local devnets, leaner elsewhere. */
export function simActivityConfig(env: SimEnv, local: boolean): ActivityConfig {
  const base = local ? SIM_ACTIVITY_DEFAULTS : FUJI_ACTIVITY_DEFAULTS;
  const depth = env.depth ?? local;
  return {
    ...base,
    seed: env.seed,
    markets: selectMarkets(env.keys),
    lots: env.lots ?? base.lots,
    depthOrders: depth ? SIM_ACTIVITY_DEFAULTS.depthOrders : 0,
    depthSeries: depth ? SIM_ACTIVITY_DEFAULTS.depthSeries : 0,
  };
}

export interface SimRuntime {
  readonly engine: MarketActivity;
  readonly simulator: Simulator;
  readonly deployment: Deployment;
  readonly rpcUrl: string;
  readonly config: ActivityConfig;
  /** Starts the loop and the deployment watchdog. */
  start(): void;
  stop(): Promise<void>;
}

async function rpcChainId(rpcUrl: string, what: string): Promise<number> {
  try {
    return await createPublicClient({ transport: http(rpcUrl, { retryCount: 1, timeout: 10_000 }) }).getChainId();
  } catch (error) {
    throw new DeploymentError(`cannot reach the ${what} at ${rpcUrl}: ${errorMessage(error)}. Start the chain (pnpm dev) or set ${what === 'RPC' ? 'RPC_URL' : 'PEER_RPC_URL'}.`);
  }
}

/** Resolves the exchange's chain, checks the deployment and the demo accounts, and wires the engine. */
export async function buildSimulator(env: SimEnv, logger: Logger): Promise<SimRuntime> {
  const chainId = env.chainId ?? (await rpcChainId(env.rpcUrl, 'RPC'));
  const primary: ChainEndpoint = {
    deployment: selectDeployment(chainId, readDeploymentDocument(chainId, env.deploymentsFile ? { file: env.deploymentsFile } : {})),
    rpcUrl: env.rpcUrl,
  };
  let peer: ChainEndpoint | undefined;
  const peerChainId = relayPeerChainId(primary.deployment);
  if (peerChainId !== undefined) {
    const peerRpcUrl = env.peerRpcUrl ?? defaultRpcUrl(peerChainId);
    if (!peerRpcUrl) throw new ConfigError(`set PEER_RPC_URL: the RPC of chain ${peerChainId}, the ICM peer of chain ${chainId}`);
    const peerDeployment = selectDeployment(
      peerChainId,
      readDeploymentDocument(peerChainId, env.peerDeploymentsFile ? { file: env.peerDeploymentsFile, variable: 'PEER_DEPLOYMENTS_FILE' } : {}),
    );
    checkIcmPair(primary.deployment, peerDeployment);
    peer = { deployment: peerDeployment, rpcUrl: peerRpcUrl };
  }
  const { core, swapped } = arrangeTopology(primary, peer);
  const deployment = core.deployment;
  if (swapped) logger.info('RPC_URL serves the peer chain of a multichain-local deployment; trading on the chain of the exchange', { chainId: deployment.chainId, rpc: core.rpcUrl });

  const probe = createPublic(chainForDeployment(deployment, core.rpcUrl), core.rpcUrl);
  await assertDeploymentLive(probe, deployment, [...SIM_CONTRACTS], core.rpcUrl);
  const ctx = await connect(core.rpcUrl);
  if (ctx.chainId !== deployment.chainId) throw new DeploymentError(`${core.rpcUrl} serves chain ${ctx.chainId}, not ${deployment.chainId}`);

  let accounts;
  try {
    accounts = demoAccounts(accountSource(isLocalChain(deployment.chainId), env.rootKey));
  } catch (error) {
    throw new ConfigError(`${errorMessage(error).replace('DEPLOYER_KEY is required', 'SIM_KEY (or DEPLOYER_KEY) is required')}`);
  }
  const ops = at(accounts, IDX.ops);
  if (deployment.accounts.ops && deployment.accounts.ops.toLowerCase() !== ops.address.toLowerCase()) {
    logger.warn(
      `the demo accounts derive from ${env.rootKeyVariable ?? 'the test mnemonic'}, whose Ops account ${ops.address} is not the deployment's Ops ${deployment.accounts.ops}: ` +
        'its providers are probably not registered here, so keys without eligible sellers are skipped',
    );
  }
  const config = simActivityConfig(env, ctx.local);
  const protocol = new Protocol(ctx, deployment, { abis: (name) => abis[name] });
  const engine = new MarketActivity(protocol, accounts, config, (line) => logger.info(line));
  const intervalMs = (env.intervalSeconds ?? (ctx.local ? 3 : 30)) * 1000;
  const simulator = new Simulator(engine, { intervalMs, recheckMs: env.recheckSeconds * 1000, logger });

  let watchdog: NodeJS.Timeout | undefined;
  return {
    engine,
    simulator,
    deployment,
    rpcUrl: core.rpcUrl,
    config,
    start() {
      simulator.start();
      logger.info('simulator running (simulated activity by demo accounts)', {
        chainId: deployment.chainId,
        network: deployment.network,
        keys: config.markets.map((m) => m.label).join(','),
        lots: config.lots,
        seed: config.seed,
        depth: config.depthOrders > 0,
        accounts: env.rootKeyVariable ?? 'test mnemonic',
        intervalSeconds: intervalMs / 1000,
      });
      // a local chain restarted under us leaves no code at the deployment: stop instead of trading on stale state
      watchdog = setInterval(() => {
        void checkDeploymentLiveness(probe, deployment, ['CapacityExchange'])
          .then((r) => {
            if (r.ok) return;
            logger.error('the deployment is no longer on the chain (was the local chain restarted?); redeploy and restart the simulator', { rpcChainId: r.rpcChainId });
            process.exitCode = 1;
            clearInterval(watchdog);
            process.kill(process.pid, 'SIGTERM');
          })
          .catch((error: unknown) => logger.warn('RPC check failed', { error: errorMessage(error) }));
      }, 30_000);
      watchdog.unref();
    },
    async stop() {
      if (watchdog) clearInterval(watchdog);
      await simulator.stop();
    },
  };
}

async function main(argv: readonly string[]): Promise<void> {
  loadDotEnv();
  let args: SimArgs;
  let env: SimEnv;
  try {
    args = parseSimArgs(argv);
    if (args.help) {
      process.stdout.write(`${SIM_USAGE}\n`);
      return;
    }
    env = readSimEnv();
  } catch (error) {
    process.stderr.write(`sim: ${errorMessage(error)}\n`);
    process.exit(2);
  }
  const logger = createLogger('sim', { level: env.logLevel });
  let runtime: SimRuntime;
  try {
    runtime = await buildSimulator(env, logger);
  } catch (error) {
    if (error instanceof ConfigError) {
      logger.error(error.message);
      process.exit(2);
    }
    if (error instanceof DeploymentError) logger.error(error.message);
    else logger.error('failed to start', { error: errorMessage(error) });
    process.exit(1);
  }

  if (args.once) {
    let pass: ActivityPass;
    try {
      pass = await runtime.engine.pass();
    } catch (error) {
      logger.error('pass failed', { error: errorMessage(error) });
      process.exit(1);
    }
    process.stdout.write(`${formatActivityPass(pass)}\n`);
    for (const e of pass.errors) process.stdout.write(`error    ${e}\n`);
    process.exit(pass.errors.length > 0 ? 1 : 0);
  }

  runtime.start();
  let stopping = false;
  const shutdown = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    logger.info('shutting down', { signal });
    const force = setTimeout(() => process.exit(1), 15_000);
    force.unref();
    void runtime.stop().then(() => process.exit(process.exitCode ?? 0));
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

if (isMainModule(import.meta.url)) void main(process.argv.slice(2));
