/**
 * Gateway configuration from the environment (documented in services/README.md; the common ones are
 * in the repository's .env.example). Chain-dependent defaults are applied in index.ts once the chain
 * id is known.
 */
import { join } from 'node:path';
import { LOCALHOST_CHAIN_ID, gatewayOrigin } from '@tne/sdk';
import { ConfigError, Env, dataDir } from '../../shared/env.js';
import { parseLogLevel, type LogLevel } from '../../shared/log.js';

export interface GatewayEnv {
  /** GATEWAY_PORT, default 8787. */
  readonly port: number;
  /** GATEWAY_HOST, default 127.0.0.1. */
  readonly host: string;
  /** RPC_URL, default http://127.0.0.1:8545. */
  readonly rpcUrl: string;
  /** CHAIN_ID; when unset the RPC's chain id is used. */
  readonly chainId: number | undefined;
  /** DEPLOYMENTS_FILE: an explicit deployments document. */
  readonly deploymentsFile: string | undefined;
  /** ATTESTOR_KEY: one key or several, comma-separated. Local chains default to dev account #1. */
  readonly attestorKeys: readonly `0x${string}`[];
  /** ATTESTOR_ENABLED (default true): false runs the gateway without signing reports. */
  readonly attestorEnabled: boolean;
  /** PROBE_INTERVAL_SECONDS; default 10 on local chains, 60 elsewhere. */
  readonly probeIntervalSeconds: number | undefined;
  /** ATTEST_INTERVAL_SECONDS, default 5. */
  readonly attestIntervalSeconds: number;
  /** TRUST_MOCK_SPEED; default `defaultTrustMockSpeed` (the local Hardhat chain and local multichain devnets). */
  readonly trustMockSpeed: boolean | undefined;
  /** GATEWAY_CORS_ORIGINS, comma-separated; default any origin. */
  readonly corsOrigins: readonly string[];
  /**
   * GATEWAY_PUBLIC_URL, comma-separated: the URLs nodes and buyers use to reach this gateway (http(s) or
   * ws(s); a reverse proxy's public address). Node logins must name one of them; unset, only nodes on this
   * machine (loopback URLs) can log in.
   */
  readonly publicUrls: readonly string[];
  /** REVOKED_KEY_NONCES: API key nonces to refuse, comma-separated. */
  readonly revokedNonces: readonly string[];
  /** `<TNE_DATA_DIR or <repo>/.tne>/gateway`. */
  readonly dataDir: string;
  /** LOG_LEVEL, default info. */
  readonly logLevel: LogLevel;
}

export function readGatewayEnv(source: Readonly<Record<string, string | undefined>> = process.env, cwd: string = process.cwd()): GatewayEnv {
  const env = new Env(source);
  const nonces = env.list('REVOKED_KEY_NONCES').map((n) => n.toLowerCase());
  for (const n of nonces) if (!/^[0-9a-f]{16,64}$/.test(n)) throw new ConfigError(`REVOKED_KEY_NONCES: ${JSON.stringify(n)} is not a key nonce (16–64 hex characters)`);
  const publicUrls = env.list('GATEWAY_PUBLIC_URL');
  for (const u of publicUrls) {
    try {
      gatewayOrigin(u);
    } catch {
      throw new ConfigError(`GATEWAY_PUBLIC_URL: ${JSON.stringify(u)} is not an http(s):// or ws(s):// URL`);
    }
  }
  let logLevel: LogLevel;
  try {
    logLevel = parseLogLevel(env.get('LOG_LEVEL'));
  } catch (error) {
    throw new ConfigError((error as Error).message);
  }
  return {
    port: env.int('GATEWAY_PORT', 8787, 0, 65_535),
    host: env.str('GATEWAY_HOST', '127.0.0.1'),
    rpcUrl: env.url('RPC_URL', 'http://127.0.0.1:8545', ['http:', 'https:']),
    chainId: env.optionalInt('CHAIN_ID', 1),
    deploymentsFile: env.get('DEPLOYMENTS_FILE'),
    attestorKeys: [...new Set(env.privateKeys('ATTESTOR_KEY'))],
    attestorEnabled: env.bool('ATTESTOR_ENABLED', true),
    probeIntervalSeconds: env.optionalInt('PROBE_INTERVAL_SECONDS', 1, 86_400),
    attestIntervalSeconds: env.int('ATTEST_INTERVAL_SECONDS', 5, 1, 3_600),
    trustMockSpeed: env.get('TRUST_MOCK_SPEED') === undefined ? undefined : env.bool('TRUST_MOCK_SPEED', false),
    corsOrigins: env.list('GATEWAY_CORS_ORIGINS').length > 0 ? env.list('GATEWAY_CORS_ORIGINS') : ['*'],
    publicUrls,
    revokedNonces: nonces,
    dataDir: join(dataDir(source as NodeJS.ProcessEnv, cwd), 'gateway'),
    logLevel,
  };
}

/**
 * Default of TRUST_MOCK_SPEED: whether a node that says its backend is `mock` is judged by the speed
 * it reports. Only on the local Hardhat chain (31337) and on a local multichain devnet: the T&E L1's
 * chain id 202612 is also the local L1's, and a node on a deployed L1 must not pass probes by saying so.
 */
export function defaultTrustMockSpeed(chainId: number, mode: string): boolean {
  return chainId === LOCALHOST_CHAIN_ID || mode === 'multichain-local';
}
