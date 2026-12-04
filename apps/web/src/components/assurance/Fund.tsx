/**
 * Delivery Assurance Fund panels (docs/DESIGN.md §4.9): the connected account's share with the deposit
 * form and the two-step exit (request an exit, wait for the cooldown, then withdraw or redeem inside the
 * window; ERC-4626, approving the fund first when needed), drawn as a time rail with now marked and the
 * closing station in caution as it nears; the cap per claim as a dimension under the fund's assets;
 * levies by source; and the cover log: every claim the fund paid, by series and seller, with what the
 * cap or the idle assets left uncovered in caution.
 */
import { SeriesLabel } from '../atlas/SeriesLabel.js';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { coverCap, explorerUrl, formatDecimal } from '@tne/sdk';
import {
  exitStations,
  exitStatus,
  exitText,
  planRequestExit,
  planVaultDeposit,
  planVaultRedeemAll,
  planVaultWithdraw,
  previewDepositShares,
  previewWithdrawShares,
  spanText,
  type CoverEntry,
  type ExitStatus,
  type LevySource,
  type VaultView,
} from '../../lib/assurance.js';
import { useChainNow } from '../../lib/clock.js';
import { allowanceText, countText, moneyText, noun, timeCell, timeText } from '../../lib/format.js';
import { parseDecimalInput } from '../../lib/input.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { isSnapshotChain } from '../../lib/snapshot.js';
import { cx, LABEL, PANEL } from '../atlas/classes.js';
import { ExternalMark } from '../atlas/icons.js';
import { StatusDot } from '../atlas/StatusDot.js';
import { TimeRail, type TimeRailProps } from '../atlas/TimeRail.js';
import { useMinWidth } from '../atlas/useMediaQuery.js';
import { AmountInput } from '../AmountInput.js';
import { CopyButton } from '../CopyButton.js';
import { DataTable, type Column } from '../DataTable.js';
import { Empty } from '../States.js';
import { TxButton } from '../TxButton.js';
import { Missing } from '../Value.js';
import { keepLast } from '../desk/glue.js';
import { Kv } from '../desk/Kv.js';
import { ProvenanceLine } from '../desk/ProvenanceLine.js';
import { INK_LINK, TAP_LINK, Who } from '../desk/SliceTable.js';
import { TokenHead } from '../desk/Words.js';

/** Shares in whole units with 2 decimals: "50,000.00 tneDAF". */
export const sharesText = (shares: bigint, decimals: number, symbol: string): string => `${formatDecimal(shares, { decimals, dp: 2 })} ${symbol}`;

const plain = (amount: bigint): string => moneyText(amount).replace(/^\$/, '').replace(/,/g, '');

/** Allowances at or above 2^255 are a wallet's unlimited approval. */
const UNLIMITED = 1n << 255n;

/** The exit row of the account's figures: the phase in a few words. */
export function exitSummary(status: ExitStatus): string {
  switch (status.phase) {
    case 'free':
      return 'not needed';
    case 'none':
      return 'not requested';
    case 'cooldown':
      return `requested · window opens ${status.opensAt !== null ? timeText(status.opensAt) : ''}`;
    case 'open':
      return `window open until ${status.closesAt !== null ? timeText(status.closesAt) : ''}`;
    case 'closed':
      return `window closed ${status.closesAt !== null ? timeText(status.closesAt) : ''}`;
  }
}

/**
 * The exit rail's props: requested, window opens, window closes, on chain time, now marked. On the Demo
 * snapshot nothing is live (DESIGN §2.2.1): the rail is `recorded` (its marker in ink) and says so.
 */
export function exitRailProps(view: Pick<VaultView, 'exitRules'>, status: ExitStatus, now: bigint, chainId: number): Omit<TimeRailProps, 'variant'> | null {
  const stations = exitStations(view.exitRules, status, now);
  if (!stations) return null;
  const recorded = isSnapshotChain(chainId);
  return {
    label: status.phase === 'none' ? 'An exit requested now' : 'Your exit',
    now: Number(now),
    timeText: (t) => timeCell(BigInt(Math.round(t))),
    nowText: `${recorded ? 'Recorded' : 'Now'} · ${timeCell(now)}`,
    recorded,
    stations: stations.map((s) => ({ key: s.key, label: s.label, at: Number(s.at), caution: s.caution })),
  };
}

/** The exit as a route through chain time, stacked on phones. */
function ExitRail({ view, status, now, chainId }: { readonly view: Pick<VaultView, 'exitRules'>; readonly status: ExitStatus; readonly now: bigint; readonly chainId: number }) {
  const wide = useMinWidth('md', true);
  const props = exitRailProps(view, status, now, chainId);
  return props ? <TimeRail variant={wide ? 'compact' : 'vertical'} {...props} /> : null;
}

/**
 * For a visitor (no wallet, or none viewed as): how an exit runs on this fund, drawn as the route a
 * request made now would take on chain time, from the fund's own cooldown and window.
 */
export function ExitPreview({ view, chainId }: { readonly view: VaultView; readonly chainId: number }) {
  const clock = useChainNow(chainId, 5_000);
  const now = clock > view.now ? clock : view.now;
  const rules = view.exitRules;
  if (!rules) return null;
  const status = exitStatus(view, { shares: 0n, exit: null }, now);
  return (
    <section aria-labelledby="exit-preview-head" className={cx(PANEL, 'flex min-w-0 flex-col gap-5 p-5 md:p-6')}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 id="exit-preview-head" className="type-display text-h3 text-fg">
          How an exit runs
        </h3>
        <span className="text-caption text-fg-3">
          cooldown {spanText(rules.cooldown)} · window {spanText(rules.window)}
        </span>
      </div>
      <ExitRail view={view} status={status} now={now} chainId={chainId} />
      <p className="max-w-prose text-pretty text-caption text-fg-2">
        A depositor requests an exit, waits out a cooldown of {spanText(rules.cooldown)}, then withdraws inside a window of {spanText(rules.window)}. The rail
        shows a request made now; a window that passes unused needs a new{'\u00a0'}request.
      </p>
    </section>
  );
}

export function YourShare({ protocol, view, symbol }: { readonly protocol: DeployedProtocol; readonly view: VaultView; readonly symbol: string }) {
  const [depositText, setDepositText] = useState('');
  const [withdrawText, setWithdrawText] = useState('');
  const clock = useChainNow(protocol.chainId, 5_000);
  const now = clock > view.now ? clock : view.now;
  const a = view.account;
  const status = a ? exitStatus(view, a, now) : undefined;
  const dep = parseDecimalInput(depositText, 6);
  const wd = parseDecimalInput(withdrawText, 6);
  const depPlan = planVaultDeposit(protocol, { amount: dep.value, account: a, symbol });
  const request = planRequestExit(protocol, a, status);
  const wdPlan = planVaultWithdraw(protocol, { amount: wd.value, account: a, symbol, status });
  const redeem = planVaultRedeemAll(protocol, a, symbol, status);
  const mintPreview = dep.value ? previewDepositShares(dep.value, view.totalAssets, view.totalSupply) : null;
  const burnPreview = wd.value ? previewWithdrawShares(wd.value, view.totalAssets, view.totalSupply) : null;
  const twoStep = status !== undefined && status.phase !== 'free';
  const pending = status !== undefined && (status.phase === 'cooldown' || status.phase === 'open');
  // Redeeming is offered where it can run: inside an open window with covered shares (or on a fund without exits).
  const redeemable = !status || status.phase === 'free' || (status.phase === 'open' && status.covered > 0n);
  // Nothing to leave with: no shares and no exit pending.
  const empty = a !== undefined && a.shares === 0n && !a.exit;
  return (
    <div className="flex min-w-0 flex-col gap-8">
      <div className="grid min-w-0 grid-cols-1 gap-x-6 gap-y-10 lg:grid-cols-12">
        <div className="flex min-w-0 flex-col gap-6 lg:col-span-5">
          {a && status ? (
            <div className="min-w-0">
              <p className={LABEL}>This account</p>
              <Kv
                className="mt-2"
                label="Your figures"
                items={[
                  { label: 'Shares', value: sharesText(a.shares, view.decimals, view.symbol) },
                  { label: 'Worth now', value: `${moneyText(a.assets)} ${symbol}` },
                  twoStep ? { label: 'Exit', value: exitSummary(status) } : null,
                  twoStep && a.exit
                    ? {
                        label: 'Covered by the request',
                        value: `${sharesText(status.covered, view.decimals, view.symbol)}${status.uncovered > 0n ? ` · ${sharesText(status.uncovered, view.decimals, view.symbol)} not covered` : ''}`,
                      }
                    : null,
                  { label: 'Withdrawable now', value: `${moneyText(a.maxWithdraw)} ${symbol}` },
                  { label: 'Wallet', value: `${moneyText(a.balance)} ${symbol}` },
                  {
                    label: 'Allowance to the fund',
                    value:
                      a.allowance >= UNLIMITED ? (
                        <span className="text-caution">
                          <StatusDot tone="caution" label="unlimited approval" />
                          <span className="block text-caption">you can revoke it in your wallet</span>
                        </span>
                      ) : (
                        allowanceText(a.allowance)
                      ),
                  },
                ]}
              />
            </div>
          ) : null}
          <div className={cx(PANEL, 'flex min-w-0 flex-col gap-4 p-5 md:p-6')}>
            <AmountInput
              label={`Deposit · ${symbol}`}
              value={depositText}
              onChange={setDepositText}
              unit={symbol}
              error={dep.error}
              placeholder="0.00"
              onMax={a && a.balance > 0n ? () => setDepositText(plain(a.balance)) : undefined}
              hint={mintPreview !== null ? `mints about ${sharesText(mintPreview, view.decimals, view.symbol)}` : 'mints shares at the current share price'}
            />
            <TxButton
              protocol={protocol}
              label={depPlan.plan && depPlan.plan.steps.length > 1 ? 'Approve and deposit' : 'Deposit'}
              plan={depPlan.plan}
              reason={dep.error ?? depPlan.reason}
              onDone={(ok) => {
                if (ok) setDepositText('');
              }}
            />
            {pending ? <p className="text-caption text-fg-2">Shares you deposit now are not covered by your pending exit: they need a request of their own.</p> : null}
          </div>
        </div>
        <div className="min-w-0 lg:col-span-7">
          {empty ? (
            <Empty label="Nothing deposited yet">
              A deposit mints shares at the current share price. They bear the cover the fund pays and leave in two steps
              {view.exitRules
                ? keepLast(`: request an exit, then withdraw in a window of ${spanText(view.exitRules.window)} that opens ${spanText(view.exitRules.cooldown)} later.`)
                : '.'}
            </Empty>
          ) : (
            <section aria-labelledby="exit-head" className={cx(PANEL, 'flex min-w-0 flex-col gap-5 p-5 md:p-6')}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <h3 id="exit-head" className="type-display text-h3 text-fg">
                  Exit and withdraw
                </h3>
                {view.exitRules ? (
                  <span className="text-caption text-fg-3">
                    cooldown {spanText(view.exitRules.cooldown)} · window {spanText(view.exitRules.window)}
                  </span>
                ) : null}
              </div>
              {twoStep && status ? (
                <>
                  <ExitRail view={view} status={status} now={now} chainId={protocol.chainId} />
                  <p className="max-w-prose text-pretty text-ui text-fg" role="status">
                    {exitText(status, view.exitRules, now)}
                  </p>
                  <TxButton
                    protocol={protocol}
                    variant="secondary"
                    label={status.phase === 'none' || status.phase === 'closed' ? 'Request exit' : 'Request a new exit'}
                    plan={request.plan}
                    reason={request.reason}
                    note={request.note}
                  />
                </>
              ) : null}
              <div className={cx('flex min-w-0 flex-col gap-4', twoStep && 'border-t border-rule pt-5')}>
                <AmountInput
                  label={`Withdraw · ${symbol}`}
                  value={withdrawText}
                  onChange={setWithdrawText}
                  unit={symbol}
                  error={wd.error}
                  placeholder="0.00"
                  onMax={a && a.maxWithdraw > 0n ? () => setWithdrawText(plain(a.maxWithdraw)) : undefined}
                  hint={burnPreview !== null ? `burns about ${sharesText(burnPreview, view.decimals, view.symbol)}` : twoStep ? 'inside your exit window, up to the shares it covers' : 'burns shares at the current share price'}
                />
                <div className="flex min-w-0 flex-wrap items-start gap-x-4 gap-y-3">
                  <TxButton
                    protocol={protocol}
                    variant="secondary"
                    label="Withdraw"
                    plan={wdPlan.plan}
                    reason={wd.error ?? wdPlan.reason}
                    onDone={(ok) => {
                      if (ok) setWithdrawText('');
                    }}
                  />
                  {redeemable ? (
                    <TxButton
                      protocol={protocol}
                      variant="secondary"
                      small
                      label={status && status.uncovered > 0n ? 'Redeem covered shares' : 'Redeem all'}
                      plan={redeem.plan}
                      reason={redeem.reason}
                    />
                  ) : null}
                </div>
              </div>
            </section>
          )}
        </div>
      </div>
      <p className="max-w-prose text-pretty text-caption text-fg-2">
        Deposits carry the risk of cover payments: cover paid to buyers lowers the share price, levies raise it. Withdrawals are limited to assets the
        fund holds idle
        {view.exitRules
          ? keepLast(
              `, and take two steps: request an exit, then withdraw in a window of ${spanText(view.exitRules.window)} that opens ${spanText(view.exitRules.cooldown)} later. Shares keep bearing cover in the meantime, so nobody can leave between a delivery report and the settlement that draws on the fund.`,
            )
          : '.'}
      </p>
    </div>
  );
}

/**
 * The cap per claim as a dimension under the fund's assets: the share of the assets a claim may draw,
 * bracketed, and the absolute cap as a tick when it is the smaller of the two.
 */
export function CapFigure({ view, symbol }: { readonly view: Pick<VaultView, 'totalAssets' | 'capAbsolute' | 'capBps'>; readonly symbol: string }) {
  const share = coverCap(view.totalAssets, view.capAbsolute, view.capBps);
  const byShare = (view.totalAssets * BigInt(view.capBps)) / 10_000n;
  const absoluteSets = view.capAbsolute < byShare;
  const pctOf = (v: bigint): number => (view.totalAssets === 0n ? 0 : Math.min(100, Number((v * 10_000n) / view.totalAssets) / 100));
  const sharePct = pctOf(byShare);
  const capPct = pctOf(share);
  const pctText = `${(view.capBps / 100).toFixed(2)}%`;
  return (
    <figure className="m-0 min-w-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 text-caption text-fg-2">
        <span>Fund assets</span>
        <span className="font-medium tabular-nums text-fg">
          {moneyText(view.totalAssets)} {symbol}
        </span>
      </div>
      <div aria-hidden="true" className="relative mt-2 h-4 rounded-xs border border-edge bg-inset">
        <div className="h-full rounded-l-xs bg-rule-2" style={{ width: `${sharePct}%` }} />
        {absoluteSets ? <span className="absolute -inset-y-1 w-0.5 bg-fg" style={{ left: `${capPct}%` }} /> : null}
      </div>
      <div aria-hidden="true" className="mt-1.5 h-2 border-x border-b border-fg-2" style={{ width: `max(${sharePct}%, 1px)` }} />
      <figcaption className="mt-2 text-caption text-fg-2">
        {pctText} of the assets is <span className="font-medium tabular-nums text-fg">{moneyText(byShare)}</span>;{' '}
        {absoluteSets ? (
          <>
            the absolute cap, <span className="font-medium tabular-nums text-fg">{moneyText(view.capAbsolute)}</span>, is smaller, so it sets the cap
            (the tick).
          </>
        ) : (
          <>
            the absolute cap, <span className="font-medium tabular-nums text-fg">{moneyText(view.capAbsolute)}</span>, is larger, so the {pctText} share sets the
            cap.
          </>
        )}
      </figcaption>
    </figure>
  );
}

export function LevyTable({ protocol, view, symbol }: { readonly protocol: DeployedProtocol; readonly view: VaultView; readonly symbol: string }) {
  const columns: Column<LevySource>[] = [
    { key: 'source', header: 'Source', primary: true, render: (l) => <span title={l.tag}>{l.label}</span> },
    { key: 'count', header: 'Levies', align: 'right', render: (l) => countText(l.count) },
    { key: 'amount', header: <TokenHead label="Amount" symbol={symbol} />, label: 'Amount', align: 'right', render: (l) => moneyText(l.amount) },
  ];
  return (
    <DataTable
      label="Levies by source"
      mobile="stack2"
      columns={columns}
      rows={view.levies}
      rowKey={(l) => l.tag}
      empty={<Empty label="No levies yet">{keepLast('A share of every trade fee goes to the fund as a levy.')}</Empty>}
      caption={<ProvenanceLine chainId={protocol.chainId} block={view.head.number} at={view.head.timestamp} n={[view.levyCount, noun(view.levyCount, 'levy', 'levies')]} />}
    />
  );
}

/** The transaction that paid a claim: a middle ellipsis with the whole hash as its title, and the explorer link or a copy button (DESIGN §6.6). */
function PaidIn({ protocol, cover }: { readonly protocol: DeployedProtocol; readonly cover: CoverEntry }) {
  const href = explorerUrl(protocol.chainId, 'tx', cover.transactionHash, protocol.explorer);
  const short = `${cover.transactionHash.slice(0, 6)}…${cover.transactionHash.slice(-4)}`;
  return href ? (
    <a className={cx(INK_LINK, TAP_LINK, 'type-key whitespace-nowrap font-normal')} href={href} target="_blank" rel="noreferrer" title={cover.transactionHash}>
      {short}
      <ExternalMark className="ml-0.5 align-[-0.125em]" />
    </a>
  ) : (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1 font-normal">
      <span className="type-key whitespace-nowrap text-fg-2" title={`${cover.transactionHash} (no block explorer on this network)`}>
        {short}
      </span>
      <CopyButton text={cover.transactionHash} what={`transaction of the claim paid ${timeCell(cover.timestamp)}`} />
    </span>
  );
}

/**
 * Every claim the fund paid, newest first. Five columns, so the log reads at 768 px without scrolling:
 * the transaction sits under the time it was paid, the seller under the series it delivered.
 */
export function CoverLog({ protocol, view, symbol, names }: { readonly protocol: DeployedProtocol; readonly view: VaultView; readonly symbol: string; readonly names: ReadonlyMap<string, string> }) {
  const columns: Column<CoverEntry>[] = [
    {
      key: 'time',
      header: <span className="whitespace-nowrap">Time (UTC)</span>,
      label: 'Time',
      primary: true,
      render: (c) => (
        <span className="flex min-w-0 flex-col items-start gap-1">
          <span className="whitespace-nowrap">{timeCell(c.timestamp)}</span>
          <PaidIn protocol={protocol} cover={c} />
        </span>
      ),
    },
    {
      key: 'claim',
      header: 'Claim',
      block: true,
      render: (c) =>
        c.seriesId !== undefined && c.seller ? (
          <span className="flex min-w-0 flex-col">
            <Link className={cx(INK_LINK, TAP_LINK, 'self-start')} to={`/series/${c.seriesId}`}>
              {c.ticker ? <SeriesLabel ticker={c.ticker} inline /> : `#${c.seriesId}`}
            </Link>
            <span className="text-caption text-fg-2">
              <Who address={c.seller} names={names} chainId={protocol.chainId} />
            </span>
          </span>
        ) : (
          <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="type-key whitespace-nowrap" title={c.claimId}>
              {`${c.claimId.slice(0, 6)}…${c.claimId.slice(-4)}`}
            </span>
            <CopyButton text={c.claimId} what="claim id" />
          </span>
        ),
    },
    { key: 'requested', header: <TokenHead label="Requested" symbol={symbol} />, label: 'Requested', align: 'right', render: (c) => moneyText(c.requested) },
    { key: 'paid', header: <TokenHead label="Paid" symbol={symbol} />, label: 'Paid', align: 'right', render: (c) => moneyText(c.paid) },
    {
      key: 'short',
      header: 'Not covered',
      align: 'right',
      render: (c) =>
        c.shortfall > 0n ? (
          <span className="text-caution" title="above the cap or the idle assets">
            {moneyText(c.shortfall)} short
          </span>
        ) : (
          <Missing why="paid in full" />
        ),
    },
  ];
  return (
    <DataTable
      label="Cover log"
      columns={columns}
      rows={view.covers}
      rowKey={(c) => `${c.transactionHash}-${c.claimId}`}
      empty={<Empty label="No cover paid yet">{keepLast('Cover is paid when a seller delivers short and its collateral does not cover the imbalance.')}</Empty>}
      caption={<ProvenanceLine chainId={protocol.chainId} block={view.head.number} at={view.head.timestamp} n={[view.covers.length, `${noun(view.covers.length, 'claim')} covered`]} />}
    />
  );
}
