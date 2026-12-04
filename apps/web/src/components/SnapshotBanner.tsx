/**
 * The Demo snapshot's banner, on every page while it is the selected network: what this is (a recording
 * of a local run), the day it was recorded and at which block, the chain time every page stands at (the
 * local chain's own clock, which need not match real time), that the accounts and their activity are
 * fictional and simulated, and that nothing can be sent. It is the first thing a phone visitor of the
 * public site reads, so on phones (below 768 px) its caption takes a short form (two lines at 390 px).
 *
 * Dates and block numbers are kept whole on a line by `whitespace-nowrap` spans rather than no-break
 * spaces, so the page text keeps plain spaces (the snapshot site's check matches the sentence as written).
 */
import { Fragment, type ReactNode } from 'react';
import { FUJI_CHAIN_ID, type Deployment } from '@tne/sdk';
import { countText, timeText } from '../lib/format.js';
import { useSelectedChainId } from '../lib/network.js';
import { appDeployments, isSnapshotChain, recordedDateText, useSnapshotMeta } from '../lib/snapshot.js';
import { cx } from './atlas/classes.js';
import { StatusDot } from './atlas/StatusDot.js';
import { hasMarket } from './NetworkSelector.js';
import { PAGE_COLUMN } from './Page.js';
import { Command } from './States.js';

/** The banner's sentence for a loaded manifest (exported for tests). */
export function snapshotBannerText(manifest: { readonly recordedAt: string; readonly block: number } | undefined): string {
  return manifest
    ? `Recorded from a local run of these contracts on ${recordedDateText(manifest)}, block ${countText(manifest.block)}. Read-only.`
    : 'A recording of a local run of these contracts. Read-only.';
}

/** The banner caption's two forms: the long one from 768 px, the short one on phones. */
export type BannerForm = 'long' | 'short';

/**
 * The chain time the recording stands at, said as chain time (docs/DESIGN.md §6.2): the pages show the
 * recorded block's time, which can lie days from the day of the recording when the run moved its chain's
 * clock. Said next to the recording's day, so the two dates never read as two times of one block; the
 * short form says it in a parenthesis (exported for tests).
 */
export function snapshotTimeText(manifest: { readonly recordedAt: string; readonly chainTime: number }, form: BannerForm = 'long'): string {
  const time = timeText(manifest.chainTime);
  const recordedDay = utcDay(new Date(manifest.recordedAt));
  const chainDay = utcDay(new Date(manifest.chainTime * 1000));
  const sameDay = !Number.isFinite(recordedDay) || !Number.isFinite(chainDay) || recordedDay === chainDay;
  if (form === 'short') return sameDay ? `Chain time ${time}.` : `Chain time ${time} (the run's clock ran ${chainDay > recordedDay ? 'ahead' : 'behind'}).`;
  const at = `Pages show that block's chain time, ${time}`;
  if (sameDay) return `${at}.`;
  return `${at}: the local chain's clock had been moved ${chainDay > recordedDay ? 'ahead of' : 'behind'} real time.`;
}

/** The UTC day of `d` as a number (NaN for an invalid date). */
const utcDay = (d: Date): number => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());

/** How to trade instead: Fuji only where this build has the market there, else the local stack (exported for tests). */
export function snapshotTradeText(deployments: readonly Deployment[] = appDeployments()): string {
  return hasMarket(FUJI_CHAIN_ID, deployments) ? 'To trade, connect to Fuji or run the stack locally.' : 'To trade, run the stack locally with pnpm dev.';
}

/**
 * The caption under the banner's sentence: the chain time, that the demo accounts are fictional and their
 * activity simulated (docs/DESIGN.md §8), and, from 768 px, how to trade instead (exported for tests).
 */
export function snapshotCaptionText(
  manifest: { readonly recordedAt: string; readonly chainTime: number } | undefined,
  form: BannerForm = 'long',
  deployments: readonly Deployment[] = appDeployments(),
): string {
  const time = manifest ? `${snapshotTimeText(manifest, form)} ` : '';
  if (form === 'short') return `${time}Fictional demo accounts, simulated activity.`;
  return `${time}Demo accounts are fictional; their activity is simulated. ${snapshotTradeText(deployments)}`;
}

/** Dates ("3 Dec 2026", with a time "5 Dec 2026 13:10 UTC"), block numbers ("block 1,332") and "real time" never break inside. */
const WHOLE = /\d{1,2} [A-Z][a-z]{2} \d{4}(?: \d{2}:\d{2} UTC)?|block [\d,]+|real time|pnpm dev/g;

function keepWhole(text: string): ReactNode {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(WHOLE)) {
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    out.push(
      m[0] === 'pnpm dev' ? (
        <Command key={at}>{m[0]}</Command>
      ) : (
        <span key={at} className="whitespace-nowrap">
          {m[0]}
        </span>
      ),
    );
    last = at + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out.map((part, i) => <Fragment key={i}>{part}</Fragment>);
}

export function SnapshotBanner() {
  const chainId = useSelectedChainId();
  const meta = useSnapshotMeta();
  if (!isSnapshotChain(chainId)) return null;
  const manifest = meta?.manifest;
  return (
    <div className="border-b border-rule bg-inset" role="note" aria-label="Demo snapshot">
      <div className={cx(PAGE_COLUMN, 'py-3')}>
        <p className="flex max-w-none flex-wrap items-baseline gap-x-3 gap-y-1 text-ui text-fg">
          <StatusDot tone="ink" label={<span className="type-label">Demo snapshot</span>} className="self-center" />
          <span>{keepWhole(snapshotBannerText(manifest))}</span>
        </p>
        <p className="mt-1 max-w-none text-pretty text-caption text-fg-2">
          <span className="max-md:hidden">{keepWhole(snapshotCaptionText(manifest, 'long'))}</span>
          <span className="md:hidden">{keepWhole(snapshotCaptionText(manifest, 'short'))}</span>
        </p>
      </div>
    </div>
  );
}
