/**
 * The network the app reads from: the visitor's pick (persisted), else `?chain=` in the URL, else the
 * build default (lib/snapshot.ts defaultNetwork). Independent of the wallet's chain: reads follow this
 * selection, and a write asks the wallet to switch first. A tiny external store so components subscribe
 * without a provider.
 */
import { useSyncExternalStore } from 'react';
import { listDeployments } from '@tne/sdk';
import { CHAINS } from './chains.js';
import { appEnv } from './env.js';
import { defaultNetwork, SNAPSHOT_CHAIN_ID } from './snapshot.js';

const KEY = 'tne.chainId';
const listeners = new Set<() => void>();

const known = (id: number): boolean => CHAINS.some((c) => c.id === id);

/** `?chain=43113` (or `?chain=snapshot`) in the hash route (#/series/3?chain=43113) or the query string. */
export function chainFromUrl(href: string): number | undefined {
  if (/[?&]chain=snapshot(?![\w-])/.test(href)) return SNAPSHOT_CHAIN_ID;
  const m = /[?&]chain=(\d+)/.exec(href);
  if (!m) return undefined;
  const id = Number(m[1]);
  return known(id) ? id : undefined;
}

function initialChainId(): number {
  const fromUrl = typeof location === 'undefined' ? undefined : chainFromUrl(location.href);
  if (fromUrl !== undefined) return fromUrl;
  try {
    const stored = Number(globalThis.localStorage?.getItem(KEY) ?? NaN);
    if (known(stored)) return stored;
  } catch {
    // no storage: fall through to the build default
  }
  const fallback = defaultNetwork(appEnv.defaultChainId, listDeployments());
  return known(fallback) ? fallback : CHAINS[0].id;
}

let selected = initialChainId();

export function getSelectedChainId(): number {
  return selected;
}

/** Selects the network to read from (and remembers it). */
export function setSelectedChainId(chainId: number): void {
  if (!known(chainId)) throw new RangeError(`unsupported chain ${chainId}`);
  if (chainId === selected) return;
  selected = chainId;
  try {
    globalThis.localStorage?.setItem(KEY, String(chainId));
  } catch {
    // not persisted
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The selected network's chain id. */
export function useSelectedChainId(): number {
  return useSyncExternalStore(subscribe, getSelectedChainId, getSelectedChainId);
}
