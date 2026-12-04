/**
 * Assurance (docs/DESIGN.md §4.9): the Delivery Assurance Fund. Its figures (assets as the lead, shares
 * with the share price, levies, cover paid, cap per claim), the connected account's share with deposit
 * and the two-step exit on a time rail, the cap per claim beside the levies by source, and the cover
 * log. The share price is a fact, never a promise.
 */
import { Link } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { formatDecimal } from '@tne/sdk';
import { CapFigure, CoverLog, ExitPreview, LevyTable, YourShare } from '../components/assurance/Fund.js';
import { SheetHeader } from '../components/atlas/SheetHeader.js';
import { StatStrip } from '../components/atlas/StatStrip.js';
import { ConnectPrompt } from '../components/ConnectPrompt.js';
import { CopyButton } from '../components/CopyButton.js';
import { keepLast, unbroken } from '../components/desk/glue.js';
import { INK_LINK } from '../components/desk/SliceTable.js';
import { Page, PageHeader } from '../components/Page.js';
import { ProtocolGate } from '../components/ProtocolGate.js';
import { Stat } from '../components/Stat.js';
import { ErrorState } from '../components/States.js';
import { capText, type VaultView } from '../lib/assurance.js';
import { useDeployed } from '../lib/deployedContext.js';
import { bpsText, moneyText, noun } from '../lib/format.js';
import { useVault } from '../lib/pageQueries.js';
import { useNames, useTokenSymbol } from '../lib/queries.js';

export function AssurancePage() {
  return (
    <Page>
      <PageHeader
        kicker="Assurance"
        title="Delivery Assurance Fund"
        lede="When a seller delivers short and its collateral does not cover the imbalance, the fund pays the rest to the series' buyers, up to a cap per claim. Deposits and a levy on trade fees fill it."
        glossary={['imbalance', 'levy', 'cover', 'exit']}
      />
      <ProtocolGate inline>
        <AssuranceView />
      </ProtocolGate>
    </Page>
  );
}

/** An address that breaks only in its middle, so a narrow column never strands its last characters on a line. */
function AddressText({ address }: { readonly address: string }) {
  const half = Math.ceil(address.length / 2);
  return (
    <span className="type-key text-fg-2" title={address}>
      <span className="whitespace-nowrap">{address.slice(0, half)}</span>
      <wbr />
      <span className="whitespace-nowrap">{address.slice(half)}</span>
    </span>
  );
}

/** Seed accounts offered on the local devnet: the liquidity provider. */
export const ASSURANCE_DEMO_ACCOUNTS = [16] as const;

/**
 * The fund's figures; every value the em dash while the chain is read. The lead carries the time of the
 * read. Money figures carry the token as their unit (DESIGN §6.8), so the label never splits from it.
 */
function Figures({ v, symbol }: { readonly v: VaultView | undefined; readonly symbol: string }) {
  const reading = 'reading the chain';
  return (
    <StatStrip lead label="Fund figures">
      <Stat label="Fund assets" size="xl" value={v ? moneyText(v.totalAssets) : null} unit={symbol} missing={reading} at={v?.head.timestamp} />
      <Stat
        label="Shares"
        size="m"
        value={v ? formatDecimal(v.totalSupply, { decimals: v.decimals, dp: 2 }) : null}
        unit={v?.symbol}
        missing={reading}
        note={v ? `${unbroken(`1 ${v.symbol}`)} = ${unbroken(`${formatDecimal(v.sharePrice, { decimals: 6, dp: 6 })} ${symbol}`)}` : undefined}
      />
      <Stat label="Levies received" size="m" value={v ? moneyText(v.totalLevies) : null} unit={symbol} missing={reading} n={v ? [v.levyCount, noun(v.levyCount, 'levy', 'levies')] : undefined} />
      <Stat label="Cover paid" size="m" value={v ? moneyText(v.totalCovered) : null} unit={symbol} missing={reading} n={v ? [v.covers.length, noun(v.covers.length, 'claim')] : undefined} />
      <Stat
        label="Cap per claim"
        size="m"
        value={v ? moneyText(v.coverCap) : null}
        unit={symbol}
        missing={reading}
        note={v ? `${unbroken(`${bpsText(v.capBps)} of assets`)}, ${unbroken(`at most ${moneyText(v.capAbsolute)}`)}` : undefined}
      />
    </StatStrip>
  );
}

function AssuranceView() {
  const protocol = useDeployed();
  const { address } = useAccount();
  const symbol = useTokenSymbol(protocol);
  const names = useNames(protocol);
  const query = useVault(protocol, address);
  if (query.isError) return <ErrorState label="Could not read the fund" error={query.error} onRetry={() => void query.refetch()} />;
  const v = query.data;
  if (!v) {
    return (
      <div className="flex min-w-0 flex-col gap-4">
        <Figures v={undefined} symbol={symbol} />
        <p className="text-caption text-fg-3">Reading chain {protocol.chainId}…</p>
      </div>
    );
  }
  const a = v.account;
  return (
    <>
      <Figures v={v} symbol={symbol} />

      <section aria-labelledby="share-head" className="min-w-0">
        <SheetHeader
          sheet={1}
          label="Depositors"
          title="Your share"
          id="share-head"
          dek={
            a && a.shares > 0n
              ? `${formatDecimal(a.shares, { decimals: v.decimals, dp: 2 })} ${v.symbol}, worth ${moneyText(a.assets)} ${symbol} at the current share price.`
              : 'Deposits mint shares of the fund and carry the risk of the cover it pays; they leave in two steps.'
          }
          aside={
            <span className="flex min-w-0 flex-col items-start gap-2 lg:items-end">
              <span className="max-w-full text-balance">{keepLast(`ERC-4626 shares of ${v.name}`)}</span>
              <span className="flex max-w-full flex-wrap items-center gap-x-3 gap-y-2 lg:justify-end">
                <AddressText address={v.address} />
                <CopyButton text={v.address} what="fund address" />
              </span>
            </span>
          }
        />
        <div className="mt-8 min-w-0">
          {address ? (
            <YourShare protocol={protocol} view={v} symbol={symbol} />
          ) : (
            <div className="grid min-w-0 grid-cols-1 gap-x-6 gap-y-8 lg:grid-cols-12">
              <div className="min-w-0 lg:col-span-5">
                <ConnectPrompt chainId={protocol.chainId} purpose="deposit to the fund or withdraw your share" accounts={ASSURANCE_DEMO_ACCOUNTS} />
              </div>
              <div className="min-w-0 lg:col-span-7">
                <ExitPreview view={v} chainId={protocol.chainId} />
              </div>
            </div>
          )}
        </div>
      </section>

      <section aria-labelledby="cap-head" className="min-w-0">
        <SheetHeader
          sheet={2}
          label="Cover rules"
          title={`Cover is capped at ${moneyText(v.coverCap)} a claim`}
          id="cap-head"
          dek="The cap is the smaller of an absolute amount and a share of the fund's assets, so it moves with the fund."
        />
        <div className="mt-8 grid min-w-0 grid-cols-1 gap-x-10 gap-y-12 lg:grid-cols-12">
          <div className="flex min-w-0 flex-col gap-6 lg:col-span-7">
            <h3 className="type-display text-h3 text-fg">The cap</h3>
            <p className="night m-0 max-w-none break-code rounded-md border border-night-line bg-night-3 px-4 py-3 font-mono text-code text-fg">{capText(v)}</p>
            <CapFigure view={v} symbol={symbol} />
            <p className="max-w-prose text-pretty text-body text-fg-2">
              One claim is one seller in one series. When a seller delivers short, buyers get the undelivered notional back plus an imbalance payment:
              the seller's collateral pays first, then the fund pays the rest, at most the cap and never more than it holds idle. A claim is covered
              once. Any part neither covers is shown as uncovered in the series' settlement, on its page under{' '}
              <Link to="/markets" className={INK_LINK}>
                Markets
              </Link>
              .
            </p>
          </div>
          <section aria-labelledby="levy-head" className="min-w-0 lg:col-span-5">
            <h3 id="levy-head" className="type-display text-h3 text-fg">
              Levies by source
            </h3>
            <div className="mt-5 min-w-0">
              <LevyTable protocol={protocol} view={v} symbol={symbol} />
            </div>
          </section>
        </div>
      </section>

      <section aria-labelledby="cover-head" className="min-w-0">
        <SheetHeader
          sheet={3}
          label="Cover log"
          title={v.covers.length > 0 ? `${moneyText(v.totalCovered)} paid on ${v.covers.length} ${noun(v.covers.length, 'claim')}` : 'No cover paid yet'}
          id="cover-head"
          dek="Covered events, newest first: each claim is one seller in one series that delivered short."
        />
        <div className="mt-8 min-w-0">
          <CoverLog protocol={protocol} view={v} symbol={symbol} names={names} />
        </div>
      </section>
    </>
  );
}
