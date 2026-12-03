/**
 * The Demo snapshot's banner, on every page while it is the selected network: what this is (a recording
 * of a local run), when and at which block it was recorded, and that nothing can be sent.
 */
import { countText } from '../lib/format.js';
import { useSelectedChainId } from '../lib/network.js';
import { isSnapshotChain, recordedDateText, useSnapshotMeta } from '../lib/snapshot.js';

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
    <div className="banner snapshot-banner" role="note" aria-label="Demo snapshot">
      <div className="wrap banner__inner">
        <span className="label">Demo snapshot</span>
        <span>{snapshotBannerText(meta?.manifest)}</span>
        <span className="caption">Accounts are the seed's fictional demo accounts; their activity is simulated. To trade, connect to Fuji or run the stack locally.</span>
      </div>
    </div>
  );
}
