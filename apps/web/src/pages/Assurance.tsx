/**
 * Assurance (docs/DESIGN.md §9.8): the Delivery Assurance Fund. Totals (assets, shares, share price,
 * levies, cover paid, cap per claim), the connected account's share with deposit and withdraw, levies
 * by source, the cover log and how the cap works.
 */
import { Link } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { formatDecimal } from '@tne/sdk';
import { CoverLog, LevyTable, sharesText, YourShare } from '../components/assurance/Fund.js';
import { ConnectPrompt } from '../components/ConnectPrompt.js';
import { ProtocolGate } from '../components/ProtocolGate.js';
import { Stat } from '../components/Stat.js';
import { ErrorState } from '../components/States.js';
import { capText } from '../lib/assurance.js';
import { useDeployed } from '../lib/deployedContext.js';
import { bpsText, moneyText, provenanceText } from '../lib/format.js';
import { useVault } from '../lib/pageQueries.js';
import { useNames, useTokenSymbol } from '../lib/queries.js';

export function AssurancePage() {
  return (
    <div className="wrap page">
      <div className="page-kicker">Assurance</div>
      <h1 className="page-title">Delivery Assurance Fund</h1>
      <p className="lede">
        When a seller delivers short and its collateral does not cover the imbalance, the fund pays the rest to the series' buyers,
        up to a cap per claim. It is filled by a levy on trade fees and by deposits, which carry the risk of those payments.
      </p>
      <ProtocolGate inline>
        <AssuranceView />
      </ProtocolGate>
    </div>
  );
}

/** Seed accounts offered on the local devnet: the liquidity provider. */
export const ASSURANCE_DEMO_ACCOUNTS = [16] as const;

function AssuranceView() {
  const protocol = useDeployed();
  const { address } = useAccount();
  const symbol = useTokenSymbol(protocol);
  const names = useNames(protocol);
  const query = useVault(protocol, address);
  if (query.isError) return <ErrorState label="Could not read the fund" error={query.error} onRetry={() => void query.refetch()} />;
  const v = query.data;
  if (!v) return <p className="caption">Reading chain {protocol.chainId}…</p>;
  const at = v.head.timestamp;
  return (
    <>
      <div className="stats section">
        <Stat label={`Fund assets · ${symbol}`} value={moneyText(v.totalAssets)} at={at} />
        <Stat label="Shares" value={formatDecimal(v.totalSupply, { decimals: v.decimals, dp: 2 })} unit={v.symbol} at={at} />
        <Stat label={`Share price · ${symbol}`} value={formatDecimal(v.sharePrice, { decimals: 6, dp: 4 })} note={`per ${v.symbol}`} at={at} />
        <Stat label={`Levies received · ${symbol}`} value={moneyText(v.totalLevies)} n={[v.levyCount, 'levies']} />
        <Stat label={`Cover paid · ${symbol}`} value={moneyText(v.totalCovered)} n={[v.covers.length, 'claims']} tone={v.totalCovered > 0n ? 'critical' : 'neutral'} />
        <Stat label={`Cap per claim · ${symbol}`} value={moneyText(v.coverCap)} note={`${bpsText(v.capBps)} of assets, at most ${moneyText(v.capAbsolute)}`} at={at} />
      </div>

      <section className="section" aria-labelledby="share-head">
        <div className="section__head">
          <h2 className="label" id="share-head">
            Your share
          </h2>
          <span className="section__note">ERC-4626 shares of {v.name}</span>
        </div>
        {address ? (
          <YourShare protocol={protocol} view={v} symbol={symbol} />
        ) : (
          <ConnectPrompt chainId={protocol.chainId} purpose="deposit to the fund or withdraw your share" accounts={ASSURANCE_DEMO_ACCOUNTS} />
        )}
      </section>

      <div className="split section">
        <section aria-labelledby="cap-head">
          <div className="section__head">
            <h2 className="label" id="cap-head">
              The cap
            </h2>
          </div>
          <div className="stack">
            <p className="num">{capText(v)}</p>
            <p className="caption">
              One claim is one seller in one series. When a seller delivers short, buyers get the undelivered notional back plus an
              imbalance payment: the seller's collateral pays first, then the fund pays the rest, at most the cap and never more than
              it holds idle. A claim is covered once. Any part neither covers is shown as uncovered in the series' settlement, on its
              page under <Link to="/markets">Markets</Link>.
            </p>
          </div>
        </section>
        <section aria-labelledby="levy-head">
          <div className="section__head">
            <h2 className="label" id="levy-head">
              Levies by source
            </h2>
          </div>
          <LevyTable protocol={protocol} view={v} symbol={symbol} />
        </section>
      </div>

      <section className="section" aria-labelledby="cover-head">
        <div className="section__head">
          <h2 className="label" id="cover-head">
            Cover log
          </h2>
          <span className="section__note">Covered events, newest first</span>
        </div>
        <CoverLog protocol={protocol} view={v} symbol={symbol} names={names} />
      </section>
      <p className="caption">
        {provenanceText({ chainId: protocol.chainId, block: v.head.number, at: v.head.timestamp, extra: [`fund ${v.address}`, `share ${sharesText(10n ** BigInt(v.decimals), v.decimals, v.symbol)} = ${formatDecimal(v.sharePrice, { decimals: 6, dp: 6 })} ${symbol}`] })}
      </p>
    </>
  );
}
