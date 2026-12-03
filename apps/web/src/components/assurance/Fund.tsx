/**
 * Delivery Assurance Fund panels (docs/DESIGN.md §9.8): the connected account's shares with deposit and
 * the two-step exit (request an exit, wait for the cooldown, then withdraw or redeem inside the window;
 * ERC-4626, approving the fund first when needed), levies by source, and the cover log: every claim the
 * fund paid, by series and seller.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { explorerUrl, formatDecimal } from '@tne/sdk';
import {
  exitStatus,
  exitText,
  planRequestExit,
  planVaultDeposit,
  planVaultRedeemAll,
  planVaultWithdraw,
  previewDepositShares,
  previewWithdrawShares,
  type CoverEntry,
  type ExitStatus,
  type LevySource,
  type VaultView,
} from '../../lib/assurance.js';
import { useChainNow } from '../../lib/clock.js';
import { allowanceText, countText, moneyText, noun, provenanceText, timeCell, timeText } from '../../lib/format.js';
import { parseDecimalInput } from '../../lib/input.js';
import { nameOf } from '../../lib/market.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { AmountInput } from '../AmountInput.js';
import { DataTable, type Column } from '../DataTable.js';
import { Empty } from '../States.js';
import { TxButton } from '../TxButton.js';
import { Account, Missing } from '../Value.js';

/** Shares in whole units with 2 decimals: "50,000.00 tneDAF". */
export const sharesText = (shares: bigint, decimals: number, symbol: string): string => `${formatDecimal(shares, { decimals, dp: 2 })} ${symbol}`;

const plain = (amount: bigint): string => moneyText(amount).replace(/^\$/, '').replace(/,/g, '');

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
  return (
    <div className="stack">
      {a && status ? (
        <dl className="kv">
          <dt>Shares</dt>
          <dd>{sharesText(a.shares, view.decimals, view.symbol)}</dd>
          <dt>Worth now</dt>
          <dd>
            {moneyText(a.assets)} {symbol}
          </dd>
          {twoStep ? (
            <>
              <dt>Exit</dt>
              <dd>{exitSummary(status)}</dd>
              {a.exit ? (
                <>
                  <dt>Covered by the request</dt>
                  <dd>
                    {sharesText(status.covered, view.decimals, view.symbol)}
                    {status.uncovered > 0n ? ` · ${sharesText(status.uncovered, view.decimals, view.symbol)} not covered` : ''}
                  </dd>
                </>
              ) : null}
            </>
          ) : null}
          <dt>Withdrawable now</dt>
          <dd>
            {moneyText(a.maxWithdraw)} {symbol}
          </dd>
          <dt>Wallet</dt>
          <dd>
            {moneyText(a.balance)} {symbol} · allowance to the fund {allowanceText(a.allowance)}
          </dd>
        </dl>
      ) : null}
      <div className="provide-forms">
        <div className="ticket stack">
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
          <TxButton protocol={protocol} label={depPlan.plan && depPlan.plan.steps.length > 1 ? 'Approve and deposit' : 'Deposit'} plan={depPlan.plan} reason={dep.error ?? depPlan.reason} />
          {pending ? <p className="caption">Shares you deposit now are not covered by your pending exit: they need a request of their own.</p> : null}
        </div>
        <div className="ticket stack" aria-label="Exit and withdraw">
          {twoStep && status ? (
            <>
              <p className="caption" role="status">
                {exitText(status, view.exitRules, now)}
              </p>
              <TxButton
                protocol={protocol}
                variant={status.phase === 'none' || status.phase === 'closed' ? 'primary' : 'secondary'}
                label={status.phase === 'none' || status.phase === 'closed' ? 'Request exit' : 'Request a new exit'}
                plan={request.plan}
                reason={request.reason}
                note={request.note}
              />
            </>
          ) : null}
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
          <span className="row">
            <TxButton protocol={protocol} variant="secondary" label="Withdraw" plan={wdPlan.plan} reason={wd.error ?? wdPlan.reason} />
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
          </span>
        </div>
      </div>
      <p className="caption">
        Deposits carry the risk of cover payments: cover paid to buyers lowers the share price, levies raise it. Withdrawals are
        limited to assets the fund holds idle
        {view.exitRules
          ? `, and take two steps: request an exit, then withdraw in a ${timeSpan(view.exitRules.window, true)} window that opens ${timeSpan(view.exitRules.cooldown)} later. Shares keep bearing cover in the meantime, so nobody can leave between a delivery report and the settlement that draws on the fund.`
          : '.'}
      </p>
    </div>
  );
}

/** "2 days", or as an adjective "2-day"; hours when not whole days. */
const timeSpan = (seconds: bigint, adjective = false): string => {
  const [n, unit] = seconds % 86_400n === 0n ? [seconds / 86_400n, 'day'] : seconds % 3_600n === 0n ? [seconds / 3_600n, 'hour'] : [seconds, 'second'];
  return adjective ? `${n}-${unit}` : `${n} ${unit}${n === 1n ? '' : 's'}`;
};

export function LevyTable({ protocol, view, symbol }: { readonly protocol: DeployedProtocol; readonly view: VaultView; readonly symbol: string }) {
  const columns: Column<LevySource>[] = [
    { key: 'source', header: 'Source', primary: true, render: (l) => <span title={l.tag}>{l.label}</span> },
    { key: 'count', header: 'Levies', align: 'right', render: (l) => countText(l.count) },
    { key: 'amount', header: `Amount · ${symbol}`, label: 'Amount', align: 'right', render: (l) => moneyText(l.amount) },
  ];
  return (
    <DataTable
      label="Levies by source"
      mobile="stack2"
      columns={columns}
      rows={view.levies}
      rowKey={(l) => l.tag}
      empty={<Empty label="No levies yet">A share of every trade fee goes to the fund as a levy.</Empty>}
      caption={provenanceText({ chainId: protocol.chainId, block: view.head.number, at: view.head.timestamp, n: [view.levyCount, noun(view.levyCount, 'levy', 'levies')] })}
    />
  );
}

export function CoverLog({ protocol, view, symbol, names }: { readonly protocol: DeployedProtocol; readonly view: VaultView; readonly symbol: string; readonly names: ReadonlyMap<string, string> }) {
  const columns: Column<CoverEntry>[] = [
    { key: 'time', header: 'Time (UTC)', label: 'Time', nowrap: true, primary: true, render: (c) => timeCell(c.timestamp) },
    {
      key: 'claim',
      header: 'Claim',
      block: true,
      render: (c) =>
        c.seriesId !== undefined && c.seller ? (
          <span>
            <Link className="mono" to={`/series/${c.seriesId}`}>
              {c.ticker ?? `#${c.seriesId}`}
            </Link>{' '}
            · <Account address={c.seller} name={nameOf(names, protocol.chainId, c.seller)} />
          </span>
        ) : (
          <span className="mono" title={c.claimId}>
            {c.claimId.slice(0, 10)}…
          </span>
        ),
    },
    { key: 'requested', header: `Requested · ${symbol}`, label: 'Requested', align: 'right', render: (c) => moneyText(c.requested) },
    { key: 'paid', header: `Paid · ${symbol}`, label: 'Paid', align: 'right', render: (c) => moneyText(c.paid) },
    {
      key: 'short',
      header: 'Not covered',
      align: 'right',
      render: (c) => (c.shortfall > 0n ? <span className="tone-critical" title="above the cap or the idle assets">{moneyText(c.shortfall)}</span> : <Missing why="paid in full" />),
    },
    {
      key: 'tx',
      header: 'Tx',
      hidePhone: true,
      render: (c) => {
        const href = explorerUrl(protocol.chainId, 'tx', c.transactionHash, protocol.explorer);
        return href ? (
          <a className="addr" href={href} target="_blank" rel="noreferrer">
            {c.transactionHash.slice(0, 10)}… ↗
          </a>
        ) : (
          <span className="addr" title={`${c.transactionHash} (no block explorer on this network)`}>
            {c.transactionHash.slice(0, 10)}…
          </span>
        );
      },
    },
  ];
  return (
    <DataTable
      label="Cover log"
      columns={columns}
      rows={view.covers}
      rowKey={(c) => `${c.transactionHash}-${c.claimId}`}
      empty={<Empty label="No cover paid yet">Cover is paid when a seller delivers short and its collateral does not cover the imbalance.</Empty>}
      caption={provenanceText({ chainId: protocol.chainId, block: view.head.number, at: view.head.timestamp, n: [view.covers.length, `${noun(view.covers.length, 'claim')} covered`] })}
    />
  );
}
