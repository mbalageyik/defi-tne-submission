/**
 * The wallet state of docs/DESIGN.md §7 for whole panels: "Connect a wallet to …"; on the local devnet
 * buttons that act as the seed accounts that fit the page (names are fictional); on a public network
 * the browser wallets to connect, "Add the network" and where test funds come from; on the Demo
 * snapshot, the same seed accounts to view as (read-only, components/ViewAs.tsx).
 */
import { isLocalChain } from '@tne/sdk';
import { networkInfo } from '../lib/chains.js';
import { demoAccountAt, shortDemoName } from '../lib/demoAccounts.js';
import { isSnapshotChain } from '../lib/snapshot.js';
import { injectedWallet } from '../lib/walletChain.js';
import { useActAs } from '../lib/useActAs.js';
import { ViewAsPrompt } from './ViewAs.js';
import { AddNetworkButton, chainOf, TestFunds, WalletButtons } from './Wallet.js';

const ROLE_WORD: Readonly<Record<string, string>> = {
  ops: 'ops',
  attestor: 'attestor',
  consentAuthority: 'consent authority',
  treasury: 'treasury',
  provider: 'provider',
  buyer: 'buyer',
  liquidityProvider: 'liquidity provider',
  corporateSeller: 'commitment seller',
};

export function ConnectPrompt({ chainId, purpose, accounts }: { readonly chainId: number; readonly purpose: string; readonly accounts: readonly number[] }) {
  const actAs = useActAs();
  const local = isLocalChain(chainId);
  const chain = chainOf(chainId);
  if (isSnapshotChain(chainId)) return <ViewAsPrompt accounts={accounts} />;
  if (!local) {
    // Public network: a browser wallet on this chain, with test funds.
    return (
      <div className="empty">
        <div className="label">Connect a wallet</div>
        <div className="empty__text">
          Connect a browser wallet (Core or MetaMask) on {networkInfo(chainId).name} to {purpose}.
        </div>
        <div className="row connect-prompt__accounts">
          <WalletButtons />
          {chain && injectedWallet() ? <AddNetworkButton chain={chain} /> : null}
        </div>
        <div className="connect-prompt__funds">
          <TestFunds chainId={chainId} />
        </div>
      </div>
    );
  }
  return (
    <div className="empty">
      <div className="label">Connect a wallet</div>
      <div className="empty__text">
        Connect a wallet to {purpose}
        {accounts.length > 0 ? ', or act as a seed account:' : '.'}
      </div>
      {accounts.length > 0 ? (
        <div className="row connect-prompt__accounts">
          {accounts.map((index) => {
            const a = demoAccountAt(index);
            return (
              <button key={index} type="button" className="btn btn--small" onClick={() => void actAs(index)}>
                {shortDemoName(a.name)} · {ROLE_WORD[a.role] ?? a.role}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
