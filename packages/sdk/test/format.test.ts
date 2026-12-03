import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  PRICE_UNIT,
  annotate,
  formatAmount,
  formatBps,
  formatDTPM,
  formatDTok,
  formatDecimal,
  formatDuration,
  formatIsoUtc,
  formatLots,
  formatN,
  formatPrice,
  formatToken,
  formatUsd,
  formatUtc,
  groupDigits,
  parseDecimal,
  parsePrice,
  parseUsd,
  shortAddress,
} from '../src/format.js';

const AT = 1_796_378_400; // 2026-12-04T10:00:00Z
const AT_SECONDS = 1_796_380_635; // 10:37:15

describe('decimal formatting', () => {
  it('fixed point with grouping and half-away-from-zero rounding', () => {
    assert.equal(formatDecimal(1_296_000_000n, { dp: 2 }), '1,296.00');
    assert.equal(formatDecimal(1_800_000n), '1.800000');
    assert.equal(formatDecimal(1_234_567n, { dp: 3 }), '1.235');
    assert.equal(formatDecimal(1_234_499n, { dp: 3 }), '1.234');
    assert.equal(formatDecimal(-1_234_500n, { dp: 3 }), '-1.235');
    assert.equal(formatDecimal(-400n, { dp: 2 }), '0.00', 'no negative zero');
    assert.equal(formatDecimal(1_234_567, { decimals: 0 }), '1,234,567');
    assert.equal(formatDecimal(1_234_567, { decimals: 0, grouping: false }), '1234567');
    assert.equal(formatDecimal(1n, { decimals: 2, dp: 4 }), '0.0100');
    assert.equal(formatDecimal(999_999_999n, { dp: 0 }), '1,000');
    assert.throws(() => formatDecimal(1n, { decimals: -1 }), RangeError);
    assert.throws(() => formatDecimal(1.5), TypeError);
    assert.equal(groupDigits('1234567'), '1,234,567');
    assert.equal(groupDigits('123'), '123');
    assert.equal(groupDigits('1234567', ' '), '1 234 567');
  });

  it('settlement-token amounts, dollars and tokens', () => {
    assert.equal(formatAmount(1_800_000n), '1.800000');
    assert.equal(formatAmount(270_000n, { dp: 2 }), '0.27');
    assert.equal(formatUsd(1_296_000_000n), '$1,296.00');
    assert.equal(formatUsd(1_800_000n), '$1.80');
    assert.equal(formatUsd(-1_800_000n), '-$1.80');
    assert.equal(formatUsd(1_234_567n, { dp: 4 }), '$1.2346');
    assert.equal(formatToken(25_000_000n, 'tUSDC'), '25.00 tUSDC');
    assert.equal(formatToken(10n ** 18n, 'TNEG', { decimals: 18, dp: 4 }), '1.0000 TNEG');
  });

  it('prices carry their unit', () => {
    assert.equal(PRICE_UNIT, '/M dTok');
    assert.equal(formatPrice(2_450_000n), '$2.450 /M dTok');
    assert.equal(formatPrice(2_450_000n, { unit: false }), '$2.450');
    assert.equal(formatPrice(3_000_000n, { dp: 2 }), '$3.00 /M dTok');
  });

  it('dTok, dTPM, lots, bps and n', () => {
    assert.equal(formatDTok(600_000n), '600,000 dTok');
    assert.equal(formatDTok(600_000n, { compact: true }), '600k dTok');
    assert.equal(formatDTok(14_400_000n, { compact: true }), '14.4M dTok');
    assert.equal(formatDTok(432_000_000n, { compact: true }), '432M dTok');
    assert.equal(formatDTok(1_234_000_000n, { compact: true }), '1.23B dTok');
    assert.equal(formatDTok(999_999n, { compact: true }), '1M dTok');
    assert.equal(formatDTok(999_994_999n, { compact: true }), '999.99M dTok');
    assert.equal(formatDTok(1_000n, { compact: true }), '1k dTok');
    assert.equal(formatDTok(1_500n, { compact: true }), '1.5k dTok');
    assert.equal(formatDTok(2_000_000_000_000n, { compact: true }), '2,000B dTok');
    assert.equal(formatDTok(999n, { compact: true }), '999 dTok');
    assert.equal(formatDTok(-14_400_000n, { compact: true }), '-14.4M dTok');
    assert.equal(formatDTok(0n, { compact: true }), '0 dTok');
    assert.equal(formatDTok(14_400_000n, { compact: true, unit: false }), '14.4M');
    assert.equal(formatDTPM(3), '30,000 dTPM');
    assert.equal(formatLots(1), '1 lot');
    assert.equal(formatLots(10n), '10 lots');
    assert.equal(formatLots(0), '0 lots');
    assert.equal(formatBps(600), '6.00%');
    assert.equal(formatBps(40), '0.40%');
    assert.equal(formatBps(1_500, 0), '15%');
    assert.equal(formatBps(8_200, 1), '82.0%');
    assert.equal(formatN(7), 'n = 7');
    assert.equal(formatN(12_345n), 'n = 12,345');
  });
});

describe('time formatting', () => {
  it('UTC timestamps in brand style', () => {
    assert.equal(formatUtc(AT), '4 Dec 2026 10:00 UTC');
    assert.equal(formatUtc(AT_SECONDS), '4 Dec 2026 10:37 UTC');
    assert.equal(formatUtc(AT_SECONDS, 'day'), '4 Dec 2026');
    assert.equal(formatUtc(AT_SECONDS, 'hour'), '4 Dec 2026 10:00 UTC');
    assert.equal(formatUtc(AT_SECONDS, 'second'), '4 Dec 2026 10:37:15 UTC');
    assert.equal(formatUtc(0n), '1 Jan 1970 00:00 UTC');
    assert.equal(formatIsoUtc(AT), '2026-12-04T10:00:00Z');
    assert.throws(() => formatUtc(-1), RangeError);
  });

  it('annotate: value · timestamp · n', () => {
    assert.equal(annotate(formatPrice(2_450_000n), { at: AT, n: 7 }), '$2.450 /M dTok · 4 Dec 2026 10:00 UTC · n = 7');
    assert.equal(annotate('$1.80', { at: AT, precision: 'day' }), '$1.80 · 4 Dec 2026');
    assert.equal(annotate('$1.80', { n: 0 }), '$1.80 · n = 0');
    assert.equal(annotate('$1.80', {}), '$1.80');
  });

  it('durations in the largest exact units', () => {
    assert.equal(formatDuration(3_600), '1 h');
    assert.equal(formatDuration(5_400), '1 h 30 min');
    assert.equal(formatDuration(1_209_600n), '14 d');
    assert.equal(formatDuration(90_061), '1 d 1 h 1 min 1 s');
    assert.equal(formatDuration(0), '0 s');
    assert.throws(() => formatDuration(-1), RangeError);
  });
});

describe('addresses', () => {
  it('shortens hex strings', () => {
    assert.equal(shortAddress('0x70997970C51812dc3A010C7d01b50e0d17dc79C8'), '0x7099…79C8');
    assert.equal(shortAddress('0x70997970C51812dc3A010C7d01b50e0d17dc79C8', 6, 4), '0x709979…79C8');
    assert.equal(shortAddress('0x1234'), '0x1234');
    assert.throws(() => shortAddress('70997970C51812dc3A010C7d01b50e0d17dc79C8'), TypeError);
  });
});

describe('parsing', () => {
  it('parses decimal amounts exactly', () => {
    assert.equal(parseDecimal('1,296.5'), 1_296_500_000n);
    assert.equal(parseUsd('1.80'), 1_800_000n);
    assert.equal(parseUsd('$1,296.00'), 1_296_000_000n);
    assert.equal(parseUsd('-$1.80'), -1_800_000n);
    assert.equal(parseUsd('$-1.80'), -1_800_000n);
    assert.equal(parseUsd(' 0.000001 '), 1n);
    assert.equal(parseUsd('.5'), 500_000n);
    assert.equal(parseUsd('5.'), 5_000_000n);
    assert.equal(parseDecimal('12', 0), 12n);
    assert.equal(parseDecimal('1.5', 18), 1_500_000_000_000_000_000n);
  });

  it('rejects anything that is not a plain decimal', () => {
    assert.throws(() => parseUsd('1.0000001'), RangeError);
    for (const bad of ['1e6', '1,23', '1,2345', '', '.', '-', '--1', '-$-1', 'abc', '$', '1.2.3', '0x10']) {
      assert.throws(() => parseUsd(bad), SyntaxError, bad);
    }
    assert.throws(() => parseDecimal('1', -1), RangeError);
  });

  it('parses prices with or without the unit', () => {
    assert.equal(parsePrice('2.45'), 2_450_000n);
    assert.equal(parsePrice('$2.450 /M dTok'), 2_450_000n);
    assert.equal(parsePrice('2.450/M dTok'), 2_450_000n);
    assert.throws(() => parsePrice('-1'), RangeError);
  });

  it('formatUsd and parseUsd round-trip', () => {
    for (const v of [0n, 1n, 1_800_000n, -1_800_000n, 1_296_000_000n, 123_456_789_012n]) {
      assert.equal(parseUsd(formatUsd(v, { dp: 6 })), v);
      assert.equal(parsePrice(formatPrice(v < 0n ? -v : v, { dp: 6 })), v < 0n ? -v : v);
    }
  });
});
