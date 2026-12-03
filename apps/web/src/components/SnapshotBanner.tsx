/**
 * The Demo snapshot's banner, on every page while it is the selected network: what this is (a recording
 * of a local run), when and at which block it was recorded, and that nothing can be sent.
 */
import { countText } from '../lib/format.js';
import { useSelectedChainId } from '../lib/network.js';
import { isSnapshotChain, recordedDateText, useSnapshotMeta } from '../lib/snapshot.js';
import { cx } from './atlas/classes.js';
import { StatusDot } from './atlas/StatusDot.js';
import { PAGE_COLUMN } from './Page.js';

/** The banner's sentence for a loaded manifest (exported for tests). */
export function snapshotBannerText(manifest: { readonly recordedAt: string; readonly block: number } | undefined): string {
  return manifest
    ? `Recorded from a local run of these contracts on ${recordedDateText(manifest)}, block ${countText(manifest.block)}. Read-only.`
    : 'A recording of a local run of these contracts. Read-only.';
}

export function SnapshotBanner() {
  const chainId = useSelectedChainId();
  const meta = useSnapshotMeta();
  if (!isSnapshotChain(chainId)) return null;
  return (
    <div className="border-b border-rule bg-inset" role="note" aria-label="Demo snapshot">
      <div className={cx(PAGE_COLUMN, 'py-3')}>
        <p className="flex max-w-none flex-wrap items-baseline gap-x-3 gap-y-1 text-ui text-fg">
          <StatusDot tone="ink" label={<span className="type-label">Demo snapshot</span>} className="self-center" />
          <span>{snapshotBannerText(meta?.manifest)}</span>
        </p>
        <p className="mt-1 max-w-none text-caption text-fg-2">
          Accounts are the seed's fictional demo accounts; their activity is simulated. To trade, connect to Fuji or run the stack locally.
        </p>
      </div>
    </div>
  );
}
