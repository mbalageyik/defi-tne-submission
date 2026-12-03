/**
 * Runs a transaction plan (lib/tx.ts) and says where it is: "Confirm in wallet…", then "Pending…".
 * Disabled with a visible reason, never silently grey (docs/DESIGN.md §5); on the Demo snapshot, the
 * reason is that it is a read-only recording.
 */
import { useAccount } from 'wagmi';
import type { DeployedProtocol } from '../lib/protocol.js';
import { isSnapshotChain, SNAPSHOT_READ_ONLY, SNAPSHOT_READ_ONLY_SHORT } from '../lib/snapshot.js';
import { useTx, type TxPlan } from '../lib/tx.js';

export interface TxButtonProps {
  readonly protocol: DeployedProtocol;
  /** The plan to run; null disables the button (give `reason`). */
  readonly plan: TxPlan | null;
  readonly label: string;
  /** Why the button is disabled (shown next to it). */
  readonly reason?: string | undefined;
  readonly variant?: 'primary' | 'secondary' | 'danger';
  readonly small?: boolean;
  readonly block?: boolean;
  /** Caption next to an enabled button, e.g. "2 steps". */
  readonly note?: string | undefined;
  readonly onDone?: (ok: boolean) => void;
}

export function TxButton({ protocol, plan, label, reason, variant = 'primary', small, block, note, onDone }: TxButtonProps) {
  const { address } = useAccount();
  const tx = useTx(protocol);
  const readOnly = isSnapshotChain(protocol.chainId);
  const why = readOnly ? (small ? SNAPSHOT_READ_ONLY_SHORT : SNAPSHOT_READ_ONLY) : (reason ?? (address ? (plan ? undefined : 'Nothing to send') : 'Connect a wallet'));
  const disabled = tx.busy || why !== undefined || plan === null;
  let text = label;
  if (tx.phase.kind === 'switching') text = 'Switch network in wallet…';
  else if (tx.phase.kind === 'confirm') text = 'Confirm in wallet…';
  else if (tx.phase.kind === 'pending') text = 'Pending…';
  const cls = ['btn', variant === 'primary' ? 'btn--primary' : variant === 'danger' ? 'btn--danger' : '', small ? 'btn--small' : '', block ? 'btn--block' : '']
    .filter(Boolean)
    .join(' ');
  const progress =
    tx.phase.kind === 'confirm' || tx.phase.kind === 'pending'
      ? tx.phase.total > 1
        ? `Step ${tx.phase.step + 1} of ${tx.phase.total} · ${tx.phase.label}`
        : undefined
      : undefined;
  return (
    <span className={block ? 'stack' : 'row'}>
      <button
        type="button"
        className={cls}
        disabled={disabled}
        title={readOnly ? SNAPSHOT_READ_ONLY : undefined}
        aria-busy={tx.busy || undefined}
        onClick={async () => {
          if (!plan) return;
          const ok = await tx.run(plan);
          onDone?.(ok);
        }}
      >
        {text}
      </button>
      {why && !tx.busy ? <span className="reason">{why}</span> : null}
      {progress ? <span className="reason">{progress}</span> : !why && note && !tx.busy ? <span className="reason">{note}</span> : null}
    </span>
  );
}
