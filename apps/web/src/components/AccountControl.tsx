/**
 * Wallet control: browser wallets everywhere (Core and MetaMask by name through EIP-6963, any other
 * injected wallet as "Browser wallet"); on the local devnet also "Act as…" — the seed's demo accounts
 * grouped by role (SPEC §9; fictional names, the consent authority marked simulated); on Avalanche
 * Fuji the network helper (add it to the wallet) and where test funds come from (tUSDC only where this
 * build has the market there). A wallet on another chain gets a switch button. The menu moves focus with
 * the arrow keys, Home and End.
 */
import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { useAccount, useDisconnect, useSwitchChain } from 'wagmi';
import { FUJI_CHAIN_ID, isLocalChain, shortAddress } from '@tne/sdk';
import { networkInfo } from '../lib/chains.js';
import { DEMO_ACCOUNTS, DEMO_GROUPS, demoAccountOf, isDemoConnector } from '../lib/demoAccounts.js';
import { explainError } from '../lib/errors.js';
import { useSelectedChainId } from '../lib/network.js';
import { useActAs } from '../lib/useActAs.js';
import { useDisclosure } from '../lib/useDisclosure.js';
import {
  AccountButton,
  closeOnFocusOut,
  focusFirstItem,
  MENU_GROUP,
  MENU_ITEM,
  MENU_PANEL,
  MENU_RULE,
  MENU_TEXT,
  MenuMeta,
  menuKeyDown,
  roleWord,
} from './AccountMenu.js';
import { buttonClass } from './atlas/classes.js';
import { ExternalMark } from './atlas/icons.js';
import { useToasts } from './Toast.js';
import { AddNetworkButton, chainOf, CORE_WALLET_URL, FUJI_AVAX_FAUCET, faucetText, METAMASK_URL, shortNetworkName, useBrowserWallets, walletName } from './Wallet.js';

export { nextMenuIndex } from './AccountMenu.js';

export interface AccountControlProps {
  /** Called when the menu opens: the shell closes its phone menu, so one popover is open at a time. */
  readonly onOpen?: (() => void) | undefined;
}

export function AccountControl({ onOpen }: AccountControlProps = {}) {
  const chainId = useSelectedChainId();
  const local = isLocalChain(chainId);
  const { address, connector, chainId: walletChainId, isConnected } = useAccount();
  const { disconnect } = useDisconnect();
  const { switchChainAsync } = useSwitchChain();
  const toasts = useToasts();
  const menu = useDisclosure<HTMLDivElement>();
  const button = useRef<HTMLButtonElement>(null);
  const actAsAccount = useActAs();
  const { wallets, connect } = useBrowserWallets();

  const demoActive = isDemoConnector(connector);
  const demoAccount = demoActive ? demoAccountOf(address) : undefined;
  const wrongChain = isConnected && !demoActive && walletChainId !== undefined && walletChainId !== chainId;
  const chain = chainOf(chainId);
  const tokenFrom = chainId === FUJI_CHAIN_ID ? faucetText(chainId) : null;

  const label = !isConnected ? (local ? 'Act as…' : 'Connect wallet') : demoAccount ? demoAccount.name : address ? shortAddress(address) : 'Wallet';

  // Focus the selected (or first) item when the menu opens, as a menu button does; any other popover closes.
  const { open, ref, close } = menu;
  useEffect(() => {
    if (open) focusFirstItem(ref.current);
  }, [open, ref]);
  useEffect(() => {
    if (open) onOpen?.();
  }, [open, onOpen]);

  const actAs = async (index: number): Promise<void> => {
    try {
      await actAsAccount(index);
      close();
    } catch (error) {
      const why = explainError(error);
      toasts.push({ kind: 'error', title: `Could not act as that account: ${why.title}`, detail: why.detail });
    }
  };

  const switchWallet = async (): Promise<void> => {
    try {
      await switchChainAsync({ chainId: chainId as never });
      close();
    } catch (error) {
      const why = explainError(error);
      toasts.push({ kind: 'error', title: `Could not switch the wallet: ${why.title}`, detail: why.detail });
    }
  };

  return (
    <div className="relative min-w-0" ref={menu.ref} onBlur={closeOnFocusOut(open, close)}>
      <AccountButton
        buttonRef={button}
        open={open}
        onToggle={menu.toggle}
        name={label}
        prefix={demoAccount ? 'Demo' : undefined}
        connected={isConnected}
        caution={wrongChain}
        title={isConnected && address ? `${demoAccount ? `${demoAccount.name} \u00b7 ` : ''}${address}` : undefined}
      />
      {open ? (
        <div className={MENU_PANEL} role="menu" aria-label="Account" onKeyDown={(e) => menuKeyDown(e, close, button)}>
          {isConnected && address ? (
            <>
              <div className={MENU_GROUP} role="presentation">
                Connected
              </div>
              <div className={MENU_TEXT} role="presentation">
                <span className="block break-code font-mono text-label text-fg" title={address}>
                  {address}
                </span>
                <span className="mt-1 block">{demoAccount ? 'Demo account on the Local devnet (fictional)' : connector ? walletName(connector) : 'Wallet'}</span>
                {wrongChain ? (
                  <span className="mt-1 flex items-start gap-1.5 text-caution">
                    <span aria-hidden="true" className="mt-1.5 inline-block size-1.5 shrink-0 rotate-45 bg-caution-mark" />
                    <span>
                      Your wallet is on chain {walletChainId}; this app reads {networkInfo(chainId).name}.
                    </span>
                  </span>
                ) : null}
              </div>
              <Link to="/wallet" role="menuitem" tabIndex={-1} className={MENU_ITEM} onClick={close}>
                <span>Your assets</span>
                <MenuMeta>Wallet</MenuMeta>
              </Link>
              <div className="flex flex-wrap gap-2 px-2.5 py-1.5" role="presentation">
                {wrongChain ? (
                  <button type="button" role="menuitem" tabIndex={-1} className={buttonClass('ink', 'sm')} onClick={() => void switchWallet()}>
                    Switch to {shortNetworkName(chainId)}
                  </button>
                ) : null}
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  className={buttonClass('secondary', 'sm')}
                  onClick={() => {
                    disconnect({ connector: connector as never });
                    close();
                  }}
                >
                  Disconnect
                </button>
              </div>
              <div className={MENU_RULE} role="separator" />
            </>
          ) : null}
          {local && DEMO_ACCOUNTS.length > 0 ? (
            <>
              <div className={MENU_TEXT} role="presentation">
                Act as a seed account (the local node holds their keys; names are fictional).
              </div>
              {DEMO_GROUPS.map((g) => (
                <div key={g.label} role="group" aria-label={g.label}>
                  <div className={MENU_GROUP} role="presentation">
                    {g.label}
                  </div>
                  {DEMO_ACCOUNTS.filter((a) => g.roles.includes(a.role)).map((a) => (
                    <button
                      key={a.index}
                      type="button"
                      role="menuitemradio"
                      tabIndex={-1}
                      aria-checked={demoAccount?.index === a.index}
                      className={MENU_ITEM}
                      onClick={() => void actAs(a.index)}
                    >
                      <span className="min-w-0">{a.name}</span>
                      <MenuMeta>
                        #{a.index} · {roleWord(a.role)}
                      </MenuMeta>
                    </button>
                  ))}
                </div>
              ))}
              <div className={MENU_RULE} role="separator" />
            </>
          ) : null}
          <div role="group" aria-label="Browser wallet">
            <div className={MENU_GROUP} role="presentation">
              Browser wallet
            </div>
            {wallets.length === 0 ? (
              <>
                <div className={MENU_TEXT} role="presentation">
                  No browser wallet found. Install one, then reload:
                </div>
                <a className={MENU_ITEM} role="menuitem" tabIndex={-1} href={CORE_WALLET_URL} target="_blank" rel="noreferrer">
                  <span>Core</span>
                  <MenuMeta>
                    core.app <ExternalMark className="align-[-0.125em]" />
                  </MenuMeta>
                </a>
                <a className={MENU_ITEM} role="menuitem" tabIndex={-1} href={METAMASK_URL} target="_blank" rel="noreferrer">
                  <span>MetaMask</span>
                  <MenuMeta>
                    metamask.io <ExternalMark className="align-[-0.125em]" />
                  </MenuMeta>
                </a>
              </>
            ) : (
              wallets.map(({ connector: c, label: name }) => (
                <button
                  key={c.uid}
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  className={MENU_ITEM}
                  // the wallet already connected: nothing to do but close the menu
                  onClick={() => (connector?.uid === c.uid ? close() : void connect(c).then((ok) => (ok ? close() : undefined)))}
                >
                  <span className="min-w-0">{name}</span>
                  <MenuMeta>{connector?.uid === c.uid ? 'connected' : 'connect'}</MenuMeta>
                </button>
              ))
            )}
          </div>
          {chainId === FUJI_CHAIN_ID && chain ? (
            <>
              <div className={MENU_RULE} role="separator" />
              <div role="group" aria-label={`${chain.name} test funds`}>
                <div className={MENU_GROUP} role="presentation">
                  {chain.name}
                </div>
                {/* without a wallet the Browser wallet group above already says so: no second caption here */}
                <AddNetworkButton chain={chain} className={MENU_ITEM} role="menuitem" tabIndex={-1} hint={false} />
                <a className={MENU_ITEM} role="menuitem" tabIndex={-1} href={FUJI_AVAX_FAUCET} target="_blank" rel="noreferrer">
                  <span>Test AVAX for gas</span>
                  <MenuMeta>
                    Fuji faucet <ExternalMark className="align-[-0.125em]" />
                  </MenuMeta>
                </a>
                {tokenFrom ? (
                  <div className={MENU_TEXT} role="presentation">
                    {tokenFrom}
                  </div>
                ) : null}
              </div>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
