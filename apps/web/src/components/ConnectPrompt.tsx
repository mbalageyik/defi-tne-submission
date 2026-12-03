/**
 * The wallet state of docs/DESIGN.md §7 for whole panels: "Connect a wallet to …", and on the local
 * devnet buttons that act as the seed accounts that fit the page (names are fictional).
 */
import { isLocalChain } from '@tne/sdk';
import { demoAccountAt } from '../lib/demoAccounts.js';
import { useActAs } from '../lib/useActAs.js';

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
  return (
    <div className="empty">
      <div className="label">Connect a wallet</div>
      <div className="empty__text">
        Connect a wallet to {purpose}
        {local && accounts.length > 0 ? ', or act as a seed account:' : '.'}
      </div>
      {local && accounts.length > 0 ? (
        <div className="row connect-prompt__accounts">
          {accounts.map((index) => {
            const a = demoAccountAt(index);
            return (
              <button key={index} type="button" className="btn btn--small" onClick={() => void actAs(index)}>
                {a.name} · {ROLE_WORD[a.role] ?? a.role}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
