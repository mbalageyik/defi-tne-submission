/**
 * Runs a transaction plan (lib/tx.ts) and says where it is: "Confirm in wallet…", then "Pending…", and
 * "Step 1 of 2 · Approve tUSDC" for plans of several steps (docs/DESIGN.md §3.2, §5). Disabled with a
 * visible reason next to it, never silently grey; on the Demo snapshot the reason is that it is a
 * read-only recording. The label is exactly what the page passes ("Buy", "Approve and buy"): the e2e
 * journeys select by it.
 */
import { useAccount } from 'wagmi';
import type { DeployedProtocol } from '../lib/protocol.js';
import { isSnapshotChain, SNAPSHOT_READ_ONLY, SNAPSHOT_READ_ONLY_SHORT } from '../lib/snapshot.js';
import { useTx, type TxPlan } from '../lib/tx.js';
import { buttonClass, cx, type ButtonSize } from './atlas/classes.js';

export interface TxButtonProps {
  readonly protocol: DeployedProtocol;
  /** The plan to run; null disables the button (give `reason`). */
  readonly plan: TxPlan | null;
  readonly label: string;
  /** Why the button is disabled (shown next to it). */
  readonly reason?: string | undefined;
  /** primary: the one main action of the view (magenta); ink: a strong second action (Sell); danger: cancel or revoke. */
  readonly variant?: 'primary' | 'secondary' | 'danger' | 'ink';
  readonly small?: boolean;
  /** The button's size (sm 32, md 40, lg 52 px; 44 on phones); `small` is the same as 'sm'. */
  readonly size?: ButtonSize | undefined;
  readonly block?: boolean;
  /** Caption next to an enabled button, e.g. "2 steps". */
  readonly note?: string | undefined;
  readonly onDone?: (ok: boolean) => void;
  /**
   * Accessible name naming the button's object when the label repeats down a table ("Cancel ask #160 on
   * DGT…"; docs/DESIGN.md §7). It starts with the label and is used only while the button shows the label.
   */
  readonly ariaLabel?: string | undefined;
  /** Id of the element that describes the button's object (the row's ticker), for aria-describedby. */
  readonly describedBy?: string | undefined;
}

export function TxButton({ protocol, plan, label, reason, variant = 'primary', small, size, block, note, onDone, ariaLabel, describedBy }: TxButtonProps) {
  const { address } = useAccount();
  const tx = useTx(protocol);
  const readOnly = isSnapshotChain(protocol.chainId);
  const why = readOnly ? (small || size === 'sm' ? SNAPSHOT_READ_ONLY_SHORT : SNAPSHOT_READ_ONLY) : (reason ?? (address ? (plan ? undefined : 'Nothing to send') : 'Connect a wallet'));
  const disabled = tx.busy || why !== undefined || plan === null;
  let text = label;
  if (tx.phase.kind === 'switching') text = 'Switch network in wallet…';
  else if (tx.phase.kind === 'confirm') text = 'Confirm in wallet…';
  else if (tx.phase.kind === 'pending') text = 'Pending…';
  const progress =
    tx.phase.kind === 'confirm' || tx.phase.kind === 'pending'
      ? tx.phase.total > 1
        ? `Step ${tx.phase.step + 1} of ${tx.phase.total} · ${tx.phase.label}`
        : undefined
      : undefined;
  const side = progress ?? (why && !tx.busy ? why : !why && note && !tx.busy ? note : undefined);
  return (
    <span className={block ? 'flex min-w-0 flex-col gap-1.5' : 'inline-flex min-w-0 max-w-full flex-wrap items-center gap-x-3 gap-y-1'}>
      <button
        type="button"
        className={buttonClass(variant, size ?? (small ? 'sm' : 'md'), block)}
        disabled={disabled}
        title={readOnly ? SNAPSHOT_READ_ONLY : undefined}
        aria-label={ariaLabel !== undefined && text === label ? ariaLabel : undefined}
        aria-describedby={describedBy}
        aria-busy={tx.busy || undefined}
        onClick={async () => {
          if (!plan) return;
          const ok = await tx.run(plan);
          onDone?.(ok);
        }}
      >
        {text}
      </button>
      {side ? <span className={cx('min-w-0 text-caption', progress ? 'text-fg-2' : 'text-fg-3')}>{side}</span> : null}
    </span>
  );
}
