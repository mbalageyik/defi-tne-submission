/**
 * Sheet 2 · One series, start to finish (docs/DESIGN.md §4.1): one real finalized series told at its
 * real block times, the latest that settled short (else the latest that settled), with the rule that
 * picked it in the dek. A route through time with each station's real event (listed, sold, delivered,
 * reported, settled), each linked to its transaction where the network has an explorer, then where the
 * money went. Built from ALL of the series' trades, never the newest page of them.
 */
import { useMemo, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { Hex } from 'viem';
import { explorerUrl } from '@tne/sdk';
import { useChainNow } from '../../lib/clock.js';
import { shortDemoName } from '../../lib/demoAccounts.js';
import { clockText, countText, durationText, lotsText, moneyText, noun, plural, timeCell, windowText } from '../../lib/format.js';
import { nameOf } from '../../lib/market.js';
import { buyerLines, deliveredText, storyFlow, storyHeadline, storyTotals, type SeriesStory as Story } from '../../lib/overview.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { useMarket, useNames } from '../../lib/queries.js';
import { cx, INSET } from '../atlas/classes.js';
import { Figure } from '../atlas/Figure.js';
import { LinkArrow } from '../atlas/icons.js';
import { KeyText } from '../atlas/KeyDecoder.js';
import { SettlementFlow } from '../atlas/SettlementFlow.js';
import { SheetHeader } from '../atlas/SheetHeader.js';
import { TimeRail, type RailStation } from '../atlas/TimeRail.js';
import { NBSP } from '../atlas/tokens.js';
import { ErrorState } from '../States.js';
import { glueLast, TAP_LINK } from './Parts.js';
import { useStory } from './queries.js';

const usd = (v: number): string => moneyText(BigInt(Math.round(v * 1e6)));

/** The rule that picked the series, as the dek says it. */
const RULE_WORDS: Readonly<Record<Story['rule'], string>> = {
  partial: 'The latest series a seller delivered only part of',
  shortfall: 'The latest series that settled short',
  latest: 'The latest series that settled',
};

/** A transaction link on the network's explorer, or nothing where there is none (the local devnet, the Demo snapshot). */
function TxLink({ protocol, hash, children = 'Transaction' }: { readonly protocol: DeployedProtocol; readonly hash: Hex; readonly children?: string }) {
  const url = explorerUrl(protocol.chainId, 'tx', hash, protocol.explorer);
  if (!url) return null;
  return (
    <a href={url} target="_blank" rel="noreferrer" className={cx('mt-1.5 inline-flex text-caption text-fg-2 underline decoration-rule-2 underline-offset-4 hover:text-fg', TAP_LINK)}>
      <LinkArrow external>{children}</LinkArrow>
    </a>
  );
}

function Detail({ children, tx }: { readonly children: ReactNode; readonly tx?: ReactNode }) {
  return (
    <div className="text-caption text-fg-2">
      {children}
      {tx ? <div>{tx}</div> : null}
    </div>
  );
}

/**
 * A span of chain time for a station: "6 Dec 01:00–02:00" within one day, "5 Dec 00:00 – 6 Dec 00:00"
 * across days (a day series ends at midnight: its end names its own day).
 */
export function spanCell(from: bigint, to: bigint): string {
  const a = timeCell(from);
  const b = timeCell(to);
  const day = (t: string): string => t.slice(0, t.lastIndexOf(' '));
  return day(a) === day(b) ? `${a}–${b.slice(b.lastIndexOf(' ') + 1)}` : `${a} – ${b}`;
}

/** The stations of the story at their real chain times. */
function stations(story: Story, protocol: DeployedProtocol, names: ReadonlyMap<string, string>): RailStation[] {
  const totals = storyTotals(story);
  const buyers = buyerLines(story.trades, names);
  const primary = story.trades.filter((t) => t.source === 0);
  const firstTrade = primary[0];
  const lastTrade = primary[primary.length - 1];
  const lastReport = story.reports[story.reports.length - 1];
  const settledAt = story.finalized?.at ?? story.settlements[story.settlements.length - 1]?.at;
  const out: RailStation[] = [];
  if (story.listed) {
    out.push({
      key: 'listed',
      label: 'Listed',
      at: Number(story.listed.at),
      when: timeCell(story.listed.at),
      detail: (
        <Detail tx={<TxLink protocol={protocol} hash={story.listed.tx} />}>
          <p>
            {story.series.start > story.listed.at ? (
              <>
                Listed on chain, <span className="whitespace-nowrap">{durationText(story.series.start - story.listed.at - ((story.series.start - story.listed.at) % 60n))}</span>{' '}
                {glueLast('before delivery.')}
              </>
            ) : (
              glueLast('Listed on chain, at the start of delivery.')
            )}
          </p>
        </Detail>
      ),
    });
  }
  if (firstTrade && lastTrade) {
    out.push({
      key: 'sold',
      label: 'Sold',
      at: Number(firstTrade.at),
      when: firstTrade.at / 60n === lastTrade.at / 60n ? timeCell(firstTrade.at) : spanCell(firstTrade.at, lastTrade.at),
      detail: (
        <Detail tx={<TxLink protocol={protocol} hash={firstTrade.tx}>First trade</TxLink>}>
          <ul>
            {buyers.slice(0, 3).map((b) => (
              <li key={b.buyer}>
                {lotsText(b.lots)} to {b.name} <span className="whitespace-nowrap">at {b.price}</span>
              </li>
            ))}
            {buyers.length > 3 ? <li>{glueLast(`and ${plural(buyers.length - 3, 'more buyer')}`)}</li> : null}
          </ul>
          <p className="mt-1 text-fg-3">{glueLast(`${lotsText(totals.lots)}, ${moneyText(totals.escrow)} into escrow`)}</p>
        </Detail>
      ),
    });
  }
  out.push({
    key: 'delivered',
    label: 'Delivered',
    at: Number(story.series.start),
    until: Number(story.series.end),
    when: spanCell(story.series.start, story.series.end),
    detail: (
      <Detail>
        <p>{glueLast(deliveredText(story))}</p>
        <p className="mt-1 text-fg-3">{glueLast('metered by the gateway')}</p>
      </Detail>
    ),
  });
  if (lastReport) {
    const signers = Math.max(...story.reports.map((r) => r.signers));
    out.push({
      key: 'reported',
      label: 'Reported',
      at: Number(lastReport.at),
      when: timeCell(lastReport.at),
      detail: (
        <Detail tx={<TxLink protocol={protocol} hash={lastReport.tx} />}>
          <p>
            {countText(story.reports.length)} delivery {noun(story.reports.length, 'report')} signed by the attestors <span className="whitespace-nowrap">({plural(signers, 'signature')} each)</span>
          </p>
        </Detail>
      ),
    });
  }
  if (settledAt !== undefined) {
    out.push({
      key: 'settled',
      label: 'Settled',
      at: Number(settledAt),
      when: timeCell(settledAt),
      detail: (
        <Detail tx={story.finalized ? <TxLink protocol={protocol} hash={story.finalized.tx} /> : undefined}>
          <p>{glueLast(`${moneyText(totals.paidToSellers)} to sellers, ${moneyText(totals.backToBuyers)} back to buyers`)}</p>
          {totals.covered > 0n ? <p className="mt-1 text-caution">{glueLast(`${moneyText(totals.covered)} of it from the Assurance Fund`)}</p> : null}
        </Detail>
      ),
    });
  }
  return out.sort((a, b) => a.at - b.at);
}

export function SeriesStory({ protocol }: { readonly protocol: DeployedProtocol }) {
  const chainId = protocol.chainId;
  const market = useMarket(protocol);
  const story = useStory(protocol, market.data?.rows);
  const providerNames = useNames(protocol);
  const now = useChainNow(chainId);
  const s = story.data;
  // buyers and sellers by their display names: provider metadata, else the demo account (local chains, the Demo snapshot)
  const names = useMemo(() => {
    const out = new Map<string, string>();
    for (const t of s?.trades ?? []) {
      for (const a of [t.buyer, t.seller]) {
        const n = nameOf(providerNames, chainId, a);
        if (n) out.set(a.toLowerCase(), shortDemoName(n));
      }
    }
    for (const x of s?.sellers ?? []) {
      const n = nameOf(providerNames, chainId, x.seller);
      if (n) out.set(x.seller.toLowerCase(), shortDemoName(n));
    }
    return out;
  }, [s, providerNames, chainId]);
  const error = market.isError ? market.error : story.isError ? story.error : null;

  const title = s ? storyHeadline(s) : s === null ? 'Nothing has settled yet' : 'One series, start to finish';
  const dek = s
    ? `${RULE_WORDS[s.rule]}, told at its real block times: who sold it, what was metered, what the attestors signed and where the money went.`
    : 'One finalized series told at its real block times: who sold it, what was metered, what the attestors signed and where the money went.';
  const flow = s ? storyFlow(s, names) : null;

  return (
    <section aria-labelledby="story-head">
      <SheetHeader
        sheet={2}
        label="One series, start to finish"
        id="story-head"
        title={title}
        dek={dek}
        aside={
          s ? (
            <Link to={`/series/${s.id}`} className={cx('text-ui font-medium text-fg underline decoration-rule-2 underline-offset-4 hover:decoration-fg', TAP_LINK)}>
              <LinkArrow>{`Open series #${s.id}`}</LinkArrow>
            </Link>
          ) : undefined
        }
      />
      <div className="mt-8 min-w-0">
        {error ? (
          <ErrorState label="Could not read the settled series" error={error} onRetry={() => void (market.isError ? market.refetch() : story.refetch())} />
        ) : s === null ? (
          <div className={cx(INSET, 'p-5')}>
            <p className="type-label text-fg-3">Nothing has settled yet</p>
            <p className="mt-2 max-w-prose text-caption text-fg-2">
              A series settles after its delivery window and the report window that follows it: then the keeper, or anyone, settles each seller and this sheet follows that series from listing to payout.
            </p>
          </div>
        ) : s && flow ? (
          <>
            <p className="font-mono text-label text-fg-3">
              <KeyText text={s.ticker} className="text-label" />
              {`${NBSP}· `}
              <span className="whitespace-nowrap">{windowText(s.series.start, s.series.end)}</span>
            </p>
            <TimeRail className="mt-6" stations={stations(s, protocol, names)} now={Number(now)} timeText={(t) => clockText(t)} variant="full" label={`Life of series #${s.id}`} />
            <Figure
              className="mt-14"
              label="Settlement"
              title="Where the money went"
              caption="Ribbons are tUSDC: paid into escrow by each buyer, delivered as metered by each seller, then paid to the sellers after their fee or back to the buyers. Hatched: undelivered; solid ochre: the imbalance taken from collateral; dashed: Assurance Fund cover."
            >
              <SettlementFlow title={`series #${s.id}`} buyers={flow.buyers} sellers={flow.sellers} links={flow.links} moneyText={usd} />
            </Figure>
          </>
        ) : (
          <div className={cx(INSET, 'grid place-items-center')} style={{ minHeight: 160 }}>
            <p className="text-caption text-fg-3">Reading chain {chainId}…</p>
          </div>
        )}
      </div>
    </section>
  );
}
