/**
 * Build-time configuration from VITE_* variables (.env.example documents them). Parsed by a pure
 * function so tests can feed it any environment; `appEnv` is the parsed build environment.
 */
import { FUJI_CHAIN_ID, LOCALHOST_CHAIN_ID, TNE_L1_CHAIN_ID, isSupportedChainId } from '@tne/sdk';

export interface AppEnv {
  /** Network shown on first visit (until the visitor picks another). */
  readonly defaultChainId: number;
  /** RPC URL per chain id; chains without an entry use their built-in default. */
  readonly rpcUrls: Readonly<Record<number, string>>;
  /** Gateway base URL set at build time, or null (then local chains use DEFAULT_GATEWAY_URL). */
  readonly gatewayUrl: string | null;
  /** Keeper dev server base URL (fast-forward on local chains). */
  readonly keeperUrl: string;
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

/** Parses VITE_* settings. Throws a TypeError naming the variable when one is malformed. */
export function readEnv(env: RawEnv): AppEnv {
  const chainText = text(env, 'VITE_DEFAULT_CHAIN_ID');
  let defaultChainId = LOCALHOST_CHAIN_ID as number;
  if (chainText !== undefined) {
    const id = Number(chainText);
    if (!Number.isSafeInteger(id) || !isSupportedChainId(id)) {
      throw new TypeError(`VITE_DEFAULT_CHAIN_ID must be ${LOCALHOST_CHAIN_ID}, ${FUJI_CHAIN_ID} or ${TNE_L1_CHAIN_ID}, got ${JSON.stringify(chainText)}`);
    }
    defaultChainId = id;
  }
  const rpcUrls: Record<number, string> = {};
  const local = url(env, 'VITE_LOCAL_RPC_URL');
  const fuji = url(env, 'VITE_FUJI_RPC_URL');
  const l1 = url(env, 'VITE_L1_RPC_URL');
  if (local) rpcUrls[LOCALHOST_CHAIN_ID] = local;
  if (fuji) rpcUrls[FUJI_CHAIN_ID] = fuji;
  if (l1) rpcUrls[TNE_L1_CHAIN_ID] = l1;
  return {
    defaultChainId,
    rpcUrls,
    gatewayUrl: url(env, 'VITE_GATEWAY_URL') ?? null,
    keeperUrl: url(env, 'VITE_KEEPER_URL') ?? DEFAULT_KEEPER_URL,
  };
}

/** The gateway to ask on `chainId`: the configured one, else the local default on local chains only. */
export function gatewayUrlFor(env: AppEnv, isLocal: boolean): string | null {
  return env.gatewayUrl ?? (isLocal ? DEFAULT_GATEWAY_URL : null);
}

/** Settings of this build (an empty environment under Node, where import.meta.env does not exist). */
export const appEnv: AppEnv = readEnv((import.meta.env as RawEnv | undefined) ?? {});
