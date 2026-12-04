/**
 * The seller's desk at the top of Provide (docs/DESIGN.md §4.6), laid out like a trading app's account
 * screen: one panel with who the provider is and what it may sell, in the series' own names (§6.10: logos
 * and "Pulsar · Comet · Spark · EU West"), free collateral as the lead figure with its parts, and the actions
 * (Deposit, Withdraw, Place an ask); then one panel whose tabs (Open orders, Positions) hold the asks and
 * the positions tables. Every figure is a read of ProviderRegistry and CapacityExchange (lib/provide.ts).
 */
import { useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { DATA_CLASS_WORDS, GRADE_SKY_NAMES, PROVIDER_STATUS_LABELS, ProviderKind, ProviderStatus, REGION_INFO, type DataClass, type Grade, type ProviderStatus as Status } from '@tne/sdk';
import { countText, lotsText, moneyText, plural } from '../../lib/format.js';
import { positionOutcome, type ProviderConsole, type RegistryRecord } from '../../lib/provide.js';
import { cx, PANEL, TAB_ITEM, TAB_LIST } from '../atlas/classes.js';
import { SeriesMark } from '../atlas/SeriesMark.js';
import { StatusDot } from '../atlas/StatusDot.js';
import { Missing } from '../Value.js';
import { statusTone } from './Registry.js';

/** The grades a provider may sell: its own and every lower one (a G2 endpoint delivers G2 to G4). */
export const sellableGrades = (r: Pick<RegistryRecord, 'status' | 'grade'>): number[] =>
  (r.status === ProviderStatus.Qualified || r.status === ProviderStatus.Deranked) && r.grade >= 1 ? [1, 2, 3, 4].filter((g) => g >= r.grade) : [];

/** What a provider may sell, in the series' names: "Pulsar · Comet · Spark series in EU West, up to Zero retention". */
export function maySellText(r: Pick<RegistryRecord, 'status' | 'grade' | 'region' | 'dataClass'>): string {
  const grades = sellableGrades(r);
  if (grades.length === 0) return 'Nothing yet: an attestor probes the node, then qualifies its grade and data class.';
  const names = grades.map((g) => GRADE_SKY_NAMES[g as Grade]).join(' · ');
  return `${names} series in ${REGION_INFO[r.region as 0 | 1 | 2]?.name ?? 'its hub'}, data terms up to ${DATA_CLASS_WORDS[r.dataClass as DataClass] ?? `D${r.dataClass}`}`;
}

/** What the settled positions paid the provider, before nothing has settled: null. */
export function paidToSeller(positions: ProviderConsole['positions']): bigint | null {
  const settled = positions.filter((p) => p.settled);
  return settled.length === 0 ? null : settled.reduce((t, p) => t + p.sellerPayout, 0n);
}

function Part({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex items-baseline gap-1.5 whitespace-nowrap">
      <dt className="text-fg-3">{label}</dt>
      <dd className="tabular-nums text-fg">{children}</dd>
    </div>
  );
}

export function SellerSummary({ data, symbol, actions }: { readonly data: ProviderConsole; readonly symbol: string; readonly actions: ReactNode }) {
  const r = data.provider;
  const c = data.collateral;
  const paid = paidToSeller(data.positions);
  const grades = r ? sellableGrades(r) : [];
  const open = data.positions.filter((p) => !p.settled).length;
  const tone = r ? statusTone(r.status) : { tone: 'muted' as const, hollow: true };
  return (
    <section aria-label="Seller summary" className={cx(PANEL, 'flex min-w-0 flex-col gap-6 p-5 sm:p-6 md:p-8 xl:flex-row xl:items-start xl:justify-between')}>
      <div className="flex min-w-0 flex-col gap-6 md:flex-row md:gap-12">
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="type-display text-h3 text-fg">{r?.metadata?.name ?? 'Your node'}</span>
            <StatusDot tone={tone.tone} hollow={tone.hollow} label={<span className="font-semibold">{r ? PROVIDER_STATUS_LABELS[r.status as Status] : 'Not registered'}</span>} />
          </div>
          <p className="mt-1 text-caption text-fg-3">
            {r ? `${r.kind === ProviderKind.DataCenter ? 'Data center' : 'Local hardware'} · ${REGION_INFO[r.region as 0 | 1 | 2]?.name ?? ''}${r.metadata?.hardware ? ` · ${r.metadata.hardware}` : ''}` : 'Register below to sell capacity'}
          </p>
          <div className="mt-4">
            <div className="text-caption text-fg-3">May sell</div>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              {grades.map((g) => (
                <SeriesMark key={g} grade={g} size={26} />
              ))}
              <span className="text-ui text-fg">{r ? maySellText(r) : 'Nothing yet'}</span>
            </div>
          </div>
        </div>
        <div className="min-w-0">
          <div className="text-ui font-medium text-fg-2">Free collateral</div>
          <div className="mt-2 flex flex-wrap items-baseline gap-x-2">
            <span className="type-figure text-fig-xl text-fg">{moneyText(c.free)}</span>
            <span className="text-ui text-fg-3">{symbol}</span>
          </div>
          <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-1.5 text-caption">
            <Part label="Deposited">{moneyText(c.deposited)}</Part>
            <Part label="Backs open sales">{moneyText(c.required)}</Part>
            <Part label="Open notional">{moneyText(c.openNotional)}</Part>
            <Part label="Paid to you">{paid === null ? <Missing why="no position settled yet" /> : moneyText(paid)}</Part>
          </dl>
          <p className="mt-2 text-caption text-fg-3">
            {`${plural(data.asks.length, 'resting ask')} · ${plural(open, 'open position')} · ${lotsText(data.positions.reduce((t, p) => t + p.lots, 0n))} sold in all`}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2" role="group" aria-label="Seller actions">
        {actions}
      </div>
    </section>
  );
}

export type SellerTab = 'orders' | 'positions';

/** Tabs over the asks and the positions, like a trading app's Open orders / Positions. Both panels stay in the DOM. */
export function SellerTabs({ data, orders, positions }: { readonly data: ProviderConsole; readonly orders: ReactNode; readonly positions: ReactNode }) {
  const [tab, setTab] = useState<SellerTab>('orders');
  const id = useId();
  const open = data.positions.filter((p) => positionOutcome(p).kind === 'pending' || positionOutcome(p).kind === 'settleable').length;
  const tabs: readonly { readonly id: SellerTab; readonly label: string; readonly n: number }[] = [
    { id: 'orders', label: 'Open orders', n: data.asks.length },
    { id: 'positions', label: 'Positions', n: data.positions.length },
  ];
  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const next: SellerTab = tab === 'orders' ? 'positions' : 'orders';
    setTab(next);
    document.getElementById(`${id}-${next}`)?.focus();
  };
  return (
    <section aria-label="Your trading" className={cx(PANEL, 'min-w-0 p-5 sm:p-6')}>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div role="tablist" aria-label="Your trading" className={cx(TAB_LIST, 'flex-1')} onKeyDown={onKey}>
          {tabs.map((t) => (
            <button
              key={t.id}
              id={`${id}-${t.id}`}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              aria-controls={`${id}-${t.id}-panel`}
              tabIndex={tab === t.id ? 0 : -1}
              className={TAB_ITEM}
              onClick={() => setTab(t.id)}
            >
              {t.label}
              <span className="ml-1.5 text-caption font-normal text-fg-3">{countText(t.n)}</span>
            </button>
          ))}
        </div>
        <p className="pb-2 text-caption text-fg-3">{`${countText(open)} open · settlement is permissionless once a window ends`}</p>
      </div>
      <div role="tabpanel" id={`${id}-orders-panel`} aria-labelledby={`${id}-orders`} hidden={tab !== 'orders'} className="mt-3 min-w-0">
        {orders}
      </div>
      <div role="tabpanel" id={`${id}-positions-panel`} aria-labelledby={`${id}-positions`} hidden={tab !== 'positions'} className="mt-3 min-w-0">
        {positions}
      </div>
    </section>
  );
}
