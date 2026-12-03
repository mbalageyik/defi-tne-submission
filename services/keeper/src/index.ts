/**
 * Keeper entry point: `pnpm --filter @tne/keeper start` (add `-- --time-travel` for the local
 * fast-forward endpoint, `-- --once` for a single pass).
 *
 * Starts from the deployments file of the RPC's chain and refuses to start, with the fix in the
 * message, when the contracts are not deployed there. On local chains the keeper and lister keys
 * default to dev account #0 (Ops) of the public Hardhat test mnemonic (SPEC §9); elsewhere KEEPER_KEY
 * is required and listing needs LISTER_KEY.
 */
import { join } from 'node:path';
import { createPublicClient, http, type LocalAccount, type PublicClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  DeploymentError,
  assertDeploymentLive,
  chainForDeployment,
  checkDeploymentLiveness,
  devAccountForChain,
  devAccountIndex,
  isLocalChain,
  keyLabel,
  selectDeployment,
  type Deployment,
} from '@tne/sdk';
import { ConfigError, isMainModule, loadDotEnv, readDeploymentDocument } from '../../shared/env.js';
import { createLogger, errorMessage, type Logger } from '../../shared/log.js';
import { createPublic, createViemCoreChain, createViemMessenger, createViemTimeMachine, type CoreChain } from './chain.js';
import { parseKeeperArgs, readKeeperEnv, USAGE, type KeeperArgs, type KeeperEnv } from './config.js';
import { createDevServer, followChainClock, type DevServer } from './devServer.js';
import { Keeper, type SettleVia, type TickSummary } from './keeper.js';
import { Relay, RelayStore } from './relay.js';
import { arrangeTopology, checkIcmPair, defaultRpcUrl, relayPeerChainId, relayStateName, type ChainEndpoint, type Topology } from './topology.js';

/** Contracts the keeper always uses; startup fails when any of them has no code. */
export const KEEPER_CONTRACTS = ['CapacityToken', 'CapacityExchange', 'ComputePriceIndex', 'DeliveryOracle'] as const;

export interface KeeperRuntime {
  readonly keeper: Keeper;
  readonly core: CoreChain;
  readonly topology: Topology;
  readonly settleVia: SettleVia;
  /** Starts the loop, the dev server (with --time-travel) and the deployment watchdog. */
  start(): Promise<{ readonly devUrl: string | undefined }>;
  stop(): Promise<void>;
}

async function rpcChainId(rpcUrl: string, what: string): Promise<number> {
  try {
    return await createPublicClient({ transport: http(rpcUrl, { retryCount: 1, timeout: 10_000 }) }).getChainId();
  } catch (error) {
    throw new DeploymentError(`cannot reach the ${what} at ${rpcUrl}: ${errorMessage(error)}. Start the chain (pnpm dev) or set ${what === 'RPC' ? 'RPC_URL' : 'PEER_RPC_URL'}.`);
  }
}

/** The messenger named in the deployment's icm section has code on the RPC. */
async function assertMessengerLive(client: PublicClient, deployment: Deployment, rpcUrl: string): Promise<void> {
  await assertDeploymentLive(client, deployment, [], rpcUrl);
  const messenger = deployment.icm?.messenger;
  if (!messenger) throw new DeploymentError(`the chain ${deployment.chainId} deployment has no ICM messenger`);
  const code = await client.getCode({ address: messenger });
  if (!code || code === '0x') {
    throw new DeploymentError(
      `no ICM messenger at ${messenger} on chain ${deployment.chainId} (${rpcUrl}): the deployments file is stale; redeploy with \`pnpm dev\``,
    );
  }
}

/** Resolves the chains, checks the deployment and wires the keeper (nothing runs until start()). */
export async function buildKeeper(env: KeeperEnv, args: KeeperArgs, logger: Logger): Promise<KeeperRuntime> {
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
  const topology = arrangeTopology(primary, peer);
  const coreDeployment = topology.core.deployment;
  if (topology.swapped) {
    logger.info('RPC_URL serves the peer chain of a multichain-local deployment; driving the exchange on its ICM peer', {
      exchangeChainId: coreDeployment.chainId,
      exchangeRpc: topology.core.rpcUrl,
    });
  }

  const opsIndex = devAccountIndex('ops');
  const keeperAccount: LocalAccount | undefined = env.keeperKey ? privateKeyToAccount(env.keeperKey) : devAccountForChain(coreDeployment.chainId, opsIndex);
  if (!keeperAccount) {
    throw new ConfigError(`set KEEPER_KEY: a funded key is required on chain ${coreDeployment.chainId} (${coreDeployment.network}); development keys are used on local chains only`);
  }
  const lister: LocalAccount | undefined = env.listerKey ? privateKeyToAccount(env.listerKey) : devAccountForChain(coreDeployment.chainId, opsIndex);

  const hasUpkeep = coreDeployment.contracts['SettlementKeeper'] !== undefined;
  let settleVia: SettleVia;
  if (env.settleVia === 'auto') settleVia = hasUpkeep ? 'upkeep' : 'direct';
  else if (env.settleVia === 'upkeep' && !hasUpkeep) {
    throw new ConfigError(`KEEPER_SETTLE_VIA=upkeep needs a SettlementKeeper, and the chain ${coreDeployment.chainId} deployment has none`);
  } else settleVia = env.settleVia;

  const core = await createViemCoreChain({ deployment: coreDeployment, rpcUrl: topology.core.rpcUrl, keeper: keeperAccount, lister });
  const required = [
    ...KEEPER_CONTRACTS,
    ...(core.hasUpkeep ? (['SettlementKeeper'] as const) : []),
    ...(core.hasBroadcaster ? (['IndexBroadcaster'] as const) : []),
  ];
  await assertDeploymentLive(core.client, coreDeployment, required, topology.core.rpcUrl);

  if ((await core.client.getBalance({ address: keeperAccount.address })) === 0n) {
    logger.warn('the keeper account has no gas funds: its transactions will fail until it is funded', { keeper: keeperAccount.address });
  }

  let peerClient: PublicClient | undefined;
  if (topology.peer) {
    const p = topology.peer;
    if ((await rpcChainId(p.rpcUrl, 'peer RPC')) !== p.deployment.chainId) {
      throw new DeploymentError(`PEER_RPC_URL ${p.rpcUrl} does not serve chain ${p.deployment.chainId}, the ICM peer of chain ${coreDeployment.chainId}`);
    }
    peerClient = createPublic(chainForDeployment(p.deployment, p.rpcUrl), p.rpcUrl);
    await assertMessengerLive(core.client, coreDeployment, topology.core.rpcUrl);
    await assertMessengerLive(peerClient, p.deployment, p.rpcUrl);
  }

  let relay: Relay | undefined;
  if (topology.peer && env.relay) {
    const p = topology.peer;
    const store = new RelayStore(join(env.dataDir, relayStateName(coreDeployment, p.deployment)), logger);
    relay = new Relay({
      endpoints: [
        createViemMessenger({ deployment: coreDeployment, rpcUrl: topology.core.rpcUrl, relayer: keeperAccount }),
        createViemMessenger({ deployment: p.deployment, rpcUrl: p.rpcUrl, relayer: keeperAccount }),
      ],
      store,
      logger: logger.child('relay'),
    });
    const directions = await relay.init();
    logger.info('relaying ICM messages', { directions: directions.map((d) => `${d.fromChainId}->${d.toChainId}`).join(',') || 'none', state: store.file });
  } else if (topology.peer) {
    logger.info('KEEPER_RELAY=false: ICM messages between the two chains are not relayed');
  }

  const keeper = new Keeper(
    {
      listKeys: env.listKeys,
      listAhead: env.listAhead,
      settleVia,
      upkeepMaxItems: env.upkeepMaxItems,
      maxPublishPerTick: env.maxPublishPerTick,
      maxSettlePerTick: env.maxSettlePerTick,
      broadcast: env.broadcast,
    },
    { core, relay, logger },
  );

  let devServer: DevServer | undefined;
  if (args.timeTravel) {
    const machines = [
      createViemTimeMachine(coreDeployment.chainId, topology.core.rpcUrl),
      ...(topology.peer ? [createViemTimeMachine(topology.peer.deployment.chainId, topology.peer.rpcUrl)] : []),
    ];
    devServer = createDevServer({
      machines,
      keeper,
      chainNow: () => core.now(),
      onAdvanced: followChainClock(core),
      logger: logger.child('dev'),
    });
  } else if (!isLocalChain(coreDeployment.chainId) && env.listAhead > 0 && !env.listerKey) {
    logger.info('no LISTER_KEY: hourly series are not listed on this chain');
  }

  let watchdog: NodeJS.Timeout | undefined;
  return {
    keeper,
    core,
    topology,
    settleVia,
    async start() {
      keeper.start(env.intervalSeconds * 1000);
      const dev = devServer ? await devServer.listen(env.devPort, '127.0.0.1') : undefined;
      logger.info('keeper running', {
        chainId: coreDeployment.chainId,
        network: coreDeployment.network,
        mode: coreDeployment.mode,
        keeper: keeperAccount.address,
        lister: lister?.address ?? 'none',
        listKeys: env.listAhead > 0 ? env.listKeys.map((k) => keyLabel(k.grade, k.region, k.dataClass)).join(',') : 'none',
        listAhead: env.listAhead,
        settleVia,
        intervalSeconds: env.intervalSeconds,
        timeTravel: dev?.url ?? 'off',
      });
      // a local chain restarted under us leaves no code at the deployment: stop instead of acting on stale state
      watchdog = setInterval(() => {
        void checkDeploymentLiveness(core.client, coreDeployment, ['CapacityToken'])
          .then((r) => {
            if (r.ok) return;
            logger.error('the deployment is no longer on the chain (was the local chain restarted?); redeploy and restart the keeper', { rpcChainId: r.rpcChainId });
            process.exitCode = 1;
            clearInterval(watchdog);
            process.kill(process.pid, 'SIGTERM');
          })
          .catch((error: unknown) => logger.warn('RPC check failed', { error: errorMessage(error) }));
      }, 30_000);
      watchdog.unref();
      return { devUrl: dev?.url };
    },
    async stop() {
      if (watchdog) clearInterval(watchdog);
      await keeper.stop();
      await devServer?.close();
    },
  };
}

/** One line per action of a --once pass, then the totals. */
export function formatSummary(s: TickSummary): string[] {
  const lines: string[] = [];
  for (const l of s.listed) lines.push(`listed   series ${l.seriesId} ${l.label} H ${new Date(Number(l.start) * 1000).toISOString()}`);
  for (const p of s.published) lines.push(`published ${p.label} period ${p.period} value ${p.value} flags ${p.flags}`);
  for (const x of s.settled) lines.push(`settled  series ${x.seriesId} seller ${x.seller} (${x.via})`);
  for (const r of s.relay?.delivered ?? []) lines.push(`relayed  ${r.messageID} chain ${r.fromChainId} → ${r.toChainId}`);
  for (const e of s.errors) lines.push(`error    [${e.stage}] ${e.message}`);
  lines.push(
    `done: ${s.listed.length} listed, ${s.published.length} published, ${s.broadcasts} broadcast, ${s.settled.length} settled, ` +
      `${s.relay?.delivered.length ?? 0} relayed, ${s.errors.length} errors${s.more ? ' (more work remains)' : ''}`,
  );
  return lines;
}

async function main(argv: readonly string[]): Promise<void> {
  loadDotEnv();
  let args: KeeperArgs;
  let env: KeeperEnv;
  try {
    args = parseKeeperArgs(argv);
    if (args.help) {
      process.stdout.write(`${USAGE}\n`);
      return;
    }
    env = readKeeperEnv();
  } catch (error) {
    process.stderr.write(`keeper: ${errorMessage(error)}\n`);
    process.exit(2);
  }
  const logger = createLogger('keeper', { level: env.logLevel });
  let runtime: KeeperRuntime;
  try {
    runtime = await buildKeeper(env, args, logger);
  } catch (error) {
    if (error instanceof DeploymentError || error instanceof ConfigError) logger.error(error.message);
    else logger.error('failed to start', { error: errorMessage(error) });
    process.exit(1);
  }

  if (args.once) {
    const summary = await runtime.keeper.runTick();
    for (const line of formatSummary(summary)) process.stdout.write(`${line}\n`);
    await runtime.stop();
    process.exit(summary.errors.length > 0 ? 1 : 0);
  }

  try {
    await runtime.start();
  } catch (error) {
    logger.error('failed to start', { error: errorMessage(error) });
    await runtime.stop();
    process.exit(1);
  }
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
