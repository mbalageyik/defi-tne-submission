/** Demo accounts and the demo-accounts wagmi connector (lib/demoAccounts.ts). */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { avalancheFuji, DEV_ACCOUNTS, devAccount, localhost } from '@tne/sdk';
import { RpcRequestError, SwitchChainError } from 'viem';
import {
  DEFAULT_DEMO_INDEX,
  DEMO_ACCOUNTS,
  DEMO_CONNECTOR_ID,
  DEMO_GROUPS,
  demoAccountAt,
  demoAccountOf,
  demoAccounts,
  HARDHAT_ADDRESSES,
  isDemoConnector,
  type DemoSelection,
  type DemoStore,
} from '../src/lib/demoAccounts.js';
import { ADDR } from './fixtures.js';

describe('demo accounts', () => {
  it('uses the public Hardhat test mnemonic addresses, verified against the SDK derivation', () => {
    for (const a of DEV_ACCOUNTS) assert.equal(HARDHAT_ADDRESSES[a.index], devAccount(a.index).address, `account ${a.index}`);
  });

  it('carries the seed roles and names, and groups every role exactly once', () => {
    assert.equal(DEMO_ACCOUNTS.length, DEV_ACCOUNTS.length);
    assert.equal(demoAccountAt(DEFAULT_DEMO_INDEX).name, 'Indie developer');
    assert.equal(demoAccountAt(5).name, 'Brightwater DC');
    const roles = DEMO_GROUPS.flatMap((g) => g.roles);
    assert.equal(new Set(roles).size, roles.length);
    for (const a of DEMO_ACCOUNTS) assert.ok(roles.includes(a.role), `${a.role} is grouped`);
  });

  it('offers the ten later participants (#18–#27) in their groups', () => {
    assert.equal(DEMO_ACCOUNTS.length, 28);
    const group = (index: number): string | undefined => DEMO_GROUPS.find((g) => g.roles.includes(demoAccountAt(index).role))?.label;
    for (const i of [18, 19, 20, 21]) assert.equal(group(i), 'Providers', `#${i}`);
    for (const i of [22, 23]) assert.equal(group(i), 'Buyers', `#${i}`);
    for (const i of [24, 25, 26, 27]) assert.equal(group(i), 'Liquidity and commitments', `#${i}`);
    assert.equal(demoAccountAt(18).name, 'Ashgrove Compute');
    assert.equal(demoAccountOf('0x87bdce72c06c21cd96219bd8521bdf1f42c78b5e')?.name, 'Tamsin Media');
  });

  it('looks accounts up by address in any case and by index', () => {
    assert.equal(demoAccountOf(ADDR.kestrel.toLowerCase())?.index, 6);
    assert.equal(demoAccountOf('0x0000000000000000000000000000000000000001'), undefined);
    assert.equal(demoAccountOf(undefined), undefined);
    assert.throws(() => demoAccountAt(99), RangeError);
  });
});

function memoryStore(initial?: DemoSelection): DemoStore & { value: DemoSelection | undefined } {
  return {
    value: initial,
    get() {
      return this.value;
    },
    set(selection) {
      this.value = selection;
    },
  };
}

type Sent = { url: string; body: { method: string; params?: unknown } };

function setup(initial?: DemoSelection, reply: (body: Sent['body']) => { result?: unknown; error?: { code: number; message: string } } = () => ({ result: '0xok' })) {
  const store = memoryStore(initial);
  const sent: Sent[] = [];
  const events: [string, unknown][] = [];
  const create = demoAccounts({
    store,
    send: async (url, body) => {
      sent.push({ url, body });
      return reply(body);
    },
  });
  const config = {
    chains: [localhost, avalancheFuji],
    emitter: { emit: (event: string, data?: unknown) => events.push([event, data]) },
  };
  const connector = (create as unknown as (c: typeof config) => ReturnType<typeof create>)(config);
  return { connector, store, sent, events };
}

describe('demo-accounts connector', () => {
  it('starts disconnected as the default account and connects on the local devnet', async () => {
    const { connector, store } = setup();
    assert.equal(connector.id, DEMO_CONNECTOR_ID);
    assert.equal(await connector.isAuthorized(), false);
    await assert.rejects(connector.getAccounts(), /not connected/);
    const result = await connector.connect();
    assert.deepEqual(result, { accounts: [ADDR.indie], chainId: 31337 });
    assert.deepEqual(store.value, { index: DEFAULT_DEMO_INDEX, chainId: 31337, connected: true });
    assert.equal(await connector.isAuthorized(), true);
    assert.deepEqual(await connector.getAccounts(), [ADDR.indie]);
    assert.equal(await connector.getChainId(), 31337);
  });

  it('refuses any chain that is not a local devnet', async () => {
    const { connector } = setup();
    await assert.rejects(connector.connect({ chainId: avalancheFuji.id }), SwitchChainError);
    await assert.rejects(connector.switchChain!({ chainId: avalancheFuji.id }), SwitchChainError);
  });

  it('switches the acting account and tells wagmi when connected', async () => {
    const { connector, store, events } = setup();
    connector.selectAccount(5);
    assert.deepEqual(events, []);
    await connector.connect();
    connector.selectAccount(6);
    assert.deepEqual(events.at(-1), ['change', { accounts: [ADDR.kestrel] }]);
    assert.equal(connector.selectedIndex(), 6);
    assert.equal(store.value?.index, 6);
    assert.throws(() => connector.selectAccount(42), RangeError);
  });

  it('restores the selection and connection after a reload, and forgets the connection on disconnect', async () => {
    const { connector, store } = setup({ index: 9, chainId: 31337, connected: true });
    assert.equal(await connector.isAuthorized(), true);
    assert.deepEqual(await connector.getAccounts(), [ADDR.lisbon]);
    await connector.disconnect();
    assert.equal(store.value?.connected, false);
    assert.equal(await connector.isAuthorized(), false);
  });

  it('ignores a stored selection for an unknown account or chain', async () => {
    const { connector } = setup({ index: 77, chainId: 43113, connected: true });
    assert.equal(connector.selectedIndex(), DEFAULT_DEMO_INDEX);
    assert.equal(await connector.getChainId(), 31337);
  });

  it('answers account and chain requests itself and forwards the rest to the node', async () => {
    const { connector, sent } = setup();
    await connector.connect();
    const provider = await connector.getProvider();
    assert.equal(await provider.request({ method: 'eth_chainId' } as never), '0x7a69');
    assert.deepEqual(await provider.request({ method: 'eth_accounts' } as never), [ADDR.indie]);
    assert.deepEqual(await provider.request({ method: 'eth_requestAccounts' } as never), [ADDR.indie]);
    assert.equal(await provider.request({ method: 'eth_blockNumber' } as never), '0xok');
    assert.deepEqual(sent.at(-1), { url: localhost.rpcUrls.default.http[0], body: { method: 'eth_blockNumber', params: undefined } });
  });

  it('signs personal messages through eth_sign and sends transactions from the acting account', async () => {
    const { connector, sent } = setup();
    await connector.connect();
    const provider = await connector.getProvider();
    await provider.request({ method: 'personal_sign', params: ['0x68656c6c6f', ADDR.indie] } as never);
    assert.deepEqual(sent.at(-1)?.body, { method: 'eth_sign', params: [ADDR.indie, '0x68656c6c6f'] });
    await provider.request({ method: 'eth_sendTransaction', params: [{ to: ADDR.ops, data: '0x' }] } as never);
    assert.deepEqual(sent.at(-1)?.body, { method: 'eth_sendTransaction', params: [{ to: ADDR.ops, data: '0x', from: ADDR.indie }] });
  });

  it('switches chains on wallet_switchEthereumChain and raises node errors as RPC errors', async () => {
    const { connector, events } = setup(undefined, () => ({ error: { code: -32000, message: 'execution reverted' } }));
    await connector.connect();
    const provider = await connector.getProvider();
    assert.equal(await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x7a69' }] } as never), null);
    assert.deepEqual(events.at(-1), ['change', { chainId: 31337 }]);
    await assert.rejects(provider.request({ method: 'eth_call', params: [] } as never), RpcRequestError);
  });

  it('reports no accounts to eth_accounts while disconnected', async () => {
    const { connector } = setup();
    const provider = await connector.getProvider();
    assert.deepEqual(await provider.request({ method: 'eth_accounts' } as never), []);
  });

  it('is recognised by isDemoConnector', () => {
    const { connector } = setup();
    assert.equal(isDemoConnector(connector), true);
    assert.equal(isDemoConnector({ id: 'injected' }), false);
    assert.equal(isDemoConnector(undefined), false);
  });
});
