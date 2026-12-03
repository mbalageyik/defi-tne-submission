/**
 * Gateway entry point: `pnpm --filter @tne/gateway start` (or `tsx services/gateway/src/index.ts`).
 *
 * Starts from the deployments file of the RPC's chain and refuses to start, with the fix in the
 * message, when the contracts are not deployed there. On local chains the attestor key defaults to
 * dev account #1 of the public Hardhat test mnemonic (SPEC §9).
 */
import { readFileSync } from 'node:fs';
import { createPublicClient, http, type LocalAccount } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  DeploymentError,
  assertDeploymentLive,
  checkDeploymentLiveness,
  devAccountForChain,
  devAccountIndex,
  isLocalChain,
  isLoopbackOrigin,
  selectDeployment,
  type Deployment,
} from '@tne/sdk';
import { ConfigError, isMainModule, loadDotEnv, readDeploymentDocument } from '../../shared/env.js';
import { createLogger, errorMessage, type Logger } from '../../shared/log.js';
import { Attestor } from './attestor.js';
import { Authenticator, gatewayKeyExpectation, revocationLog } from './auth.js';
import { createPublic, createViemChainView } from './chain.js';
import { defaultTrustMockSpeed, readGatewayEnv, type GatewayEnv } from './config.js';
import { DeliveryLedger } from './delivery.js';
import { Market } from './market.js';
import { Meter } from './metering.js';
import { Prober } from './probes.js';
import { NodeRegistry, Router } from './router.js';
import { createGateway, type Gateway } from './server.js';
import { DataStore, instanceId } from './storage.js';

/** Contracts the gateway reads; startup fails when any of them has no code. */
export const GATEWAY_CONTRACTS = ['CapacityToken', 'CapacityExchange', 'ProviderRegistry', 'DeliveryOracle', 'ComputePriceIndex'] as const;

const VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

export interface StartedGateway {
  readonly gateway: Gateway;
  readonly deployment: Deployment;
  readonly port: number;
  stop(): Promise<void>;
}

/** Resolves the chain and deployment, wires every component and starts listening. */
export async function startGateway(env: GatewayEnv, logger: Logger): Promise<StartedGateway> {
  let rpcChainId: number;
  try {
    rpcChainId = await createPublicClient({ transport: http(env.rpcUrl, { retryCount: 1, timeout: 10_000 }) }).getChainId();
  } catch (error) {
    throw new DeploymentError(`cannot reach the RPC at ${env.rpcUrl}: ${errorMessage(error)}. Start the chain (pnpm dev) or set RPC_URL.`);
  }
  const chainId = env.chainId ?? rpcChainId;
  const deployment = selectDeployment(chainId, readDeploymentDocument(chainId, env.deploymentsFile ? { file: env.deploymentsFile } : {}));
  const client = createPublic(deployment, env.rpcUrl);
  await assertDeploymentLive(client, deployment, GATEWAY_CONTRACTS, env.rpcUrl);

  const local = isLocalChain(chainId);
  let signers: LocalAccount[] = [];
  if (env.attestorEnabled) {
    if (env.attestorKeys.length > 0) signers = env.attestorKeys.map((k) => privateKeyToAccount(k));
    else {
      const dev = devAccountForChain(chainId, devAccountIndex('attestor'));
      if (dev) signers = [dev];
      else logger.warn('no ATTESTOR_KEY: delivery reports will not be signed');
    }
  }
  const chain = createViemChainView({ deployment, rpcUrl: env.rpcUrl, ...(signers[0] ? { submitter: signers[0] } : {}) });
  const instance = instanceId(deployment);
  const store = new DataStore(env.dataDir, instance);
  const ledger = new DeliveryLedger(store);
  ledger.replay();
  const market = new Market(chain);
  await market.refresh(true);
  // API keys must name this gateway (GATEWAY_PUBLIC_URL, else a loopback origin) and chain; keys that name
  // no gateway only on a local devnet without a public URL
  const auth = new Authenticator(chain, market, {
    revokedNonces: env.revokedNonces,
    expect: gatewayKeyExpectation(chainId, env.publicUrls, local && env.publicUrls.length === 0),
    revocations: revocationLog(store),
  });
  const meter = new Meter();
  const registry = new NodeRegistry();
  const router = new Router(registry);
  const probeIntervalSeconds = env.probeIntervalSeconds ?? (local ? 10 : 60);
  const trustMockSpeed = env.trustMockSpeed ?? defaultTrustMockSpeed(chainId, deployment.mode);
  const prober = new Prober({ chain, market, registry, ledger, logger: logger.child('probes'), intervalMs: probeIntervalSeconds * 1000, trustMockSpeed });
  const attestor = new Attestor({
    chain,
    market,
    ledger,
    store,
    logger: logger.child('attestor'),
    signers,
    instance,
    probeIntervalSeconds,
    trustMockSpeed,
    intervalMs: env.attestIntervalSeconds * 1000,
  });
  const gateway = createGateway(
    { chainId, instance, version: VERSION, corsOrigins: env.corsOrigins, probeIntervalSeconds, publicUrls: env.publicUrls },
    { chain, market, auth, meter, registry, router, ledger, prober, attestor, logger },
  );
  if (env.publicUrls.length === 0 && !isLoopbackOrigin(`ws://${env.host.includes(':') ? `[${env.host}]` : env.host}`)) {
    logger.warn('GATEWAY_PUBLIC_URL is not set: only nodes on this machine can log in; set it to the URL remote nodes dial', { host: env.host });
  }
  const { port } = await gateway.listen(env.port, env.host);
  prober.start();
  attestor.start();
  logger.info('gateway listening', {
    url: `http://${env.host}:${port}`,
    chainId,
    network: deployment.network,
    instance,
    data: store.root,
    probeIntervalSeconds,
    attestors: signers.map((s) => s.address).join(',') || 'none',
  });

  // a local chain restarted under us leaves no code at the deployment: stop instead of serving stale state
  const watchdog = setInterval(() => {
    // routing state of series whose window has closed is no longer needed
    void market
      .activeSeries(chain.peekNow())
      .then((active) => router.forget(new Set(active.map((e) => e.id.toString()))))
      .catch((error: unknown) => logger.debug('routing cleanup skipped', { error: errorMessage(error) }));
    void checkDeploymentLiveness(client, deployment, ['CapacityToken'])
      .then((r) => {
        if (!r.ok) {
          logger.error('the deployment is no longer on the chain (was the local chain restarted?); redeploy and restart the gateway', {
            rpcChainId: r.rpcChainId,
          });
          process.exitCode = 1;
          void gateway.close();
          clearInterval(watchdog);
        }
      })
      .catch((error: unknown) => logger.warn('RPC check failed', { error: errorMessage(error) }));
  }, 30_000);
  watchdog.unref();

  return {
    gateway,
    deployment,
    port,
    async stop() {
      clearInterval(watchdog);
      await gateway.close();
    },
  };
}

async function main(): Promise<void> {
  loadDotEnv();
  let env: GatewayEnv;
  try {
    env = readGatewayEnv();
  } catch (error) {
    process.stderr.write(`gateway: ${errorMessage(error)}\n`);
    process.exit(2);
  }
  const logger = createLogger('gateway', { level: env.logLevel });
  let started: StartedGateway;
  try {
    started = await startGateway(env, logger);
  } catch (error) {
    if (error instanceof DeploymentError || error instanceof ConfigError) logger.error(error.message);
    else logger.error('failed to start', { error: errorMessage(error) });
    process.exit(1);
  }
  let stopping = false;
  const shutdown = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    logger.info('shutting down', { signal });
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    void started.stop().then(() => process.exit(process.exitCode ?? 0));
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

if (isMainModule(import.meta.url)) void main();
