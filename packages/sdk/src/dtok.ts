/**
 * dTok normalization (doc 04 §2.1, SPEC §3): converts metered token usage of one request into
 * normalized tokens (dTok), the quantity DGT lots are denominated in.
 *
 * | Metered component                              | dTok per token                    |
 * |------------------------------------------------|-----------------------------------|
 * | Uncached input token                           | 1.00                              |
 * | Tool-definition system overhead                | 1.00 (as uncached input)          |
 * | Cache read                                     | 0.10                              |
 * | Cache write, 5-minute TTL                      | 1.25                              |
 * | Cache write, 1-hour TTL                        | 2.00                              |
 * | Visible output token                           | R_out: 5.0 (G1, G2) · 4.0 (G3) · 3.0 (G4) |
 * | Reasoning token                                | R_out, only up to ρ = 4.0 × visible output |
 * | Request with context > 200,000 tokens          | ×2.00 on every input component     |
 * | Batch / async delivery                         | ×0.50 on the whole request         |
 *
 * Reasoning tokens above the cap are metered and reported (`reasoningExcessTokens`) but do not
 * count against the buyer's draw. Arithmetic is exact: every multiplier is held in whole basis points
 * and results are kept as integers of 1/100,000 dTok (`DTOK_SCALE`), a unit in which every product
 * of the multipliers is an integer, so sums across requests never drift.
 */
import { GRADE_INFO, isGrade, type Grade } from './dgt.js';

/** Results are exact in units of 1/DTOK_SCALE dTok. */
export const DTOK_SCALE = 100_000n;

/** Component multipliers in basis points (10,000 = ×1.00). */
export const DTOK_MULTIPLIERS_BPS = Object.freeze({
  uncachedInput: 10_000,
  toolDefinitions: 10_000,
  cacheRead: 1_000,
  cacheWrite5m: 12_500,
  cacheWrite1h: 20_000,
  longContext: 20_000,
  batch: 5_000,
});

/** R_out, frozen at listing, in basis points: 5.0 (G1, G2), 4.0 (G3), 3.0 (G4). */
export const OUTPUT_MULTIPLIER_BPS: Readonly<Record<Grade, number>> = { 1: 50_000, 2: 50_000, 3: 40_000, 4: 30_000 };

/** ρ: reasoning tokens count only up to ρ × visible output tokens. */
export const REASONING_CAP_RHO = 4;

/** Requests whose context exceeds this many tokens count their input components ×2. */
export const LONG_CONTEXT_THRESHOLD_TOKENS = 200_000;

/** Mix band: output-derived dTok may be at most 35% of the buyer's draw per ratable interval. */
export const MIX_BAND_BPS = 3_500;

/** Metered usage of one request. Every count is a non-negative integer; omitted counts are 0. */
export interface TokenUsage {
  /** Uncached input tokens (prompt tokens not read from or written to cache, excluding tool definitions). */
  readonly inputTokens?: number;
  /** Tool-definition system overhead tokens, counted as uncached input. */
  readonly toolDefinitionTokens?: number;
  readonly cacheReadTokens?: number;
  readonly cacheWrite5mTokens?: number;
  readonly cacheWrite1hTokens?: number;
  /** Visible output tokens. */
  readonly outputTokens?: number;
  readonly reasoningTokens?: number;
  /** Context length of the request; defaults to the sum of the input components. */
  readonly contextTokens?: number;
  /** Batch / async delivery. */
  readonly batch?: boolean;
}

export interface NormalizeOptions {
  /** Series grade; selects R_out. */
  readonly grade: number;
  /** Overrides R_out (basis points) when a series froze a different ratio at listing. */
  readonly outputMultiplierBps?: number;
}

/** dTok per component (decimal numbers; the scaled bigints are the exact values). */
export interface DTokComponents {
  readonly input: number;
  readonly toolDefinitions: number;
  readonly cacheRead: number;
  readonly cacheWrite5m: number;
  readonly cacheWrite1h: number;
  readonly output: number;
  readonly reasoning: number;
}

export interface DTokBreakdown {
  readonly components: DTokComponents;
  /** Sum of the input components, dTok. */
  readonly inputDTok: number;
  /** Visible output plus counted reasoning, dTok. */
  readonly outputDTok: number;
  /** Total normalized tokens of the request. */
  readonly total: number;
  /** total × DTOK_SCALE, exact. Sum these across requests. */
  readonly totalScaled: bigint;
  /** outputDTok × DTOK_SCALE, exact (for the mix band). */
  readonly outputScaled: bigint;
  readonly reasoningCountedTokens: number;
  /** Reasoning tokens above ρ × visible output: reported, not counted. */
  readonly reasoningExcessTokens: number;
  readonly contextTokens: number;
  readonly longContext: boolean;
  readonly batch: boolean;
  /** R_out applied (e.g. 5 for G2). */
  readonly outputMultiplier: number;
}

const count = (value: number | undefined, name: string): bigint => {
  if (value === undefined) return 0n;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer, got ${String(value)}`);
  }
  return BigInt(value);
};

const toDTok = (scaled: bigint): number => Number(scaled) / Number(DTOK_SCALE);

/** Normalizes one request's usage into dTok. */
export function normalizeUsage(usage: TokenUsage, options: NormalizeOptions): DTokBreakdown {
  let rOutBps: number;
  if (options.outputMultiplierBps !== undefined) {
    if (!Number.isSafeInteger(options.outputMultiplierBps) || options.outputMultiplierBps <= 0) {
      throw new RangeError(`outputMultiplierBps must be a positive integer, got ${options.outputMultiplierBps}`);
    }
    rOutBps = options.outputMultiplierBps;
  } else {
    if (!isGrade(options.grade)) throw new RangeError(`invalid grade ${options.grade}`);
    rOutBps = OUTPUT_MULTIPLIER_BPS[options.grade];
  }

  const input = count(usage.inputTokens, 'inputTokens');
  const tools = count(usage.toolDefinitionTokens, 'toolDefinitionTokens');
  const cacheRead = count(usage.cacheReadTokens, 'cacheReadTokens');
  const cw5 = count(usage.cacheWrite5mTokens, 'cacheWrite5mTokens');
  const cw1 = count(usage.cacheWrite1hTokens, 'cacheWrite1hTokens');
  const output = count(usage.outputTokens, 'outputTokens');
  const reasoning = count(usage.reasoningTokens, 'reasoningTokens');
  const context =
    usage.contextTokens !== undefined ? count(usage.contextTokens, 'contextTokens') : input + tools + cacheRead + cw5 + cw1;

  const longContext = context > BigInt(LONG_CONTEXT_THRESHOLD_TOKENS);
  const batch = usage.batch === true;
  const m = DTOK_MULTIPLIERS_BPS;
  const L = BigInt(longContext ? m.longContext : 10_000);
  const B = BigInt(batch ? m.batch : 10_000);
  // tokens × (mult/1e4) × (L/1e4) × (B/1e4) × DTOK_SCALE; L × B × DTOK_SCALE is a multiple of 1e12 for
  // every L ∈ {1e4, 2e4} and B ∈ {5e3, 1e4}, so the division is exact for any whole-bps multiplier.
  const scale = (tokens: bigint, multBps: number, inputSide: boolean): bigint =>
    (tokens * BigInt(multBps) * (inputSide ? L : 10_000n) * B * DTOK_SCALE) / 1_000_000_000_000n;

  const reasoningCap = output * BigInt(REASONING_CAP_RHO);
  const reasoningCounted = reasoning < reasoningCap ? reasoning : reasoningCap;

  const s = {
    input: scale(input, m.uncachedInput, true),
    toolDefinitions: scale(tools, m.toolDefinitions, true),
    cacheRead: scale(cacheRead, m.cacheRead, true),
    cacheWrite5m: scale(cw5, m.cacheWrite5m, true),
    cacheWrite1h: scale(cw1, m.cacheWrite1h, true),
    output: scale(output, rOutBps, false),
    reasoning: scale(reasoningCounted, rOutBps, false),
  };
  const inputScaled = s.input + s.toolDefinitions + s.cacheRead + s.cacheWrite5m + s.cacheWrite1h;
  const outputScaled = s.output + s.reasoning;
  const totalScaled = inputScaled + outputScaled;

  return {
    components: {
      input: toDTok(s.input),
      toolDefinitions: toDTok(s.toolDefinitions),
      cacheRead: toDTok(s.cacheRead),
      cacheWrite5m: toDTok(s.cacheWrite5m),
      cacheWrite1h: toDTok(s.cacheWrite1h),
      output: toDTok(s.output),
      reasoning: toDTok(s.reasoning),
    },
    inputDTok: toDTok(inputScaled),
    outputDTok: toDTok(outputScaled),
    total: toDTok(totalScaled),
    totalScaled,
    outputScaled,
    reasoningCountedTokens: Number(reasoningCounted),
    reasoningExcessTokens: Number(reasoning - reasoningCounted),
    contextTokens: Number(context),
    longContext,
    batch,
    outputMultiplier: rOutBps / 10_000,
  };
}

/** Whole dTok from a scaled amount ('ceil' by default: a started dTok counts against the draw). */
export function scaledToDTok(scaled: bigint, rounding: 'ceil' | 'floor' = 'ceil'): bigint {
  if (scaled < 0n) throw new RangeError('scaled dTok must be non-negative');
  const whole = scaled / DTOK_SCALE;
  return rounding === 'ceil' && scaled % DTOK_SCALE !== 0n ? whole + 1n : whole;
}

/** OpenAI-compatible usage object (chat completions), as the gateway and node backends report it. */
export interface OpenAIUsage {
  readonly prompt_tokens: number;
  readonly completion_tokens: number;
  readonly total_tokens?: number;
  /** Some backends report reasoning tokens at the top level. */
  readonly reasoning_tokens?: number;
  readonly prompt_tokens_details?: { readonly cached_tokens?: number } | null;
  readonly completion_tokens_details?: { readonly reasoning_tokens?: number } | null;
}

export interface OpenAIUsageOptions {
  /**
   * Whether `completion_tokens` already includes the reasoning tokens (OpenAI semantics; default true).
   * Set false for backends that report reasoning separately from completion tokens.
   */
  readonly reasoningIncludedInCompletion?: boolean;
  readonly batch?: boolean;
}

/**
 * Maps an OpenAI-style usage object to TokenUsage: cached prompt tokens are cache reads, the rest of
 * the prompt is uncached input, and reasoning tokens are split out of the completion.
 */
export function usageFromOpenAI(usage: OpenAIUsage, options: OpenAIUsageOptions = {}): TokenUsage {
  const prompt = Number(count(usage.prompt_tokens, 'prompt_tokens'));
  const completion = Number(count(usage.completion_tokens, 'completion_tokens'));
  const cached = Number(count(usage.prompt_tokens_details?.cached_tokens, 'cached_tokens'));
  const reasoning = Number(
    count(usage.completion_tokens_details?.reasoning_tokens ?? usage.reasoning_tokens, 'reasoning_tokens'),
  );
  if (cached > prompt) throw new RangeError(`cached_tokens (${cached}) exceed prompt_tokens (${prompt})`);
  const included = options.reasoningIncludedInCompletion ?? true;
  if (included && reasoning > completion) {
    throw new RangeError(`reasoning_tokens (${reasoning}) exceed completion_tokens (${completion})`);
  }
  return {
    inputTokens: prompt - cached,
    cacheReadTokens: cached,
    outputTokens: included ? completion - reasoning : completion,
    reasoningTokens: reasoning,
    contextTokens: prompt,
    batch: options.batch === true,
  };
}

export interface MixBand {
  /** Output-derived share of the draw, basis points (floor). 0 for an empty draw. */
  readonly shareBps: number;
  /** 35% of the draw, scaled. */
  readonly capScaled: bigint;
  /** Output-derived dTok above the cap, scaled; settled at the spot output differential. */
  readonly excessScaled: bigint;
  readonly excessDTok: number;
  readonly withinBand: boolean;
}

/**
 * Mix band test for one ratable interval: pass the sums of `outputScaled` and `totalScaled` of the
 * interval's requests.
 */
export function mixBand(draw: { readonly outputScaled: bigint; readonly totalScaled: bigint }): MixBand {
  const { outputScaled, totalScaled } = draw;
  if (outputScaled < 0n || totalScaled < 0n || outputScaled > totalScaled) {
    throw new RangeError('expected 0 ≤ outputScaled ≤ totalScaled');
  }
  const capScaled = (totalScaled * BigInt(MIX_BAND_BPS)) / 10_000n;
  const excessScaled = outputScaled > capScaled ? outputScaled - capScaled : 0n;
  return {
    shareBps: totalScaled === 0n ? 0 : Number((outputScaled * 10_000n) / totalScaled),
    capScaled,
    excessScaled,
    excessDTok: toDTok(excessScaled),
    withinBand: excessScaled === 0n,
  };
}

/** R_out (as a decimal multiplier) of a grade, e.g. 5 for G2. */
export function outputMultiplier(grade: number): number {
  if (!isGrade(grade)) throw new RangeError(`invalid grade ${grade}`);
  return OUTPUT_MULTIPLIER_BPS[grade] / 10_000;
}

/** Human summary of the normalization table, for methodology pages. */
export const DTOK_RULES: readonly { readonly component: string; readonly dTokPerToken: string }[] = [
  { component: 'Uncached input token', dTokPerToken: '1.00' },
  { component: 'Tool-definition system overhead', dTokPerToken: '1.00 (as uncached input)' },
  { component: 'Cache read', dTokPerToken: '0.10' },
  { component: 'Cache write, 5-minute TTL', dTokPerToken: '1.25' },
  { component: 'Cache write, 1-hour TTL', dTokPerToken: '2.00' },
  {
    component: 'Visible output token',
    dTokPerToken: `R_out: ${[1, 2, 3, 4].map((g) => `${outputMultiplier(g).toFixed(1)} (${GRADE_INFO[g as Grade].code})`).join(' · ')}`,
  },
  { component: 'Reasoning token', dTokPerToken: `R_out, up to ρ = ${REASONING_CAP_RHO.toFixed(1)} × visible output` },
  { component: 'Request with context > 200,000 tokens', dTokPerToken: '×2.00 on every input component' },
  { component: 'Batch / async delivery', dTokPerToken: '×0.50 on the whole request' },
];
