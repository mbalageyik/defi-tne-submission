/// <reference types="vite/client" />

/** Build-time settings (Vite exposes VITE_* only). Every one is optional; see src/lib/env.ts. */
interface ImportMetaEnv {
  /**
   * Network shown first: 31337 (local devnet), 43113 (Fuji), 202612 (T&E L1, local) or 313370 (Demo
   * snapshot). Unset: the local devnet on the dev server; in a production build, Fuji when the build
   * carries a Fuji deployment, else the Demo snapshot.
   */
  readonly VITE_DEFAULT_CHAIN_ID?: string;
  readonly VITE_LOCAL_RPC_URL?: string;
  readonly VITE_FUJI_RPC_URL?: string;
  readonly VITE_L1_RPC_URL?: string;
  /** Gateway base URL (provisional delivery measurements). Defaults to http://127.0.0.1:8787 on local chains. */
  readonly VITE_GATEWAY_URL?: string;
  /** Keeper dev server (fast-forward on local chains). Defaults to http://127.0.0.1:8788. */
  readonly VITE_KEEPER_URL?: string;
  /** Set together by the snapshot recorder only: its JSON-RPC proxy, and the base of its gateway and keeper proxies. */
  readonly VITE_SNAPSHOT_RECORD_RPC?: string;
  readonly VITE_SNAPSHOT_RECORD_HTTP?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
