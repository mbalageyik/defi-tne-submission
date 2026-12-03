/**
 * Build-time configuration from VITE_* variables (.env.example documents them). Parsed by a pure
 * function so tests can feed it any environment; `appEnv` is the parsed build environment.
 */
import { FUJI_CHAIN_ID, LOCALHOST_CHAIN_ID, TNE_L1_CHAIN_ID, isSupportedChainId, listDeploymentChains, listDeployments } from '@tne/sdk';
import { SNAPSHOT_CHAIN_ID } from './snapshotReplay.js';

export interface AppEnv {
  /**
   * Network shown on first visit (until the visitor picks another): VITE_DEFAULT_CHAIN_ID, else the local
   * devnet on the dev server, else null in a production build: Fuji when the build carries a Fuji
   * deployment, otherwise the Demo snapshot (lib/snapshot.ts defaultNetwork).
   */
  readonly defaultChainId: number | null;
  /** RPC URL per chain id; chains without an entry use their built-in default. */
  readonly rpcUrls: Readonly<Record<number, string>>;
  /** Gateway base URL set at build time, or null (then local chains use DEFAULT_GATEWAY_URL). */
  readonly gatewayUrl: string | null;
  /** Keeper dev server base URL (fast-forward on local chains). */
  readonly keeperUrl: string;
  /**
   * Recording builds only (apps/web/scripts/record-snapshot.ts): the Demo snapshot reads through the
   * recorder's JSON-RPC proxy (`rpc`) and its gateway and keeper proxies under `http` (URLs, or paths on
   * the page's own origin), instead of replaying.
   */
  readonly snapshotRecord: { readonly rpc: string; readonly http: string } | null;
}

export const DEFAULT_GATEWAY_URL = 'http://127.0.0.1:8787';
export const DEFAULT_KEEPER_URL = 'http://127.0.0.1:8788';

type RawEnv = Readonly<Record<string, string | boolean | undefined>>;

const text = (env: RawEnv, name: string): string | undefined => {
  const v = env[name];
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
};

const url = (env: RawEnv, name: string): string | undefined => {
  const v = text(env, name);
  if (v === undefined) return undefined;
  if (!/^https?:\/\/[^\s]+$/.test(v)) throw new TypeError(`${name} must be an http(s) URL, got ${JSON.stringify(v)}`);
  return v.replace(/\/+$/, '');
};

/** Chains a bundled deployment record describes (our Avalanche L1): they are networks of the app too. */
const describedChainIds = (): readonly number[] => listDeploymentChains(listDeployments()).map((c) => c.id);

/** `VITE_RPC_URL_<chainId>`: the RPC of any one chain, e.g. a new node of our Avalanche L1. */
const RPC_URL_VAR = /^VITE_RPC_URL_(\d+)$/;

/**
 * Parses VITE_* settings. Throws a TypeError naming the variable when one is malformed. `described` are
 * the chain ids deployment records add (default: this build's), which VITE_DEFAULT_CHAIN_ID may name too.
 */
export function readEnv(env: RawEnv, described: readonly number[] = describedChainIds()): AppEnv {
  const chainText = text(env, 'VITE_DEFAULT_CHAIN_ID');
  // Unset: a production (static) build follows the default-network rule; the dev server and tests start on the local devnet.
  let defaultChainId: number | null = env['PROD'] === true ? null : LOCALHOST_CHAIN_ID;
  if (chainText !== undefined) {
    const id = Number(chainText);
    if (!Number.isSafeInteger(id) || !(isSupportedChainId(id) || id === SNAPSHOT_CHAIN_ID || described.includes(id))) {
      const more = described.length > 0 ? `, ${described.join(', ')}` : '';
      throw new TypeError(
        `VITE_DEFAULT_CHAIN_ID must be ${LOCALHOST_CHAIN_ID}, ${FUJI_CHAIN_ID}, ${TNE_L1_CHAIN_ID}${more} or ${SNAPSHOT_CHAIN_ID} (Demo snapshot), got ${JSON.stringify(chainText)}`,
      );
    }
    defaultChainId = id;
  }
  // The recorder serves the app and its proxies from one origin per browser context: absolute paths are allowed here.
  const recordUrl = (name: string): string | undefined => {
    const v = text(env, name);
    return v !== undefined && /^\/[^\s]*$/.test(v) ? v.replace(/\/+$/, '') : url(env, name);
  };
  const recordRpc = recordUrl('VITE_SNAPSHOT_RECORD_RPC');
  const recordHttp = recordUrl('VITE_SNAPSHOT_RECORD_HTTP');
  if ((recordRpc === undefined) !== (recordHttp === undefined)) {
    throw new TypeError('VITE_SNAPSHOT_RECORD_RPC and VITE_SNAPSHOT_RECORD_HTTP are set together (the snapshot recorder sets both)');
  }
  const rpcUrls: Record<number, string> = {};
  const local = url(env, 'VITE_LOCAL_RPC_URL');
  const fuji = url(env, 'VITE_FUJI_RPC_URL');
  const l1 = url(env, 'VITE_L1_RPC_URL');
  if (local) rpcUrls[LOCALHOST_CHAIN_ID] = local;
  if (fuji) rpcUrls[FUJI_CHAIN_ID] = fuji;
  if (l1) rpcUrls[TNE_L1_CHAIN_ID] = l1;
  for (const name of Object.keys(env).sort()) {
    const m = RPC_URL_VAR.exec(name);
    const u = m ? url(env, name) : undefined;
    if (m && u) rpcUrls[Number(m[1])] = u;
  }
  return {
    defaultChainId,
    rpcUrls,
    gatewayUrl: url(env, 'VITE_GATEWAY_URL') ?? null,
    keeperUrl: url(env, 'VITE_KEEPER_URL') ?? DEFAULT_KEEPER_URL,
    snapshotRecord: recordRpc && recordHttp ? { rpc: recordRpc, http: recordHttp } : null,
  };
}

/** The gateway to ask on `chainId`: the configured one, else the local default on local chains only. */
export function gatewayUrlFor(env: AppEnv, isLocal: boolean): string | null {
  return env.gatewayUrl ?? (isLocal ? DEFAULT_GATEWAY_URL : null);
}

/** Settings of this build (an empty environment under Node, where import.meta.env does not exist). */
export const appEnv: AppEnv = readEnv((import.meta.env as RawEnv | undefined) ?? {});
