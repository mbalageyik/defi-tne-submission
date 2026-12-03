/**
 * "View as" on the Demo snapshot, where "Act as" would sign: pick one of the seed's demo accounts to see
 * the recording the way that account sees it (its holdings, positions and slices), read-only. The
 * header control and the in-page prompt. The header control also disconnects a browser wallet while
 * the snapshot is shown: nothing was recorded for its address, and nothing can be sent here.
 */
import { useEffect, type KeyboardEvent } from 'react';
import { useAccount, useDisconnect } from 'wagmi';
import { DEMO_ACCOUNTS, DEMO_GROUPS, demoAccountAt, demoAccountOf, isDemoConnector, shortDemoName } from '../lib/demoAccounts.js';
import { explainError } from '../lib/errors.js';
import { useActAs } from '../lib/useActAs.js';
import { useDisclosure } from '../lib/useDisclosure.js';
import { useToasts } from './Toast.js';

const ROLE_WORD: Readonly<Record<string, string>> = {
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

/** Opens the snapshot as the demo account at `index`; says so in a toast when it cannot. */
function useViewAs(): (index: number) => Promise<boolean> {
  const actAs = useActAs();
  const toasts = useToasts();
  return async (index) => {
    try {
      await actAs(index);
      return true;
    } catch (error) {
      const why = explainError(error);
      toasts.push({ kind: 'error', title: `Could not view as that account: ${why.title}`, detail: why.detail });
      return false;
    }
  };
}

/** The header control on the Demo snapshot, in place of the wallet control. */
export function ViewAsControl() {
  const { address, connector, isConnected } = useAccount();
  const { disconnect } = useDisconnect();
  const viewAs = useViewAs();
  const menu = useDisclosure<HTMLDivElement>();
  const viewing = isDemoConnector(connector) ? demoAccountOf(address) : undefined;

  // A browser wallet has nothing recorded here and nothing to send to: the snapshot shows demo accounts only.
  useEffect(() => {
    if (isConnected && connector && !isDemoConnector(connector)) disconnect({ connector });
  }, [isConnected, connector, disconnect]);

  // Focus the account being viewed (or the first one) when the menu opens, as a menu button does.
  const { open, ref } = menu;
  useEffect(() => {
    if (!open) return;
    const panel = ref.current?.querySelector<HTMLElement>('[role="menu"]');
    (panel?.querySelector<HTMLElement>('[aria-checked="true"]') ?? panel?.querySelector<HTMLElement>(ITEMS))?.focus();
  }, [open, ref]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>(ITEMS)];
    if (items.length === 0) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === 'ArrowDown' ? (at + 1) % items.length : e.key === 'ArrowUp' ? (at <= 0 ? items.length - 1 : at - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    items[next]?.focus();
  };

  return (
    <div className="menu" ref={menu.ref}>
      <button
        type="button"
        className={`btn account-button${viewing ? '' : ' btn--primary'}`}
        data-testid="account-menu"
        aria-haspopup="menu"
        aria-expanded={menu.open}
        title="The demo snapshot is read-only: view it as one of the seed's demo accounts"
        onClick={menu.toggle}
      >
        {viewing ? <span className="faint">VIEW ·</span> : null}
        <span className="account-button__name">{viewing ? viewing.name : 'View as…'}</span>
      </button>
      {menu.open ? (
        <div className="menu__panel" role="menu" aria-label="View as" onKeyDown={onKeyDown}>
          <div className="menu__text" role="presentation">
            See the recording as a seed account: its holdings, positions and slices. Read-only: nothing is signed or sent. Names are
            fictional.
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
                  aria-checked={viewing?.index === a.index}
                  className="menu__item"
                  onClick={() => void viewAs(a.index).then((ok) => (ok ? menu.close() : undefined))}
                >
                  <span>{a.name}</span>
                  <span className="menu__meta">
                    #{a.index} · {ROLE_WORD[a.role] ?? a.role}
                  </span>
                </button>
              ))}
            </div>
          ))}
          {viewing && connector ? (
            <>
              <div className="menu__rule" role="separator" />
              <div className="menu__actions" role="presentation">
                <button
                  type="button"
                  role="menuitem"
                  className="btn btn--small"
                  onClick={() => {
                    disconnect({ connector });
                    menu.close();
                  }}
                >
                  Stop viewing as {shortDemoName(viewing.name)}
                </button>
              </div>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** In a page, in place of "Connect a wallet": the demo accounts that fit the page, to view as. */
export function ViewAsPrompt({ accounts }: { readonly accounts: readonly number[] }) {
  const viewAs = useViewAs();
  return (
    <div className="empty">
      <div className="label">Read-only recording</div>
      <div className="empty__text">
        Nothing can be signed or sent on the demo snapshot.{' '}
        {accounts.length > 0 ? 'View it as a seed account to see what that account holds and does here:' : 'Pick a seed account with View as in the header to see its part.'}
      </div>
      {accounts.length > 0 ? (
        <div className="row connect-prompt__accounts">
          {accounts.map((index) => {
            const a = demoAccountAt(index);
            return (
              <button key={index} type="button" className="btn btn--small" onClick={() => void viewAs(index)}>
                View as {shortDemoName(a.name)} · {ROLE_WORD[a.role] ?? a.role}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
