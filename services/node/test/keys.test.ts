import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { devAccount } from '@tne/sdk';
import { ConfigError } from '../../shared/env.js';
import { initKeyFile, keyFilePath, loadProviderKey } from '../src/keys.js';

const DEV_KEY_9 = '0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6';

describe('provider keys', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tne-node-keys-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  test('init writes a fresh key readable only by the owner, once', () => {
    const file = keyFilePath(join(dir, 'a'));
    assert.equal(file, join(dir, 'a', 'node', 'key.json'));
    const created = initKeyFile(file);
    assert.equal(created.created, true);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(dirname(file)).mode & 0o777, 0o700);
    const doc = JSON.parse(readFileSync(file, 'utf8')) as { version: number; address: string; privateKey: string };
    assert.equal(doc.version, 1);
    assert.equal(doc.address, created.address);
    assert.match(doc.privateKey, /^0x[0-9a-f]{64}$/);
    assert.deepEqual(initKeyFile(file), { address: created.address, created: false });
    const replaced = initKeyFile(file, true);
    assert.equal(replaced.created, true);
    assert.notEqual(replaced.address, created.address);
    const loaded = loadProviderKey({ file });
    assert.deepEqual([loaded.source, loaded.file, loaded.account.address], ['file', file, replaced.address]);
  });

  test('precedence: --dev-account, then TNE_PROVIDER_KEY, then the key file', () => {
    const file = keyFilePath(join(dir, 'b'));
    initKeyFile(file);
    const dev = loadProviderKey({ devIndex: 4, envKey: DEV_KEY_9, file });
    assert.deepEqual([dev.source, dev.devIndex, dev.account.address], ['dev', 4, devAccount(4).address]);
    const env = loadProviderKey({ envKey: DEV_KEY_9, file });
    assert.deepEqual([env.source, env.account.address], ['env', devAccount(9).address]);
    // the 0x prefix is optional in TNE_PROVIDER_KEY
    assert.equal(loadProviderKey({ envKey: DEV_KEY_9.slice(2), file }).account.address, devAccount(9).address);
  });

  test('errors say what to fix', () => {
    const missing = keyFilePath(join(dir, 'missing'));
    assert.throws(() => loadProviderKey({ file: missing }), (e: unknown) => e instanceof ConfigError && /run `tne-node init`/.test(e.message) && e.message.includes(missing));
    assert.throws(() => loadProviderKey({ envKey: '0x1234', file: missing }), /TNE_PROVIDER_KEY must be a 32-byte hex private key/);
    assert.throws(() => loadProviderKey({ devIndex: 99, file: missing }), /--dev-account must be 0–27/);
    const broken = join(dir, 'broken.json');
    writeFileSync(broken, '{"privateKey": "nope"}');
    assert.throws(() => loadProviderKey({ file: broken }), /holds no valid privateKey/);
    writeFileSync(broken, 'not json');
    assert.throws(() => loadProviderKey({ file: broken }), /cannot read the key file/);
    writeFileSync(broken, JSON.stringify({ version: 1, address: devAccount(4).address, privateKey: DEV_KEY_9 }));
    assert.throws(() => loadProviderKey({ file: broken }), /does not match its private key/);
  });
});
