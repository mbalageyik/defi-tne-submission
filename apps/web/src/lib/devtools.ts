/**
 * The local stack's HTTP services the app talks to besides the chain: the keeper's dev server
 * (fast-forward: evm_increaseTime + mine + a keeper tick, local chains only) and the gateway's
 * provisional delivery measurements. Both are optional: when they do not answer, the controls that
 * need them are not shown.
 */
import { getAddress, type Address } from 'viem';

export type Fetch = typeof fetch;

/**
 * GET or POST `url` and parse the JSON body; a non-2xx answer throws with the service's own error
 * message when it sends one ({"error": {"message": …}}), and the request is aborted after `timeoutMs`.
 */
export async function getJson(url: string, init: RequestInit, fetchImpl: Fetch, timeoutMs: number): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal });
    const text = await response.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      throw new Error(`${url} answered HTTP ${response.status} with a body that is not JSON`);
    }
    if (!response.ok) {
      const message = (body as { error?: { message?: unknown } } | null)?.error?.message;
      throw new Error(typeof message === 'string' ? message : `${url} answered HTTP ${response.status}`);
    }
    return body;
  } finally {
    clearTimeout(timer);
  }
}

/** True when the keeper's dev server answers GET /health with {"ok": true}. */
export async function keeperHealth(base: string, fetchImpl: Fetch = fetch, timeoutMs = 2_000): Promise<boolean> {
  try {
    const body = await getJson(`${base}/health`, { method: 'GET' }, fetchImpl, timeoutMs);
    return (body as { ok?: unknown } | null)?.ok === true;
  } catch {
    return false;
  }
}

/** Moves every local chain the keeper drives forward by `seconds` and waits for the keeper's tick. */
export async function advanceTime(base: string, seconds: number, fetchImpl: Fetch = fetch, timeoutMs = 60_000): Promise<void> {
  if (!Number.isSafeInteger(seconds) || seconds <= 0) throw new RangeError('seconds must be a positive integer');
  await getJson(
    `${base}/dev/advance`,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ seconds, wait: true }) },
    fetchImpl,
    timeoutMs,
  );
}

export interface GatewaySellerDelivery {
  readonly seller: Address;
  readonly lots: bigint;
  /** The attested figure when a report exists, else the gateway's provisional measurement. */
  readonly deliveredBps: number;
  readonly availabilityBps: number;
  readonly provisional: boolean;
}

export interface GatewayDelivery {
  readonly seriesId: bigint;
  /** Whether the gateway has been measuring this series (it watches series it routes for). */
  readonly observed: boolean;
  readonly sellers: readonly GatewaySellerDelivery[];
}

const big = (v: unknown, name: string): bigint => {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number' && Number.isSafeInteger(v)) return BigInt(v);
  if (typeof v === 'string' && /^\d+$/.test(v)) return BigInt(v);
  throw new TypeError(`gateway delivery: ${name} is not an integer`);
};
const bpsOf = (v: unknown, name: string): number => {
  const n = Number(big(v, name));
  if (n > 10_000) throw new TypeError(`gateway delivery: ${name} is above 10,000 bps`);
  return n;
};

/** Validates GET /v1/series/:id/delivery. */
export function parseDelivery(body: unknown): GatewayDelivery {
  if (typeof body !== 'object' || body === null) throw new TypeError('gateway delivery: not a JSON object');
  const b = body as Record<string, unknown>;
  const sellers = b['sellers'];
  if (!Array.isArray(sellers)) throw new TypeError('gateway delivery: sellers is not an array');
  return {
    seriesId: big(b['seriesId'], 'seriesId'),
    observed: b['observed'] === true,
    sellers: sellers.map((raw, i) => {
      const s = (raw ?? {}) as Record<string, unknown>;
      if (typeof s['seller'] !== 'string') throw new TypeError(`gateway delivery: sellers[${i}].seller is not an address`);
      return {
        seller: getAddress(s['seller']),
        lots: big(s['lots'], `sellers[${i}].lots`),
        deliveredBps: bpsOf(s['deliveredBps'], `sellers[${i}].deliveredBps`),
        availabilityBps: bpsOf(s['availabilityBps'], `sellers[${i}].availabilityBps`),
        provisional: s['provisional'] !== false,
      };
    }),
  };
}

export async function fetchDelivery(base: string, seriesId: bigint, fetchImpl: Fetch = fetch, timeoutMs = 4_000): Promise<GatewayDelivery> {
  return parseDelivery(await getJson(`${base}/v1/series/${seriesId}/delivery`, { method: 'GET' }, fetchImpl, timeoutMs));
}

// ── Keeper dev server: chain time and status (Network page) ─────────────────────────────

const record = (v: unknown, what: string): Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new TypeError(`${what}: not a JSON object`);
  return v as Record<string, unknown>;
};
const whole = (v: unknown, what: string): number => {
  const n = typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isSafeInteger(n)) throw new TypeError(`${what} is not an integer`);
  return n;
};

export interface KeeperTime {
  /** The keeper's core chain. */
  readonly chainId: number;
  /** Latest block timestamp of the core chain. */
  readonly timestamp: bigint;
  /** The keeper's chain-time estimate. */
  readonly now: bigint;
  /** How far chain time runs ahead of the keeper machine's clock (fast-forwards add up), seconds. */
  readonly aheadOfWallClockSeconds: number;
  /** Latest block timestamp of every chain the keeper moves. */
  readonly chains: readonly { readonly chainId: number; readonly timestamp: bigint }[];
}

/** Validates GET /dev/time. */
export function parseKeeperTime(body: unknown): KeeperTime {
  const b = record(body, 'keeper time');
  const chains = b['chains'];
  if (!Array.isArray(chains)) throw new TypeError('keeper time: chains is not an array');
  return {
    chainId: whole(b['chainId'], 'keeper time: chainId'),
    timestamp: BigInt(whole(b['timestamp'], 'keeper time: timestamp')),
    now: BigInt(whole(b['now'], 'keeper time: now')),
    aheadOfWallClockSeconds: whole(b['aheadOfWallClockSeconds'], 'keeper time: aheadOfWallClockSeconds'),
    chains: chains.map((raw, i) => {
      const c = record(raw, `keeper time: chains[${i}]`);
      return { chainId: whole(c['chainId'], `chains[${i}].chainId`), timestamp: BigInt(whole(c['timestamp'], `chains[${i}].timestamp`)) };
    }),
  };
}

export async function fetchKeeperTime(base: string, fetchImpl: Fetch = fetch, timeoutMs = 3_000): Promise<KeeperTime> {
  return parseKeeperTime(await getJson(`${base}/dev/time`, { method: 'GET' }, fetchImpl, timeoutMs));
}

export interface KeeperStatusView {
  readonly ticks: number;
  readonly running: boolean;
  readonly totals: {
    readonly listed: number;
    readonly published: number;
    readonly broadcasts: number;
    readonly settled: number;
    readonly relayed: number;
    readonly errors: number;
  };
  /** Whether the keeper lists new series, and why not ('disabled', 'lister-lacks-role', 'no-lister-key'). */
  readonly listing: string;
  /** Index broadcasting over ICM ('enabled', 'disabled', 'not-deployed', …). */
  readonly broadcast: string;
  /** How the keeper settles sellers: through SettlementKeeper's upkeep or direct calls. */
  readonly settleVia: string;
  /** The last tick: chain time it ran at, how long it took and how many stages failed; null before the first. */
  readonly lastTick: { readonly chainTime: bigint; readonly durationMs: number; readonly errors: number } | null;
}

/** Validates GET /dev/status (the keeper's KeeperStatus, bigints as decimal strings). */
export function parseKeeperStatus(body: unknown): KeeperStatusView {
  const b = record(body, 'keeper status');
  const t = record(b['totals'], 'keeper status: totals');
  const text = (v: unknown, what: string): string => {
    if (typeof v !== 'string' || v === '') throw new TypeError(`keeper status: ${what} is not a string`);
    return v;
  };
  const last = b['lastTick'];
  let lastTick: KeeperStatusView['lastTick'] = null;
  if (last !== undefined && last !== null) {
    const l = record(last, 'keeper status: lastTick');
    const errors = l['errors'];
    if (!Array.isArray(errors)) throw new TypeError('keeper status: lastTick.errors is not an array');
    lastTick = {
      chainTime: BigInt(whole(l['chainTime'], 'keeper status: lastTick.chainTime')),
      durationMs: whole(l['durationMs'], 'keeper status: lastTick.durationMs'),
      errors: errors.length,
    };
  }
  return {
    ticks: whole(b['ticks'], 'keeper status: ticks'),
    running: b['running'] === true,
    totals: {
      listed: whole(t['listed'], 'totals.listed'),
      published: whole(t['published'], 'totals.published'),
      broadcasts: whole(t['broadcasts'], 'totals.broadcasts'),
      settled: whole(t['settled'], 'totals.settled'),
      relayed: whole(t['relayed'], 'totals.relayed'),
      errors: whole(t['errors'], 'totals.errors'),
    },
    listing: text(b['listing'], 'listing'),
    broadcast: text(b['broadcast'], 'broadcast'),
    settleVia: text(b['settleVia'], 'settleVia'),
    lastTick,
  };
}

export async function fetchKeeperStatus(base: string, fetchImpl: Fetch = fetch, timeoutMs = 3_000): Promise<KeeperStatusView> {
  return parseKeeperStatus(await getJson(`${base}/dev/status`, { method: 'GET' }, fetchImpl, timeoutMs));
}
