/**
 * Browser-wallet pieces for public networks (Avalanche Fuji on the static site), where the local
 * devnet's "Act as" demo accounts do not exist: connect buttons for the wallets the browser announces
 * (Core, MetaMask, any EIP-6963 wallet, else the plain injected one), "Add Avalanche Fuji" for a wallet
 * that does not know the network, a switch-network button when the wallet is on another chain, and
 * where test funds come from (AVAX for gas from the Fuji faucet, tUSDC from the app's Faucet).
 */
import { useState } from 'react';
import { useAccount, useConnect, useConnectors, useSwitchChain } from 'wagmi';
import type { Chain } from 'viem';
import { FUJI_CHAIN_ID } from '@tne/sdk';
import { CHAINS, networkInfo } from '../lib/chains.js';
import { isDemoConnector } from '../lib/demoAccounts.js';
import { explainError } from '../lib/errors.js';
import { useSelectedChainId } from '../lib/network.js';
import { addChainToWallet, injectedWallet } from '../lib/walletChain.js';
import { useProtocol } from '../lib/protocol.js';
import { isSnapshotChain } from '../lib/snapshot.js';
import { buttonClass } from './atlas/classes.js';
import { LinkArrow } from './atlas/icons.js';
import { useToasts } from './Toast.js';

/** Avalanche Fuji's public faucet: test AVAX to pay gas. */
export const FUJI_AVAX_FAUCET = 'https://core.app/tools/testnet-faucet/';
export const CORE_WALLET_URL = 'https://core.app/';
export const METAMASK_URL = 'https://metamask.io/';

interface ConnectorLike {
  readonly id: string;
  readonly name: string;
  readonly uid: string;
}

/**
 * A wallet connector's name as the app says it: an announced wallet (EIP-6963) by its own name ("Core",
 * "MetaMask"), the plain injected provider as "Browser wallet" (wagmi calls it "Injected").
 */
export const walletName = (c: Pick<ConnectorLike, 'id' | 'name'>): string => (c.id === 'injected' ? 'Browser wallet' : c.name);

/**
 * The browser wallets to offer: those that announce themselves (EIP-6963: Core, MetaMask, …) by name,
 * else the plain injected provider as "Browser wallet" when the page has one, else none.
 */
export function browserWallets<C extends ConnectorLike>(connectors: readonly C[], isDemo: (c: C) => boolean, hasInjected: boolean): { readonly connector: C; readonly label: string }[] {
  const browser = connectors.filter((c) => !isDemo(c));
  const announced = browser.filter((c) => c.id !== 'injected');
  if (announced.length > 0) return announced.map((c) => ({ connector: c, label: walletName(c) }));
  return hasInjected ? browser.map((c) => ({ connector: c, label: 'Browser wallet' })) : [];
}

/** A short network name for buttons: "Fuji", "Local devnet", "T&E L1". */
export function shortNetworkName(chainId: number): string {
  if (chainId === FUJI_CHAIN_ID) return 'Fuji';
  return networkInfo(chainId).name.replace(/^T&E Compute L1 \(local\)$/, 'T&E L1');
}

/** The browser wallets of this page with a connect action that reports failures in a toast. */
export function useBrowserWallets() {
  const connectors = useConnectors();
  const chainId = useSelectedChainId();
  const { connectAsync } = useConnect();
  const toasts = useToasts();
  const wallets = browserWallets(connectors, (c) => isDemoConnector(c), injectedWallet() !== undefined);
  const connect = async (c: (typeof connectors)[number]): Promise<boolean> => {
    try {
      await connectAsync({ connector: c, chainId: chainId as never });
      return true;
    } catch (error) {
      const why = explainError(error);
      toasts.push({ kind: 'error', title: `Could not connect ${walletName(c)}: ${why.title}`, detail: why.detail });
      return false;
    }
  };
  return { wallets, connect };
}

/** Connect buttons for the browser's wallets, or where to get one. */
export function WalletButtons({ onConnected }: { readonly onConnected?: () => void }) {
  const { wallets, connect } = useBrowserWallets();
  if (wallets.length === 0) {
    return (
      <span className="text-caption text-fg-2">
        No browser wallet found: install{' '}
        <a href={CORE_WALLET_URL} target="_blank" rel="noreferrer" className="text-fg underline decoration-rule-2 underline-offset-4 hover:decoration-fg">
          <LinkArrow external>Core</LinkArrow>
        </a>{' '}
        or{' '}
        <a href={METAMASK_URL} target="_blank" rel="noreferrer" className="text-fg underline decoration-rule-2 underline-offset-4 hover:decoration-fg">
          <LinkArrow external>MetaMask</LinkArrow>
        </a>
        , then reload.
      </span>
    );
  }
  return (
    <>
      {wallets.map(({ connector, label }) => (
        <button
          key={connector.uid}
          type="button"
          className={buttonClass('ink', 'sm')}
          onClick={() => void connect(connector).then((ok) => (ok ? onConnected?.() : undefined))}
        >
          Connect {label}
        </button>
      ))}
    </>
  );
}

/**
 * Asks the browser wallet to add `chain` (wallet_addEthereumChain); says why when it cannot. In a menu it
 * takes the item's `role` and `tabIndex={-1}` (the arrow keys move between the items).
 */
export function AddNetworkButton({
  chain,
  className = buttonClass('secondary', 'sm'),
  role,
  tabIndex,
}: {
  readonly chain: Chain;
  readonly className?: string;
  readonly role?: string;
  readonly tabIndex?: number | undefined;
}) {
  const toasts = useToasts();
  const [busy, setBusy] = useState(false);
  const wallet = injectedWallet();
  if (!wallet) {
    return (
      <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
        <button type="button" className={className} role={role} tabIndex={tabIndex} disabled>
          Add {chain.name} to wallet
        </button>
        <span className="text-caption text-fg-3">No browser wallet found</span>
      </span>
    );
  }
  return (
    <button
      type="button"
      className={className}
      role={role}
      tabIndex={tabIndex}
      disabled={busy}
      onClick={() => {
        setBusy(true);
        addChainToWallet(wallet, chain)
          .then(() => toasts.push({ kind: 'info', title: `${chain.name} added to the wallet`, body: `chain id ${chain.id}` }))
          .catch((e: unknown) => {
            const why = explainError(e);
            toasts.push({ kind: 'error', title: `Could not add ${chain.name}: ${why.title}`, detail: why.detail });
          })
          .finally(() => setBusy(false));
      }}
    >
      {busy ? 'Confirm in wallet…' : `Add ${chain.name} to wallet`}
    </button>
  );
}

/** Where test funds come from on Fuji: AVAX for gas from the public faucet, tUSDC from the app's Faucet. */
export function TestFunds({ chainId }: { readonly chainId: number }) {
  if (chainId !== FUJI_CHAIN_ID) return null;
  return (
    <span className="text-caption text-fg-2">
      Gas: test AVAX from the{' '}
      <a href={FUJI_AVAX_FAUCET} target="_blank" rel="noreferrer" className="text-fg underline decoration-rule-2 underline-offset-4 hover:decoration-fg">
        <LinkArrow external>Fuji faucet</LinkArrow>
      </a>
      . Test {networkInfo(chainId).tokenSymbol}: the Faucet button in the header, once connected.
    </span>
  );
}

/** The selected network's chain, when this build knows it. */
export const chainOf = (chainId: number): Chain | undefined => CHAINS.find((c) => c.id === chainId);

/**
 * Header button shown while a browser wallet is connected to another chain than the one the app reads:
 * switches it (wagmi adds the network first when the wallet does not know it).
 */
export function SwitchNetworkButton() {
  const chainId = useSelectedChainId();
  const protocol = useProtocol();
  const { connector, chainId: walletChainId, isConnected } = useAccount();
  const { switchChainAsync, isPending } = useSwitchChain();
  const toasts = useToasts();
  // (the Demo snapshot is read-only: no wallet is asked to switch to it)
  if (!isConnected || isDemoConnector(connector) || walletChainId === undefined || walletChainId === chainId || protocol.status !== 'deployed' || isSnapshotChain(chainId)) return null;
  return (
    <button
      type="button"
      className={buttonClass('ink', 'sm')}
      disabled={isPending}
      title={`Your wallet is on chain ${walletChainId}; this app reads ${networkInfo(chainId).name}`}
      onClick={() =>
        void switchChainAsync({ chainId: chainId as never }).catch((error: unknown) => {
          const why = explainError(error);
          toasts.push({ kind: 'error', title: `Could not switch the wallet: ${why.title}`, detail: why.detail });
        })
      }
    >
      {isPending ? 'Confirm in wallet…' : `Switch to ${shortNetworkName(chainId)}`}
    </button>
  );
}
