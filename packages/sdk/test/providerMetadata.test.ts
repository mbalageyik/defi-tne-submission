import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { keccak256, stringToBytes } from 'viem';
import { decodeProviderMetadata, encodeProviderMetadata, modelDigest, providerEntityId } from '../src/providerMetadata.js';

const account = '0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65';

describe('provider metadata URIs', () => {
  it('round-trips through a data:application/json URI, dropping unknown and empty fields', () => {
    const uri = encodeProviderMetadata({ name: ' Lisbon Homelab (RTX 4090) ', models: ['llama3.1:8b'], hardware: '1× RTX 4090', contact: '', backend: 'ollama' });
    assert.ok(uri.startsWith('data:application/json,'));
    assert.deepEqual(decodeProviderMetadata(uri), { name: 'Lisbon Homelab (RTX 4090)', models: ['llama3.1:8b'], hardware: '1× RTX 4090', backend: 'ollama' });
  });

  it('reads base64 data URIs and bare JSON; anything else is null', () => {
    const json = JSON.stringify({ name: 'Ostrava GPU Co-op', endpoint: 'https://node.example' });
    const base64 = `data:application/json;base64,${Buffer.from(json, 'utf8').toString('base64')}`;
    assert.deepEqual(decodeProviderMetadata(base64), { name: 'Ostrava GPU Co-op', endpoint: 'https://node.example' });
    assert.deepEqual(decodeProviderMetadata(json), { name: 'Ostrava GPU Co-op', endpoint: 'https://node.example' });
    for (const bad of ['', 'ipfs://Qm123', '{"models":["x"]}', '{"name":""}', 'data:application/json,%E0%A4%A', '{not json']) {
      assert.equal(decodeProviderMetadata(bad), null, bad);
    }
  });

  it('refuses metadata without a name or longer than 8,192 characters', () => {
    assert.throws(() => encodeProviderMetadata({ name: '  ' }), TypeError);
    assert.throws(() => encodeProviderMetadata({ name: 'n', hardware: 'x'.repeat(9_000) }), RangeError);
  });
});

describe('entity ids and model digests', () => {
  it('wallets sharing a label share an entity; without one each wallet is its own', () => {
    assert.equal(providerEntityId(account, ' Halden Compute '), keccak256(stringToBytes('tne.entity:halden compute')));
    assert.equal(providerEntityId(account, 'halden compute'), providerEntityId('0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc', 'HALDEN COMPUTE'));
    assert.equal(providerEntityId(account), keccak256(stringToBytes(`tne.entity:${account.toLowerCase()}`)));
    assert.equal(providerEntityId(account, '  '), providerEntityId(account));
  });

  it('uses a sha256 weights digest when known, else a digest of the model id', () => {
    const sha = 'ab'.repeat(32);
    assert.equal(modelDigest('llama3.1:8b', sha), `0x${sha}`);
    assert.equal(modelDigest('llama3.1:8b', `sha256:${sha.toUpperCase()}`), `0x${sha}`);
    assert.equal(modelDigest('llama3.1:8b', `0x${sha}`), `0x${sha}`);
    assert.equal(modelDigest('llama3.1:8b'), keccak256(stringToBytes('tne.model:llama3.1:8b')));
    assert.equal(modelDigest('llama3.1:8b', 'not-a-digest'), keccak256(stringToBytes('tne.model:llama3.1:8b')));
  });
});
