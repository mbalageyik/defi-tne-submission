/**
 * Overview (docs/DESIGN.md §9.1): what the market is, the latest published index points with their
 * flags and history, market figures with provenance, how a trade runs end to end, and where each role
 * starts (with demo accounts on the local devnet).
 */
import { Link } from 'react-router-dom';
import { IndexFlag, isLocalChain, parseKeyLabel, PRICE_UNIT, ProviderKind, ProviderStatus, REGION_INFO } from '@tne/sdk';
import { ActivityNote } from '../components/ActivityNote.js';
import { Glossary } from '../components/Glossary.js';
import { ChipList } from '../components/StatusChip.js';
import { DataTable, type Column } from '../components/DataTable.js';
import { ErrorState } from '../components/States.js';
import { ProtocolGate } from '../components/ProtocolGate.js';
import { Sparkline } from '../components/Sparkline.js';
import { Stat } from '../components/Stat.js';
import { Missing } from '../components/Value.js';
import { indexFlagChips } from '../lib/chips.js';
import { useDeployed } from '../lib/deployedContext.js';
import { demoAccountAt, shortDemoName } from '../lib/demoAccounts.js';

export { shortDemoName };
import { countText, dataClassText, gradeText, lotsText, moneyText, plural, priceText, provenanceText, sliceValueText } from '../lib/format.js';
import { indexHeadline, officialCaption } from '../lib/headline.js';
import { useSelectedChainId } from '../lib/network.js';
import type { IndexPointData, IndexTile } from '../lib/market.js';
import { keyHref } from '../lib/routes.js';
import { useFund, useHead, useIndexTiles, useMarket, useProviders, useTokenSymbol } from '../lib/queries.js';
import { isDemoChain, isSnapshotChain } from '../lib/snapshot.js';
import { useActAs } from '../lib/useActAs.js';

export function OverviewPage() {
  const chainId = useSelectedChainId();
  const head = useHead(chainId);
  const local = isLocalChain(chainId);
  return (
    <div className="wrap page">
      <div className="page-kicker">Overview</div>
      <h1 className="page-title page-title--l">The market for graded AI compute, settled on Avalanche.</h1>
      <p className="lede">
        Providers sell standardized throughput against collateral; buyers pay into contract escrow in the same transaction as
        the units are minted; delivery is measured, attested and settled on chain, and every print feeds a public compute price
        index.
      </p>
      <div className="hero-actions">
        <Link className="btn btn--primary" to="/markets">
          Buy capacity
        </Link>
        <Link className="btn" to="/provide">
          Sell capacity
        </Link>
        <Link className="btn" to="/index">
          Read the index
        </Link>
        <span className="reason">
          {isSnapshotChain(chainId)
            ? 'Demo snapshot: a read-only recording of a local run. View it as a demo account from the header or the table at the end of this page.'
            : local
              ? 'Local devnet: no wallet needed, act as a demo account from the header or the table at the end of this page.'
              : 'Test network: connect a browser wallet; every balance is a test token with no value.'}
        </span>
      </div>
      <Glossary terms={['dgt', 'dtok', 'lot', 'imbalance']} />
      <div className="hero-meta caption">
        {head.data ? provenanceText({ chainId, block: head.data.number, at: head.data.now }) : `Reading chain ${chainId}…`}
      </div>
      <ProtocolGate inline>
        <IndexSection />
        <MarketSection />
      </ProtocolGate>
      <HowItWorks />
      <WhereToStart />
    </div>
  );
}

// ── Index tiles ───────────────────────────────────────────────────────────────────────────────

function tileName(tile: IndexTile): string {
  if (tile.spec.kind === 'slice') return 'Commitment slices · PTU Azure OpenAI';
  const t = parseKeyLabel(tile.spec.label);
  return `${gradeText(t.grade)} · ${REGION_INFO[t.region].name} · ${dataClassText(t.dataClass)}`;
}

function IndexSection() {
  const protocol = useDeployed();
  const tiles = useIndexTiles(protocol);
  return (
    <section className="section" aria-labelledby="index-head">
      <div className="section__head">
        <h2 className="label" id="index-head">
          Index · official values
        </h2>
        <Link className="section__note" to="/index">
          Methodology and history →
        </Link>
      </div>
      {tiles.isError ? (
        <ErrorState label="Could not read the index" error={tiles.error} onRetry={() => void tiles.refetch()} />
      ) : (
        <div className="tiles">
          {(tiles.data?.tiles ?? []).map((t) => (
            <Tile key={t.spec.label} tile={t} periodLength={tiles.data!.periodLength} now={tiles.data!.head.timestamp} />
          ))}
          {tiles.data ? null : <span className="caption">Reading chain {protocol.chainId}…</span>}
        </div>
      )}
    </section>
  );
}

/**
 * One key: its official value with the period, age and sample behind it, the history of published
 * values, then the latest period's flags. An empty latest period never hides the official value.
 */
export function Tile({ tile, periodLength, now }: { readonly tile: IndexTile; readonly periodLength: bigint; readonly now: bigint }) {
  const slice = tile.spec.kind === 'slice';
  const fmt = (v: bigint): string => (slice ? sliceValueText(v) : priceText(v));
  const h = indexHeadline({ official: tile.official, latest: tile.latest, publishedCount: tile.publishedCount, periodLength, now });
  const points = tile.history.map((p) => (p && p.value > 0n ? { value: Number(p.value), carried: (p.flags & IndexFlag.CARRIED) !== 0 } : null));
  const withValue = tile.history.filter((p): p is IndexPointData => p !== null && p.value > 0n);
  const first = withValue[0];
  const last = withValue[withValue.length - 1];
  return (
    <div className="tile">
      <div className="tile__key">
        <Link to={keyHref(tile.spec.label)}>{tile.spec.label}</Link>
      </div>
      <div className="tile__name">{tileName(tile)}</div>
      {h.official ? (
        <>
          <div className="tile__value">
            <span className="tone-transacted">{fmt(h.official.value)}</span>
            <span className="tile__unit">{slice ? 'per $1 face' : PRICE_UNIT}</span>
          </div>
          <div className="caption">official · {officialCaption(h.official)}</div>
        </>
      ) : (
        <>
          <div className="tile__none">{h.none?.title}</div>
          <div className="caption">{h.none?.detail}</div>
        </>
      )}
      <div className="tile__spark">
        {withValue.length > 1 ? (
          <Sparkline
            points={points}
            summary={`${plural(withValue.length, 'published value')}${first && last ? `, from ${fmt(first.value)} to ${fmt(last.value)}` : ''}`}
          />
        ) : null}
      </div>
      {h.latest ? (
        <div className="tile__latest">
          <span className="caption">{h.latest.isOfficial ? 'latest period, official' : `latest ${h.latest.period.text}`}</span>
          <ChipList chips={indexFlagChips(h.latest.flags, h.latest)} />
        </div>
      ) : null}
    </div>
  );
}

// ── Market figures ─────────────────────────────────────────────────────────────────────────────

function MarketSection() {
  const protocol = useDeployed();
  const market = useMarket(protocol);
  const providers = useProviders(protocol);
  const fund = useFund(protocol);
  const symbol = useTokenSymbol(protocol);
  const m = market.data;
  const at = m?.now;
  const list = providers.data;
  const qualified = list?.filter((p) => p.status === ProviderStatus.Qualified || p.status === ProviderStatus.Deranked).length;
  const dc = list?.filter((p) => p.kind === ProviderKind.DataCenter).length ?? 0;
  const local = (list?.length ?? 0) - dc;
  return (
    <section className="section" aria-labelledby="market-head">
      <div className="section__head">
        <h2 className="label" id="market-head">
          Market
        </h2>
        <Link className="section__note" to="/markets">
          All series →
        </Link>
      </div>
      {market.isError ? (
        <ErrorState label="Could not read the market" error={market.error} onRetry={() => void market.refetch()} />
      ) : (
        <div className="stats">
          <Stat
            label="Series listed"
            value={m ? countText(m.totals.series) : null}
            note={m ? `${countText(m.totals.open)} open` : undefined}
            at={at}
            missing="reading the chain"
          />
          <Stat
            label="Open interest"
            value={m ? countText(m.totals.openInterestLots) : null}
            unit={m ? (m.totals.openInterestLots === 1n ? 'lot' : 'lots') : undefined}
            note={m ? `${moneyText(m.totals.escrow)} ${symbol} escrowed` : undefined}
            at={at}
            missing="reading the chain"
          />
          <Stat
            label="Notional traded"
            value={m ? (m.totals.trades > 0 ? moneyText(m.totals.notionalTraded) : null) : null}
            unit={symbol}
            tone="neutral"
            note={m && m.totals.trades > 0 ? lotsText(m.totals.volumeLots) : undefined}
            at={at}
            n={m ? [m.totals.trades, m.totals.trades === 1 ? 'trade' : 'trades'] : undefined}
            missing={m ? 'no trades yet' : 'reading the chain'}
          />
          <Stat
            label="Providers"
            value={list ? countText(qualified ?? 0) : null}
            unit={list ? `qualified of ${countText(list.length)}` : undefined}
            note={list ? `${countText(dc)} data center · ${countText(local)} local` : undefined}
            at={at}
            missing="reading the registry"
          />
          <Stat
            label="Assurance fund"
            value={fund.data ? moneyText(fund.data.totalAssets) : null}
            unit={symbol}
            note={fund.data ? `levies ${moneyText(fund.data.totalLevies)} · covered ${moneyText(fund.data.totalCovered)}` : undefined}
            at={at}
            missing="reading the vault"
          />
        </div>
      )}
      <div className="table-caption caption">
        {m
          ? provenanceText({ chainId: protocol.chainId, block: m.head.number, at: m.now, n: [m.totals.series, 'series'] })
          : `Reading chain ${protocol.chainId}…`}
      </div>
      <ActivityNote chainId={protocol.chainId} />
    </section>
  );
}

// ── How it works ──────────────────────────────────────────────────────────────────────────────

const STEPS: readonly { readonly title: string; readonly text: string }[] = [
  {
    title: 'Register',
    text: 'A provider registers its node, is probed and graded (G1–G4, hub, data class) and posts collateral: 20% for local hardware, 10% for data centers.',
  },
  {
    title: 'Trade',
    text: 'A buyer takes an ask: notional plus the buyer fee moves into contract escrow and the capacity units are minted to the buyer in the same transaction.',
  },
  {
    title: 'Deliver',
    text: "During the window the gateway routes the holder's calls to the provider, meters normalized tokens and runs probes; attestors sign the delivery report.",
  },
  {
    title: 'Settle',
    text: 'The seller is paid for what was delivered; the undelivered part and the imbalance payment, from collateral first, go to holders, who redeem pro rata.',
  },
];

function HowItWorks() {
  return (
    <section className="section" aria-labelledby="how-head">
      <div className="section__head">
        <h2 className="label" id="how-head">
          How it works
        </h2>
      </div>
      <ol className="steps">
        {STEPS.map((s, i) => (
          <li key={s.title} className="step">
            <div className="step__num">{String(i + 1).padStart(2, '0')}</div>
            <div className="step__title">{s.title}</div>
            <p className="step__text">{s.text}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

// ── Where to start ────────────────────────────────────────────────────────────────────────────

interface RoleRow {
  readonly role: string;
  readonly what: string;
  readonly to: string;
  readonly page: string;
  readonly demo: number | null;
}

const ROLES: readonly RoleRow[] = [
  { role: 'Provider, local hardware', what: 'Register, post $25 or more, sell hourly lots', to: '/provide', page: 'Provide', demo: 9 },
  { role: 'Provider, data center', what: 'Qualify at G1–G2, post 10%, sell day, week and month lots', to: '/provide', page: 'Provide', demo: 5 },
  { role: 'Buyer', what: 'Buy lots, sign an API key, call the endpoint', to: '/markets', page: 'Markets', demo: 13 },
  { role: 'Holder of a commitment', what: "Assign a slice with the provider's consent", to: '/desk', page: 'Desk', demo: 17 },
  { role: 'Liquidity provider', what: 'Deposit into the Delivery Assurance Fund', to: '/assurance', page: 'Assurance', demo: 16 },
  { role: 'Protocol or risk team', what: 'Read the index and its feeds', to: '/index', page: 'Index', demo: null },
];

function WhereToStart() {
  const chainId = useSelectedChainId();
  const local = isDemoChain(chainId);
  const snapshot = isSnapshotChain(chainId);
  const actAs = useActAs();
  const columns: Column<RoleRow>[] = [
    { key: 'role', header: 'Role', primary: true, render: (r) => r.role },
    { key: 'what', header: 'What you do here', block: true, render: (r) => <span className="mut">{r.what}</span> },
    {
      key: 'page',
      header: 'Page',
      nowrap: true,
      render: (r) => <Link to={r.to}>{r.page} →</Link>,
    },
  ];
  if (local) {
    columns.push({
      key: 'demo',
      header: snapshot ? 'View as (read-only)' : 'Act as (local devnet)',
      nowrap: true,
      render: (r) =>
        r.demo === null ? (
          <Missing why="no wallet needed to read" />
        ) : (
          <button type="button" className="btn btn--small" onClick={() => void actAs(r.demo!)}>
            {shortDemoName(demoAccountAt(r.demo).name)}
          </button>
        ),
    });
  }
  return (
    <section className="section" aria-labelledby="start-head">
      <div className="section__head">
        <h2 className="label" id="start-head">
          Where to start
        </h2>
        {local ? (
          <span className="section__note">
            {snapshot ? "Demo accounts are the seed's fictional participants; the recording shows what each one held." : "Demo accounts are the seed's fictional participants; the local node holds their keys."}
          </span>
        ) : null}
      </div>
      <DataTable columns={columns} rows={ROLES} rowKey={(r) => r.role} label="Where to start" />
    </section>
  );
}
