/**
 * The Use page's reads and rules (docs/DESIGN.md §9.5): the units a wallet holds per series with the
 * throughput they entitle it to, redemption once a series is finalized, the API key (signed by the
 * wallet with @tne/sdk's apiKey, held in this tab's memory only) and the quickstart snippets for the
 * gateway's OpenAI-compatible endpoint.
 */
import { useSyncExternalStore } from 'react';
import type { Address, Hex, PublicClient } from 'viem';
import {
  ApiKeyError,
  capacityExchangeAbi,
  capacityTokenAbi,
  createApiKey,
  dTokPerMinute,
  gatewayHttpOrigin,
  isLocalChain,
  MAX_API_KEY_TTL_SECONDS,
  parseApiKey,
  redeemPayout,
  seriesTicker,
  type ApiKey,
  type ApiKeyPayload,
  type Series,
} from '@tne/sdk';
import { readHead, readParams, toBookData, toSeries, type ChainHead, type SeriesBookData } from './market.js';
import type { DeployedProtocol } from './protocol.js';
import { compareSeries, seriesPhase, type SeriesPhase } from './seriesState.js';
import type { TxPlan } from './tx.js';
import { NBSP } from '../components/atlas/basics.js';

// ── Holdings ──────────────────────────────────────────────────────────────────────────────

export interface Holding {
  readonly seriesId: bigint;
  readonly ticker: string;
  readonly series: Series;
  readonly book: SeriesBookData;
  readonly phase: SeriesPhase;
  readonly units: bigint;
  /** dTok per minute the units entitle the holder to draw during delivery (10,000 per unit). */
  readonly ratePerMinute: bigint;
  /** Redemption payout for every unit held, once the series is finalized; null before. */
  readonly payout: bigint | null;
}

export interface HoldingsView {
  readonly head: ChainHead;
  readonly now: bigint;
  /** Series listed on chain (the scan's sample size). */
  readonly seriesCount: number;
  readonly holdings: readonly Holding[];
}

/** Every series `account` holds units of, in Markets order (delivering and trading first). */
export async function loadHoldings(
  client: PublicClient,
  protocol: DeployedProtocol,
  account: Address,
  now: (head: ChainHead) => bigint = (h) => h.timestamp,
): Promise<HoldingsView> {
  const { token, exchange } = protocol.addresses;
  const head = await readHead(client);
  const t = now(head);
  const [count, params] = await Promise.all([
    client.readContract({ address: token, abi: capacityTokenAbi, functionName: 'seriesCount' }),
    readParams(client, exchange),
  ]);
  const ids = Array.from({ length: Number(count) }, (_, i) => BigInt(i + 1));
  const balances =
    ids.length === 0
      ? []
      : await client.readContract({ address: token, abi: capacityTokenAbi, functionName: 'balanceOfBatch', args: [ids.map(() => account), ids] });
  const held = ids.map((id, i) => ({ id, units: balances[i] ?? 0n })).filter((h) => h.units > 0n);
  const holdings = await Promise.all(
    held.map(async ({ id, units }): Promise<Holding> => {
      const [s, b] = await Promise.all([
        client.readContract({ address: token, abi: capacityTokenAbi, functionName: 'getSeries', args: [id] }),
        client.readContract({ address: exchange, abi: capacityExchangeAbi, functionName: 'seriesBook', args: [id] }),
      ]);
      const series = toSeries(s);
      const book = toBookData(b);
      return {
        seriesId: id,
        ticker: seriesTicker(series),
        series,
        book,
        phase: seriesPhase({ start: series.start, end: series.end, now: t, finalized: book.finalized, sellerCount: book.sellerCount, reportGrace: params.reportGrace }),
        units,
        ratePerMinute: dTokPerMinute(units),
        payout: book.finalized && book.primaryLots > 0n ? redeemPayout(book.buyerPool, units, book.primaryLots) : null,
      };
    }),
  );
  holdings.sort((a, b) =>
    compareSeries({ id: a.seriesId, phase: a.phase, start: a.series.start, end: a.series.end }, { id: b.seriesId, phase: b.phase, start: b.series.start, end: b.series.end }),
  );
  return { head, now: t, seriesCount: ids.length, holdings };
}

// ── What each holding needs from its holder ──────────────────────────────────────────────

/** Where a holding stands for its holder, in the order Holdings lists them. */
export type HoldingStage = 'drawing' | 'redeem' | 'settling' | 'upcoming' | 'done';

export const HOLDING_STAGES: readonly HoldingStage[] = ['drawing', 'redeem', 'settling', 'upcoming', 'done'];

/**
 * drawing: in its delivery window (use the API key); redeem: finalized with a payout; settling: ended,
 * sellers not all settled yet; upcoming: delivery has not started; done: finalized (or closed) with
 * nothing left to redeem.
 */
export function holdingStage(h: Pick<Holding, 'phase' | 'payout'>): HoldingStage {
  switch (h.phase) {
    case 'delivering':
      return 'drawing';
    case 'finalized':
      return h.payout !== null && h.payout > 0n ? 'redeem' : 'done';
    case 'awaiting-reports':
    case 'settling':
      return 'settling';
    case 'trading':
      return 'upcoming';
    case 'closed':
      return 'done';
  }
}

export interface HoldingGroups {
  /** Holdings that need the holder now or later: drawing, redeemable, settling, upcoming. */
  readonly active: readonly Holding[];
  /** Finalized series with nothing left to redeem, most recent first (shown folded). */
  readonly done: readonly Holding[];
  readonly totals: {
    readonly series: number;
    readonly units: bigint;
    readonly doneUnits: bigint;
    /** What redeeming every redeemable holding pays now. */
    readonly redeemable: bigint;
    readonly redeemableSeries: number;
  };
}

const byStart = (a: Holding, b: Holding): number => (a.series.start === b.series.start ? Number(a.seriesId - b.seriesId) : a.series.start < b.series.start ? -1 : 1);
const byEnd = (a: Holding, b: Holding): number => (a.series.end === b.series.end ? Number(a.seriesId - b.seriesId) : a.series.end < b.series.end ? -1 : 1);

/**
 * Holdings by what needs attention: drawing (soonest end first), redeemable (most recent first),
 * settling (soonest end first), upcoming (soonest start first); then the finalized series with nothing
 * to redeem, most recent first, apart.
 */
export function groupHoldings(holdings: readonly Holding[]): HoldingGroups {
  const of = (stage: HoldingStage) => holdings.filter((h) => holdingStage(h) === stage);
  const recentFirst = (a: Holding, b: Holding) => -byEnd(a, b);
  const active = [...of('drawing').sort(byEnd), ...of('redeem').sort(recentFirst), ...of('settling').sort(byEnd), ...of('upcoming').sort(byStart)];
  const done = of('done').sort(recentFirst);
  const redeemable = of('redeem');
  return {
    active,
    done,
    totals: {
      series: holdings.length,
      units: holdings.reduce((s, h) => s + h.units, 0n),
      doneUnits: done.reduce((s, h) => s + h.units, 0n),
      redeemable: redeemable.reduce((s, h) => s + (h.payout ?? 0n), 0n),
      redeemableSeries: redeemable.length,
    },
  };
}

/** What the holder has now, for the strip above the holdings (docs/DESIGN.md §4.7). */
export interface HoldingsSummary {
  /** Series in their delivery window and the dTok per minute their units draw together. */
  readonly drawing: { readonly series: number; readonly rate: bigint };
  /** Finalized series with a payout and what redeeming them all pays. */
  readonly redeem: { readonly series: number; readonly amount: bigint };
  /** Series that ended and wait on reports or settlement. */
  readonly settling: number;
  /** Series bought ahead of their window, and the soonest start among them. */
  readonly upcoming: { readonly series: number; readonly nextStart: bigint | null };
}

export function holdingsSummary(holdings: readonly Holding[]): HoldingsSummary {
  const of = (stage: HoldingStage) => holdings.filter((h) => holdingStage(h) === stage);
  const drawing = of('drawing');
  const redeem = of('redeem');
  const upcoming = of('upcoming');
  return {
    drawing: { series: drawing.length, rate: drawing.reduce((t, h) => t + h.ratePerMinute, 0n) },
    redeem: { series: redeem.length, amount: redeem.reduce((t, h) => t + (h.payout ?? 0n), 0n) },
    settling: of('settling').length,
    upcoming: { series: upcoming.length, nextStart: upcoming.reduce<bigint | null>((m, h) => (m === null || h.series.start < m ? h.series.start : m), null) },
  };
}

export function planRedeem(protocol: DeployedProtocol, h: Pick<Holding, 'seriesId' | 'units'>): TxPlan {
  return {
    steps: [
      {
        label: `Redeem ${h.units} ${h.units === 1n ? 'unit' : 'units'} of #${h.seriesId}`,
        request: { address: protocol.addresses.exchange, abi: capacityExchangeAbi, functionName: 'redeem', args: [h.seriesId, h.units] },
      },
    ],
  };
}

// ── API key ───────────────────────────────────────────────────────────────────────────────

const DAY = 86_400;

/** Lifetimes the page offers: never above the 90 days a gateway accepts (MAX_API_KEY_TTL_SECONDS). */
export const KEY_LIFETIMES: readonly { readonly days: number; readonly label: string }[] = [1, 7, 30, 90]
  .filter((days) => days * DAY <= MAX_API_KEY_TTL_SECONDS)
  .map((days) => ({ days, label: days === 1 ? '1 day' : `${days} days` }));

/** The longest lifetime a gateway accepts, in days. */
export const MAX_KEY_DAYS = Math.floor(MAX_API_KEY_TTL_SECONDS / DAY);

/**
 * What a key is signed for: the origin of the gateway buyers call and the chain it serves. A key
 * names both and works at no other gateway or chain. `unboundAccepted`: a key that names no gateway
 * (version 1, made by older versions of this page) still works, which only a local devnet's gateway
 * without a public URL allows.
 */
export interface KeyBinding {
  readonly gateway: string;
  readonly chainId: number;
  readonly unboundAccepted: boolean;
}

/** The binding for the gateway at `base` on `chainId` (any URL form: keys name its http(s) origin). */
export function keyBinding(chainId: number, base: string): KeyBinding {
  return { gateway: gatewayHttpOrigin(base), chainId, unboundAccepted: isLocalChain(chainId) };
}

/** The wallet half of @tne/sdk's ApiKeySigner: personal_sign through the connected wallet. */
export type SignMessage = (args: { message: string }) => Promise<Hex>;

/**
 * Signs a new key for `address`, bound to the gateway and chain of `binding`, valid for `days` (at most
 * 90; the gateway checks expiry against its own clock). `nowSeconds` sets the issue time; after a
 * revocation, pass a time after it, or the new key is refused as well.
 */
export function signApiKey(address: Address, signMessage: SignMessage, days: number, binding: Pick<KeyBinding, 'gateway' | 'chainId'>, nowSeconds?: number): Promise<ApiKey> {
  return createApiKey({
    signer: { address, signMessage },
    ttlSeconds: days * DAY,
    chainId: binding.chainId,
    gateway: binding.gateway,
    ...(nowSeconds !== undefined ? { now: nowSeconds } : {}),
  });
}

export type KeyCheck =
  | {
      readonly ok: true;
      readonly buyer: Address;
      readonly exp: number;
      /** Issue time of a bound key; null for a key that names no gateway. */
      readonly iat: number | null;
      /** The gateway origin and chain the key names; null for a key that names neither. */
      readonly gateway: string | null;
      readonly chainId: number | null;
    }
  | { readonly ok: false; readonly reason: string; readonly buyer?: Address };

/**
 * Whether a key can be used now by the connected wallet's page: well formed, not expired (against the
 * wall clock, as the gateway checks it), within the 90-day lifetime, signed for `account` when one is
 * connected, and naming the gateway and chain of `binding` when one is given.
 */
export function checkApiKey(key: string, account: Address | undefined, nowSeconds: number, binding?: KeyBinding): KeyCheck {
  let payload: ApiKeyPayload;
  try {
    payload = parseApiKey(key.trim()).payload;
  } catch (error) {
    return { ok: false, reason: error instanceof ApiKeyError ? `Not a valid key: ${error.message}` : 'Not a valid key' };
  }
  const buyer = payload.buyer;
  if (payload.exp <= nowSeconds) return { ok: false, reason: 'This key has expired; sign a new one', buyer };
  if (payload.exp - nowSeconds > MAX_API_KEY_TTL_SECONDS || (payload.v === 2 && payload.exp - payload.iat > MAX_API_KEY_TTL_SECONDS)) {
    return { ok: false, reason: `This key lives longer than the ${MAX_KEY_DAYS} days a gateway accepts; sign a new one`, buyer };
  }
  if (account && buyer.toLowerCase() !== account.toLowerCase()) {
    return { ok: false, reason: `This key belongs to ${buyer}, not the connected wallet`, buyer };
  }
  if (binding) {
    if (payload.v === 1) {
      if (!binding.unboundAccepted) return { ok: false, reason: 'This key names no gateway, which this gateway does not accept; sign a new key here', buyer };
    } else if (payload.gateway !== binding.gateway || payload.chainId !== binding.chainId) {
      return {
        ok: false,
        reason: `This key is for ${payload.gateway} on chain ${payload.chainId}, not ${binding.gateway} on chain ${binding.chainId}; sign a new key here`,
        buyer,
      };
    }
  }
  return payload.v === 2
    ? { ok: true, buyer, exp: payload.exp, iat: payload.iat, gateway: payload.gateway, chainId: payload.chainId }
    : { ok: true, buyer, exp: payload.exp, iat: null, gateway: null, chainId: null };
}

/** The key with its middle hidden: "tne_eyJ2Ijo…k3Qw". */
export const maskKey = (key: string): string => (key.length <= 16 ? '…' : `${key.slice(0, 11)}…${key.slice(-4)}`);

/**
 * The key in use, kept in this tab's memory only (never in storage): it survives moving between pages
 * and is gone on reload. A tiny external store, like the network selection.
 */
export interface HeldKey {
  readonly key: string;
  readonly buyer: Address;
  readonly exp: number;
  /** Issue time of a bound key; null for a key that names no gateway. */
  readonly iat: number | null;
  /** Shown in full until the holder hides it: a new key is shown once. */
  readonly revealed: boolean;
}

/** A revocation the gateway confirmed: keys of `buyer` issued at or before `before` are refused there. */
export interface KeyRevocationRecord {
  readonly buyer: Address;
  readonly gateway: string;
  readonly chainId: number;
  readonly before: number;
}

let held: HeldKey | null = null;
let revoked: KeyRevocationRecord | null = null;
const listeners = new Set<() => void>();
const emit = (): void => {
  for (const l of listeners) l();
};

export const keyStore = {
  get: (): HeldKey | null => held,
  set(key: HeldKey | null): void {
    held = key;
    emit();
  },
  hide(): void {
    if (held) {
      held = { ...held, revealed: false };
      emit();
    }
  },
  /** The last revocation in this tab; a held key it covers is forgotten. */
  revocation: (): KeyRevocationRecord | null => revoked,
  noteRevocation(record: KeyRevocationRecord | null): void {
    revoked = record;
    if (record && held && held.buyer.toLowerCase() === record.buyer.toLowerCase() && (held.iat === null || held.iat <= record.before)) held = null;
    emit();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

export function useHeldKey(): HeldKey | null {
  return useSyncExternalStore(keyStore.subscribe, keyStore.get, keyStore.get);
}

export function useKeyRevocation(): KeyRevocationRecord | null {
  return useSyncExternalStore(keyStore.subscribe, keyStore.revocation, keyStore.revocation);
}

/**
 * The issue time for a new key: now, or one second after this wallet's last revocation at the same
 * gateway when that is later (a key issued at or before a revocation's time is refused).
 */
export function issueTimeAfter(nowSeconds: number, record: KeyRevocationRecord | null, buyer: Address, binding: Pick<KeyBinding, 'gateway' | 'chainId'>): number {
  if (!record || record.buyer.toLowerCase() !== buyer.toLowerCase() || record.gateway !== binding.gateway || record.chainId !== binding.chainId) return nowSeconds;
  return Math.max(nowSeconds, record.before + 1);
}

// ── Quickstart ────────────────────────────────────────────────────────────────────────────

/**
 * What code samples (the quickstart, the node commands) put where this build names no gateway people
 * can call on the network (the Demo snapshot, a public network without one): a placeholder to replace,
 * never a local address a visitor's machine does not run (docs/DESIGN.md §6.7).
 */
export const GATEWAY_PLACEHOLDER = 'https://<your-gateway>';

/** The gateway base for code samples: the one people can call on this network (`liveGatewayBase`), else the placeholder. */
export const sampleGateway = (live: string | null): string => live ?? GATEWAY_PLACEHOLDER;

/** The line above code samples that use the placeholder: why, and what to put in its place. */
export function placeholderNote(snapshot: boolean): string {
  // "with pnpm dev." ends the note as one piece: the command never sits alone on the last line.
  return snapshot
    ? `The Demo snapshot replays a gateway it recorded; there is none to call. Put the address of a running gateway in place of ${GATEWAY_PLACEHOLDER}, or run the whole stack on your machine with${NBSP}pnpm dev.`
    : `This build hosts no gateway for this network. Put the address of a running gateway in place of ${GATEWAY_PLACEHOLDER}, or run the whole stack on your machine with${NBSP}pnpm dev.`;
}

export interface Quickstart {
  readonly curl: string;
  readonly javascript: string;
  readonly python: string;
}

/** The longest line a quickstart snippet keeps to (besides the base URL), so it fits the code card from 1024 px. */
export const SNIPPET_WIDTH = 60;

/**
 * Snippets for the gateway at `base` that read the key from $TNE_API_KEY (the key itself never goes
 * into a snippet). `seriesId` pins the series to draw on with X-TNE-Series. Lines stay short
 * (SNIPPET_WIDTH): the request body and the client options take a line each.
 */
export function quickstart(base: string, seriesId?: bigint): Quickstart {
  const series = seriesId === undefined ? undefined : String(seriesId);
  const curl = [
    `curl -N ${base}/v1/chat/completions \\`,
    '  -H "Authorization: Bearer $TNE_API_KEY" \\',
    '  -H "Content-Type: application/json" \\',
    ...(series ? [`  -H "X-TNE-Series: ${series}" \\`] : []),
    "  -d '{",
    '    "model": "auto",',
    '    "stream": true,',
    '    "messages": [{"role": "user", "content": "Hello"}]',
    "  }'",
  ].join('\n');
  const javascript = [
    "import OpenAI from 'openai';",
    '',
    'const client = new OpenAI({',
    `  baseURL: '${base}/v1',`,
    '  apiKey: process.env.TNE_API_KEY,',
    '});',
    'const stream = await client.chat.completions.create(',
    '  {',
    "    model: 'auto',",
    "    messages: [{ role: 'user', content: 'Hello' }],",
    '    stream: true,',
    '  },',
    ...(series ? [`  { headers: { 'X-TNE-Series': '${series}' } },`] : []),
    ');',
    'for await (const chunk of stream) {',
    "  const text = chunk.choices[0]?.delta?.content ?? '';",
    '  process.stdout.write(text);',
    '}',
  ].join('\n');
  const python = [
    'import os',
    'from openai import OpenAI',
    '',
    'client = OpenAI(',
    `    base_url="${base}/v1",`,
    '    api_key=os.environ["TNE_API_KEY"],',
    ')',
    'stream = client.chat.completions.create(',
    '    model="auto",',
    '    messages=[{"role": "user", "content": "Hello"}],',
    '    stream=True,',
    ...(series ? [`    extra_headers={"X-TNE-Series": "${series}"},`] : []),
    ')',
    'for chunk in stream:',
    '    print(chunk.choices[0].delta.content or "", end="")',
  ].join('\n');
  return { curl, javascript, python };
}
