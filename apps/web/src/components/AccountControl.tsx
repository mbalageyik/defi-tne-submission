/**
 * Wallet control: browser wallets everywhere (Core and MetaMask by name through EIP-6963, any other
 * injected wallet as "Browser wallet"); on the local devnet also "Act as…" — the seed's demo accounts
 * grouped by role (SPEC §9; fictional names, the consent authority marked simulated); on Avalanche
 * Fuji the network helper (add it to the wallet) and where test funds come from. A wallet on another
 * chain gets a switch button. The menu moves focus with the arrow keys, Home and End.
 */
import { useEffect, type KeyboardEvent } from 'react';
import { useAccount, useDisconnect, useSwitchChain } from 'wagmi';
import { FUJI_CHAIN_ID, isLocalChain, shortAddress } from '@tne/sdk';
import { networkInfo } from '../lib/chains.js';
import { DEMO_ACCOUNTS, DEMO_GROUPS, demoAccountOf, isDemoConnector } from '../lib/demoAccounts.js';
import { explainError } from '../lib/errors.js';
import { useSelectedChainId } from '../lib/network.js';
import { useActAs } from '../lib/useActAs.js';
import { useDisclosure } from '../lib/useDisclosure.js';
import { useToasts } from './Toast.js';
import { AddNetworkButton, chainOf, CORE_WALLET_URL, FUJI_AVAX_FAUCET, METAMASK_URL, shortNetworkName, useBrowserWallets } from './Wallet.js';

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

const ITEMS = '[role="menuitem"]:not(:disabled), [role="menuitemradio"]:not(:disabled)';

/** Index of the item to focus after `key` from `current` among `count` items (arrows wrap). */
export function nextMenuIndex(key: string, current: number, count: number): number | undefined {
  if (count === 0) return undefined;
  if (key === 'ArrowDown') return current < 0 ? 0 : (current + 1) % count;
  if (key === 'ArrowUp') return current < 0 ? count - 1 : (current - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return undefined;
}

export function AccountControl() {
  const chainId = useSelectedChainId();
  const local = isLocalChain(chainId);
  const { address, connector, chainId: walletChainId, isConnected } = useAccount();
  const { disconnect } = useDisconnect();
  const { switchChainAsync } = useSwitchChain();
  const toasts = useToasts();
  const menu = useDisclosure<HTMLDivElement>();
  const actAsAccount = useActAs();
  const { wallets, connect } = useBrowserWallets();

  const demoActive = isDemoConnector(connector);
  const demoAccount = demoActive ? demoAccountOf(address) : undefined;
  const wrongChain = isConnected && !demoActive && walletChainId !== undefined && walletChainId !== chainId;
  const chain = chainOf(chainId);

  const label = !isConnected ? (local ? 'Act as…' : 'Connect wallet') : demoAccount ? demoAccount.name : address ? shortAddress(address) : 'Wallet';

  // Focus the selected (or first) item when the menu opens, as a menu button does.
  const { open, ref } = menu;
  useEffect(() => {
    if (!open) return;
    const panel = ref.current?.querySelector<HTMLElement>('[role="menu"]');
    const first = panel?.querySelector<HTMLElement>('[aria-checked="true"]') ?? panel?.querySelector<HTMLElement>(ITEMS);
    first?.focus();
  }, [open, ref]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>(ITEMS)];
    const next = nextMenuIndex(e.key, items.indexOf(document.activeElement as HTMLElement), items.length);
    if (next === undefined) return;
    e.preventDefault();
    items[next]?.focus();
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

  const switchWallet = async (): Promise<void> => {
    try {
      await switchChainAsync({ chainId: chainId as never });
      menu.close();
    } catch (error) {
      const why = explainError(error);
      toasts.push({ kind: 'error', title: `Could not switch the wallet: ${why.title}`, detail: why.detail });
    }
  };

  return (
    <div className="menu" ref={menu.ref}>
      <button
        type="button"
        className={`btn account-button${isConnected ? '' : ' btn--primary'}`}
        data-testid="account-menu"
        aria-haspopup="menu"
        aria-expanded={menu.open}
        onClick={menu.toggle}
      >
        {demoAccount ? <span className="faint">DEMO ·</span> : null}
        <span className="account-button__name">{label}</span>
      </button>
      {menu.open ? (
        <div className="menu__panel" role="menu" aria-label="Account" onKeyDown={onKeyDown}>
          {isConnected && address ? (
            <>
              <div className="menu__group" role="presentation">
                Connected
              </div>
              <div className="menu__text" role="presentation">
                <span className="addr" title={address}>
                  {address}
                </span>
                <br />
                {demoAccount ? 'Demo account on the local devnet (fictional)' : `${connector?.name ?? 'Wallet'}`}
                {wrongChain ? (
                  <>
                    <br />
                    Your wallet is on chain {walletChainId}; this app reads {networkInfo(chainId).name}.
                  </>
                ) : null}
              </div>
              <div className="menu__actions" role="presentation">
                {wrongChain ? (
                  <button type="button" role="menuitem" className="btn btn--small btn--primary" onClick={() => void switchWallet()}>
                    Switch to {shortNetworkName(chainId)}
                  </button>
                ) : null}
                <button
                  type="button"
                  role="menuitem"
                  className="btn btn--small"
                  onClick={() => {
                    disconnect({ connector: connector as never });
                    menu.close();
                  }}
                >
                  Disconnect
                </button>
              </div>
              <div className="menu__rule" role="separator" />
            </>
          ) : null}
          {local && DEMO_ACCOUNTS.length > 0 ? (
            <>
              <div className="menu__text" role="presentation">
                Act as a seed account (the local node holds their keys; names are fictional).
              </div>
              {DEMO_GROUPS.map((g) => (
                <div key={g.label} role="group" aria-label={g.label}>
                  <div className="menu__group" role="presentation">
                    {g.label}
                  </div>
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
              <div className="menu__rule" role="separator" />
            </>
          ) : null}
          <div role="group" aria-label="Browser wallet">
            <div className="menu__group" role="presentation">
              Browser wallet
            </div>
            {wallets.length === 0 ? (
              <>
                <div className="menu__text" role="presentation">
                  No browser wallet found. Install one, then reload:
                </div>
                <a className="menu__item" role="menuitem" href={CORE_WALLET_URL} target="_blank" rel="noreferrer">
                  <span>Core</span>
                  <span className="menu__meta">core.app ↗</span>
                </a>
                <a className="menu__item" role="menuitem" href={METAMASK_URL} target="_blank" rel="noreferrer">
                  <span>MetaMask</span>
                  <span className="menu__meta">metamask.io ↗</span>
                </a>
              </>
            ) : (
              wallets.map(({ connector: c, label: name }) => (
                <button
                  key={c.uid}
                  type="button"
                  role="menuitem"
                  className="menu__item"
                  onClick={() => void connect(c).then((ok) => (ok ? menu.close() : undefined))}
                >
                  <span>{name}</span>
                  <span className="menu__meta">{connector?.uid === c.uid ? 'connected' : 'connect'}</span>
                </button>
              ))
            )}
          </div>
          {chainId === FUJI_CHAIN_ID && chain ? (
            <>
              <div className="menu__rule" role="separator" />
              <div role="group" aria-label={`${chain.name} test funds`}>
                <div className="menu__group" role="presentation">
                  {chain.name}
                </div>
                <AddNetworkButton chain={chain} className="menu__item" role="menuitem" />
                <a className="menu__item" role="menuitem" href={FUJI_AVAX_FAUCET} target="_blank" rel="noreferrer">
                  <span>Test AVAX for gas</span>
                  <span className="menu__meta">Fuji faucet ↗</span>
                </a>
                <div className="menu__text" role="presentation">
                  Test {networkInfo(chainId).tokenSymbol}: the Faucet button in the header mints it to a connected wallet.
                </div>
              </div>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
