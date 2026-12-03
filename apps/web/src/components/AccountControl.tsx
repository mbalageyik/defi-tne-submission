/**
 * Wallet control: browser wallets everywhere (Core and MetaMask by name through EIP-6963, any other
 * injected wallet as "Browser wallet"); on the local devnet also "Act as…" — the seed's demo accounts
 * grouped by role (SPEC §9; fictional names, the consent authority marked simulated).
 */
import { useAccount, useConnect, useConnectors, useDisconnect } from 'wagmi';
import { isLocalChain, shortAddress } from '@tne/sdk';
import { networkInfo } from '../lib/chains.js';
import { DEMO_ACCOUNTS, DEMO_GROUPS, demoAccountOf, isDemoConnector } from '../lib/demoAccounts.js';
import { useSelectedChainId } from '../lib/network.js';
import { useDisclosure } from '../lib/useDisclosure.js';
import { useToasts } from './Toast.js';
import { explainError } from '../lib/errors.js';
import { useActAs } from '../lib/useActAs.js';

const ROLE_META: Readonly<Record<string, string>> = {
  ops: 'admin',
  attestor: 'oracle',
  consentAuthority: 'simulated',
  treasury: 'fees',
  provider: 'provider',
  buyer: 'buyer',
  liquidityProvider: 'fund LP',
  corporateSeller: 'desk seller',
};

export function AccountControl() {
  const chainId = useSelectedChainId();
  const local = isLocalChain(chainId);
  const { address, connector, chainId: walletChainId, isConnected } = useAccount();
  const connectors = useConnectors();
  const { connectAsync } = useConnect();
  const { disconnect } = useDisconnect();
  const toasts = useToasts();
  const menu = useDisclosure<HTMLDivElement>();
  const actAsAccount = useActAs();

  const demo = connectors.find((c) => isDemoConnector(c));
  const demoActive = isDemoConnector(connector);
  const demoAccount = demoActive ? demoAccountOf(address) : undefined;
  const browser = connectors.filter((c) => !isDemoConnector(c));
  const announced = browser.filter((c) => c.id !== 'injected');
  const wallets = announced.length > 0 ? announced : browser;

  const label = !isConnected
    ? local
      ? 'Act as…'
      : 'Connect'
    : demoAccount
      ? demoAccount.name
      : address
        ? shortAddress(address)
        : 'Wallet';

  const connect = async (c: (typeof connectors)[number]): Promise<void> => {
    try {
      await connectAsync({ connector: c, chainId: chainId as never });
      menu.close();
    } catch (error) {
      const why = explainError(error);
      toasts.push({ kind: 'error', title: `Could not connect ${c.name}: ${why.title}`, detail: why.detail });
    }
  };

  const actAs = async (index: number): Promise<void> => {
    try {
      await actAsAccount(index);
      menu.close();
    } catch (error) {
      const why = explainError(error);
      toasts.push({ kind: 'error', title: `Could not act as that account: ${why.title}`, detail: why.detail });
    }
  };

  return (
    <div className="menu" ref={menu.ref}>
      <button
        type="button"
        className={`btn account-button${isConnected ? '' : ' btn--primary'}`}
        aria-haspopup="menu"
        aria-expanded={menu.open}
        onClick={menu.toggle}
      >
        {demoAccount ? <span className="faint">DEMO ·</span> : null}
        <span className="account-button__name">{label}</span>
      </button>
      {menu.open ? (
        <div className="menu__panel" role="menu" aria-label="Account">
          {isConnected && address ? (
            <>
              <div className="menu__group">Connected</div>
              <div className="menu__text">
                <span className="addr" title={address}>
                  {address}
                </span>
                <br />
                {demoAccount ? 'Demo account on the local devnet (fictional)' : `${connector?.name ?? 'Wallet'}`}
                {walletChainId !== undefined && walletChainId !== chainId ? (
                  <>
                    <br />
                    Wallet on chain {walletChainId}; a transaction first asks it to switch to {networkInfo(chainId).name}.
                  </>
                ) : null}
              </div>
              <div className="menu__actions">
                <button
                  type="button"
                  className="btn btn--small"
                  onClick={() => {
                    disconnect({ connector: connector as never });
                    menu.close();
                  }}
                >
                  Disconnect
                </button>
              </div>
              <div className="menu__rule" />
            </>
          ) : null}
          {local && demo ? (
            <>
              <div className="menu__text">Act as a seed account (the local node holds their keys; names are fictional).</div>
              {DEMO_GROUPS.map((g) => (
                <div key={g.label} role="group" aria-label={g.label}>
                  <div className="menu__group">{g.label}</div>
                  {DEMO_ACCOUNTS.filter((a) => g.roles.includes(a.role)).map((a) => (
                    <button
                      key={a.index}
                      type="button"
                      role="menuitemradio"
                      aria-checked={demoAccount?.index === a.index}
                      className="menu__item"
                      onClick={() => void actAs(a.index)}
                    >
                      <span>{a.name}</span>
                      <span className="menu__meta">
                        #{a.index} · {ROLE_META[a.role] ?? a.role}
                      </span>
                    </button>
                  ))}
                </div>
              ))}
              <div className="menu__rule" />
            </>
          ) : null}
          <div className="menu__group">Browser wallet</div>
          {wallets.length === 0 ? (
            <div className="menu__text">No browser wallet found. Install Core or MetaMask, then reload.</div>
          ) : (
            wallets.map((c) => (
              <button key={c.uid} type="button" role="menuitem" className="menu__item" onClick={() => void connect(c)}>
                <span>{c.id === 'injected' ? 'Browser wallet' : c.name}</span>
                <span className="menu__meta">{connector?.uid === c.uid ? 'connected' : 'connect'}</span>
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}
