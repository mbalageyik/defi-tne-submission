/**
 * The top of Use (docs/DESIGN.md §4.7, revision), one panel like a trading app's account head: the
 * throughput the wallet's units draw now as the lead figure, then what it can redeem, what settles, what
 * starts next and the units it holds, the API key's state, and the actions (Redeem all, the API key, Try
 * it, Buy more). Figures from the holdings read (lib/use.ts); the key from this tab's memory (never stored).
 */
import type { ReactNode } from 'react';
import { capacityExchangeAbi } from '@tne/sdk';
import { countText, moneyText, plural, relativeText } from '../../lib/format.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import type { TxPlan } from '../../lib/tx.js';
import { holdingsSummary, holdingStage, type HoldingsView } from '../../lib/use.js';
import { cx, PANEL } from '../atlas/classes.js';
import { StatusDot } from '../atlas/StatusDot.js';
import { TxButton } from '../TxButton.js';
import { gluedUtc } from './parts.js';

/** One transaction per redeemable series, run one after another: every unit of a finalized series with a payout. */
export function planRedeemAll(protocol: DeployedProtocol, view: Pick<HoldingsView, 'holdings'>): TxPlan | null {
  const redeemable = view.holdings.filter((h) => holdingStage(h) === 'redeem');
  if (redeemable.length === 0) return null;
  return {
    steps: redeemable.map((h) => ({
      label: `Redeem ${plural(h.units, 'unit')} of #${h.seriesId}`,
      request: { address: protocol.addresses.exchange, abi: capacityExchangeAbi, functionName: 'redeem', args: [h.seriesId, h.units] },
    })),
  };
}

/** The API key in a few words: "active · expires in 29 d", "none signed in this tab". */
export function keyState(key: { readonly exp: number } | null, nowSeconds: number): { readonly text: string; readonly active: boolean } {
  if (!key) return { text: 'none signed in this tab', active: false };
  if (key.exp <= nowSeconds) return { text: 'expired: sign a new one', active: false };
  return { text: `active · expires ${relativeText(BigInt(key.exp), BigInt(nowSeconds))}`, active: true };
}

function Part({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="whitespace-nowrap text-caption text-fg-3">{label}</div>
      <div className="mt-0.5 whitespace-nowrap text-ui font-medium tabular-nums text-fg">{children}</div>
    </div>
  );
}

export function UseSummary({
  protocol,
  view,
  symbol,
  apiKey,
  nowSeconds,
  actions,
}: {
  readonly protocol: DeployedProtocol;
  readonly view: HoldingsView;
  readonly symbol: string;
  readonly apiKey: { readonly exp: number } | null;
  readonly nowSeconds: number;
  readonly actions: ReactNode;
}) {
  const s = holdingsSummary(view.holdings);
  const units = view.holdings.reduce((t, h) => t + h.units, 0n);
  const k = keyState(apiKey, nowSeconds);
  const redeemAll = planRedeemAll(protocol, view);
  return (
    <section aria-label="Capacity summary" className={cx(PANEL, 'flex min-w-0 flex-col gap-6 p-5 sm:p-6 md:p-8')}>
      <div className="flex min-w-0 flex-col gap-6 md:flex-row md:gap-16">
        <div className="min-w-0 shrink-0">
          <div className="text-ui font-medium text-fg-2">Drawing now</div>
          <div className="mt-2 flex items-baseline gap-x-2 whitespace-nowrap">
            <span className="type-figure text-fig-xl text-fg">{countText(s.drawing.rate)}</span>
            <span className="text-ui text-fg-3">dTok/min</span>
          </div>
          <p className="mt-1 text-caption text-fg-3">{s.drawing.series > 0 ? `${plural(s.drawing.series, 'series', 'series')} in delivery` : 'no series held is in delivery'}</p>
          <div className="mt-3">
            <StatusDot tone={k.active ? 'ink' : 'muted'} hollow={!k.active} label={<span className="text-caption text-fg-2">{`API key: ${k.text}`}</span>} />
          </div>
        </div>
        <div className="grid min-w-0 flex-1 grid-cols-2 content-start gap-x-10 gap-y-5 lg:grid-cols-4">
          <Part label="Redeemable now">{`${moneyText(s.redeem.amount)} ${symbol}`}</Part>
          <Part label="Settling">{plural(s.settling, 'series', 'series')}</Part>
          <Part label="Upcoming">{s.upcoming.series > 0 && s.upcoming.nextStart !== null ? `${countText(s.upcoming.series)} · next ${gluedUtc(s.upcoming.nextStart)}` : 'none'}</Part>
          <Part label="Units held">{countText(units)}</Part>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-rule pt-5" role="group" aria-label="Capacity actions">
        <TxButton protocol={protocol} plan={redeemAll} label="Redeem all" variant="ink" reason={redeemAll ? undefined : 'Nothing to redeem yet'} />
        {actions}
      </div>
    </section>
  );
}
