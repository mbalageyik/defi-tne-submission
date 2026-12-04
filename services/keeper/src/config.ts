/**
 * Keeper configuration: command-line flags and environment variables (documented in
 * services/README.md; the common ones are in the repository's .env.example). Chain-dependent
 * defaults (the development keys of local chains) are applied in index.ts once the chain is known.
 */
import { join } from 'node:path';
import { parseKeyLabel, type KeyTerms } from '@tne/sdk';
import { ConfigError, Env, dataDir } from '../../shared/env.js';
import { parseLogLevel, type LogLevel } from '../../shared/log.js';

/** Index keys whose hourly series the keeper keeps listed by default: the SPEC §9 demo keys. */
export const DEFAULT_LIST_KEYS = ['DGT.G1.USE.D2', 'DGT.G2.EUW.D2', 'DGT.G3.EUW.D1', 'DGT.G4.EUW.D0'] as const;

export const SETTLE_MODES = ['auto', 'direct', 'upkeep'] as const;
export type SettleMode = (typeof SETTLE_MODES)[number];

export interface KeeperEnv {
  /** RPC_URL, default http://127.0.0.1:8545. */
  readonly rpcUrl: string;
  /** CHAIN_ID; when unset the RPC's chain id is used. */
  readonly chainId: number | undefined;
  /** DEPLOYMENTS_FILE: an explicit deployments document for the RPC's chain. */
  readonly deploymentsFile: string | undefined;
  /** PEER_RPC_URL: the other chain of a multichain-local deployment (default: its local RPC). */
  readonly peerRpcUrl: string | undefined;
  /** PEER_DEPLOYMENTS_FILE: an explicit deployments document for the peer chain. */
  readonly peerDeploymentsFile: string | undefined;
  /** KEEPER_KEY: sends publish, settle, upkeep, broadcast and ICM deliveries. Local chains default to dev account #0. */
  readonly keeperKey: `0x${string}` | undefined;
  /** LISTER_KEY: lists hourly series (needs LISTER_ROLE). Local chains default to dev account #0 (Ops). */
  readonly listerKey: `0x${string}` | undefined;
  /** KEEPER_INTERVAL_SECONDS, default 15. */
  readonly intervalSeconds: number;
  /** KEEPER_LIST_KEYS: index key labels whose hourly series are kept listed (default: the SPEC §9 keys). */
  readonly listKeys: readonly KeyTerms[];
  /** KEEPER_LIST_AHEAD: hourly series kept listed ahead per key, default 3; 0 disables listing. */
  readonly listAhead: number;
  /** KEEPER_SETTLE_VIA: auto (SettlementKeeper when deployed), direct (settleSeller) or upkeep. */
  readonly settleVia: SettleMode;
  /** KEEPER_UPKEEP_MAX_ITEMS: pairs per checkUpkeep / performUpkeep, default 20. */
  readonly upkeepMaxItems: number;
  /** KEEPER_MAX_PUBLISH_PER_TICK, default 200. */
  readonly maxPublishPerTick: number;
  /** KEEPER_MAX_SETTLE_PER_TICK, default 100. */
  readonly maxSettlePerTick: number;
  /** KEEPER_RELAY (default true): relay ICM messages in multichain-local mode. */
  readonly relay: boolean;
  /** KEEPER_BROADCAST (default true): call IndexBroadcaster.broadcast after each publish when deployed. */
  readonly broadcast: boolean;
  /** KEEPER_DEV_PORT: port of the --time-travel endpoint, default 8788 (always on 127.0.0.1). */
  readonly devPort: number;
  /** `<TNE_DATA_DIR or <repo>/.tne>/keeper`. */
  readonly dataDir: string;
  /** LOG_LEVEL, default info. */
  readonly logLevel: LogLevel;
}

export function readKeeperEnv(source: Readonly<Record<string, string | undefined>> = process.env, cwd: string = process.cwd()): KeeperEnv {
  const env = new Env(source);
  let logLevel: LogLevel;
  try {
    logLevel = parseLogLevel(env.get('LOG_LEVEL'));
  } catch (error) {
    throw new ConfigError((error as Error).message);
  }
  const labels = env.list('KEEPER_LIST_KEYS');
  const listKeys = (labels.length > 0 ? labels : [...DEFAULT_LIST_KEYS]).map((label) => {
    try {
      return parseKeyLabel(label);
    } catch {
      throw new ConfigError(`KEEPER_LIST_KEYS: ${JSON.stringify(label)} is not a DGT index key label such as DGT.G2.EUW.D2`);
    }
  });
  const unique = new Map(listKeys.map((k) => [`${k.grade}.${k.region}.${k.dataClass}`, k]));
  return {
    rpcUrl: env.url('RPC_URL', 'http://127.0.0.1:8545', ['http:', 'https:']),
    chainId: env.optionalInt('CHAIN_ID', 1),
    deploymentsFile: env.get('DEPLOYMENTS_FILE'),
    peerRpcUrl: env.get('PEER_RPC_URL') === undefined ? undefined : env.url('PEER_RPC_URL', '', ['http:', 'https:']),
    peerDeploymentsFile: env.get('PEER_DEPLOYMENTS_FILE'),
    keeperKey: env.privateKey('KEEPER_KEY'),
    listerKey: env.privateKey('LISTER_KEY'),
    intervalSeconds: env.int('KEEPER_INTERVAL_SECONDS', 15, 1, 3_600),
    listKeys: [...unique.values()],
    listAhead: env.int('KEEPER_LIST_AHEAD', 3, 0, 168),
    settleVia: env.oneOf('KEEPER_SETTLE_VIA', SETTLE_MODES, 'auto'),
    upkeepMaxItems: env.int('KEEPER_UPKEEP_MAX_ITEMS', 20, 1, 500),
    maxPublishPerTick: env.int('KEEPER_MAX_PUBLISH_PER_TICK', 200, 1, 100_000),
    maxSettlePerTick: env.int('KEEPER_MAX_SETTLE_PER_TICK', 100, 1, 100_000),
    relay: env.bool('KEEPER_RELAY', true),
    broadcast: env.bool('KEEPER_BROADCAST', true),
    devPort: env.int('KEEPER_DEV_PORT', 8788, 0, 65_535),
    dataDir: join(dataDir(source as NodeJS.ProcessEnv, cwd), 'keeper'),
    logLevel,
  };
}

export interface KeeperArgs {
  /** --time-travel: serve POST /dev/advance and GET /dev/time on 127.0.0.1 (local chains only). */
  readonly timeTravel: boolean;
  /** --once: run one tick, print what it did and exit (non-zero when a stage failed). */
  readonly once: boolean;
  readonly help: boolean;
}

export const USAGE = `Usage: keeper [--time-travel] [--once]

Keeps hourly series listed, publishes ended index periods, settles sellers of ended series and,
in multichain-local mode, relays ICM messages between the two local chains.

Options:
  --time-travel   serve the local fast-forward endpoint on http://127.0.0.1:$KEEPER_DEV_PORT (default 8788):
                  POST /dev/advance {"seconds": n}, GET /dev/time, GET /dev/status (local chains only)
  --once          run one pass and exit (status 1 when a stage failed)
  -h, --help      show this help

Configuration comes from the environment (and <repo>/.env); see services/README.md.`;

/** Parses the keeper's command-line flags (without node and the script path). */
export function parseKeeperArgs(argv: readonly string[]): KeeperArgs {
  let timeTravel = false;
  let once = false;
  let help = false;
  for (const arg of argv) {
    if (arg === '--time-travel') timeTravel = true;
    else if (arg === '--once') once = true;
    else if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--') continue;
    else throw new ConfigError(`unknown argument ${JSON.stringify(arg)}; run with --help`);
  }
  return { timeTravel, once, help };
}
