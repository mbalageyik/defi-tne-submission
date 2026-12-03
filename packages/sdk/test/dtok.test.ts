import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DTOK_MULTIPLIERS_BPS,
  DTOK_RULES,
  DTOK_SCALE,
  LONG_CONTEXT_THRESHOLD_TOKENS,
  MIX_BAND_BPS,
  OUTPUT_MULTIPLIER_BPS,
  REASONING_CAP_RHO,
  mixBand,
  normalizeUsage,
  outputMultiplier,
  scaledToDTok,
  usageFromOpenAI,
  type TokenUsage,
} from '../src/dtok.js';

const G2 = { grade: 2 } as const;
const total = (usage: TokenUsage, grade = 2): number => normalizeUsage(usage, { grade }).total;

describe('dTok normalization (doc 04 §2.1)', () => {
  it('rulebook constants', () => {
    assert.deepEqual({ ...DTOK_MULTIPLIERS_BPS }, {
      uncachedInput: 10_000,
      toolDefinitions: 10_000,
      cacheRead: 1_000,
      cacheWrite5m: 12_500,
      cacheWrite1h: 20_000,
      longContext: 20_000,
      batch: 5_000,
    });
    assert.deepEqual(OUTPUT_MULTIPLIER_BPS, { 1: 50_000, 2: 50_000, 3: 40_000, 4: 30_000 });
    assert.equal(REASONING_CAP_RHO, 4);
    assert.equal(LONG_CONTEXT_THRESHOLD_TOKENS, 200_000);
    assert.equal(MIX_BAND_BPS, 3_500);
  });

  it('uncached input ×1.00', () => assert.equal(total({ inputTokens: 1_000 }), 1_000));
  it('tool-definition overhead ×1.00, as uncached input', () => {
    const b = normalizeUsage({ toolDefinitionTokens: 400 }, G2);
    assert.equal(b.components.toolDefinitions, 400);
    assert.equal(b.inputDTok, 400);
  });
  it('cache read ×0.10', () => assert.equal(total({ cacheReadTokens: 1_000 }), 100));
  it('cache write 5-minute TTL ×1.25', () => assert.equal(total({ cacheWrite5mTokens: 1_000 }), 1_250));
  it('cache write 1-hour TTL ×2.00', () => assert.equal(total({ cacheWrite1hTokens: 1_000 }), 2_000));

  it('visible output ×R_out per grade: 5.0, 5.0, 4.0, 3.0', () => {
    assert.deepEqual(
      [1, 2, 3, 4].map((g) => total({ outputTokens: 100 }, g)),
      [500, 500, 400, 300],
    );
    assert.deepEqual([1, 2, 3, 4].map(outputMultiplier), [5, 5, 4, 3]);
    assert.equal(normalizeUsage({ outputTokens: 1 }, { grade: 3 }).outputMultiplier, 4);
  });

  it('reasoning counts as output up to ρ = 4 × visible output; the excess is reported only', () => {
    const under = normalizeUsage({ outputTokens: 100, reasoningTokens: 300 }, G2);
    assert.equal(under.components.reasoning, 1_500);
    assert.equal(under.reasoningCountedTokens, 300);
    assert.equal(under.reasoningExcessTokens, 0);

    const over = normalizeUsage({ outputTokens: 100, reasoningTokens: 1_000 }, G2);
    assert.equal(over.components.reasoning, 2_000);
    assert.equal(over.reasoningCountedTokens, 400);
    assert.equal(over.reasoningExcessTokens, 600);
    assert.equal(over.outputDTok, 2_500);

    const noOutput = normalizeUsage({ reasoningTokens: 50 }, G2);
    assert.equal(noOutput.total, 0);
    assert.equal(noOutput.reasoningExcessTokens, 50);
  });

  it('context above 200,000 tokens doubles every input component, not output', () => {
    assert.equal(normalizeUsage({ inputTokens: 200_000 }, G2).longContext, false);
    assert.equal(total({ inputTokens: 200_000 }), 200_000);
    const long = normalizeUsage({ inputTokens: 200_001 }, G2);
    assert.equal(long.longContext, true);
    assert.equal(long.total, 400_002);
    assert.equal(total({ cacheReadTokens: 250_000 }), 50_000);
    const explicit = normalizeUsage({ inputTokens: 1_000, outputTokens: 100, contextTokens: 300_000 }, G2);
    assert.equal(explicit.components.input, 2_000);
    assert.equal(explicit.components.output, 500);
    assert.equal(explicit.contextTokens, 300_000);
  });

  it('batch delivery halves the whole request', () => {
    const b = normalizeUsage({ inputTokens: 1_000, outputTokens: 100, batch: true }, G2);
    assert.equal(b.batch, true);
    assert.equal(b.total, 750);
  });

  it('combined request', () => {
    const usage: TokenUsage = {
      inputTokens: 120_000,
      toolDefinitionTokens: 400,
      cacheReadTokens: 90_000,
      cacheWrite5mTokens: 10_000,
      outputTokens: 2_000,
      reasoningTokens: 10_000,
    };
    const b = normalizeUsage(usage, G2);
    assert.equal(b.contextTokens, 220_400);
    assert.equal(b.longContext, true);
    assert.deepEqual(b.components, {
      input: 240_000,
      toolDefinitions: 800,
      cacheRead: 18_000,
      cacheWrite5m: 25_000,
      cacheWrite1h: 0,
      output: 10_000,
      reasoning: 40_000,
    });
    assert.equal(b.inputDTok, 283_800);
    assert.equal(b.outputDTok, 50_000);
    assert.equal(b.total, 333_800);
    assert.equal(b.totalScaled, 333_800n * DTOK_SCALE);
    assert.equal(b.outputScaled, 50_000n * DTOK_SCALE);
    assert.equal(b.reasoningExcessTokens, 2_000);
    assert.equal(normalizeUsage({ ...usage, batch: true }, G2).total, 166_900);
  });

  it('fractional dTok are exact in scaled units', () => {
    assert.equal(normalizeUsage({ cacheReadTokens: 7 }, G2).totalScaled, 70_000n); // 0.7
    assert.equal(normalizeUsage({ cacheWrite5mTokens: 3 }, G2).totalScaled, 375_000n); // 3.75
    assert.equal(normalizeUsage({ cacheReadTokens: 1, batch: true }, G2).totalScaled, 5_000n); // 0.05
    // An odd R_out frozen at listing, halved by batch: 1 × 4.5001 × 0.5 = 2.25005 dTok, still exact.
    const odd = normalizeUsage({ outputTokens: 1, batch: true }, { grade: 2, outputMultiplierBps: 45_001 });
    assert.equal(odd.totalScaled, 225_005n);
    assert.equal(odd.outputMultiplier, 4.5001);
  });

  it('an empty request is zero', () => {
    const b = normalizeUsage({}, { grade: 4 });
    assert.equal(b.total, 0);
    assert.equal(b.totalScaled, 0n);
    assert.equal(b.contextTokens, 0);
    assert.equal(b.longContext, false);
  });

  it('rejects invalid counts, grades and multipliers', () => {
    assert.throws(() => normalizeUsage({ inputTokens: -1 }, G2), RangeError);
    assert.throws(() => normalizeUsage({ outputTokens: 1.5 }, G2), RangeError);
    assert.throws(() => normalizeUsage({ inputTokens: 1 }, { grade: 5 }), RangeError);
    assert.throws(() => normalizeUsage({ inputTokens: 1 }, { grade: 2, outputMultiplierBps: 0 }), RangeError);
    assert.throws(() => normalizeUsage({ inputTokens: 1 }, { grade: 2, outputMultiplierBps: 1.5 }), RangeError);
    assert.throws(() => outputMultiplier(0), RangeError);
  });
});

describe('scaledToDTok', () => {
  it('rounds a started dTok up by default', () => {
    assert.equal(scaledToDTok(150_001n), 2n);
    assert.equal(scaledToDTok(150_001n, 'floor'), 1n);
    assert.equal(scaledToDTok(200_000n), 2n);
    assert.equal(scaledToDTok(0n), 0n);
    assert.throws(() => scaledToDTok(-1n), RangeError);
  });
});

describe('usageFromOpenAI', () => {
  it('maps cached prompt tokens to cache reads and splits reasoning out of the completion', () => {
    const usage = usageFromOpenAI({
      prompt_tokens: 1_200,
      completion_tokens: 500,
      total_tokens: 1_700,
      prompt_tokens_details: { cached_tokens: 1_000 },
      completion_tokens_details: { reasoning_tokens: 300 },
    });
    assert.deepEqual(usage, {
      inputTokens: 200,
      cacheReadTokens: 1_000,
      outputTokens: 200,
      reasoningTokens: 300,
      contextTokens: 1_200,
      batch: false,
    });
    // 200 input + 100 cache read + 200 × 5 output + 300 × 5 reasoning (cap 800).
    assert.equal(normalizeUsage(usage, G2).total, 2_800);
  });

  it('backends that report reasoning separately from completion tokens', () => {
    const usage = usageFromOpenAI(
      { prompt_tokens: 50, completion_tokens: 500, reasoning_tokens: 300, prompt_tokens_details: null },
      { reasoningIncludedInCompletion: false, batch: true },
    );
    assert.deepEqual(usage, {
      inputTokens: 50,
      cacheReadTokens: 0,
      outputTokens: 500,
      reasoningTokens: 300,
      contextTokens: 50,
      batch: true,
    });
  });

  it('the gateway node protocol shape (no details)', () => {
    assert.deepEqual(usageFromOpenAI({ prompt_tokens: 10, completion_tokens: 20 }), {
      inputTokens: 10,
      cacheReadTokens: 0,
      outputTokens: 20,
      reasoningTokens: 0,
      contextTokens: 10,
      batch: false,
    });
  });

  it('rejects inconsistent usage', () => {
    assert.throws(() => usageFromOpenAI({ prompt_tokens: 10, completion_tokens: 0, prompt_tokens_details: { cached_tokens: 11 } }), RangeError);
    assert.throws(
      () => usageFromOpenAI({ prompt_tokens: 10, completion_tokens: 5, completion_tokens_details: { reasoning_tokens: 6 } }),
      RangeError,
    );
    assert.throws(() => usageFromOpenAI({ prompt_tokens: -1, completion_tokens: 0 }), RangeError);
  });
});

describe('mix band', () => {
  it('caps output-derived dTok at 35% of the draw', () => {
    assert.deepEqual(mixBand({ outputScaled: 400n, totalScaled: 1_000n }), {
      shareBps: 4_000,
      capScaled: 350n,
      excessScaled: 50n,
      excessDTok: 50 / Number(DTOK_SCALE),
      withinBand: false,
    });
    const ok = mixBand({ outputScaled: 300n * DTOK_SCALE, totalScaled: 1_000n * DTOK_SCALE });
    assert.equal(ok.withinBand, true);
    assert.equal(ok.shareBps, 3_000);
    assert.equal(ok.excessDTok, 0);
    assert.deepEqual(mixBand({ outputScaled: 0n, totalScaled: 0n }).shareBps, 0);
  });

  it('works on sums of request breakdowns', () => {
    const a = normalizeUsage({ inputTokens: 1_000, outputTokens: 100 }, G2); // 1,500 total, 500 output
    const b = normalizeUsage({ inputTokens: 200, outputTokens: 200 }, G2); // 1,200 total, 1,000 output
    const band = mixBand({ outputScaled: a.outputScaled + b.outputScaled, totalScaled: a.totalScaled + b.totalScaled });
    assert.equal(band.shareBps, 5_555);
    assert.equal(band.excessDTok, 1_500 - 945);
  });

  it('rejects impossible draws', () => {
    assert.throws(() => mixBand({ outputScaled: 2n, totalScaled: 1n }), RangeError);
    assert.throws(() => mixBand({ outputScaled: -1n, totalScaled: 1n }), RangeError);
  });
});

describe('methodology table', () => {
  it('lists every rule', () => {
    assert.equal(DTOK_RULES.length, 9);
    assert.ok(DTOK_RULES.some((r) => r.dTokPerToken === 'R_out: 5.0 (G1) · 5.0 (G2) · 4.0 (G3) · 3.0 (G4)'));
    assert.ok(DTOK_RULES.some((r) => r.dTokPerToken === 'R_out, up to ρ = 4.0 × visible output'));
    assert.ok(DTOK_RULES.some((r) => r.component === 'Request with context > 200,000 tokens'));
  });
});
