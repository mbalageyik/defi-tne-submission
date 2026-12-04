/**
 * Metering: dTok of each request (SPEC §3 normalization via @tne/sdk) and the per (buyer, series)
 * token bucket of SPEC §5.1: `lots × 10,000` dTok per minute, one minute of burst.
 *
 * Amounts are exact integers of 1/100,000 dTok ("scaled", DTOK_SCALE). Admission reserves the
 * request's whole estimate, prompt and output by max_tokens (the check asks for at most one minute of
 * the bucket, so a large request is never refused forever), which bounds the work a buyer can have
 * in flight at once by its entitlement. When the request completes, the reservation is replaced by
 * the dTok of its usage, so the level can go negative and the next request waits until it refills.
 *
 * Usage is the node's report, bounded by what the gateway observed (`boundUsage`): prompt tokens by
 * the prompt text, completion tokens by max_tokens and the streamed text. A report no honest backend
 * can produce (more prompt tokens than the prompt has bytes, more completion tokens than max_tokens)
 * is a protocol failure of the seller.
 */
import {
  DTOK_SCALE,
  LOT_DTPM,
  normalizeUsage,
  usageFromOpenAI,
  type DTokBreakdown,
  type NodeChatMessage,
  type NodeUsage,
} from '@tne/sdk';
import type { Address } from 'viem';
import { estimatePromptTokens, estimateTokens, type ChatRequest } from './openai.js';

/** Output tokens assumed for a request without max_tokens (failure accounting only). */
export const DEFAULT_OUTPUT_ESTIMATE_TOKENS = 512;

/** Prompt tokens a chat template may add per message (role markers, separators), beyond the text. */
export const PROMPT_TOKENS_PER_MESSAGE = 16;
/** Prompt tokens a chat template may add per request (a default system prompt, special tokens). */
export const PROMPT_TOKENS_PER_REQUEST = 512;
/** Output tokens a backend may count without streaming them (end-of-sequence and other special tokens). */
export const OUTPUT_TOKENS_SLACK = 16;

/** The most tokens `text` can hold for a byte-level tokenizer: its UTF-8 length (a hard upper bound). */
export function tokenCeiling(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

/**
 * A generous token count of `text`, for billing what a node reports: half a token per ASCII
 * character (English runs about a quarter) and one per UTF-8 byte of any other character (an upper
 * bound). A reported count above it is billed at it.
 */
export function tokenAllowance(text: string): number {
  let ascii = 0;
  let other = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (c < 0x80) ascii++;
    else other += c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return Math.ceil(ascii / 2) + other;
}

/** What the gateway can tell about a request's token counts before (and after) it runs. */
export interface UsageLimits {
  /** Hard upper bound of the prompt tokens: no backend can count more. */
  readonly promptCeiling: number;
  /** Generous prompt count: the most prompt tokens billed. */
  readonly promptAllowance: number;
  /** max_tokens sent to the node, if any: completion tokens (reasoning included) never exceed it. */
  readonly maxTokens: number | undefined;
  /** Completion tokens a backend may count without streaming them (special tokens, a matched stop sequence). */
  readonly outputSlack: number;
}

/** Limits of the usage a node may report for a job with these messages, max_tokens and stop sequences. */
export function usageLimits(messages: readonly NodeChatMessage[], maxTokens?: number, stop?: readonly string[]): UsageLimits {
  let ceiling = PROMPT_TOKENS_PER_REQUEST;
  let allowance = PROMPT_TOKENS_PER_REQUEST;
  for (const m of messages) {
    const text = m.name ? `${m.name}${m.content}` : m.content;
    ceiling += tokenCeiling(text) + PROMPT_TOKENS_PER_MESSAGE;
    allowance += tokenAllowance(text) + PROMPT_TOKENS_PER_MESSAGE;
  }
  const stopSlack = Math.max(0, ...(stop ?? []).map(tokenCeiling));
  return { promptCeiling: ceiling, promptAllowance: Math.min(allowance, ceiling), maxTokens, outputSlack: OUTPUT_TOKENS_SLACK + stopSlack };
}

export interface BoundedUsage {
  /** What is billed: each reported count, capped by what the gateway observed. */
  readonly usage: NodeUsage;
  /** True when a reported count was capped. */
  readonly capped: boolean;
  /** Set when the report is impossible for an honest backend (a protocol failure of the seller). */
  readonly violation?: string;
}

/**
 * Bounds a node's reported usage of a completed job by what the gateway saw: the prompt (its upper
 * bound `promptCeiling`, billed at most at `promptAllowance`), max_tokens, and the visible text the
 * node streamed (`text`; reasoning the node reports separately is billed under the ρ cap of SPEC §3).
 */
export function boundUsage(reported: NodeUsage, text: string, limits: UsageLimits): BoundedUsage {
  let violation: string | undefined;
  if (reported.prompt_tokens > limits.promptCeiling) {
    violation = `prompt_tokens ${reported.prompt_tokens} exceed the ${limits.promptCeiling} tokens the prompt can hold`;
  } else if (limits.maxTokens !== undefined && reported.completion_tokens > limits.maxTokens + 1) {
    violation = `completion_tokens ${reported.completion_tokens} exceed max_tokens ${limits.maxTokens}`;
  }
  const cap = limits.maxTokens ?? Number.MAX_SAFE_INTEGER;
  const prompt = Math.min(reported.prompt_tokens, limits.promptAllowance);
  const reasoningReported = reported.reasoning_tokens ?? 0;
  const visible = Math.min(reported.completion_tokens - reasoningReported, tokenAllowance(text) + limits.outputSlack, cap);
  const reasoning = Math.min(reasoningReported, cap - visible);
  const usage: NodeUsage = {
    prompt_tokens: prompt,
    completion_tokens: visible + reasoning,
    ...(reported.reasoning_tokens !== undefined ? { reasoning_tokens: reasoning } : {}),
  };
  const capped = usage.prompt_tokens !== reported.prompt_tokens || usage.completion_tokens !== reported.completion_tokens;
  return { usage, capped, ...(violation !== undefined ? { violation } : {}) };
}

/** Normalized dTok of a completed request's reported usage at the series grade. */
export function dTokOfUsage(usage: NodeUsage, grade: number): DTokBreakdown {
  return normalizeUsage(
    usageFromOpenAI({
      prompt_tokens: usage.prompt_tokens,
      completion_tokens: usage.completion_tokens,
      ...(usage.reasoning_tokens !== undefined ? { reasoning_tokens: usage.reasoning_tokens } : {}),
    }),
    { grade },
  );
}

export interface RequestEstimate {
  /** Estimated input dTok (what a request that fails without the seller at fault is charged). */
  readonly inputScaled: bigint;
  /** Estimated input + output dTok by max_tokens (reserved at admission; what a failed request would have drawn). */
  readonly totalScaled: bigint;
  /** Estimated prompt tokens (about four characters per token). */
  readonly promptTokens: number;
  /** Bounds of the usage a node may report for the request. */
  readonly limits: UsageLimits;
}

/** dTok estimate of a request before it runs: prompt by length, output by max_tokens. */
export function estimateRequest(request: ChatRequest, grade: number): RequestEstimate {
  const promptTokens = estimatePromptTokens(request.messages);
  const outputTokens = request.maxTokens ?? DEFAULT_OUTPUT_ESTIMATE_TOKENS;
  const input = normalizeUsage({ inputTokens: promptTokens }, { grade });
  const total = normalizeUsage({ inputTokens: promptTokens, outputTokens }, { grade });
  return {
    inputScaled: input.totalScaled,
    totalScaled: total.totalScaled,
    promptTokens,
    limits: usageLimits(request.messages, request.maxTokens, request.stop),
  };
}

/** dTok estimate of partial output (a cancelled stream) from its text. */
export function estimateOutputScaled(text: string, grade: number): bigint {
  return normalizeUsage({ outputTokens: estimateTokens(text) }, { grade }).totalScaled;
}

/** Scaled dTok as an exact decimal string: 123_450_000n → "1234.5". */
export function formatScaled(scaled: bigint): string {
  const negative = scaled < 0n;
  const abs = negative ? -scaled : scaled;
  const whole = abs / DTOK_SCALE;
  const frac = (abs % DTOK_SCALE).toString().padStart(5, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${frac ? `.${frac}` : ''}`;
}

/** Bucket rate for `lots` units: lots × 10,000 dTok per minute, scaled. */
export const ratePerMinuteScaled = (lots: bigint): bigint => lots * BigInt(LOT_DTPM) * DTOK_SCALE;

const MINUTE_MS = 60_000n;

/** A token bucket in scaled dTok that refills continuously at `rate` per minute up to `rate` (one minute of burst). */
export class TokenBucket {
  private rate: bigint;
  private level: bigint;
  private updatedMs: number;
  /** Sub-unit remainder of refills, in scaled-dTok × ms, so refills never drift. */
  private carry = 0n;

  constructor(ratePerMinute: bigint, nowMs: number) {
    if (ratePerMinute <= 0n) throw new RangeError('bucket rate must be positive');
    this.rate = ratePerMinute;
    this.level = ratePerMinute;
    this.updatedMs = nowMs;
  }

  get capacity(): bigint {
    return this.rate;
  }

  /** Current level after refilling to `nowMs`. May be negative after an expensive request. */
  levelAt(nowMs: number): bigint {
    this.refill(nowMs);
    return this.level;
  }

  /** Changes the rate (the buyer's balance changed); the level is capped at the new capacity. */
  setRate(ratePerMinute: bigint, nowMs: number): void {
    if (ratePerMinute <= 0n) throw new RangeError('bucket rate must be positive');
    this.refill(nowMs);
    this.rate = ratePerMinute;
    if (this.level > this.rate) this.level = this.rate;
  }

  /** Reserves `amount` if the level allows it; otherwise gives the milliseconds until it would. */
  tryTake(amount: bigint, nowMs: number): { readonly ok: true } | { readonly ok: false; readonly retryAfterMs: number } {
    this.refill(nowMs);
    const need = amount < this.rate ? amount : this.rate;
    if (this.level >= need && this.level > 0n) {
      this.level -= amount;
      return { ok: true };
    }
    const target = need > 0n ? need : 1n;
    const missing = target - this.level;
    const ms = (missing * MINUTE_MS + this.rate - 1n) / this.rate;
    return { ok: false, retryAfterMs: Number(ms) };
  }

  /** Adds (refund) or removes (charge) `delta` without an admission check. */
  adjust(delta: bigint, nowMs: number): void {
    this.refill(nowMs);
    this.level += delta;
    if (this.level > this.rate) this.level = this.rate;
  }

  private refill(nowMs: number): void {
    if (nowMs <= this.updatedMs) return;
    const elapsed = BigInt(Math.floor(nowMs - this.updatedMs));
    this.updatedMs = nowMs;
    if (this.level >= this.rate) {
      this.carry = 0n;
      return;
    }
    const total = this.rate * elapsed + this.carry;
    const add = total / MINUTE_MS;
    this.carry = total % MINUTE_MS;
    this.level += add;
    if (this.level >= this.rate) {
      this.level = this.rate;
      this.carry = 0n;
    }
  }
}

export interface Reservation {
  readonly buyer: Address;
  readonly seriesId: bigint;
  readonly reserved: bigint;
}

export type Admission =
  | { readonly ok: true; readonly reservation: Reservation }
  | { readonly ok: false; readonly retryAfterSeconds: number; readonly levelScaled: bigint; readonly capacityScaled: bigint };

export interface BucketSnapshot {
  readonly seriesId: string;
  readonly lots: string;
  readonly ratePerMinuteDTok: string;
  readonly levelDTok: string;
}

/** Token buckets per (buyer, series). */
export class Meter {
  private readonly buckets = new Map<string, { bucket: TokenBucket; lots: bigint }>();
  private readonly nowMs: () => number;

  constructor(options: { readonly nowMs?: () => number } = {}) {
    this.nowMs = options.nowMs ?? Date.now;
  }

  private key(buyer: Address, seriesId: bigint): string {
    return `${buyer.toLowerCase()}:${seriesId}`;
  }

  private bucketFor(buyer: Address, seriesId: bigint, lots: bigint): TokenBucket {
    if (lots <= 0n) throw new RangeError('lots must be positive');
    const k = this.key(buyer, seriesId);
    const now = this.nowMs();
    const entry = this.buckets.get(k);
    if (!entry) {
      const bucket = new TokenBucket(ratePerMinuteScaled(lots), now);
      this.buckets.set(k, { bucket, lots });
      return bucket;
    }
    if (entry.lots !== lots) {
      entry.bucket.setRate(ratePerMinuteScaled(lots), now);
      entry.lots = lots;
    }
    return entry.bucket;
  }

  /** Admits a request that is estimated to need `needScaled` up front. */
  admit(buyer: Address, seriesId: bigint, lots: bigint, needScaled: bigint): Admission {
    const bucket = this.bucketFor(buyer, seriesId, lots);
    const now = this.nowMs();
    const r = bucket.tryTake(needScaled, now);
    if (r.ok) return { ok: true, reservation: { buyer, seriesId, reserved: needScaled } };
    return {
      ok: false,
      retryAfterSeconds: Math.max(1, Math.ceil(r.retryAfterMs / 1000)),
      levelScaled: bucket.levelAt(now),
      capacityScaled: bucket.capacity,
    };
  }

  /** Replaces the reservation with the measured dTok of the request. */
  settle(reservation: Reservation, actualScaled: bigint): void {
    const entry = this.buckets.get(this.key(reservation.buyer, reservation.seriesId));
    entry?.bucket.adjust(reservation.reserved - actualScaled, this.nowMs());
  }

  /** Gives the reservation back (the request failed; the buyer is not charged). */
  refund(reservation: Reservation): void {
    const entry = this.buckets.get(this.key(reservation.buyer, reservation.seriesId));
    entry?.bucket.adjust(reservation.reserved, this.nowMs());
  }

  /** One minute of the buyer's entitlement in a series (the bucket capacity), scaled. */
  capacityOf(buyer: Address, seriesId: bigint): bigint | undefined {
    return this.buckets.get(this.key(buyer, seriesId))?.bucket.capacity;
  }

  /** Buckets of a buyer, for GET /v1/usage. */
  snapshot(buyer: Address): BucketSnapshot[] {
    const prefix = `${buyer.toLowerCase()}:`;
    const now = this.nowMs();
    const out: BucketSnapshot[] = [];
    for (const [k, { bucket, lots }] of this.buckets) {
      if (!k.startsWith(prefix)) continue;
      out.push({
        seriesId: k.slice(prefix.length),
        lots: lots.toString(),
        ratePerMinuteDTok: formatScaled(bucket.capacity),
        levelDTok: formatScaled(bucket.levelAt(now)),
      });
    }
    return out;
  }
}
