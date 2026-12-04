/**
 * Wallet (docs/DESIGN.md §4.12): what the connected wallet holds on this network, kept quiet. A panel
 * with the estimated total and Deposit, Withdraw and Trade; under it the Deposit or Withdraw panel when
 * opened; then one Assets panel whose tabs (All, Tokens, Capacity units) filter one table. The market is
 * non-custodial: nothing here is held for the wallet by anyone else.
 */
import { useId, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { buttonClass, cx } from '../components/atlas/classes.js';
import { ConnectPrompt } from '../components/ConnectPrompt.js';
import { Page, PageHeader } from '../components/Page.js';
import { ProtocolGate } from '../components/ProtocolGate.js';
import { ErrorState } from '../components/States.js';
import { AssetsPanel, tokenRows, TotalPanel } from '../components/wallet/Assets.js';
import { DepositPanel, WithdrawPanel } from '../components/wallet/Transfer.js';
import { CHAINS } from '../lib/chains.js';
import { useChainNow } from '../lib/clock.js';
import { useDeployed } from '../lib/deployedContext.js';
import type { SeriesRow } from '../lib/market.js';
import { useHoldings, useNativeBalance, useProviderConsole, useVault } from '../lib/pageQueries.js';
import { useMarket, useTokenSymbol } from '../lib/queries.js';
import { isSnapshotChain } from '../lib/snapshot.js';
import { unitEstimate, walletTotals } from '../lib/wallet.js';

/** Seed accounts offered on the local devnet: two buyers, two providers and the fund's depositor. */
export const WALLET_DEMO_ACCOUNTS = [13, 11, 9, 5, 16] as const;

export function WalletPage() {
  return (
    <Page className="gap-8! md:gap-10!">
      <PageHeader kicker="Wallet" title="Your assets" lede="Everything stays in your own wallet or in a contract you control. tUSDC is a test token with no value." />
      <ProtocolGate inline>
        <WalletView />
      </ProtocolGate>
    </Page>
  );
}

type Panel = 'deposit' | 'withdraw' | null;

function WalletView() {
  const protocol = useDeployed();
  const { address } = useAccount();
  const symbol = useTokenSymbol(protocol);
  const now = useChainNow(protocol.chainId);
  const [panel, setPanel] = useState<Panel>(null);
  const depositId = useId();
  const withdrawId = useId();

  const holdings = useHoldings(protocol, address);
  const vault = useVault(protocol, address);
  const provider = useProviderConsole(protocol, address);
  const market = useMarket(protocol);
  const native = useNativeBalance(protocol.chainId, address);

  const rows = useMemo(() => new Map<string, SeriesRow>((market.data?.rows ?? []).map((r) => [String(r.id), r] as const)), [market.data]);
  const view = holdings.data;
  const estimates = useMemo(() => (view && market.data ? view.holdings.map((h) => unitEstimate(h, rows.get(String(h.seriesId)))) : undefined), [view, market.data, rows]);

  if (!address) {
    return <ConnectPrompt chainId={protocol.chainId} purpose="see your assets, deposit and withdraw" accounts={WALLET_DEMO_ACCOUNTS} />;
  }

  const recorded = isSnapshotChain(protocol.chainId);
  const gasSymbol = CHAINS.find((c) => c.id === protocol.chainId)?.nativeCurrency.symbol ?? 'AVAX';
  const gasWhy = recorded ? 'not in the Demo snapshot recording' : 'reading the chain';
  const wallet = vault.data?.account?.balance ?? provider.data?.balance;
  const fund = vault.data ? (vault.data.account?.assets ?? 0n) : undefined;
  const collateral = provider.data ? provider.data.collateral.deposited : undefined;
  const totals = walletTotals({ wallet, fund, collateral, units: estimates });

  const toggle = (p: Exclude<Panel, null>): void => setPanel((open) => (open === p ? null : p));
  const openWithdraw = (): void => {
    setPanel('withdraw');
    requestAnimationFrame(() => document.getElementById(withdrawId)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  };

  return (
    <>
      <div className="flex min-w-0 flex-col gap-4">
        <TotalPanel
          totals={totals}
          wallet={wallet}
          fund={fund}
          collateral={collateral}
          symbol={symbol}
          at={view?.now ?? vault.data?.now}
          actions={
            <>
              <button type="button" className={buttonClass('primary', 'md')} aria-expanded={panel === 'deposit'} aria-controls={depositId} onClick={() => toggle('deposit')}>
                Deposit
              </button>
              <button type="button" className={buttonClass('secondary', 'md')} aria-expanded={panel === 'withdraw'} aria-controls={withdrawId} onClick={() => toggle('withdraw')}>
                Withdraw
              </button>
              <Link to="/markets" className={cx(buttonClass('secondary', 'md'), 'no-underline hover:no-underline')}>
                Trade
              </Link>
            </>
          }
        />
        {panel === 'deposit' ? <DepositPanel protocol={protocol} address={address} symbol={symbol} id={depositId} /> : null}
        {panel === 'withdraw' ? <WithdrawPanel protocol={protocol} address={address} balance={wallet} symbol={symbol} id={withdrawId} /> : null}
      </div>

      <AssetsPanel
        protocol={protocol}
        tokens={tokenRows({
          chainId: protocol.chainId,
          symbol,
          wallet,
          gas: native.data,
          gasSymbol,
          gasWhy,
          vault: vault.data,
          console: provider.data,
          now,
          onWithdraw: openWithdraw,
        })}
        view={view}
        unitsError={holdings.isError && !view ? <ErrorState label="Could not read your units" error={holdings.error} onRetry={() => void holdings.refetch()} /> : undefined}
        rows={rows}
        now={now}
        symbol={symbol}
      />
    </>
  );
}
