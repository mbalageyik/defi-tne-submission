/**
 * Configuration of the market-activity simulator (`pnpm --filter @tne/keeper sim`): command-line flags
 * and environment variables (documented in services/README.md, "Simulator"). It connects like the
 * keeper (RPC_URL, CHAIN_ID, DEPLOYMENTS_FILE, PEER_RPC_URL) and acts as the SPEC §9 demo accounts:
 * the public test mnemonic on local devnets, keys derived from SIM_KEY (else DEPLOYER_KEY) elsewhere.
 */
import { ConfigError, Env } from '../../shared/env.js';
import { parseLogLevel, type LogLevel } from '../../shared/log.js';
import { ACTIVITY_MARKETS } from '../../../contracts/scripts/lib/activity.js';

export interface SimEnv {
  /** RPC_URL, default http://127.0.0.1:8545. */
  readonly rpcUrl: string;
  /** CHAIN_ID; when unset the RPC's chain id is used. */
  readonly chainId: number | undefined;
  /** DEPLOYMENTS_FILE: an explicit deployments document for the RPC's chain. */
  readonly deploymentsFile: string | undefined;
  /** PEER_RPC_URL / PEER_DEPLOYMENTS_FILE: the other chain of a multichain-local deployment. */
  readonly peerRpcUrl: string | undefined;
  readonly peerDeploymentsFile: string | undefined;
  /** SIM_KEY, else DEPLOYER_KEY: the key the demo accounts derive from (required off local devnets). */
  readonly rootKey: `0x${string}` | undefined;
  /** Which variable gave rootKey. */
  readonly rootKeyVariable: 'SIM_KEY' | 'DEPLOYER_KEY' | undefined;
  /** SIM_SEED: seed of the price walk, lot sizes and participant order (default "tne-demo"). */
  readonly seed: string;
  /** SIM_KEYS: the DGT index keys to keep active (default all four). */
  readonly keys: readonly string[];
  /** SIM_LOTS: lots per trade (default 2 on local devnets, 1 elsewhere). */
  readonly lots: bigint | undefined;
  /** SIM_INTERVAL_SECONDS: how often chain time is polled (default 3 on local devnets, 30 elsewhere). */
  readonly intervalSeconds: number | undefined;
  /** SIM_RECHECK_SECONDS: a full pass at least this often within a period (default 60). */
  readonly recheckSeconds: number;
  /** SIM_DEPTH: resting asks and bids on the next hourly series (default true on local devnets). */
  readonly depth: boolean | undefined;
  /** LOG_LEVEL, default info. */
  readonly logLevel: LogLevel;
}

export function readSimEnv(source: Readonly<Record<string, string | undefined>> = process.env): SimEnv {
  const env = new Env(source);
  let logLevel: LogLevel;
  try {
    logLevel = parseLogLevel(env.get('LOG_LEVEL'));
  } catch (error) {
    throw new ConfigError((error as Error).message);
  }
  const keys = env.list('SIM_KEYS');
  for (const k of keys) {
    if (!ACTIVITY_MARKETS.some((m) => m.label === k)) {
      throw new ConfigError(`SIM_KEYS: ${JSON.stringify(k)} is not one of ${ACTIVITY_MARKETS.map((m) => m.label).join(', ')}`);
    }
  }
  const simKey = env.privateKey('SIM_KEY');
  const deployerKey = simKey === undefined ? env.privateKey('DEPLOYER_KEY') : undefined;
  const lots = env.get('SIM_LOTS') === undefined ? undefined : BigInt(env.int('SIM_LOTS', 1, 1, 1_000));
  const intervalSeconds = env.get('SIM_INTERVAL_SECONDS') === undefined ? undefined : env.int('SIM_INTERVAL_SECONDS', 3, 1, 3_600);
  return {
    rpcUrl: env.url('RPC_URL', 'http://127.0.0.1:8545', ['http:', 'https:']),
    chainId: env.optionalInt('CHAIN_ID', 1),
    deploymentsFile: env.get('DEPLOYMENTS_FILE'),
    peerRpcUrl: env.get('PEER_RPC_URL') === undefined ? undefined : env.url('PEER_RPC_URL', '', ['http:', 'https:']),
    peerDeploymentsFile: env.get('PEER_DEPLOYMENTS_FILE'),
    rootKey: simKey ?? deployerKey,
    rootKeyVariable: simKey !== undefined ? 'SIM_KEY' : deployerKey !== undefined ? 'DEPLOYER_KEY' : undefined,
    seed: env.str('SIM_SEED', 'tne-demo'),
    keys: [...new Set(keys)],
    lots,
    intervalSeconds,
    recheckSeconds: env.int('SIM_RECHECK_SECONDS', 60, 5, 86_400),
    depth: env.get('SIM_DEPTH') === undefined ? undefined : env.bool('SIM_DEPTH', true),
    logLevel,
  };
}

export interface SimArgs {
  /** --once: one pass, print its summary, exit. */
  readonly once: boolean;
  readonly help: boolean;
}

export const SIM_USAGE = `Usage: sim [--once]

Market-activity simulator for the demo deployments: in every index period, the fictional demo accounts
(SPEC §9) trade each DGT key until its point is SUFFICIENT, at prices on a seeded random walk, and keep
resting asks and bids on the next hourly series. All of it is simulated activity and is labelled so.

Options:
  --once       run one pass, print its summary and exit (status 1 when an action failed)
  -h, --help   show this help

Configuration comes from the environment (and <repo>/.env): RPC_URL, CHAIN_ID, DEPLOYMENTS_FILE,
SIM_KEY (or DEPLOYER_KEY) off local devnets, SIM_SEED, SIM_KEYS, SIM_LOTS, SIM_INTERVAL_SECONDS,
SIM_RECHECK_SECONDS, SIM_DEPTH, LOG_LEVEL; see services/README.md.`;

export function parseSimArgs(argv: readonly string[]): SimArgs {
  let once = false;
  let help = false;
  for (const arg of argv) {
    if (arg === '--once') once = true;
    else if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--') continue;
    else throw new ConfigError(`unknown argument ${JSON.stringify(arg)}; run with --help`);
  }
  return { once, help };
}
