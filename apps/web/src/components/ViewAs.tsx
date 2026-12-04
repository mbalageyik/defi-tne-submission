/**
 * "View as" on the Demo snapshot, where "Act as" would sign: pick one of the seed's demo accounts to see
 * the recording the way that account sees it (its holdings, positions and slices), read-only. The
 * header control and the in-page prompt. The header control also disconnects a browser wallet while
 * the snapshot is shown: nothing was recorded for its address, and nothing can be sent here.
 */
import { useEffect, useRef } from 'react';
import { useAccount, useDisconnect } from 'wagmi';
import { DEMO_ACCOUNTS, DEMO_GROUPS, demoAccountAt, demoAccountOf, isDemoConnector, shortDemoName } from '../lib/demoAccounts.js';
import { explainError } from '../lib/errors.js';
import { useActAs } from '../lib/useActAs.js';
import { useDisclosure } from '../lib/useDisclosure.js';
import { AccountButton, focusFirstItem, MENU_GROUP, MENU_ITEM, MENU_PANEL, MENU_RULE, MENU_TEXT, MenuMeta, menuKeyDown } from './AccountMenu.js';
import { buttonClass, cx, INSET } from './atlas/classes.js';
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
  const button = useRef<HTMLButtonElement>(null);
  const viewing = isDemoConnector(connector) ? demoAccountOf(address) : undefined;

  // A browser wallet has nothing recorded here and nothing to send to: the snapshot shows demo accounts only.
  useEffect(() => {
    if (isConnected && connector && !isDemoConnector(connector)) disconnect({ connector });
  }, [isConnected, connector, disconnect]);

  // Focus the account being viewed (or the first one) when the menu opens, as a menu button does.
  const { open, ref, close } = menu;
  useEffect(() => {
    if (open) focusFirstItem(ref.current);
  }, [open, ref]);

  return (
    <div className="relative min-w-0" ref={menu.ref}>
      <AccountButton
        buttonRef={button}
        open={open}
        onToggle={menu.toggle}
        name={viewing ? viewing.name : 'View as…'}
        prefix={viewing ? 'View' : undefined}
        connected={viewing !== undefined}
        title={viewing ? `Viewing the recording as ${viewing.name} (read-only)` : "The demo snapshot is read-only: view it as one of the seed's demo accounts"}
      />
      {open ? (
        <div className={MENU_PANEL} role="menu" aria-label="View as" onKeyDown={(e) => menuKeyDown(e, close, button)}>
          <div className={MENU_TEXT} role="presentation">
            See the recording as a seed account: its holdings, positions and slices. Read-only: nothing is signed or sent. Names are
            fictional.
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
                  aria-checked={viewing?.index === a.index}
                  className={MENU_ITEM}
                  onClick={() => void viewAs(a.index).then((ok) => (ok ? close() : undefined))}
                >
                  <span className="min-w-0">{a.name}</span>
                  <MenuMeta>
                    #{a.index} · {ROLE_WORD[a.role] ?? a.role}
                  </MenuMeta>
                </button>
              ))}
            </div>
          ))}
          {viewing && connector ? (
            <>
              <div className={MENU_RULE} role="separator" />
              <div className="px-2.5 py-1.5" role="presentation">
                <button
                  type="button"
                  role="menuitem"
                  className={buttonClass('secondary', 'sm')}
                  onClick={() => {
                    disconnect({ connector });
                    close();
                    button.current?.focus();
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

/** The role of a seed account in words, on the buttons of the in-page prompts ("Fjord Health · buyer"). */
const PROMPT_ROLE_WORD: Readonly<Record<string, string>> = {
  ops: 'ops',
  attestor: 'attestor',
  consentAuthority: 'consent authority',
  treasury: 'treasury',
  provider: 'provider',
  buyer: 'buyer',
  liquidityProvider: 'liquidity provider',
  corporateSeller: 'commitment seller',
};

/**
 * A seed-account button in a prompt: from 640 px one line, "Fjord Health · buyer"; below, the role moves
 * under the name in the caption colour and the words may wrap, so a long name ("Provider consent desk
 * (simulated)") never runs out of its panel and the role is never dropped.
 */
export const SEED_ACCOUNT_BUTTON = cx(
  buttonClass('secondary', 'sm'),
  'max-sm:h-auto max-sm:min-h-11 max-sm:max-w-full max-sm:flex-col max-sm:items-start max-sm:gap-0.5 max-sm:whitespace-normal max-sm:py-2 max-sm:text-left max-sm:leading-snug',
);

/** The words of a seed-account button: the name (after `verb`, "View as"), then the role. */
export function SeedAccountLabel({ index, verb }: { readonly index: number; readonly verb?: string | undefined }) {
  const a = demoAccountAt(index);
  return (
    <>
      <span>{verb ? `${verb} ${shortDemoName(a.name)}` : shortDemoName(a.name)}</span>
      <span className="sm:-ml-1 max-sm:font-normal max-sm:text-fg-3">
        <span className="max-sm:hidden">{'· '}</span>
        {PROMPT_ROLE_WORD[a.role] ?? a.role}
      </span>
    </>
  );
}

/** In a page, in place of "Connect a wallet": the demo accounts that fit the page, to view as. */
export function ViewAsPrompt({ accounts }: { readonly accounts: readonly number[] }) {
  const viewAs = useViewAs();
  return (
    <div className={cx(INSET, 'p-5')}>
      <p className="type-label text-fg-3">Read-only recording</p>
      <p className="mt-2 max-w-prose text-ui text-fg-2">
        Nothing can be signed or sent on the demo snapshot.{' '}
        {accounts.length > 0 ? 'View it as a seed account to see what that account holds and does here:' : 'Pick a seed account with View as in the header to see its part.'}
      </p>
      {accounts.length > 0 ? (
        <div className="mt-4 flex flex-wrap gap-2">
          {accounts.map((index) => (
            <button key={index} type="button" className={SEED_ACCOUNT_BUTTON} onClick={() => void viewAs(index)}>
              <SeedAccountLabel index={index} verb="View as" />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
