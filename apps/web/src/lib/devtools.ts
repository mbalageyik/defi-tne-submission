/**
 * The local stack's HTTP services the app talks to besides the chain: the keeper's dev server
 * (fast-forward: evm_increaseTime + mine + a keeper tick, local chains only) and the gateway's
 * provisional delivery measurements. Both are optional: when they do not answer, the controls that
 * need them are not shown.
 */
import { getAddress, type Address } from 'viem';

type Fetch = typeof fetch;

async function getJson(url: string, init: RequestInit, fetchImpl: Fetch, timeoutMs: number): Promise<unknown> {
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
