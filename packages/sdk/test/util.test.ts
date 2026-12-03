import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MAX_DATE_SECONDS, base64UrlDecode, base64UrlEncode, pad, toSafeNumber, toTimestamp, toUint } from '../src/util.js';

const text = (s: string): Uint8Array => new TextEncoder().encode(s);

describe('base64url (RFC 4648 §5, no padding)', () => {
  it('encodes the RFC test vectors', () => {
    const vectors: readonly [string, string][] = [
      ['', ''],
      ['f', 'Zg'],
      ['fo', 'Zm8'],
      ['foo', 'Zm9v'],
      ['foob', 'Zm9vYg'],
      ['fooba', 'Zm9vYmE'],
      ['foobar', 'Zm9vYmFy'],
    ];
    for (const [plain, encoded] of vectors) {
      assert.equal(base64UrlEncode(text(plain)), encoded);
      assert.deepEqual(base64UrlDecode(encoded), text(plain));
    }
    assert.equal(base64UrlEncode(new Uint8Array([0xfb, 0xff])), '-_8');
    assert.deepEqual(base64UrlDecode('-_8'), new Uint8Array([0xfb, 0xff]));
  });

  it('round-trips every byte value', () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    for (let n = 0; n <= all.length; n += 37) assert.deepEqual(base64UrlDecode(base64UrlEncode(all.subarray(0, n))), all.subarray(0, n));
  });

  it('decodes strictly', () => {
    assert.throws(() => base64UrlDecode('Z'), SyntaxError, 'impossible length');
    assert.throws(() => base64UrlDecode('Zg=='), SyntaxError, 'padding');
    assert.throws(() => base64UrlDecode('+/8'), SyntaxError, 'standard alphabet');
    assert.throws(() => base64UrlDecode('Zh'), SyntaxError, 'non-canonical trailing bits');
    assert.throws(() => base64UrlDecode('Zm9'), SyntaxError, 'non-canonical trailing bits');
  });
});

describe('integer helpers', () => {
  it('toUint', () => {
    assert.equal(toUint(5, 'x'), 5n);
    assert.equal(toUint(5n, 'x'), 5n);
    assert.throws(() => toUint(-1, 'x'), RangeError);
    assert.throws(() => toUint(-1n, 'x'), RangeError);
    assert.throws(() => toUint(0.5, 'x'), TypeError);
    assert.throws(() => toUint(2 ** 53, 'x'), TypeError);
    assert.throws(() => toUint('1' as unknown as number, 'x'), TypeError);
  });

  it('toSafeNumber and toTimestamp', () => {
    assert.equal(toSafeNumber(2n ** 53n - 1n, 'x'), Number.MAX_SAFE_INTEGER);
    assert.throws(() => toSafeNumber(2n ** 53n, 'x'), RangeError);
    assert.equal(toTimestamp(MAX_DATE_SECONDS), MAX_DATE_SECONDS);
    assert.throws(() => toTimestamp(MAX_DATE_SECONDS + 1), RangeError);
  });

  it('pad', () => {
    assert.equal(pad(7), '07');
    assert.equal(pad(2026, 4), '2026');
    assert.equal(pad(12, 4), '0012');
  });
});
