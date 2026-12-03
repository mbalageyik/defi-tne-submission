import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hexToBytes, type Address, type Hex } from 'viem';
import { generatePrivateKey, mnemonicToAccount, privateKeyToAccount } from 'viem/accounts';
import {
  API_KEY_PREFIX,
  ApiKeyError,
  DEFAULT_API_KEY_TTL_SECONDS,
  MAX_API_KEY_LENGTH,
  MAX_API_KEY_TTL_SECONDS,
  apiKeyFromAuthorization,
  apiKeyMessage,
  createApiKey,
  encodeApiKey,
  newApiKeyNonce,
  parseApiKey,
  verifyApiKey,
  type ApiKeyErrorCode,
  type ApiKeySigner,
} from '../src/apiKey.js';
import { base64UrlEncode } from '../src/util.js';

const buyer = mnemonicToAccount('test test test test test test test test test test test junk', { addressIndex: 3 });
const stranger = privateKeyToAccount(generatePrivateKey());
const NOW = 1_796_378_400; // 2026-12-04T10:00:00Z
const NONCE = '0123456789abcdef0123456789abcdef';

const b64json = (value: unknown): string => base64UrlEncode(new TextEncoder().encode(JSON.stringify(value)));
const sigPart = (sig: Hex): string => base64UrlEncode(hexToBytes(sig));

const codeOf = (fn: () => unknown): ApiKeyErrorCode | undefined => {
  try {
    fn();
    return undefined;
  } catch (e) {
    assert.ok(e instanceof ApiKeyError, `expected ApiKeyError, got ${String(e)}`);
    return e.code;
  }
};

async function verifyCode(key: string, now = NOW): Promise<ApiKeyErrorCode | 'ok'> {
  const r = await verifyApiKey(key, { now });
  return r.ok ? 'ok' : r.code;
}

describe('API key creation', () => {
  it('signs the canonical message and encodes payload and signature', async () => {
    const k = await createApiKey({ signer: buyer, now: NOW, nonce: NONCE });
    assert.deepEqual(k.payload, { v: 1, buyer: buyer.address, exp: NOW + DEFAULT_API_KEY_TTL_SECONDS, nonce: NONCE });
    assert.equal(
      k.message,
      [
        'Exchange of AI: API key',
        '',
        'Sign to create an API key for the Exchange of AI gateway.',
        'Signing does not send a transaction and does not move funds.',
        '',
        'Buyer: 0x90F79bf6EB2c4f870365E785982E1f101E93b906',
        'Expires: 2027-01-03T10:00:00Z (1798970400)',
        `Nonce: ${NONCE}`,
        'Version: 1',
      ].join('\n'),
    );
    assert.equal(k.signature, await buyer.signMessage({ message: k.message }));
    assert.ok(k.key.startsWith(API_KEY_PREFIX));
    const [payloadPart, signaturePart] = k.key.slice(API_KEY_PREFIX.length).split('.');
    assert.equal(payloadPart, b64json({ v: 1, buyer: buyer.address, exp: NOW + DEFAULT_API_KEY_TTL_SECONDS, nonce: NONCE }));
    assert.equal(signaturePart, sigPart(k.signature));
    assert.match(k.key, /^tne_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    assert.ok(k.key.length < MAX_API_KEY_LENGTH);
  });

  it('works with any personal_sign signer and a random nonce', async () => {
    const signer: ApiKeySigner = {
      address: buyer.address.toLowerCase() as Address,
      signMessage: ({ message }) => buyer.signMessage({ message }),
    };
    const k = await createApiKey({ signer, ttlSeconds: 3_600 });
    assert.equal(k.payload.buyer, buyer.address, 'checksummed');
    assert.match(k.payload.nonce, /^[0-9a-f]{32}$/);
    const r = await verifyApiKey(k.key);
    assert.equal(r.ok, true);
  });

  it('validates the lifetime', async () => {
    await createApiKey({ signer: buyer, now: NOW, nonce: NONCE, ttlSeconds: MAX_API_KEY_TTL_SECONDS });
    await assert.rejects(
      createApiKey({ signer: buyer, now: NOW, ttlSeconds: MAX_API_KEY_TTL_SECONDS + 1 }),
      (e: unknown) => e instanceof ApiKeyError && e.code === 'lifetime_too_long',
    );
    await assert.rejects(
      createApiKey({ signer: buyer, now: NOW, ttlSeconds: 0 }),
      (e: unknown) => e instanceof ApiKeyError && e.code === 'invalid_payload',
    );
    await assert.rejects(
      createApiKey({ signer: buyer, now: NOW, nonce: 'XYZ' }),
      (e: unknown) => e instanceof ApiKeyError && e.code === 'invalid_payload',
    );
  });

  it('refuses a clock value that is not whole unix seconds', async () => {
    for (const now of [Number.NaN, Number.POSITIVE_INFINITY, NOW + 0.5, -1]) {
      await assert.rejects(createApiKey({ signer: buyer, now, nonce: NONCE }), TypeError, String(now));
    }
    // A millisecond clock is a whole number, so the key is created, but its lifetime then exceeds
    // what any verifier allows.
    const ms = await createApiKey({ signer: buyer, now: NOW * 1_000, nonce: NONCE });
    assert.equal(await verifyCode(ms.key), 'lifetime_too_long');
  });

  it('random nonces are 128-bit lowercase hex', () => {
    const a = newApiKeyNonce();
    assert.match(a, /^[0-9a-f]{32}$/);
    assert.notEqual(a, newApiKeyNonce());
  });

  it('encodeApiKey refuses a signature that is not 65 bytes', () => {
    const payload = { v: 1, buyer: buyer.address, exp: NOW, nonce: NONCE } as const;
    assert.equal(codeOf(() => encodeApiKey(payload, `0x${'11'.repeat(64)}`)), 'invalid_signature');
  });
});

describe('API key verification', () => {
  it('accepts a valid key and reports the buyer', async () => {
    const k = await createApiKey({ signer: buyer, now: NOW, nonce: NONCE });
    const r = await verifyApiKey(k.key, { now: NOW + 60 });
    assert.deepEqual(r, { ok: true, buyer: buyer.address, exp: k.payload.exp, nonce: NONCE, payload: k.payload });
    assert.deepEqual(parseApiKey(k.key), { payload: k.payload, signature: k.signature, message: k.message });
  });

  it('expires at exp', async () => {
    const k = await createApiKey({ signer: buyer, now: NOW, nonce: NONCE, ttlSeconds: 600 });
    assert.equal(await verifyCode(k.key, NOW + 599), 'ok');
    assert.equal(await verifyCode(k.key, NOW + 600), 'expired');
    assert.equal(await verifyCode(k.key, NOW + 86_400), 'expired');
  });

  it('refuses keys that live longer than the gateway allows', async () => {
    const k = await createApiKey({ signer: buyer, now: NOW, nonce: NONCE });
    const r = await verifyApiKey(k.key, { now: NOW, maxTtlSeconds: 3_600 });
    assert.equal(r.ok, false);
    assert.equal(!r.ok && r.code, 'lifetime_too_long');
  });

  it('rejects invalid options instead of checking against a broken clock', async () => {
    const k = await createApiKey({ signer: buyer, now: NOW, nonce: NONCE });
    for (const now of [Number.NaN, NOW + 0.5, -1]) await assert.rejects(verifyApiKey(k.key, { now }), TypeError, String(now));
    for (const maxTtlSeconds of [Number.NaN, -1, 1.5]) {
      await assert.rejects(verifyApiKey(k.key, { now: NOW, maxTtlSeconds }), TypeError, String(maxTtlSeconds));
    }
    // Options are checked before the key, so a malformed key does not hide a broken clock.
    await assert.rejects(verifyApiKey('abc', { now: Number.NaN }), TypeError);
  });

  it('detects tampering with the payload or the signature', async () => {
    const k = await createApiKey({ signer: buyer, now: NOW, nonce: NONCE });
    // Payload edited, signature kept.
    assert.equal(await verifyCode(encodeApiKey({ ...k.payload, exp: k.payload.exp + 86_400 }, k.signature)), 'invalid_signature');
    assert.equal(await verifyCode(encodeApiKey({ ...k.payload, buyer: stranger.address }, k.signature)), 'invalid_signature');
    // A valid signature by someone else, and the buyer's signature over another message.
    assert.equal(await verifyCode(encodeApiKey(k.payload, await stranger.signMessage({ message: k.message }))), 'invalid_signature');
    assert.equal(await verifyCode(encodeApiKey(k.payload, await buyer.signMessage({ message: 'hello' }))), 'invalid_signature');
    // Corrupted signature bytes.
    const sig = hexToBytes(k.signature);
    sig[10] = sig[10]! ^ 0xff;
    const corrupted = `${API_KEY_PREFIX}${k.key.slice(API_KEY_PREFIX.length).split('.')[0]}.${base64UrlEncode(sig)}`;
    assert.equal(await verifyCode(corrupted), 'invalid_signature');
  });

  it('a lowercase buyer in the payload is checksummed before the message is rebuilt', async () => {
    const payload = { v: 1, buyer: buyer.address, exp: NOW + 600, nonce: NONCE } as const;
    const signature = await buyer.signMessage({ message: apiKeyMessage(payload) });
    const key = `${API_KEY_PREFIX}${b64json({ ...payload, buyer: buyer.address.toLowerCase() })}.${sigPart(signature)}`;
    assert.equal(await verifyCode(key), 'ok');
    assert.equal(parseApiKey(key).payload.buyer, buyer.address);
  });

  it('reports malformed keys with a reason code and never throws', async () => {
    const good = await createApiKey({ signer: buyer, now: NOW, nonce: NONCE });
    const sig = sigPart(good.signature);
    const payload = { v: 1, buyer: buyer.address, exp: NOW + 600, nonce: NONCE };
    const cases: readonly [string, ApiKeyErrorCode][] = [
      ['abc', 'malformed'],
      ['tne_', 'malformed'],
      [`tne_${b64json(payload)}`, 'malformed'],
      [`tne_${b64json(payload)}.${sig}.x`, 'malformed'],
      [`tne_!!!!.${sig}`, 'malformed'],
      [`tne_${base64UrlEncode(new TextEncoder().encode('not json'))}.${sig}`, 'malformed'],
      [`tne_${b64json(payload)}.${base64UrlEncode(new Uint8Array(64))}`, 'malformed'],
      [`tne_${'A'.repeat(MAX_API_KEY_LENGTH)}.${sig}`, 'malformed'],
      [`tne_${b64json([1, 2])}.${sig}`, 'invalid_payload'],
      [`tne_${b64json({ ...payload, extra: 1 })}.${sig}`, 'invalid_payload'],
      [`tne_${b64json({ v: 1, buyer: buyer.address, exp: NOW })}.${sig}`, 'invalid_payload'],
      [`tne_${b64json({ ...payload, v: 2 })}.${sig}`, 'unsupported_version'],
      [`tne_${b64json({ ...payload, nonce: NONCE.toUpperCase() })}.${sig}`, 'invalid_payload'],
      [`tne_${b64json({ ...payload, nonce: 'abc' })}.${sig}`, 'invalid_payload'],
      [`tne_${b64json({ ...payload, buyer: '0x1234' })}.${sig}`, 'invalid_payload'],
      [`tne_${b64json({ ...payload, exp: 1.5 })}.${sig}`, 'invalid_payload'],
      [`tne_${b64json({ ...payload, exp: '1798970400' })}.${sig}`, 'invalid_payload'],
      [`tne_${b64json({ ...payload, exp: 9_000_000_000_000 })}.${sig}`, 'invalid_payload'],
    ];
    for (const [key, code] of cases) {
      assert.equal(codeOf(() => parseApiKey(key)), code, key);
      assert.equal(await verifyCode(key), code, key);
    }
    assert.equal(await verifyCode(undefined as unknown as string), 'malformed');
  });
});

describe('Authorization header', () => {
  it('extracts bearer tokens only', () => {
    assert.equal(apiKeyFromAuthorization('Bearer tne_a.b'), 'tne_a.b');
    assert.equal(apiKeyFromAuthorization('bearer   tne_a.b  '), 'tne_a.b');
    assert.equal(apiKeyFromAuthorization('Basic dXNlcjpwYXNz'), null);
    assert.equal(apiKeyFromAuthorization('Bearer a b'), null);
    assert.equal(apiKeyFromAuthorization('Bearer'), null);
    assert.equal(apiKeyFromAuthorization(''), null);
    assert.equal(apiKeyFromAuthorization(null), null);
    assert.equal(apiKeyFromAuthorization(undefined), null);
  });
});
