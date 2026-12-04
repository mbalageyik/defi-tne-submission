/**
 * The parts the account control and the View as control share (docs/DESIGN.md §3.2): the account button
 * (ink while nothing is connected; secondary with a dot once an account is; a "Demo ·" or "View ·" prefix
 * in the label face and the account name in its own element, cut with an ellipsis at 120 px on phones
 * and given in full as the title) and the menu's look: a day panel that pops over the page, 40 px items
 * (44 on phones and touch screens), group labels in the label face, the meta of an item (#13 · buyer) in mono.
 */
import type { FocusEvent, KeyboardEvent, ReactNode, RefObject } from 'react';
import { buttonClass, cx, PANEL } from './atlas/classes.js';
import { Chevron } from './atlas/icons.js';

/**
 * The role of a seed account in words, one form everywhere (docs/DESIGN.md §6.8): the meta of the account
 * and View as menus ("#13 · buyer") and the seed-account buttons of the prompts ("Fjord Health · buyer").
 * The consent authority's name already says it is simulated.
 */
export const ROLE_WORD: Readonly<Record<string, string>> = {
  ops: 'ops',
  attestor: 'attestor',
  consentAuthority: 'consent authority',
  treasury: 'treasury',
  provider: 'provider',
  buyer: 'buyer',
  liquidityProvider: 'liquidity provider',
  corporateSeller: 'commitment seller',
};

/** A seed account's role in words (ROLE_WORD), or the role's own name for one it does not know. */
export const roleWord = (role: string): string => ROLE_WORD[role] ?? role;

/** The menu panel: under the button, right-aligned (on phones the width of the screen under the header); scrolls when long. */
export const MENU_PANEL = cx(
  PANEL,
  'absolute right-0 top-full z-50 mt-2 max-h-[min(36rem,calc(100dvh-5rem))] w-80 overflow-y-auto p-2 shadow-pop max-md:fixed max-md:inset-x-3 max-md:top-(--a-header) max-md:mt-1 max-md:w-auto',
);

/** One item (menuitem or menuitemradio): the name on the left, its meta on the right; the checked one in weight 600 on the inset. */
export const MENU_ITEM =
  'flex min-h-10 w-full cursor-pointer items-center justify-between gap-3 rounded-sm px-2.5 py-1.5 text-left text-ui text-fg no-underline transition-colors duration-150 ease-atlas hover:bg-inset hover:no-underline focus-visible:outline-offset-[-2px] disabled:cursor-not-allowed disabled:text-fg-3 aria-checked:bg-inset aria-checked:font-semibold max-md:min-h-11 pointer-coarse:min-h-11';

/** A group's label inside the menu. */
export const MENU_GROUP = 'type-label px-2.5 pb-1 pt-3 text-fg-3';

/** A line of explanation inside the menu. */
export const MENU_TEXT = 'px-2.5 py-1.5 text-caption text-fg-2';

/** The hairline between parts of the menu. */
export const MENU_RULE = 'mx-2.5 my-2 border-t border-rule';

/** The meta of an item: "#13 · buyer", "connect". */
export function MenuMeta({ children }: { readonly children: ReactNode }) {
  return <span className="shrink-0 whitespace-nowrap font-mono text-label tracking-normal text-fg-3">{children}</span>;
}

const ITEMS = '[role="menuitem"]:not(:disabled), [role="menuitemradio"]:not(:disabled)';

/** The keys that move between the items. */
const MOVE_KEYS: ReadonlySet<string> = new Set(['ArrowDown', 'ArrowUp', 'Home', 'End']);

/** Index of the item to focus after `key` from `current` among `count` items (arrows wrap). */
export function nextMenuIndex(key: string, current: number, count: number): number | undefined {
  if (count === 0) return undefined;
  if (key === 'ArrowDown') return current < 0 ? 0 : (current + 1) % count;
  if (key === 'ArrowUp') return current < 0 ? count - 1 : (current - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return undefined;
}

/**
 * Arrow keys, Home and End move between the items; Escape and Shift+Tab close the menu and give focus back
 * to its button. The items are out of the tab order (`tabIndex={-1}`, the arrows move between them), so Tab
 * leaves the menu in one press, to the next control after it, and `closeOnFocusOut` closes it behind.
 */
export function menuKeyDown(e: KeyboardEvent<HTMLElement>, close: () => void, button: RefObject<HTMLButtonElement | null>): void {
  if (e.key === 'Escape' || (e.key === 'Tab' && e.shiftKey)) {
    e.preventDefault();
    close();
    button.current?.focus();
    return;
  }
  if (!MOVE_KEYS.has(e.key)) return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>(ITEMS)];
  const next = nextMenuIndex(e.key, items.indexOf(document.activeElement as HTMLElement), items.length);
  if (next === undefined) return;
  e.preventDefault();
  items[next]?.focus();
}

/**
 * The `onBlur` of a menu's wrapper (the button and the panel): closes the open menu once focus moves to
 * something outside it (Tab out of the menu, a click on another control), so a focused control is never
 * left hidden under the panel (WCAG 2.4.11). Focus leaving the page (no related target) keeps it open.
 */
export function closeOnFocusOut(open: boolean, close: () => void): (e: FocusEvent<HTMLElement>) => void {
  return (e) => {
    // A focus event's related target is the element that gains focus (a Node), or null.
    const next = e.relatedTarget as Node | null;
    if (open && next && !e.currentTarget.contains(next)) close();
  };
}

/** Focuses the checked item (or the first) of the menu inside `root`, as a menu button does when it opens. */
export function focusFirstItem(root: HTMLElement | null): void {
  const panel = root?.querySelector<HTMLElement>('[role="menu"]');
  (panel?.querySelector<HTMLElement>('[aria-checked="true"]') ?? panel?.querySelector<HTMLElement>(ITEMS))?.focus();
}

export interface AccountButtonProps {
  readonly buttonRef: RefObject<HTMLButtonElement | null>;
  readonly open: boolean;
  readonly onToggle: () => void;
  /** The account's name, or what the button offers ("Act as…", "Connect wallet", "View as…"). */
  readonly name: string;
  /** "Demo" while acting as a demo account, "View" while viewing as one on the snapshot. */
  readonly prefix?: 'Demo' | 'View' | undefined;
  /** An account is connected (or viewed): the secondary look with a dot; else the ink button. */
  readonly connected: boolean;
  /** The wallet is on another chain than the one the app reads: the dot turns to the caution diamond. */
  readonly caution?: boolean | undefined;
  readonly title?: string | undefined;
}

/**
 * From 768 px one line: the dot, "Demo · Indie developer", the chevron. Below 768 px the button is at most
 * 120 px wide, so the prefix sits over the name like the sub-line of a map label ("DEMO" over "Indie
 * developer") and the name keeps the whole width: an ellipsis (with the full name as the title) only for
 * names longer than that. 12 px side padding on phones (the `!` wins over the recipe's 16 px), so
 * "Connect wallet" fits beside the lockup from 360 px.
 */
export function AccountButton({ buttonRef, open, onToggle, name, prefix, connected, caution = false, title }: AccountButtonProps) {
  return (
    <button
      ref={buttonRef}
      type="button"
      className={cx(
        buttonClass(connected ? 'secondary' : 'ink', 'sm'),
        'min-w-0 max-w-64 gap-1.5 max-md:max-w-30',
        // the caution diamond stays on phones: tighter insides so a short address ("0x1CBd…C9Ec") still fits whole
        caution ? 'max-md:gap-1.5 max-md:px-2!' : 'max-md:px-3!',
      )}
      data-testid="account-menu"
      aria-haspopup="menu"
      aria-expanded={open}
      title={title ?? (connected ? name : undefined)}
      onClick={onToggle}
    >
      {connected ? (
        // On phones the round dot goes (the name in place of "Connect wallet" already says it), so the
        // name keeps the button's width; the caution diamond (wallet on another chain) always stays.
        <span aria-hidden="true" className={cx('inline-block size-1.5 shrink-0', caution ? 'rotate-45 bg-caution-mark' : 'rounded-full bg-fg max-md:hidden')} />
      ) : null}
      <span className="flex min-w-0 items-baseline gap-1.5 max-md:flex-col max-md:items-start max-md:gap-0.5">
        {prefix ? (
          <span className="type-label shrink-0 text-fg-3 max-md:leading-none">
            {prefix}
            <span className="max-md:hidden"> ·</span>
          </span>
        ) : null}
        <span className="min-w-0 max-w-full truncate py-0.5 leading-normal max-md:py-0 max-md:leading-tight">{name}</span>
      </span>
      <Chevron className={cx('-mr-0.5 shrink-0 text-fg-3 transition-transform duration-200 ease-atlas max-md:hidden', open && 'rotate-180')} />
    </button>
  );
}
