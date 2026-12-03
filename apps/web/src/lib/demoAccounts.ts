/**
 * Demo accounts for the local devnet (SPEC §6, §9): the Hardhat node's default accounts (the node holds their keys) with
 * the fictional roles of the deterministic seed, and a wagmi connector that signs as any one of them,
 * so the whole flow runs without a browser wallet. The addresses are the public Hardhat test mnemonic's
 * (verified against @tne/sdk devAccount in test/demoAccounts.test.ts; deriving them in the browser would
 * cost a PBKDF2 run on every load). Local chains only: the connector refuses any other chain, except the
 * Demo snapshot (a recording of a local run), where it only views as an account: it signs and sends
 * nothing there (SnapshotReadOnlyError).
 *
 * Modelled on wagmi's `mock` connector, with three differences the demo needs: one selected account
 * instead of every node account (the node answers eth_accounts with all twenty), a role switcher that
 * tells wagmi about the new account, and a selection and connection that survive a reload.
 */
import { DEV_ACCOUNTS, isLocalChain, type DevAccountRole } from '@tne/sdk';
import { createConnector } from 'wagmi';
import { fromHex, getAddress, numberToHex, RpcRequestError, SwitchChainError, type Address, type EIP1193RequestFn, type Hex } from 'viem';
import { rpc } from 'viem/utils';
import { isSnapshotChain, SnapshotReadOnlyError } from './snapshotReplay.js';

/** Public addresses of the Hardhat test mnemonic, by index (m/44'/60'/0'/0/i). */
export const HARDHAT_ADDRESSES: readonly Address[] = [
  '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
  '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
  '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC',
  '0x90F79bf6EB2c4f870365E785982E1f101E93b906',
  '0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65',
  '0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc',
  '0x976EA74026E726554dB657fA54763abd0C3a0aa9',
  '0x14dC79964da2C08b23698B3D3cc7Ca32193d9955',
  '0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f',
  '0xa0Ee7A142d267C1f36714E4a8F75612F20a79720',
  '0xBcd4042DE499D14e55001CcbB24a551F3b954096',
  '0x71bE63f3384f5fb98995898A86B02Fb2426c5788',
  '0xFABB0ac9d68B0B445fB7357272Ff202C5651694a',
  '0x1CBd3b2770909D4e10f157cABC84C7264073C9Ec',
  '0xdF3e18d64BC6A983f673Ab319CCaE4f1a57C7097',
  '0xcd3B766CCDd6AE721141F452C550Ca635964ce71',
  '0x2546BcD3c84621e976D8185a91A922aE77ECEc30',
  '0xbDA5747bFD65F08deb54cb465eB87D40e51B197E',
  '0xdD2FD4581271e230360230F9337D5c0430Bf44C0',
  '0x8626f6940E2eb28930eFb4CeF49B2d1F2C9C1199',
  '0x09DB0a93B389bEF724429898f539AEB7ac2Dd55f',
  '0x02484cb50AAC86Eae85610D6f4Bf026f30f6627D',
  '0x08135Da0A343E492FA2d4282F2AE34c6c5CC1BbE',
  '0x5E661B79FE2D3F6cE70F5AAC07d8Cd9abb2743F1',
  '0x61097BA76cD906d2ba4FD106E757f7Eb455fc295',
  '0xDf37F81dAAD2b0327A0A50003740e1C935C70913',
  '0x553BC17A05702530097c3677091C5BB47a3a7931',
  '0x87BdCE72c06C21cd96219BD8521bDF1F42C78b5e',
];

export interface DemoAccount {
  readonly index: number;
  readonly role: DevAccountRole;
  readonly name: string;
  readonly address: Address;
}

/** The seed's accounts (SPEC §9), in index order. All names are fictional. */
export const DEMO_ACCOUNTS: readonly DemoAccount[] = DEV_ACCOUNTS.map((a) => {
  const address = HARDHAT_ADDRESSES[a.index];
  if (!address) throw new RangeError(`no Hardhat address for dev account ${a.index}`);
  return { index: a.index, role: a.role, name: a.name, address };
});

/** Switcher groups, in menu order. */
export const DEMO_GROUPS: readonly { readonly label: string; readonly roles: readonly DevAccountRole[] }[] = [
  { label: 'Providers', roles: ['provider'] },
  { label: 'Buyers', roles: ['buyer'] },
  { label: 'Liquidity and commitments', roles: ['liquidityProvider', 'corporateSeller'] },
  { label: 'Protocol', roles: ['ops', 'attestor', 'consentAuthority', 'treasury'] },
];

/** Index of the account a first-time visitor acts as: the seed's "Indie developer" buyer. */
export const DEFAULT_DEMO_INDEX = 13;

const byAddress = new Map(DEMO_ACCOUNTS.map((a) => [a.address.toLowerCase(), a]));

/** The demo account with this address (any case), if it is one. */
export function demoAccountOf(address: string | undefined): DemoAccount | undefined {
  return address ? byAddress.get(address.toLowerCase()) : undefined;
}

export function demoAccountAt(index: number): DemoAccount {
  const account = DEMO_ACCOUNTS.find((a) => a.index === index);
  if (!account) throw new RangeError(`no demo account ${index}`);
  return account;
}

export const DEMO_CONNECTOR_ID = 'tne-demo-accounts';
export const DEMO_CONNECTOR_TYPE = 'demoAccounts';

/** What the connector keeps across reloads. */
export interface DemoSelection {
  readonly index: number;
  readonly chainId: number;
  readonly connected: boolean;
}

/** Key/value persistence (localStorage in the browser; tests pass a Map-backed one). */
export interface DemoStore {
  get(): DemoSelection | undefined;
  set(selection: DemoSelection): void;
}

const STORE_KEY = 'tne.demoAccount';

/** localStorage-backed store; a no-op where there is no localStorage. */
export function browserDemoStore(): DemoStore {
  const storage = typeof globalThis.localStorage === 'undefined' ? undefined : globalThis.localStorage;
  return {
    get() {
      try {
        const raw = storage?.getItem(STORE_KEY);
        if (!raw) return undefined;
        const v = JSON.parse(raw) as Partial<DemoSelection>;
        if (typeof v.index !== 'number' || typeof v.chainId !== 'number' || typeof v.connected !== 'boolean') return undefined;
        return { index: v.index, chainId: v.chainId, connected: v.connected };
      } catch {
        return undefined;
      }
    },
    set(selection) {
      try {
        storage?.setItem(STORE_KEY, JSON.stringify(selection));
      } catch {
        // private mode or quota: the selection simply does not persist
      }
    },
  };
}

class DemoNotConnectedError extends Error {
  constructor() {
    super('Demo accounts are not connected.');
    this.name = 'DemoNotConnectedError';
  }
}

export interface DemoConnectorOptions {
  readonly store?: DemoStore;
  /** Forwards a JSON-RPC call to `url` (default: viem's HTTP JSON-RPC client). Tests stub it. */
  readonly send?: (url: string, body: { method: string; params?: unknown }) => Promise<{ result?: unknown; error?: { code: number; message: string; data?: unknown } }>;
}

type DemoProvider = { request: EIP1193RequestFn };

/** Extra methods of the demo connector (wagmi exposes them on the connector object). */
export type DemoConnectorProperties = {
  /** Acts as the demo account at `index` from now on. Emits a wagmi `change` when connected. */
  selectAccount(index: number): void;
  /** Index of the account the connector acts as. */
  selectedIndex(): number;
};

const defaultSend: NonNullable<DemoConnectorOptions['send']> = async (url, body) => {
  const response = await rpc.http(url, { body: body as never });
  return response as { result?: unknown; error?: { code: number; message: string; data?: unknown } };
};

/** The wagmi connector "Demo accounts" (local devnet only). */
export function demoAccounts(options: DemoConnectorOptions = {}) {
  const store = options.store ?? browserDemoStore();
  const send = options.send ?? defaultSend;

  return createConnector<DemoProvider, DemoConnectorProperties>((config) => {
    const localChains = config.chains.filter((c) => isLocalChain(c.id) || isSnapshotChain(c.id));
    const firstLocal = localChains[0]?.id;
    const saved = store.get();
    let index = saved && DEMO_ACCOUNTS.some((a) => a.index === saved.index) ? saved.index : DEFAULT_DEMO_INDEX;
    let chainId = saved && localChains.some((c) => c.id === saved.chainId) ? saved.chainId : firstLocal;
    let connected = saved?.connected === true && chainId !== undefined;
    let provider: DemoProvider | undefined;

    const persist = (): void => {
      if (chainId !== undefined) store.set({ index, chainId, connected });
    };
    const address = (): Address => demoAccountAt(index).address;
    const localChain = (id: number) => {
      const chain = localChains.find((c) => c.id === id);
      if (!chain) throw new SwitchChainError(new Error(`Demo accounts work on the local devnet only; chain ${id} is not one.`));
      return chain;
    };
    const rpcUrl = (): string => {
      if (chainId === undefined) throw new Error('No local chain is configured for demo accounts.');
      const url = localChain(chainId).rpcUrls.default.http[0];
      if (!url) throw new Error(`Chain ${chainId} has no RPC URL.`);
      return url;
    };

    return {
      id: DEMO_CONNECTOR_ID,
      name: 'Demo accounts',
      type: DEMO_CONNECTOR_TYPE,

      async connect({ chainId: wanted } = {}) {
        const target = wanted ?? chainId;
        if (target === undefined) throw new Error('No local chain is configured for demo accounts.');
        localChain(target);
        chainId = target;
        connected = true;
        persist();
        return { accounts: [address()], chainId: target } as never;
      },
      async disconnect() {
        connected = false;
        persist();
      },
      async getAccounts() {
        if (!connected) throw new DemoNotConnectedError();
        return [address()];
      },
      async getChainId() {
        if (chainId === undefined) throw new Error('No local chain is configured for demo accounts.');
        return chainId;
      },
      async isAuthorized() {
        return connected;
      },
      async switchChain({ chainId: wanted }) {
        const chain = localChain(wanted);
        chainId = wanted;
        persist();
        config.emitter.emit('change', { chainId: wanted });
        return chain;
      },
      onAccountsChanged(accounts) {
        if (accounts.length === 0) this.onDisconnect();
        else config.emitter.emit('change', { accounts: accounts.map((a) => getAddress(a)) });
      },
      onChainChanged(chain) {
        config.emitter.emit('change', { chainId: Number(chain) });
      },
      onDisconnect() {
        connected = false;
        persist();
        config.emitter.emit('disconnect');
      },
      selectAccount(next: number) {
        demoAccountAt(next);
        index = next;
        persist();
        if (connected) config.emitter.emit('change', { accounts: [address()] });
      },
      selectedIndex() {
        return index;
      },
      async getProvider() {
        provider ??= {
          request: (async ({ method, params }: { method: string; params?: unknown }) => {
            switch (method) {
              case 'eth_chainId':
                return numberToHex(await this.getChainId());
              case 'eth_accounts':
                return connected ? [address()] : [];
              case 'eth_requestAccounts':
                return [address()];
              case 'wallet_switchEthereumChain': {
                const [{ chainId: hex }] = params as [{ chainId: Hex }];
                await this.switchChain!({ chainId: fromHex(hex, 'number') });
                return null;
              }
              default:
                break;
            }
            // The Demo snapshot is a recording: nothing to sign for, nothing to send to.
            if (chainId !== undefined && isSnapshotChain(chainId)) throw new SnapshotReadOnlyError(method);
            let forwardMethod = method;
            let forwardParams = params;
            if (method === 'personal_sign') {
              // The node implements eth_sign with the EIP-191 prefix: same signature, swapped arguments.
              const [data, signer] = params as [Hex, Address];
              forwardMethod = 'eth_sign';
              forwardParams = [signer, data];
            } else if (method === 'eth_sendTransaction') {
              const [tx] = params as [Record<string, unknown>];
              forwardParams = [{ ...tx, from: tx['from'] ?? address() }];
            }
            const url = rpcUrl();
            const body = { method: forwardMethod, params: forwardParams };
            const { result, error } = await send(url, body);
            if (error) throw new RpcRequestError({ body, error, url });
            return result;
          }) as EIP1193RequestFn,
        };
        return provider;
      },
    };
  });
}

/** Narrowing helper for the UI: the connector object when it is the demo connector. */
export function isDemoConnector(connector: { readonly id: string } | undefined): connector is { readonly id: string } & DemoConnectorProperties {
  return connector?.id === DEMO_CONNECTOR_ID;
}

/**
 * A demo account's name for a button: "Lisbon Homelab", "Corporate holder" (no hardware note, no role
 * tail). "(simulated)" stays: the consent authority is labelled simulated wherever it appears.
 */
export const shortDemoName = (name: string): string => name.replace(/ \((?!simulated\)).*\)$/, '').replace(/ of an unused commitment$/, '');
