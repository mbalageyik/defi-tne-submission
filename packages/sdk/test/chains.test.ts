import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  FUJI_CHAIN_ID,
  LOCALHOST_CHAIN_ID,
  TNE_L1_CHAIN_ID,
  avalancheFuji,
  chains,
  explorerUrl,
  getChain,
  isLocalChain,
  isSupportedChainId,
  localhost,
  tneL1Local,
  withRpcUrl,
} from '../src/chains.js';

describe('chains', () => {
  it('defines the three networks', () => {
    assert.deepEqual(
      chains.map((c) => c.id),
      [31337, 43113, 202612],
    );
    assert.equal(LOCALHOST_CHAIN_ID, localhost.id);
    assert.equal(FUJI_CHAIN_ID, avalancheFuji.id);
    assert.equal(TNE_L1_CHAIN_ID, tneL1Local.id);
    assert.equal(tneL1Local.name, 'T&E Compute L1 (local)');
    assert.deepEqual(tneL1Local.nativeCurrency, { name: 'T&E Gas', symbol: 'TNEG', decimals: 18 });
    assert.deepEqual(tneL1Local.rpcUrls.default.http, ['http://127.0.0.1:8546']);
    assert.deepEqual(localhost.rpcUrls.default.http, ['http://127.0.0.1:8545']);
    assert.equal(avalancheFuji.nativeCurrency.symbol, 'AVAX');
  });

  it('lookups', () => {
    assert.equal(getChain(43113), avalancheFuji);
    assert.equal(getChain(1), undefined);
    assert.equal(isSupportedChainId(202612), true);
    assert.equal(isSupportedChainId(1), false);
    assert.equal(isLocalChain(31337), true);
    assert.equal(isLocalChain(202612), true);
    assert.equal(isLocalChain(43113), false);
  });

  it('withRpcUrl makes a copy with the new default RPC', () => {
    const c = withRpcUrl(avalancheFuji, 'https://fuji.example/rpc');
    assert.deepEqual(c.rpcUrls.default.http, ['https://fuji.example/rpc']);
    assert.notDeepEqual(avalancheFuji.rpcUrls.default.http, ['https://fuji.example/rpc']);
    assert.equal(c.id, 43113);
    assert.deepEqual(withRpcUrl(localhost, 'ws://127.0.0.1:9650/ext/bc/x/ws').rpcUrls.default.http, [
      'ws://127.0.0.1:9650/ext/bc/x/ws',
    ]);
    assert.throws(() => withRpcUrl(localhost, '127.0.0.1:8545'), TypeError);
  });

  it('explorer links', () => {
    const tx = `0x${'ab'.repeat(32)}`;
    assert.equal(explorerUrl(43113, 'tx', tx), `https://testnet.snowtrace.io/tx/${tx}`);
    assert.equal(explorerUrl(43113, 'block', 123n), 'https://testnet.snowtrace.io/block/123');
    assert.equal(explorerUrl(31337, 'address', '0x0000000000000000000000000000000000000001'), null);
    assert.equal(
      explorerUrl(202612, 'address', '0x0000000000000000000000000000000000000001', 'https://explorer.example/'),
      'https://explorer.example/address/0x0000000000000000000000000000000000000001',
    );
    assert.equal(explorerUrl(43113, 'tx', tx, null), `https://testnet.snowtrace.io/tx/${tx}`);
  });
});
