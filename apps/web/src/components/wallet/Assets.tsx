/**
 * The Wallet page's two parts (docs/DESIGN.md §4.12), kept quiet on purpose: one panel with the
 * estimated total and the actions (Deposit, Withdraw, Trade), and one panel listing every asset the
 * wallet holds in a single table, filtered by tabs (All, Tokens, Capacity units). Tokens are the settlement
 * token, gas, the Assurance Fund's shares and a provider's collateral; capacity units are one row per
 * series with the time left in its delivery window and Trade, which opens the series on its Sell ticket.
 */
import { useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { formatDecimal, formatDTok, FUJI_CHAIN_ID } from '@tne/sdk';
import { exitStatus, type VaultView } from '../../lib/assurance.js';
import { countText, moneyText, plural, provenanceText, relativeText, timeText } from '../../lib/format.js';
import type { SeriesRow } from '../../lib/market.js';
import type { ProviderConsole } from '../../lib/provide.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { groupHoldings, planRedeem, type Holding, type HoldingsView } from '../../lib/use.js';
import { basisText, timeLeft, tradable, unitEstimate, type WalletTotals } from '../../lib/wallet.js';
import { buttonClass, cx, PANEL, TAB_ITEM, TAB_LIST } from '../atlas/classes.js';
import { LinkArrow } from '../atlas/icons.js';
import { nameOf, SeriesLabel } from '../atlas/SeriesLabel.js';
import { StatusDot, type StatusTone } from '../atlas/StatusDot.js';
import { NBSP } from '../atlas/tokens.js';
import { useMinWidth } from '../atlas/useMediaQuery.js';
import { DataTable, TableRow, type Column } from '../DataTable.js';
import { Empty } from '../States.js';
import { TxButton } from '../TxButton.js';
import { Missing } from '../Value.js';
import { ActionNote, holdingAction } from '../use/Holdings.js';
import { CaptionLine, glueLast, glueTime, Head2, LINK } from '../use/parts.js';
import { FUJI_AVAX_FAUCET } from '../Wallet.js';

const READING = 'reading the chain';

/** Gas in its token, 4 decimal places. */
export const gasText = (wei: bigint): string => formatDecimal(wei, { decimals: 18, dp: 4 });

/** The link to a series' ticket with Sell open: the Series page reads `?side=sell`. */
export const tradeHref = (seriesId: bigint): string => `/series/${seriesId}?side=sell`;

const ACTION = cx(buttonClass('ghost', 'sm'), 'underline decoration-rule-2 underline-offset-4 hover:decoration-fg');

// ── The total ───────────────────────────────────────────────────────────────────────────────

export interface TotalPanelProps {
  readonly totals: WalletTotals;
  readonly wallet: bigint | undefined;
  readonly fund: bigint | undefined;
  readonly collateral: bigint | undefined;
  readonly symbol: string;
  readonly at: bigint | undefined;
  /** The buttons on the right: Deposit, Withdraw, Trade. */
  readonly actions: ReactNode;
}

/** The parts of the total in one quiet line: "Available $1,789.54 · Units $22.58 · Fund $0.00". */
export function breakdownParts(p: Pick<TotalPanelProps, 'totals' | 'wallet' | 'fund' | 'collateral'>): readonly (readonly [string, string])[] {
  const money = (v: bigint | undefined): string => (v === undefined ? '—' : moneyText(v));
  const parts: [string, string][] = [
    ['Available', money(p.wallet)],
    ['Capacity units', moneyText(p.totals.units)],
    ['Assurance Fund', money(p.fund)],
  ];
  if (p.collateral !== undefined && p.collateral > 0n) parts.push(['Collateral', moneyText(p.collateral)]);
  return parts;
}

export function TotalPanel(props: TotalPanelProps) {
  const { totals, symbol, at, actions } = props;
  const note = totals.unpriced > 0 ? `${plural(totals.unpriced, 'series')} of units not priced yet` : 'units at best bid, last print or payout';
  return (
    <section aria-label="Estimated total value" className={cx(PANEL, 'flex min-w-0 flex-col gap-6 p-5 sm:p-6 md:flex-row md:items-start md:justify-between md:p-8')}>
      <div className="min-w-0">
        <div className="text-ui font-medium text-fg-2">Estimated total value</div>
        <div className="mt-3 flex flex-wrap items-baseline gap-x-2">
          <span className="type-figure text-fig-xl text-fg">{totals.complete ? moneyText(totals.total) : <Missing why={READING} />}</span>
          <span className="text-ui text-fg-3">{symbol}</span>
        </div>
        <dl className="mt-4 flex flex-wrap gap-x-6 gap-y-1.5 text-caption">
          {breakdownParts(props).map(([label, value]) => (
            <div key={label} className="flex items-baseline gap-1.5 whitespace-nowrap">
              <dt className="text-fg-3">{label}</dt>
              <dd className="tabular-nums text-fg">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-2 text-caption text-fg-3">{glueLast(`Estimate: ${note}${at !== undefined ? ` · ${glueTime(timeText(at))}` : ''}`)}</p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2" role="group" aria-label="Wallet actions">
        {actions}
      </div>
    </section>
  );
}

// ── One table for every asset ───────────────────────────────────────────────────────────────

export type AssetKind = 'token' | 'unit';

export interface AssetRow {
  readonly key: string;
  readonly kind: AssetKind;
  readonly name: ReactNode;
  readonly sub: string;
  /** The amount, or null with `why`. */
  readonly amount: string | null;
  readonly unit: string;
  /** In the settlement token; null when not priced or still read. */
  readonly value: bigint | null;
  /** What the value is based on ("at best bid"). */
  readonly basis?: string | undefined;
  readonly why: string;
  readonly status: ReactNode;
  readonly action: ReactNode;
}

function Status({ text, tone }: { readonly text: string; readonly tone: StatusTone }) {
  return <StatusDot tone={tone} label={glueLast(text)} />;
}

/** Where an exit of the fund stands, in a few words. */
export function shareStatus(v: VaultView, now: bigint): { readonly text: string; readonly tone: StatusTone } {
  const a = v.account;
  if (!a || a.shares === 0n) return { text: 'no shares held', tone: 'muted' };
  const s = exitStatus(v, a, now);
  switch (s.phase) {
    case 'free':
      return { text: 'withdraw any time', tone: 'ink' };
    case 'none':
      return { text: 'no exit requested', tone: 'muted' };
    case 'cooldown':
      return { text: `exit window opens ${relativeText(s.opensAt ?? now, now)}`, tone: 'caution' };
    case 'open':
      return { text: `exit window open, closes ${relativeText(s.closesAt ?? now, now)}`, tone: 'live' };
    case 'closed':
      return { text: 'exit window closed', tone: 'muted' };
  }
}

export interface TokenInputs {
  readonly chainId: number;
  readonly symbol: string;
  readonly wallet: bigint | undefined;
  readonly gas: bigint | undefined;
  readonly gasSymbol: string;
  readonly gasWhy: string;
  readonly vault: VaultView | undefined;
  readonly console: ProviderConsole | undefined;
  readonly now: bigint;
  /** Opens the Withdraw panel. */
  readonly onWithdraw: () => void;
}

/** The token rows: the settlement token and gas always, the fund's shares, and collateral for a provider. */
export function tokenRows(i: TokenInputs): AssetRow[] {
  const rows: AssetRow[] = [
    {
      key: 'token',
      kind: 'token',
      name: i.symbol,
      sub: i.symbol === 'tUSDC' ? 'Test USDC · no value' : 'Settlement token',
      amount: i.wallet !== undefined ? moneyText(i.wallet).replace(/^\$/, '') : null,
      unit: i.symbol,
      value: i.wallet ?? null,
      why: READING,
      status: <Status text="in your wallet" tone="ink" />,
      action: (
        <button type="button" className={ACTION} aria-label={`Withdraw ${i.symbol}`} onClick={i.onWithdraw}>
          Withdraw
        </button>
      ),
    },
    {
      key: 'gas',
      kind: 'token',
      name: i.gasSymbol,
      sub: 'Gas for transactions',
      amount: i.gas !== undefined ? gasText(i.gas) : null,
      unit: i.gasSymbol,
      value: null,
      why: i.gas !== undefined ? 'gas is not priced here' : i.gasWhy,
      status: i.gas === undefined ? <Status text="not read" tone="muted" /> : i.gas === 0n ? <Status text="none: nothing can be sent" tone="caution" /> : <Status text="in your wallet" tone="ink" />,
      action:
        i.chainId === FUJI_CHAIN_ID ? (
          <a href={FUJI_AVAX_FAUCET} target="_blank" rel="noreferrer" className={ACTION} aria-label="Get test AVAX from the Fuji faucet">
            <LinkArrow external>Faucet</LinkArrow>
          </a>
        ) : null,
    },
  ];
  const v = i.vault;
  const a = v?.account;
  const held = !!a && a.shares > 0n;
  rows.push({
    key: 'fund',
    kind: 'token',
    name: v?.symbol ?? 'tneDAF',
    sub: 'Assurance Fund shares',
    amount: v && a ? formatDecimal(a.shares, { decimals: v.decimals, dp: 2 }) : null,
    unit: v?.symbol ?? 'tneDAF',
    value: a?.assets ?? null,
    basis: held ? 'at the share price' : undefined,
    why: READING,
    status: v ? <Status {...shareStatus(v, i.now)} /> : <Missing why={READING} />,
    action: (
      <Link to="/assurance" className={ACTION} aria-label={held ? 'Manage Assurance Fund shares' : 'Deposit into the Assurance Fund'}>
        {held ? 'Manage' : 'Deposit'}
      </Link>
    ),
  });
  const c = i.console;
  if (c && (c.provider || c.collateral.deposited > 0n)) {
    rows.push({
      key: 'collateral',
      kind: 'token',
      name: 'Collateral',
      sub: 'In CapacityExchange',
      amount: moneyText(c.collateral.deposited).replace(/^\$/, ''),
      unit: i.symbol,
      value: c.collateral.deposited,
      why: READING,
      status: <Status text={`${moneyText(c.collateral.free)} free`} tone={c.collateral.deposited < c.collateral.required ? 'caution' : 'ink'} />,
      action: (
        <Link to="/provide" className={ACTION} aria-label="Manage collateral">
          Manage
        </Link>
      ),
    });
  }
  return rows;
}

/** What is left of the window: one line, a thin bar of the share gone, the dTok left. */
export function TimeLeftCell({ h, now }: { readonly h: Holding; readonly now: bigint }) {
  const t = timeLeft(h, now);
  return (
    <span className="flex min-w-0 flex-col gap-1">
      <span className="text-ui text-fg">{glueLast(t.text)}</span>
      {t.live ? (
        <span aria-hidden="true" className="block h-0.5 w-full max-w-28 overflow-hidden rounded-full bg-inset">
          <span className="block h-full bg-live-mark" style={{ width: `${(t.elapsed * 100).toFixed(2)}%` }} />
        </span>
      ) : null}
      {t.dTokLeft > 0n ? <span className="text-caption text-fg-3">{`${formatDTok(t.dTokLeft, { compact: true, unit: true }).replace(' ', NBSP)} left`}</span> : null}
    </span>
  );
}

/** The phase of a series in a word, for the sub line under its ticker. */
const PHASE_WORD: Readonly<Record<Holding['phase'], string>> = {
  trading: 'Trading',
  delivering: 'Delivering',
  'awaiting-reports': 'Awaiting reports',
  settling: 'Settling',
  finalized: 'Finalized',
  closed: 'Closed',
};

/** One row per series held. */
export function unitRow(protocol: DeployedProtocol, h: Holding, row: SeriesRow | undefined, now: bigint, tickerId: string, block: boolean): AssetRow {
  const e = unitEstimate(h, row);
  let action: ReactNode;
  if (tradable(h.phase)) {
    action = (
      <Link to={tradeHref(h.seriesId)} className={ACTION} aria-label={`Trade ${nameOf(h.ticker)?.full ?? h.ticker}`}>
        Trade
      </Link>
    );
  } else {
    const a = holdingAction(h);
    action = a.redeem ? (
      <TxButton protocol={protocol} small variant="secondary" label="Redeem" plan={planRedeem(protocol, h)} block={block} describedBy={tickerId} />
    ) : (
      <ActionNote text={a.text} />
    );
  }
  return {
    key: `unit-${h.seriesId}`,
    kind: 'unit',
    name: <SeriesLabel ticker={h.ticker} seriesId={h.seriesId} id={tickerId} sub={false} mark />,
    sub: (() => { const n = nameOf(h.ticker); return n ? `${n.grade} · ${n.when} · ${PHASE_WORD[h.phase]}` : `series #${h.seriesId} · ${PHASE_WORD[h.phase]}`; })(),
    amount: countText(h.units),
    unit: h.units === 1n ? 'unit' : 'units',
    value: e.amount,
    basis: e.amount !== null ? basisText(e) : undefined,
    why: e.why ?? 'not priced',
    status: <TimeLeftCell h={h} now={now} />,
    action,
  };
}

export type AssetTab = 'all' | 'tokens' | 'units';

const TABS: readonly { readonly id: AssetTab; readonly label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'tokens', label: 'Tokens' },
  { id: 'units', label: 'Capacity units' },
];

export interface AssetsPanelProps {
  readonly protocol: DeployedProtocol;
  readonly tokens: readonly AssetRow[];
  readonly view: HoldingsView | undefined;
  readonly unitsError?: ReactNode;
  readonly rows: ReadonlyMap<string, SeriesRow>;
  readonly now: bigint;
  readonly symbol: string;
  readonly initialTab?: AssetTab;
}

export function AssetsPanel({ protocol, tokens, view, unitsError, rows, now, symbol, initialTab = 'all' }: AssetsPanelProps) {
  const [tab, setTab] = useState<AssetTab>(initialTab);
  const [open, setOpen] = useState(false);
  const baseId = useId();
  const stacked = !useMinWidth('sm', true);
  const groups = view ? groupHoldings(view.holdings) : undefined;
  const unit = (h: Holding): AssetRow => unitRow(protocol, h, rows.get(String(h.seriesId)), now, `${baseId}-s${h.seriesId}`, stacked);
  const active = groups?.active.map(unit);
  const done = groups?.done.map(unit) ?? [];
  const shown: readonly AssetRow[] | undefined =
    tab === 'tokens' ? tokens : tab === 'units' ? active : active === undefined ? undefined : [...tokens, ...active];
  const panelId = `${baseId}-panel`;
  const tabId = (t: AssetTab): string => `${baseId}-tab-${t}`;
  const count = (t: AssetTab): number | undefined =>
    t === 'tokens' ? tokens.length : groups === undefined ? undefined : t === 'units' ? groups.active.length + groups.done.length : tokens.length + groups.active.length + groups.done.length;

  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    const i = TABS.findIndex((t) => t.id === tab);
    const next = e.key === 'ArrowRight' ? (i + 1) % TABS.length : e.key === 'ArrowLeft' ? (i - 1 + TABS.length) % TABS.length : -1;
    if (next < 0) return;
    e.preventDefault();
    const t = TABS[next]!.id;
    setTab(t);
    document.getElementById(tabId(t))?.focus();
  };

  const columns: Column<AssetRow>[] = [
    {
      key: 'asset',
      header: 'Asset',
      primary: true,
      render: (r) => (
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="text-ui font-semibold text-fg">{r.name}</span>
          <span className="text-caption text-fg-3">{r.sub}</span>
        </span>
      ),
    },
    {
      key: 'amount',
      header: 'Amount',
      align: 'right',
      render: (r) =>
        r.amount === null ? (
          <Missing why={r.why} />
        ) : (
          <span className="whitespace-nowrap">
            {r.amount}
            <span className="text-caption text-fg-3">{`${NBSP}${r.unit}`}</span>
          </span>
        ),
    },
    {
      key: 'value',
      header: <Head2 first={`Value${NBSP}·`} second={symbol} />,
      label: 'Value',
      align: 'right',
      render: (r) =>
        r.value === null ? (
          <Missing why={r.why} />
        ) : (
          <span className="flex flex-col items-end gap-0.5">
            <span className="whitespace-nowrap">{moneyText(r.value)}</span>
            {r.basis ? <span className="whitespace-nowrap text-caption text-fg-3">{r.basis}</span> : null}
          </span>
        ),
    },
    { key: 'status', header: 'Status', block: true, render: (r) => r.status },
    { key: 'action', header: <span className="sr-only">Action</span>, label: '', align: 'right', block: true, render: (r) => r.action },
  ];

  const fold =
    tab !== 'tokens' && done.length > 0 ? (
      <>
        <tbody>
          <tr>
            <td colSpan={columns.length} data-primary="">
              <button type="button" className={cx(ACTION, 'px-0')} aria-expanded={open} aria-controls={`${baseId}-done`} onClick={() => setOpen((o) => !o)}>
                {open ? 'Hide finished series' : `Show ${plural(done.length, 'finished series', 'finished series')} (nothing to redeem)`}
              </button>
            </td>
          </tr>
        </tbody>
        <tbody id={`${baseId}-done`} hidden={!open}>
          {open ? done.map((r, i) => <TableRow key={r.key} columns={columns} row={r} index={i} />) : null}
        </tbody>
      </>
    ) : null;

  return (
    <section aria-label="Assets" className={cx(PANEL, 'min-w-0 p-5 sm:p-6 md:p-8')}>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h2 className="type-display text-h3 text-fg">Assets</h2>
        <Link to="/markets" className={cx(LINK, 'text-ui')}>
          <LinkArrow>Markets</LinkArrow>
        </Link>
      </div>
      <div role="tablist" aria-label="Assets" className={cx(TAB_LIST, 'mt-4')} onKeyDown={onKey}>
        {TABS.map((t) => {
          const n = count(t.id);
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={tabId(t.id)}
              aria-selected={tab === t.id}
              aria-controls={panelId}
              tabIndex={tab === t.id ? 0 : -1}
              className={TAB_ITEM}
              onClick={() => setTab(t.id)}
            >
              {t.label}
              {n !== undefined ? <span className="ml-1.5 text-caption font-normal text-fg-3">{n}</span> : null}
            </button>
          );
        })}
      </div>
      <div role="tabpanel" id={panelId} aria-labelledby={tabId(tab)} className="mt-2 min-w-0">
        <DataTable
          label={tab === 'units' ? 'Capacity units' : tab === 'tokens' ? 'Tokens' : 'Assets'}
          mobile="stack2"
          columns={columns}
          rows={shown}
          rowKey={(r) => r.key}
          error={tab !== 'tokens' ? unitsError : undefined}
          after={fold}
          empty={
            tab === 'units' && done.length === 0 ? (
              <Empty label="No units held">
                Buy lots of a series on{' '}
                <Link to="/markets" className={LINK}>
                  <LinkArrow>Markets</LinkArrow>
                </Link>
                {`; each unit draws 10,000 dTok a minute during its delivery${NBSP}window.`}
              </Empty>
            ) : (
              <span className="block text-caption text-fg-2">Every series held is finished with nothing left to redeem.</span>
            )
          }
          caption={
            view ? (
              <CaptionLine
                text={provenanceText({
                  chainId: protocol.chainId,
                  block: view.head.number,
                  at: view.now,
                  extra: ['values are estimates before fees'],
                })}
              />
            ) : undefined
          }
        />
      </div>
    </section>
  );
}
