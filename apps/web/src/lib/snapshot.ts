/**
 * The Demo snapshot network: a recording of a seeded local run of these contracts (public/snapshot/,
 * written by `pnpm --filter @tne/web snapshot`), offered next to Fuji and the local devnet so the
 * static site shows a full market with no chain, gateway or keeper behind it.
 *
 *  - Reads: a custom EIP-1193 transport answers from rpc.json.gz (lib/snapshotReplay.ts); the gateway's
 *    GETs come from http.json through `snapshot://` URLs, which a fetch shim answers in the page.
 *  - Time: the app's clock for the snapshot is frozen at the recorded chain time, so every query that
 *    depends on "now" asks exactly what was recorded.
 *  - Writes: refused everywhere with SNAPSHOT_READ_ONLY; "Act as" becomes "View as" (read-only).
 *  - It has its own chain id (SNAPSHOT_CHAIN_ID), so it never shares state with the local devnet.
 *
 * A recording build (VITE_SNAPSHOT_RECORD_RPC and VITE_SNAPSHOT_RECORD_HTTP, set by the recorder) runs
 * the same network against the recorder's proxies in front of a live stack instead: the app asks the
 * same questions in both modes, which is what makes the replay complete.
 */
import { useSyncExternalStore } from 'react';
import { custom, defineChain, http, type Chain, type Transport } from 'viem';
import { FUJI_CHAIN_ID, isLocalChain, listDeployments, parseDeployment, type Deployment } from '@tne/sdk';
import { appEnv, gatewayUrlFor, type AppEnv } from './env.js';
import {
  createReplayProvider,
  indexHttp,
  isSnapshotChain,
  parseManifest,
  replayHttp,
  SNAPSHOT_CHAIN_ID,
  SNAPSHOT_SCHEME,
  type HttpIndex,
  type HttpRecording,
  type RpcRecording,
  type SnapshotManifest,
} from './snapshotReplay.js';

export {
  isSnapshotChain,
  SNAPSHOT_CHAIN_ID,
  SNAPSHOT_READ_ONLY,
  SNAPSHOT_READ_ONLY_SHORT,
  SnapshotReadOnlyError,
  type SnapshotManifest,
} from './snapshotReplay.js';

/** A chain whose accounts are the seed's fictional demo accounts: the local devnets and the snapshot of one. */
export const isDemoChain = (chainId: number): boolean => isLocalChain(chainId) || isSnapshotChain(chainId);

/** Whether this build records the snapshot (the recorder's build) instead of replaying it. */
export const isRecordingBuild = (env: AppEnv = appEnv): boolean => env.snapshotRecord !== null;

/** The Demo snapshot as a chain of this app. Its "RPC" is the recording (or, while recording, the recorder's proxy). */
export function snapshotChain(env: AppEnv = appEnv): Chain {
  return defineChain({
    id: SNAPSHOT_CHAIN_ID,
    name: 'Demo snapshot',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [env.snapshotRecord?.rpc ?? 'snapshot/rpc.json.gz'] } },
    testnet: true,
  });
}

// ── Files ────────────────────────────────────────────────────────────────────────────────

const baseUrl = (): string => (import.meta.env as { BASE_URL?: string } | undefined)?.BASE_URL ?? './';

/** URL of a file of the snapshot, relative to the page (works from any sub-path, e.g. GitHub Pages). */
export const snapshotAsset = (name: string, version?: string): string =>
  `${baseUrl()}snapshot/${name}${version ? `?v=${encodeURIComponent(version)}` : ''}`;

async function getFile(url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(url, init);
  if (!response.ok) throw new Error(`The demo snapshot file ${url} answered HTTP ${response.status}`);
  return parseMaybeGzip(new Uint8Array(await response.arrayBuffer()));
}

/** JSON from bytes that may be gzip (the recording is stored compressed; a server may also have unpacked it already). */
export async function parseMaybeGzip(bytes: Uint8Array): Promise<unknown> {
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
    return JSON.parse(await new Response(stream).text()) as unknown;
  }
  return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
}

export interface SnapshotMeta {
  readonly manifest: SnapshotManifest;
  /** The recorded deployment, with the snapshot's chain id. */
  readonly deployment: Deployment;
}

let meta: SnapshotMeta | undefined;
let metaLoad: Promise<SnapshotMeta> | undefined;
const listeners = new Set<() => void>();

/** Loads manifest.json and deployment.json once (a failed load is tried again on the next call). */
export function loadSnapshotMeta(): Promise<SnapshotMeta> {
  metaLoad ??= (async () => {
    const manifest = parseManifest(await getFile(snapshotAsset('manifest.json'), { cache: 'no-cache' }));
    const deployment = parseDeployment(await getFile(snapshotAsset('deployment.json', manifest.recordedAt)), 'snapshot/deployment.json');
    if (manifest.chainId !== SNAPSHOT_CHAIN_ID || deployment.chainId !== SNAPSHOT_CHAIN_ID) {
      throw new Error(`The demo snapshot is for chain ${deployment.chainId}, not ${SNAPSHOT_CHAIN_ID}: record it again`);
    }
    meta = { manifest, deployment };
    for (const listener of listeners) listener();
    return meta;
  })();
  metaLoad.catch(() => {
    metaLoad = undefined;
  });
  return metaLoad;
}

/** The loaded manifest and deployment, if any. */
export const snapshotMeta = (): SnapshotMeta | undefined => meta;

/** For tests: sets (or clears) the loaded snapshot without fetching. */
export function setSnapshotMeta(next: SnapshotMeta | undefined): void {
  meta = next;
  metaLoad = next ? Promise.resolve(next) : undefined;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The loaded snapshot (re-renders once it arrives). */
export const useSnapshotMeta = (): SnapshotMeta | undefined => useSyncExternalStore(subscribe, snapshotMeta, snapshotMeta);

/** Before the first render: the snapshot's manifest and deployment when it is the selected network. */
export async function prepareSnapshot(selectedChainId: number, env: AppEnv = appEnv): Promise<void> {
  if (!isSnapshotChain(selectedChainId) || isRecordingBuild(env)) return;
  await loadSnapshotMeta().catch(() => undefined);
}

/** Deployments of this build: the SDK's, plus the snapshot's once loaded (a recording build bundles it). */
export function appDeployments(bundled: readonly Deployment[] = listDeployments()): readonly Deployment[] {
  const d = meta?.deployment;
  return d && !bundled.some((x) => x.chainId === d.chainId) ? [...bundled, d] : bundled;
}

/** The snapshot's frozen "now" in milliseconds (its recorded chain time), once loaded. */
export const snapshotNowMs = (): number | undefined => (meta ? meta.manifest.chainTime * 1000 : undefined);

// ── Transport ────────────────────────────────────────────────────────────────────────────

/** An absolute path on the page's own origin as a full URL (the recorder's proxies); URLs stay as they are. */
const onPageOrigin = (urlOrPath: string): string =>
  urlOrPath.startsWith('/') && typeof location !== 'undefined' ? `${location.origin}${urlOrPath}` : urlOrPath;

let rpcLoad: Promise<RpcRecording> | undefined;
let httpLoad: Promise<HttpIndex> | undefined;

const versioned = async (name: string): Promise<unknown> => getFile(snapshotAsset(name, (await loadSnapshotMeta()).manifest.recordedAt));

function loadRpc(): Promise<RpcRecording> {
  rpcLoad ??= versioned('rpc.json.gz') as Promise<RpcRecording>;
  rpcLoad.catch(() => {
    rpcLoad = undefined;
  });
  return rpcLoad;
}

function loadHttp(): Promise<HttpIndex> {
  httpLoad ??= (versioned('http.json') as Promise<HttpRecording>).then(indexHttp);
  httpLoad.catch(() => {
    httpLoad = undefined;
  });
  return httpLoad;
}

/**
 * The snapshot's transport: the recording, or (recording build) the recorder's JSON-RPC proxy, batched
 * like the local devnet's. No retries: a request the recording lacks fails at once.
 */
export function snapshotTransport(env: AppEnv = appEnv): Transport {
  if (env.snapshotRecord) return http(onPageOrigin(env.snapshotRecord.rpc), { batch: { batchSize: 100, wait: 4 }, retryCount: 0 });
  return custom(createReplayProvider({ chainId: SNAPSHOT_CHAIN_ID, load: loadRpc }), { retryCount: 0 });
}

// ── Services ─────────────────────────────────────────────────────────────────────────────

let shimmed = false;

/** Answers fetch() for `snapshot://` URLs from http.json; every other URL goes to the real fetch. */
export function installSnapshotFetch(): void {
  if (shimmed || typeof globalThis.fetch !== 'function') return;
  shimmed = true;
  const original = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(SNAPSHOT_SCHEME)) return original(input, init);
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    const answer = replayHttp(await loadHttp(), url, method);
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

/** The gateway the app reads on `chainId`: the recorded one on the snapshot, else the configured or local one. */
export function gatewayBaseFor(chainId: number, env: AppEnv = appEnv): string | null {
  if (!isSnapshotChain(chainId)) return gatewayUrlFor(env, isLocalChain(chainId));
  if (env.snapshotRecord) return `${env.snapshotRecord.http}/gateway`;
  installSnapshotFetch();
  return `${SNAPSHOT_SCHEME}gateway`;
}

/** A gateway people can point tools at (quickstart, node commands): none on the snapshot, which only replays one. */
export const liveGatewayBase = (chainId: number, env: AppEnv = appEnv): string | null => (isSnapshotChain(chainId) ? null : gatewayBaseFor(chainId, env));

// ── Default network ──────────────────────────────────────────────────────────────────────

/**
 * The network a first visit shows: the build's VITE_DEFAULT_CHAIN_ID when set, else Avalanche Fuji when
 * this build carries a Fuji deployment of the market, else the Demo snapshot.
 */
export function defaultNetwork(explicit: number | null, deployments: readonly Deployment[]): number {
  if (explicit !== null) return explicit;
  const fuji = deployments.find((d) => d.chainId === FUJI_CHAIN_ID);
  return fuji?.contracts['CapacityExchange'] ? FUJI_CHAIN_ID : SNAPSHOT_CHAIN_ID;
}

/** "3 Dec 2026" from the manifest's recording time (UTC). */
export function recordedDateText(manifest: Pick<SnapshotManifest, 'recordedAt'>): string {
  const d = new Date(manifest.recordedAt);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d.getUTCDate()} ${months[d.getUTCMonth()] ?? ''} ${d.getUTCFullYear()}`;
}
