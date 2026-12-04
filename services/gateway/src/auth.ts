/**
 * Buyer authentication and entitlement (SPEC §5.1).
 *
 * Key: `Authorization: Bearer tne_<payload>.<signature>`, verified with @tne/sdk `verifyApiKey`
 * (signature by the buyer wallet, expiry, lifetime of at most 90 days) against the wall clock: a key is
 * an off-chain credential. A v2 key must name this gateway (one of its public origins, or a loopback
 * one when it has none) and its chain; a v1 key, which names no gateway, is accepted only where
 * `allowUnbound` (local devnets). A buyer revokes its keys with a signed revocation (`revoke`, POST
 * /v1/keys/revoke): keys issued until its time are refused from then on, which survives restarts
 * through the revocation log. Verified keys are cached, so a request costs one ecrecover at most once
 * per key.
 *
 * Entitlement: the buyer must hold units of a series whose delivery window is active at chain time.
 * `X-TNE-Series` selects one; otherwise the series with the largest balance (ties: lowest id). Balances
 * of the active series are read with one `balanceOfBatch` and cached per buyer for 15 s, which picks
 * the series; the balance of the series a request draws on is then read afresh, so a unit that moved
 * to another wallet stops entitling its previous holder at once (units are freely transferable, and
 * a cached balance would let one unit entitle several wallets at the same time).
 */
import {
  API_KEY_CLOCK_SKEW_SECONDS,
  ApiKeyError,
  apiKeyFromAuthorization,
  formatIsoUtc,
  gatewayHttpOrigin,
  isLoopbackOrigin,
  parseKeyRevocation,
  verifyApiKey,
  verifyKeyRevocation,
  type ApiKeyExpectation,
} from '@tne/sdk';
import type { Address } from 'viem';
import type { ChainView } from './chain.js';
import { phaseOf, type Market, type SeriesEntry } from './market.js';
import { OpenAIError } from './openai.js';
import type { DataStore } from './storage.js';

export interface KeyIdentity {
  readonly buyer: Address;
  /** Key expiry, unix seconds. */
  readonly exp: number;
  readonly nonce: string;
  /** Issue time, unix seconds (0 for a v1 key, which carries none). */
  readonly iat: number;
}

/** A buyer's revocation as the gateway keeps it: keys of `buyer` issued at or before `before` are refused. */
export interface RevocationRecord {
  readonly buyer: Address;
  readonly before: number;
  /** Wall time it was received, ISO-8601. */
  readonly at: string;
}

/** Where revocations are kept so they survive a restart. */
export interface RevocationLog {
  load(): Iterable<RevocationRecord>;
  append(record: RevocationRecord): void;
}

export interface Entitlement extends KeyIdentity {
  readonly entry: SeriesEntry;
  /** Units (lots) the buyer holds in the series. */
  readonly lots: bigint;
  /** Chain time of the check. */
  readonly now: bigint;
}

export interface Holding {
  readonly entry: SeriesEntry;
  readonly lots: bigint;
}

export interface AuthenticatorOptions {
  /** Entitlement cache lifetime, ms (default 15,000). */
  readonly cacheMs?: number;
  /** Key nonces that are refused (revoked keys). */
  readonly revokedNonces?: Iterable<string>;
  /** This gateway's chain and origins: keys must name them. Without it every key that verifies is accepted. */
  readonly expect?: ApiKeyExpectation;
  /** Buyers' revocations, kept across restarts. */
  readonly revocations?: RevocationLog;
  readonly nowMs?: () => number;
  /** Verified keys kept in memory (default 10,000). */
  readonly maxCachedKeys?: number;
}

const SERIES_HEADER_RE = /^[1-9]\d{0,30}$/;

/**
 * What keys must name to be used at this gateway: its chain, and one of its public URLs (any form;
 * their http(s) origins), or a loopback origin when it has none. `allowUnbound` accepts v1 keys.
 */
export function gatewayKeyExpectation(chainId: number, publicUrls: readonly string[], allowUnbound: boolean): ApiKeyExpectation {
  const origins = new Set(publicUrls.map((u) => gatewayHttpOrigin(u)));
  return { chainId, acceptsGateway: (origin) => (origins.size > 0 ? origins.has(origin) : isLoopbackOrigin(origin)), allowUnbound };
}

/** A revocation log in the gateway's data directory (JSONL, append-only). */
export function revocationLog(store: DataStore): RevocationLog {
  const file = store.revocationsFile();
  return {
    load: () => store.readJsonl(file) as RevocationRecord[],
    append: (record) => store.appendJsonl(file, record),
  };
}

export class Authenticator {
  private readonly chain: ChainView;
  private readonly market: Market;
  private readonly cacheMs: number;
  private readonly revoked: ReadonlySet<string>;
  private readonly nowMs: () => number;
  private readonly maxCachedKeys: number;
  private readonly expect: ApiKeyExpectation | undefined;
  private readonly revocations: RevocationLog | undefined;
  private readonly keys = new Map<string, KeyIdentity>();
  /** Per buyer (lowercase): keys issued at or before this time are refused. */
  private readonly revokedBefore = new Map<string, number>();
  private readonly holdingsCache = new Map<string, { atMs: number; balances: Map<string, bigint> }>();

  constructor(chain: ChainView, market: Market, options: AuthenticatorOptions = {}) {
    this.chain = chain;
    this.market = market;
    this.cacheMs = options.cacheMs ?? 15_000;
    this.revoked = new Set([...(options.revokedNonces ?? [])].map((n) => n.toLowerCase()));
    this.nowMs = options.nowMs ?? Date.now;
    this.maxCachedKeys = options.maxCachedKeys ?? 10_000;
    this.expect = options.expect;
    this.revocations = options.revocations;
    for (const r of options.revocations?.load() ?? []) this.noteRevocation(r.buyer, r.before);
  }

  private noteRevocation(buyer: Address, before: number): void {
    const k = buyer.toLowerCase();
    this.revokedBefore.set(k, Math.max(this.revokedBefore.get(k) ?? 0, before));
  }

  /** Whether the buyer revoked the keys it issued until a time at or after `iat` (a v1 key, iat 0, by any revocation). */
  private isRevoked(identity: KeyIdentity): boolean {
    const before = this.revokedBefore.get(identity.buyer.toLowerCase());
    return before !== undefined && identity.iat <= before;
  }

  /**
   * A buyer's signed revocation (POST /v1/keys/revoke): from now on this gateway refuses every key of
   * the buyer issued at or before its time. It must name this gateway and chain, and not lie in the future.
   */
  async revoke(body: unknown): Promise<{ readonly buyer: Address; readonly revokedBefore: number }> {
    let parsed: ReturnType<typeof parseKeyRevocation>;
    try {
      parsed = parseKeyRevocation(body);
    } catch (error) {
      throw new OpenAIError(400, `Invalid revocation: ${error instanceof ApiKeyError ? error.message : 'malformed'}`, { code: 'invalid_revocation' });
    }
    const { revocation, signature } = parsed;
    const nowSeconds = Math.floor(this.nowMs() / 1000);
    if (this.expect && (revocation.chainId !== this.expect.chainId || !this.expect.acceptsGateway(revocation.gateway))) {
      throw new OpenAIError(400, `This revocation is for ${revocation.gateway} on chain ${revocation.chainId}, not this gateway`, { code: 'invalid_revocation' });
    }
    if (revocation.before > nowSeconds + API_KEY_CLOCK_SKEW_SECONDS) {
      throw new OpenAIError(400, `A revocation cannot reach into the future (${formatIsoUtc(revocation.before)})`, { code: 'invalid_revocation' });
    }
    if (!(await verifyKeyRevocation(revocation, signature))) {
      throw new OpenAIError(401, 'The revocation is not signed by the buyer it names', { code: 'invalid_signature' });
    }
    this.noteRevocation(revocation.buyer, revocation.before);
    this.revocations?.append({ buyer: revocation.buyer, before: revocation.before, at: new Date(this.nowMs()).toISOString() });
    return { buyer: revocation.buyer, revokedBefore: this.revokedBefore.get(revocation.buyer.toLowerCase())! };
  }

  /** Verifies the API key in an Authorization header; throws a 401 OpenAIError. */
  async identify(authorization: string | undefined | null): Promise<KeyIdentity> {
    const key = apiKeyFromAuthorization(authorization);
    if (!key) {
      throw new OpenAIError(401, 'Missing API key: send `Authorization: Bearer <key>`. Create a key on the Use page of the web app.', {
        code: 'missing_api_key',
      });
    }
    const nowSeconds = Math.floor(this.nowMs() / 1000);
    const revoked = (): OpenAIError => new OpenAIError(401, 'API key has been revoked', { code: 'revoked_api_key' });
    const cached = this.keys.get(key);
    if (cached) {
      if (nowSeconds >= cached.exp) {
        this.keys.delete(key);
        throw new OpenAIError(401, `API key expired at ${formatIsoUtc(cached.exp)}`, { code: 'expired_api_key' });
      }
      if (this.isRevoked(cached)) throw revoked();
      return cached;
    }
    const v = await verifyApiKey(key, { now: nowSeconds, ...(this.expect ? { expect: this.expect } : {}) });
    if (!v.ok) {
      throw new OpenAIError(401, `Invalid API key: ${v.message}`, { code: v.code === 'expired' ? 'expired_api_key' : 'invalid_api_key' });
    }
    if (this.revoked.has(v.nonce)) throw revoked();
    const identity: KeyIdentity = { buyer: v.buyer, exp: v.exp, nonce: v.nonce, iat: v.payload.v === 2 ? v.payload.iat : 0 };
    if (this.isRevoked(identity)) throw revoked();
    if (this.keys.size >= this.maxCachedKeys) {
      const oldest = this.keys.keys().next();
      if (!oldest.done) this.keys.delete(oldest.value);
    }
    this.keys.set(key, identity);
    return identity;
  }

  /** Units the buyer holds in each series active at `now` (cached per buyer unless `fresh`). */
  async holdings(buyer: Address, now: bigint, fresh = false): Promise<Holding[]> {
    const active = await this.market.activeSeries(now);
    const k = buyer.toLowerCase();
    let cached = this.holdingsCache.get(k);
    const missing = cached ? active.filter((e) => !cached!.balances.has(e.id.toString())) : active;
    if (fresh || !cached || this.nowMs() - cached.atMs >= this.cacheMs || missing.length > 0) {
      const ids = active.map((e) => e.id);
      const balances = await this.chain.balancesOf(buyer, ids);
      cached = { atMs: this.nowMs(), balances: new Map(ids.map((id, i) => [id.toString(), balances[i] ?? 0n])) };
      this.holdingsCache.set(k, cached);
      if (this.holdingsCache.size > 50_000) this.pruneCache();
    }
    const balances = cached.balances;
    return active
      .map((entry) => ({ entry, lots: balances.get(entry.id.toString()) ?? 0n }))
      .filter((h) => h.lots > 0n);
  }

  /**
   * Full check for a completion request: key, then an active series the buyer holds units of.
   * Throws OpenAIError 401 (key), 400 (bad X-TNE-Series) or 403 (no entitlement).
   */
  async entitle(authorization: string | undefined | null, seriesHeader: string | undefined | null): Promise<Entitlement> {
    const identity = await this.identify(authorization);
    const now = await this.chain.now();
    const requested = seriesHeader?.trim();
    if (requested) {
      if (!SERIES_HEADER_RE.test(requested)) {
        throw new OpenAIError(400, 'X-TNE-Series must be a series id (a positive integer)', { code: 'invalid_series', param: 'X-TNE-Series' });
      }
      const entry = await this.market.getSeries(BigInt(requested));
      if (!entry) throw new OpenAIError(404, `series ${requested} does not exist`, { code: 'series_not_found', param: 'X-TNE-Series' });
      const phase = phaseOf(entry.series, now);
      if (phase !== 'active') {
        const when = phase === 'upcoming' ? `starts at ${formatIsoUtc(entry.series.start)}` : `ended at ${formatIsoUtc(entry.series.end)}`;
        throw new OpenAIError(403, `series ${requested} (${entry.ticker}) is not in its delivery window: it ${when} (chain time ${formatIsoUtc(now)})`, {
          code: 'series_not_active',
          param: 'X-TNE-Series',
        });
      }
      const lots = await this.currentLots(identity.buyer, entry.id);
      if (lots === 0n) {
        throw new OpenAIError(403, `${identity.buyer} holds no units of series ${requested} (${entry.ticker})`, { code: 'no_units', param: 'X-TNE-Series' });
      }
      return { ...identity, entry, lots, now };
    }
    const noCapacity = (): OpenAIError =>
      new OpenAIError(
        403,
        `${identity.buyer} holds no units of a series whose delivery window is active (chain time ${formatIsoUtc(now)}). Buy capacity on the Markets page, then use it during its window.`,
        { code: 'no_active_capacity' },
      );
    const largest = (holdings: readonly Holding[]): Holding =>
      holdings.reduce((a, b) => (b.lots > a.lots || (b.lots === a.lots && b.entry.id < a.entry.id) ? b : a));
    const holdings = await this.holdings(identity.buyer, now);
    if (holdings.length === 0) throw noCapacity();
    const best = largest(holdings);
    const lots = await this.currentLots(identity.buyer, best.entry.id);
    if (lots > 0n) return { ...identity, entry: best.entry, lots, now };
    // the cached balances were stale (units moved): read every active balance afresh
    const fresh = await this.holdings(identity.buyer, now, true);
    if (fresh.length === 0) throw noCapacity();
    const next = largest(fresh);
    return { ...identity, entry: next.entry, lots: next.lots, now };
  }

  /** The buyer's balance of one series read from the chain now (one balanceOf), also refreshing the cache. */
  private async currentLots(buyer: Address, seriesId: bigint): Promise<bigint> {
    let lots: bigint;
    try {
      [lots = 0n] = await this.chain.balancesOf(buyer, [seriesId]);
    } catch (error) {
      throw new OpenAIError(503, `chain RPC unavailable: ${error instanceof Error ? error.message : String(error)}`, {
        code: 'chain_unavailable',
        headers: { 'Retry-After': '5' },
      });
    }
    this.holdingsCache.get(buyer.toLowerCase())?.balances.set(seriesId.toString(), lots);
    return lots;
  }

  private pruneCache(): void {
    const cutoff = this.nowMs() - this.cacheMs;
    for (const [k, v] of this.holdingsCache) if (v.atMs < cutoff) this.holdingsCache.delete(k);
  }
}
