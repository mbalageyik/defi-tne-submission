/**
 * The whole local stack of Exchange of AI in one call: the library behind `pnpm dev`, `pnpm e2e` and
 * the demo recorder.
 *
 *   1. compile the contracts (Hardhat build; a no-op when nothing changed),
 *   2. a Hardhat node per chain: 31337, and in multichain-local mode also the T&E L1 stand-in 202612,
 *   3. deploy and seed with the repository's deploy script (`pnpm --filter @tne/contracts run deploy`)
 *      into <dir>/deployments: the committed deployment records stay untouched,
 *   4. the gateway, the keeper with its time-travel dev server, a provider node (`tne-node serve`) per
 *      seeded provider that sells capacity, the market simulator when the repository has one, and the
 *      web app (Vite dev server, or a production build served by `vite preview`).
 *
 * Every child runs in its own process group and logs to <logDir>/<name>.log; a reaper stops them if
 * this process dies first. start() resolves once every service answers; `failure` settles when one of
 * them stops on its own later, after the stack has stopped the others.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEV_ACCOUNTS, LOCALHOST_CHAIN_ID, TNE_L1_CHAIN_ID, devAccount, parseDeployment, type Deployment, type DevAccountRole } from '@tne/sdk';
import { assertPortsFree, randomPorts, type PortName, type StackPorts } from './ports.js';
import { Reaper, Service, describeExit, type ExitInfo } from './proc.js';
import { localAccounts, localKey, localProviders, rpcMarketReader, sellingProviders, type LocalProvider } from './providers.js';
import { StackError, getJson, httpOk, rpcChainId, serviceError, waitFor } from './ready.js';

export { StackError } from './ready.js';
export { DEFAULT_PORTS, planPorts, PortError, type StackPorts } from './ports.js';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CONTRACTS_DIR = join(REPO_ROOT, 'contracts');
const WEB_DIR = join(REPO_ROOT, 'apps', 'web');
const SERVICES_DIR = join(REPO_ROOT, 'services');
const REAPER_SCRIPT = join(REPO_ROOT, 'scripts', 'lib', 'reaper.ts');
const bin = (pkgDir: string, name: string): string => join(pkgDir, 'node_modules', '.bin', name);

/** The market simulator; started when the file exists (unless `sim: false`). */
export const SIM_SCRIPT = join(SERVICES_DIR, 'keeper', 'src', 'sim.ts');

/** Speed a mock node reports: above the fastest grade floor (G4, 400 tok/s), so every grade it sells passes probes. */
export const MOCK_TOK_PER_SEC = 480;

export type StackMode = 'single' | 'multichain-local';
export type WebMode = 'dev' | 'preview' | 'none';
export type NodeBackend = 'mock' | 'ollama' | 'openai';

export interface StackTimeouts {
  readonly compileMs: number;
  readonly chainMs: number;
  readonly deployMs: number;
  readonly serviceMs: number;
  readonly nodeMs: number;
  readonly webBuildMs: number;
  readonly webMs: number;
}

export const DEFAULT_TIMEOUTS: StackTimeouts = {
  compileMs: 600_000,
  chainMs: 60_000,
  deployMs: 900_000,
  serviceMs: 90_000,
  nodeMs: 90_000,
  webBuildMs: 300_000,
  webMs: 120_000,
};

export interface StackOptions {
  /** Run directory: deployments/, data/ (the services' TNE_DATA_DIR), stack.json and the lock. */
  readonly dir: string;
  /** Log directory (default <dir>/logs). */
  readonly logDir?: string;
  /** 'single' (default): one chain. 'multichain-local': the exchange on the T&E L1 stand-in, ICM relayed by the keeper. */
  readonly mode?: StackMode;
  /** Fixed ports (checked free before anything starts) or 'random' free ports (default). */
  readonly ports?: StackPorts | 'random';
  /** Appended to the error when a fixed port is taken (how to choose others). */
  readonly portHint?: string;
  /** Seed demo data after deploying (default true). */
  readonly seed?: boolean;
  /** Run the market simulator when the repository has one (default true). */
  readonly sim?: boolean;
  /** 'dev' (default): Vite dev server. 'preview': production build served by `vite preview`. 'none'. */
  readonly web?: WebMode;
  /** Output directory of the 'preview' build (default <dir>/web). */
  readonly webOutDir?: string;
  /** Model backend of the provider nodes (default mock). */
  readonly backend?: NodeBackend;
  /** Keeper tick interval in seconds (keeper default 15). */
  readonly keeperIntervalSeconds?: number;
  /** How often to look for seeded providers that started selling and need a node, in seconds (default 20; 0: never). */
  readonly providerScanSeconds?: number;
  /** Compile the contracts first (default true). */
  readonly compile?: boolean;
  /** Base environment of the children (default process.env). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Receives every output line of every child (default: none; the log files always get them). */
  readonly echo?: (service: string, line: string) => void;
  /** Receives progress lines of the stack itself. */
  readonly progress?: (line: string) => void;
  readonly timeouts?: Partial<StackTimeouts>;
  /** Aborting it while start() runs stops what has started and rejects with "interrupted". */
  readonly signal?: AbortSignal;
}

export interface StackUrls {
  /** Chain 31337 (the only chain in single mode; the C-Chain stand-in in multichain-local mode). */
  readonly rpc: string;
  /** Chain 202612, the T&E L1 stand-in (multichain-local mode). */
  readonly l1Rpc?: string;
  /** RPC of the chain that hosts the exchange. */
  readonly coreRpc: string;
  readonly gateway: string;
  /** Where provider nodes connect. */
  readonly gatewayWs: string;
  /** Keeper dev server: POST /dev/advance, GET /dev/time, GET /dev/status. */
  readonly keeper: string;
  readonly web?: string;
}

export interface StackAccount {
  readonly index: number;
  readonly role: DevAccountRole;
  readonly name: string;
  readonly address: `0x${string}`;
}

export interface ServedNode extends LocalProvider {
  /** Name of its log (`<logDir>/<service>.log`). */
  readonly service: string;
}

export interface Stack {
  readonly mode: StackMode;
  readonly dir: string;
  readonly logDir: string;
  readonly ports: StackPorts;
  readonly urls: StackUrls;
  /** Chain id of the exchange (31337 single, 202612 multichain-local). */
  readonly chainId: number;
  /** The exchange chain's deployment. */
  readonly deployment: Deployment;
  /** multichain-local: the C-Chain stand-in's deployment. */
  readonly peerDeployment: Deployment | undefined;
  /** Deployment documents, the exchange chain's first (DEPLOYMENTS_FILE of the services, TNE_DEPLOYMENTS_FILE of the web app). */
  readonly deploymentFiles: readonly string[];
  /** The demo accounts (SPEC §9): local node keys, fictional names. */
  readonly accounts: readonly StackAccount[];
  readonly seeded: boolean;
  readonly backend: NodeBackend;
  /** Whether the market simulator runs. */
  readonly simulator: boolean;
  /** Providers served by a node right now. */
  nodes(): readonly ServedNode[];
  /** The long-running children (service name and process group id), in start order. */
  processes(): readonly { readonly name: string; readonly pid: number }[];
  /** Settles if a service stops on its own after start(); the stack has stopped the rest by then. */
  readonly failure: Promise<StackError>;
  /** Stops every child (idempotent). */
  stop(): Promise<void>;
}

/**
 * Variables a developer's .env (or shell) could set for a testnet that must not leak into the local
 * stack: keys, chains, deployment files, ports, data and deploy parameters. The stack sets each one
 * explicitly, empty when unused (the services and scripts treat empty as unset, and their .env loaders
 * never override a variable that is set).
 */
export const STACK_CONTROLLED_ENV = [
  'DEPLOYER_KEY',
  'ATTESTOR_KEY',
  'KEEPER_KEY',
  'LISTER_KEY',
  'TNE_PROVIDER_KEY',
  'SIM_KEY',
  'RPC_URL',
  'L1_RPC_URL',
  'CCHAIN_RPC_URL',
  'CHAIN_ID',
  'DEPLOYMENTS_FILE',
  'PEER_RPC_URL',
  'PEER_DEPLOYMENTS_FILE',
  'DEPLOY_MODE',
  'SEED',
  'FORCE',
  'SETTLEMENT_TOKEN',
  'TELEPORTER_MESSENGER',
  'CCHAIN_BLOCKCHAIN_ID',
  'L1_BLOCKCHAIN_ID',
  'DEPLOYMENTS_OUT_DIR',
  'INDEX_PERIOD',
  'REPORT_GRACE',
  'GATEWAY_PORT',
  'GATEWAY_HOST',
  'KEEPER_DEV_PORT',
  'KEEPER_INTERVAL_SECONDS',
  'TNE_DATA_DIR',
  'TNE_GATEWAY_URL',
  'TNE_BACKEND',
  'TNE_DEPLOYMENTS_FILE',
  'VITE_DEFAULT_CHAIN_ID',
  'VITE_LOCAL_RPC_URL',
  'VITE_L1_RPC_URL',
  'VITE_GATEWAY_URL',
  'VITE_KEEPER_URL',
  'VITE_SNAPSHOT_RECORD_RPC',
  'VITE_SNAPSHOT_RECORD_HTTP',
] as const;

/**
 * Loads `<repo>/.env` into this process (variables already set win), as the services and scripts do,
 * so the local stack's own settings (TNE_PORT_BASE, NO_COLOR, OLLAMA_URL, …) can live there. Gives the
 * file loaded, if any.
 */
export function loadDotEnv(file: string = join(REPO_ROOT, '.env')): string | undefined {
  if (!existsSync(file)) return undefined;
  process.loadEnvFile(file);
  return file;
}

/** `base` with every stack-controlled variable cleared, then `set` applied. */
export function childEnv(base: Readonly<Record<string, string | undefined>>, set: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined) env[k] = v;
  for (const k of STACK_CONTROLLED_ENV) env[k] = '';
  return { ...env, ...set };
}

/** The web app's build settings for a stack (Vite reads VITE_*; vite.config.ts reads TNE_DEPLOYMENTS_FILE). */
export function webEnv(i: {
  readonly mode: StackMode;
  readonly rpc: string;
  readonly l1Rpc?: string | undefined;
  readonly gateway: string;
  readonly keeper: string;
  readonly deploymentFiles: readonly string[];
}): Record<string, string> {
  return {
    VITE_DEFAULT_CHAIN_ID: String(i.mode === 'multichain-local' ? TNE_L1_CHAIN_ID : LOCALHOST_CHAIN_ID),
    VITE_LOCAL_RPC_URL: i.rpc,
    ...(i.l1Rpc ? { VITE_L1_RPC_URL: i.l1Rpc } : {}),
    VITE_GATEWAY_URL: i.gateway,
    VITE_KEEPER_URL: i.keeper,
    TNE_DEPLOYMENTS_FILE: i.deploymentFiles.join(','),
  };
}

/** The demo accounts of SPEC §9 with their addresses on the local node. */
export function stackAccounts(): readonly StackAccount[] {
  return DEV_ACCOUNTS.map((a) => ({ index: a.index, role: a.role, name: a.name, address: devAccount(a.index).address }));
}

/** The stack runs every service in its own process group (POSIX): Linux and macOS, or WSL on Windows. */
export function assertSupportedPlatform(platform: NodeJS.Platform = process.platform): void {
  if (platform === 'win32') {
    throw new StackError('the local stack runs on Linux and macOS (on Windows, inside WSL): it starts every service in its own process group');
  }
}

// ── the lock: one stack per run directory ────────────────────────────────────────────────

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Takes `<dir>/stack.lock`; throws when a live process holds it. */
export function takeLock(dir: string): string {
  const file = join(dir, 'stack.lock');
  if (existsSync(file)) {
    const pid = Number(readFileSync(file, 'utf8').trim());
    if (Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid && pidAlive(pid)) {
      throw new StackError(`another stack (pid ${pid}) is running in ${dir}: stop it first, or give this one another directory`);
    }
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, `${process.pid}\n`);
  return file;
}

// ── start ──────────────────────────────────────────────────────────────────────────────

interface Running {
  readonly service: Service;
  /** Stop order: higher stops first. */
  readonly tier: number;
  /** An exit with code 0 is a normal end, not a failure (the simulator). */
  readonly mayFinish: boolean;
  /** A step that runs to completion (compile, deploy, web build): its exit is handled where it is awaited. */
  readonly oneShot: boolean;
}

export async function start(options: StackOptions): Promise<Stack> {
  assertSupportedPlatform();
  const mode = options.mode ?? 'single';
  const multichain = mode === 'multichain-local';
  const dir = resolve(options.dir);
  const logDir = resolve(options.logDir ?? join(dir, 'logs'));
  const webMode = options.web ?? 'dev';
  const backend = options.backend ?? 'mock';
  const seed = options.seed ?? true;
  const timeouts: StackTimeouts = { ...DEFAULT_TIMEOUTS, ...options.timeouts };
  const progress = options.progress ?? (() => undefined);
  const baseEnv = options.env ?? process.env;
  const echo = options.echo;

  const running: Running[] = [];
  let reaper: Reaper | undefined;
  let lockFile: string | undefined;
  let starting = true;
  let stopping: Promise<void> | undefined;
  let startupFailure: StackError | undefined;
  let resolveFailure: (e: StackError) => void = () => undefined;
  const failure = new Promise<StackError>((r) => {
    resolveFailure = r;
  });
  let scanTimer: NodeJS.Timeout | undefined;
  const served: ServedNode[] = [];

  const stopAll = (): Promise<void> => {
    stopping ??= (async () => {
      if (scanTimer) clearInterval(scanTimer);
      const tiers = [...new Set(running.map((r) => r.tier))].sort((a, b) => b - a);
      for (const tier of tiers) {
        await Promise.all(
          running
            .filter((r) => r.tier === tier)
            .map(async (r) => {
              await r.service.stop();
              reaper?.forget(r.service.pid);
            }),
        );
      }
      reaper?.release();
      if (lockFile && existsSync(lockFile)) rmSync(lockFile, { force: true });
    })();
    return stopping;
  };

  const onExit = (r: Running, info: ExitInfo): void => {
    if (stopping || r.service.stopRequested || r.oneShot) return;
    if (r.mayFinish && info.code === 0) {
      progress(`${r.service.name} finished`);
      return;
    }
    const error = serviceError(r.service, `${r.service.name} ${describeExit(info)}; stopping the stack`);
    if (starting) {
      startupFailure ??= error;
      return;
    }
    void stopAll().then(() => resolveFailure(error));
  };

  const launch = (name: string, command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, tier: number, mayFinish = false, oneShot = false): Service => {
    const service = new Service({ name, command, args, cwd, env, logDir, echo });
    reaper?.watch(service.pid);
    const r: Running = { service, tier, mayFinish, oneShot };
    running.push(r);
    void service.exited.then((info) => onExit(r, info));
    return service;
  };

  /** Runs a step to completion (compile, deploy, web build); throws naming it when it fails or times out. */
  const runStep = async (what: string, name: string, command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<void> => {
    const service = launch(name, command, args, cwd, env, 9, true, true);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      void service.stop(2_000);
    }, timeoutMs);
    const exit = await service.exited;
    clearTimeout(timer);
    reaper?.forget(service.pid);
    if (startupFailure) throw startupFailure;
    if (timedOut) throw serviceError(service, `${what} timed out after ${Math.round(timeoutMs / 1000)} s`, 30);
    if (exit.code !== 0) throw serviceError(service, `${what} failed (${name} ${describeExit(exit)})`, 30);
  };

  const onAbort = (): void => {
    startupFailure ??= new StackError('interrupted');
    void stopAll();
  };
  if (options.signal?.aborted) throw new StackError('interrupted');
  options.signal?.addEventListener('abort', onAbort, { once: true });

  /** A wait that also fails as soon as any service of the stack has died. */
  const ready = <T>(what: string, probe: () => Promise<T | undefined>, service: Service | undefined, timeoutMs: number): Promise<T> =>
    waitFor(
      what,
      async () => {
        if (startupFailure) throw startupFailure;
        return probe();
      },
      { timeoutMs, ...(service ? { service } : {}), abort: () => startupFailure },
    );

  try {
    lockFile = takeLock(dir);
    mkdirSync(logDir, { recursive: true });

    // ports
    const needed: PortName[] = ['rpc', 'gateway', 'keeper', ...(multichain ? (['l1Rpc'] as const) : []), ...(webMode !== 'none' ? (['web'] as const) : [])];
    let ports: StackPorts;
    if (options.ports === undefined || options.ports === 'random') ports = await randomPorts();
    else {
      ports = options.ports;
      await assertPortsFree(ports, needed, options.portHint ?? 'Stop whatever holds it, or choose other ports.');
    }
    const host = '127.0.0.1';
    const urls: StackUrls = {
      rpc: `http://${host}:${ports.rpc}`,
      ...(multichain ? { l1Rpc: `http://${host}:${ports.l1Rpc}` } : {}),
      coreRpc: multichain ? `http://${host}:${ports.l1Rpc}` : `http://${host}:${ports.rpc}`,
      gateway: `http://${host}:${ports.gateway}`,
      gatewayWs: `ws://${host}:${ports.gateway}/v1/nodes/connect`,
      keeper: `http://${host}:${ports.keeper}`,
      ...(webMode !== 'none' ? { web: `http://${host}:${ports.web}` } : {}),
    };
    const coreChainId = multichain ? TNE_L1_CHAIN_ID : LOCALHOST_CHAIN_ID;

    reaper = new Reaper(REPO_ROOT, REAPER_SCRIPT);

    // 1. compile
    if (options.compile ?? true) {
      progress('compiling the contracts (Hardhat; nothing to do when they are up to date)');
      await runStep('compiling the contracts', 'compile', bin(CONTRACTS_DIR, 'hardhat'), ['build', '--no-tests', '--quiet'], CONTRACTS_DIR, childEnv(baseEnv, {}), timeouts.compileMs);
    }

    // 2. chains
    const chainEnv = childEnv(baseEnv, {});
    const chains = [
      { name: 'chain', port: ports.rpc, chainId: LOCALHOST_CHAIN_ID, url: urls.rpc, extra: [] as string[] },
      ...(multichain ? [{ name: 'chain-l1', port: ports.l1Rpc, chainId: TNE_L1_CHAIN_ID, url: urls.l1Rpc!, extra: ['--chain-id', String(TNE_L1_CHAIN_ID)] }] : []),
    ];
    await Promise.all(
      chains.map(async (c) => {
        const service = launch(c.name, bin(CONTRACTS_DIR, 'hardhat'), ['node', '--port', String(c.port), ...c.extra], CONTRACTS_DIR, chainEnv, 0);
        const started = Date.now();
        await ready(
          `chain ${c.chainId} to answer at ${c.url}`,
          async () => {
            const id = await rpcChainId(c.url).catch(() => undefined);
            if (id === undefined) return undefined;
            if (id !== c.chainId) throw new StackError(`the RPC at ${c.url} serves chain ${id}, not ${c.chainId}`);
            return true;
          },
          service,
          timeouts.chainMs,
        );
        progress(`chain ${c.chainId} ready at ${c.url} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
      }),
    );

    // 3. deploy (+ seed)
    const deploymentsDir = join(dir, 'deployments');
    rmSync(deploymentsDir, { recursive: true, force: true });
    mkdirSync(deploymentsDir, { recursive: true });
    progress(`deploying the contracts${seed ? ' and seeding the demo data' : ''} (${mode})`);
    const deployStarted = Date.now();
    await runStep(
      `the deploy${seed ? ' and seed' : ''}`,
      'deploy',
      'pnpm',
      ['--filter', '@tne/contracts', 'run', 'deploy'],
      REPO_ROOT,
      childEnv(baseEnv, {
        RPC_URL: urls.rpc,
        ...(multichain ? { L1_RPC_URL: urls.l1Rpc! } : {}),
        DEPLOY_MODE: mode,
        SEED: seed ? 'true' : 'false',
        DEPLOYMENTS_OUT_DIR: deploymentsDir,
      }),
      timeouts.deployMs,
    );
    const coreFile = join(deploymentsDir, `${coreChainId}.json`);
    const peerFile = join(deploymentsDir, `${LOCALHOST_CHAIN_ID}.json`);
    const readDoc = (file: string): Deployment => {
      if (!existsSync(file)) throw new StackError(`the deploy wrote no ${file}`, { service: 'deploy', logFile: join(logDir, 'deploy.log') });
      return parseDeployment(JSON.parse(readFileSync(file, 'utf8')) as unknown, file);
    };
    const deployment = readDoc(coreFile);
    const peerDeployment = multichain ? readDoc(peerFile) : undefined;
    const deploymentFiles = multichain ? [coreFile, peerFile] : [coreFile];
    progress(`deployed on chain ${coreChainId}${multichain ? ` and ${LOCALHOST_CHAIN_ID}` : ''} in ${((Date.now() - deployStarted) / 1000).toFixed(1)} s`);

    // 4. services
    const dataDir = join(dir, 'data');
    const chainVars: Record<string, string> = {
      RPC_URL: urls.coreRpc,
      CHAIN_ID: String(coreChainId),
      DEPLOYMENTS_FILE: coreFile,
      TNE_DATA_DIR: dataDir,
      ...(multichain ? { PEER_RPC_URL: urls.rpc, PEER_DEPLOYMENTS_FILE: peerFile } : {}),
    };
    const tsxArgs = (script: string, ...args: string[]): string[] => ['--import', 'tsx', script, ...args];
    const gatewayDir = join(SERVICES_DIR, 'gateway');
    const keeperDir = join(SERVICES_DIR, 'keeper');
    const nodeDir = join(SERVICES_DIR, 'node');

    const gateway = launch(
      'gateway',
      process.execPath,
      tsxArgs('src/index.ts'),
      gatewayDir,
      childEnv(baseEnv, { ...chainVars, GATEWAY_PORT: String(ports.gateway), GATEWAY_HOST: host }),
      2,
    );
    const keeper = launch(
      'keeper',
      process.execPath,
      tsxArgs('src/index.ts', '--time-travel'),
      keeperDir,
      childEnv(baseEnv, {
        ...chainVars,
        KEEPER_DEV_PORT: String(ports.keeper),
        ...(options.keeperIntervalSeconds !== undefined ? { KEEPER_INTERVAL_SECONDS: String(options.keeperIntervalSeconds) } : {}),
      }),
      2,
    );

    const web = webEnv({ mode, rpc: urls.rpc, l1Rpc: urls.l1Rpc, gateway: urls.gateway, keeper: urls.keeper, deploymentFiles });
    const webOutDir = resolve(options.webOutDir ?? join(dir, 'web'));
    const webBuild =
      webMode === 'preview'
        ? (async () => {
            progress('building the web app');
            await runStep(
              'the web build',
              'web-build',
              bin(WEB_DIR, 'vite'),
              ['build', '--outDir', webOutDir, '--emptyOutDir', '--logLevel', 'warn'],
              WEB_DIR,
              childEnv(baseEnv, web),
              timeouts.webBuildMs,
            );
          })()
        : Promise.resolve();

    await Promise.all([
      ready(
        `the gateway to answer ${urls.gateway}/health`,
        async () => {
          const h = await getJson<{ status?: string; chainId?: number }>(`${urls.gateway}/health`).catch(() => undefined);
          return h?.status === 'ok' && h.chainId === coreChainId ? true : undefined;
        },
        gateway,
        timeouts.serviceMs,
      ).then(() => progress(`gateway ready at ${urls.gateway}`)),
      ready(
        `the keeper dev server to answer ${urls.keeper}/health`,
        async () => ((await getJson<{ ok?: boolean }>(`${urls.keeper}/health`).catch(() => undefined))?.ok === true ? true : undefined),
        keeper,
        timeouts.serviceMs,
      ).then(() => progress(`keeper ready (time travel at ${urls.keeper})`)),
      webBuild,
    ]);

    // provider nodes
    const keyring = localAccounts();
    const reader = rpcMarketReader(urls.coreRpc, deployment);
    const devIndexes = new Set(DEV_ACCOUNTS.map((a) => a.index));
    const nodeLaunch = (p: LocalProvider): { readonly args: string[]; readonly env: Record<string, string> } => ({
      args: [
        'serve',
        '--backend',
        backend,
        // the CLI names the SDK's demo accounts itself; other test accounts of the seed come as a key
        ...(devIndexes.has(p.index) ? ['--dev-account', String(p.index)] : []),
        '--gateway',
        urls.gatewayWs,
        ...(backend === 'mock' ? ['--tok-per-sec', String(MOCK_TOK_PER_SEC)] : []),
      ],
      env: devIndexes.has(p.index) ? {} : { TNE_PROVIDER_KEY: localKey(p.index) },
    });
    const connected = async (addresses: readonly string[]): Promise<true | undefined> => {
      const view = await getJson<{ nodes?: { provider?: string }[] }>(`${urls.gateway}/v1/providers`).catch(() => undefined);
      const online = new Set((view?.nodes ?? []).map((n) => (n.provider ?? '').toLowerCase()));
      return addresses.every((a) => online.has(a.toLowerCase())) ? true : undefined;
    };
    const serve = async (providers: readonly LocalProvider[], waitMs: number): Promise<void> => {
      const fresh = providers.filter((p) => !served.some((s) => s.index === p.index));
      if (fresh.length === 0) return;
      const services = fresh.map((p) => {
        const name = `node-${p.index}`;
        const { args, env } = nodeLaunch(p);
        const s = launch(name, process.execPath, tsxArgs('src/cli.ts', ...args), nodeDir, childEnv(baseEnv, { RPC_URL: urls.coreRpc, TNE_DATA_DIR: dataDir, ...env }), 3);
        served.push({ ...p, service: name });
        return s;
      });
      await ready(
        `provider node${fresh.length > 1 ? 's' : ''} ${fresh.map((p) => `#${p.index}`).join(', ')} to connect to the gateway`,
        () => connected(fresh.map((p) => p.address)),
        services.length === 1 ? services[0] : undefined,
        waitMs,
      );
      progress(`provider node${fresh.length > 1 ? 's' : ''} online (${backend}): ${fresh.map((p) => `${p.name} (#${p.index})`).join(', ')}`);
    };
    const sellers = await sellingProviders(reader, await localProviders(reader, keyring));
    if (sellers.length === 0) progress('no provider with a local key sells capacity yet: no provider node started (one starts when one does)');
    await serve(sellers, timeouts.nodeMs);

    // market simulator
    let simulator = false;
    if ((options.sim ?? true) && existsSync(SIM_SCRIPT)) {
      const pkg = JSON.parse(readFileSync(join(keeperDir, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
      const simEnv = childEnv(baseEnv, chainVars);
      const sim = pkg.scripts?.['sim']
        ? launch('sim', 'pnpm', ['--filter', '@tne/keeper', 'run', 'sim'], REPO_ROOT, simEnv, 3, true)
        : launch('sim', process.execPath, tsxArgs('src/sim.ts'), keeperDir, simEnv, 3, true);
      // it has no endpoint: give it a moment to fail on its configuration
      await new Promise((r) => setTimeout(r, 3_000));
      if (startupFailure) throw startupFailure;
      simulator = sim.running;
      progress(simulator ? 'market simulator running (simulated activity by demo accounts)' : 'market simulator finished');
    }

    // web app
    if (webMode !== 'none') {
      const vite = bin(WEB_DIR, 'vite');
      const port = String(ports.web);
      const server =
        webMode === 'dev'
          ? launch('web', vite, ['--port', port, '--strictPort', '--host', host], WEB_DIR, childEnv(baseEnv, web), 1)
          : launch('web', vite, ['preview', '--outDir', webOutDir, '--port', port, '--strictPort', '--host', host], WEB_DIR, childEnv(baseEnv, web), 1);
      await ready(`the web app to answer ${urls.web}/`, () => httpOk(`${urls.web}/`).catch(() => undefined), server, timeouts.webMs);
      progress(`web app ready at ${urls.web}/ (${webMode === 'dev' ? 'Vite dev server' : 'production build'})`);
    }

    if (startupFailure) throw startupFailure;
    starting = false;
    options.signal?.removeEventListener('abort', onAbort);

    const stack: Stack = {
      mode,
      dir,
      logDir,
      ports,
      urls,
      chainId: coreChainId,
      deployment,
      peerDeployment,
      deploymentFiles,
      accounts: stackAccounts(),
      seeded: seed,
      backend,
      simulator,
      nodes: () => [...served],
      processes: () =>
        running.filter((r) => !r.oneShot && r.service.running && r.service.pid !== undefined).map((r) => ({ name: r.service.name, pid: r.service.pid! })),
      failure,
      stop: stopAll,
    };
    const writeState = (): void => writeStackFile(stack);
    writeState();

    // providers with a local key that start selling later (the simulator, a person in the app) get a node too
    const scanSeconds = options.providerScanSeconds ?? 20;
    if (scanSeconds > 0) {
      let scanning = false;
      scanTimer = setInterval(() => {
        if (scanning || stopping) return;
        scanning = true;
        void localProviders(reader, keyring)
          .then((candidates) => sellingProviders(reader, candidates))
          .then(async (now) => {
            const before = served.length;
            await serve(now, timeouts.nodeMs);
            if (served.length !== before) writeState();
          })
          .catch((error: unknown) => progress(`provider scan: ${error instanceof Error ? error.message : String(error)}`))
          .finally(() => {
            scanning = false;
          });
      }, scanSeconds * 1000);
      scanTimer.unref();
    }
    return stack;
  } catch (error) {
    starting = false;
    options.signal?.removeEventListener('abort', onAbort);
    await stopAll();
    throw options.signal?.aborted ? new StackError('interrupted') : error;
  }
}

/** `<dir>/stack.json`: what is running where, for tools (the e2e journeys, the demo recorder). */
export interface StackFile {
  readonly pid: number;
  readonly mode: StackMode;
  readonly chainId: number;
  readonly ports: StackPorts;
  readonly urls: StackUrls;
  readonly deploymentFiles: readonly string[];
  readonly logDir: string;
  readonly seeded: boolean;
  readonly backend: NodeBackend;
  readonly simulator: boolean;
  readonly nodes: readonly { readonly index: number; readonly name: string; readonly address: string }[];
  readonly processes: readonly { readonly name: string; readonly pid: number }[];
}

export const stackFilePath = (dir: string): string => join(dir, 'stack.json');

export function writeStackFile(stack: Stack): void {
  const file: StackFile = {
    pid: process.pid,
    mode: stack.mode,
    chainId: stack.chainId,
    ports: stack.ports,
    urls: stack.urls,
    deploymentFiles: stack.deploymentFiles,
    logDir: stack.logDir,
    seeded: stack.seeded,
    backend: stack.backend,
    simulator: stack.simulator,
    nodes: stack.nodes().map((n) => ({ index: n.index, name: n.name, address: n.address })),
    processes: stack.processes(),
  };
  writeFileSync(stackFilePath(stack.dir), `${JSON.stringify(file, null, 2)}\n`);
}

export function readStackFile(path: string): StackFile {
  return JSON.parse(readFileSync(path, 'utf8')) as StackFile;
}

// ── console output ──────────────────────────────────────────────────────────────────────

const COLORS = [36, 32, 33, 35, 34, 96, 92, 93, 95, 94];

/**
 * A console sink for `echo`: `name │ line`, the name padded and coloured per service when `color` is
 * on; services in `hide` are left to their log files.
 */
export function consoleEcho(options: { readonly write?: (text: string) => void; readonly color?: boolean; readonly hide?: readonly string[]; readonly width?: number } = {}): (service: string, line: string) => void {
  const write = options.write ?? ((text: string) => void process.stdout.write(text));
  const color = options.color ?? false;
  const hide = new Set(options.hide ?? []);
  const width = options.width ?? 9;
  const assigned = new Map<string, number>();
  return (service, line) => {
    if (hide.has(service)) return;
    let c = assigned.get(service);
    if (c === undefined) {
      c = COLORS[assigned.size % COLORS.length]!;
      assigned.set(service, c);
    }
    const name = service.padEnd(width).slice(0, Math.max(width, service.length));
    write(color ? `\u001b[${c}m${name}\u001b[0m \u001b[2m│\u001b[0m ${line}\n` : `${name} │ ${line}\n`);
  };
}
