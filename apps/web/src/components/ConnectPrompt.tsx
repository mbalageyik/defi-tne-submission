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
import { buttonClass, cx, INSET } from './atlas/classes.js';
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
      <div className={cx(INSET, 'p-5')}>
        <div className="type-label text-fg-3">Connect a wallet</div>
        <p className="mt-2 max-w-prose text-ui text-fg-2">
          Connect a browser wallet (Core or MetaMask) on {networkInfo(chainId).name} to {purpose}.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <WalletButtons />
          {chain && injectedWallet() ? <AddNetworkButton chain={chain} /> : null}
        </div>
        <p className="mt-3 max-w-prose">
          <TestFunds chainId={chainId} />
        </p>
      </div>
    );
  }
  return (
    <div className={cx(INSET, 'p-5')}>
      <div className="type-label text-fg-3">Connect a wallet</div>
      <p className="mt-2 max-w-prose text-ui text-fg-2">
        Connect a wallet to {purpose}
        {accounts.length > 0 ? ', or act as a seed account:' : '.'}
      </p>
      {accounts.length > 0 ? (
        <div className="mt-4 flex flex-wrap gap-2">
          {accounts.map((index) => {
            const a = demoAccountAt(index);
            return (
              <button key={index} type="button" className={buttonClass('secondary', 'sm')} title={`${shortDemoName(a.name)} · ${ROLE_WORD[a.role] ?? a.role}`} onClick={() => void actAs(index)}>
                {shortDemoName(a.name)}
                {/* the role word goes below 640 px, so a long name never runs out of its panel */}
                <span className="-ml-1 max-sm:hidden">{`· ${ROLE_WORD[a.role] ?? a.role}`}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
