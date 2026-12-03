/**
 * Index (docs/DESIGN.md §9.7): the Compute Price Index. Every key with its latest published point and
 * the running period, the methodology the contract enforces, and the IndexFeed adapters; one key's
 * history (sparkline and table), provisional figures, excluded prints and its feed with a snippet.
 */
import { Link, useParams } from 'react-router-dom';
import { IndexFlag, periodBounds } from '@tne/sdk';
import { FeedSnippet, FeedsTable, Methodology } from '../components/cpi/Methodology.js';
import { KeysTable, ProvisionalTable } from '../components/cpi/KeysTable.js';
import { DataTable, type Column } from '../components/DataTable.js';
import { ProtocolGate } from '../components/ProtocolGate.js';
import { Glossary } from '../components/Glossary.js';
import { Sparkline } from '../components/Sparkline.js';
import { Stat } from '../components/Stat.js';
import { Empty, ErrorState } from '../components/States.js';
import { ChipList } from '../components/StatusChip.js';
import { Account, Missing } from '../components/Value.js';
import { indexFlagChips } from '../lib/chips.js';
import { useDeployed } from '../lib/deployedContext.js';
import { countText, noun, plural, provenanceText, timeCell, timeText } from '../lib/format.js';
import { historyRows, indexHeadline, periodRef, type HistoryRow } from '../lib/headline.js';
import { IndexKeyNotFoundError, indexValueText, indexVolumeText, snippetRow, valueSuffixOf, valueUnitOf, type ExcludedPrint, type KeyDetail } from '../lib/indexData.js';
import { nameOf, type IndexPointData } from '../lib/market.js';
import { useIndexKeys, useKeyDetail } from '../lib/pageQueries.js';
import { safeDecode } from '../lib/routes.js';
import { useNames } from '../lib/queries.js';

const LEDE =
  'A reference price for graded AI compute built only from prints on chain: one value per key and period, published with its sample size, distinct pairs, volume and flags so every reader can judge the data behind it.';

export function IndexPage() {
  return (
    <div className="wrap page">
      <div className="page-kicker">Index</div>
      <h1 className="page-title">Compute Price Index</h1>
      <p className="lede">{LEDE}</p>
      <Glossary terms={['print', 'vwap', 'sample', 'carried']} />
      <ProtocolGate inline>
        <IndexView />
      </ProtocolGate>
    </div>
  );
}

function IndexView() {
  const protocol = useDeployed();
  const query = useIndexKeys(protocol);
  if (query.isError) return <ErrorState label="Could not read the index" error={query.error} onRetry={() => void query.refetch()} />;
  const v = query.data;
  if (!v) return <p className="caption">Reading chain {protocol.chainId}…</p>;
  const snippet = snippetRow(v.rows);
  return (
    <>
      <section className="section" aria-labelledby="keys-head">
        <div className="section__head">
          <h2 className="label" id="keys-head">
            Keys
          </h2>
          <span className="section__note">official published points; open a key for its history</span>
        </div>
        <KeysTable protocol={protocol} view={v} />
      </section>

      <section className="section" aria-labelledby="prov-head">
        <div className="section__head">
          <h2 className="label" id="prov-head">
            Current period
          </h2>
          <span className="section__note">provisional: what would publish if the period ended now</span>
        </div>
        <ProvisionalTable protocol={protocol} view={v} />
      </section>

      <section className="section" aria-labelledby="method-head">
        <div className="section__head">
          <h2 className="label" id="method-head">
            Methodology
          </h2>
          <span className="section__note">thresholds read from the contract · IOSCO Principle 7 data-sufficiency disclosure</span>
        </div>
        <Methodology thresholds={v.thresholds} periodLength={v.periodLength} />
      </section>

      <section className="section" aria-labelledby="feeds-head">
        <div className="section__head">
          <h2 className="label" id="feeds-head">
            Feeds
          </h2>
          <span className="section__note">Chainlink AggregatorV3Interface adapters for contracts</span>
        </div>
        <FeedsTable protocol={protocol} />
        {snippet ? (
          <div className="cpi-snippet">
            <FeedSnippet feed={snippet.feed} label={snippet.label} periodLength={v.periodLength} />
          </div>
        ) : null}
      </section>
    </>
  );
}

export function IndexKeyPage() {
  const { label } = useParams();
  const decoded = label === undefined ? undefined : safeDecode(label);
  return (
    <div className="wrap page">
      <nav className="back-link" aria-label="Breadcrumb">
        <Link to="/index">Index</Link> <span className="faint">/</span> <span className="mut mono">{decoded ?? ''}</span>
      </nav>
      <ProtocolGate inline>
        {decoded === undefined || decoded.trim() === '' ? (
          <Empty label="No such key">
            <Link to="/index">All keys →</Link>
          </Empty>
        ) : (
          <KeyView label={decoded} />
        )}
      </ProtocolGate>
    </div>
  );
}

export { safeDecode };

/** Sparkline points of a key's history (null where a period published no value). */
export function sparkPoints(history: readonly IndexPointData[]) {
  return history.map((h) => (h.value > 0n ? { value: Number(h.value), carried: (h.flags & IndexFlag.CARRIED) !== 0 } : null));
}

function KeyView({ label }: { readonly label: string }) {
  const protocol = useDeployed();
  const names = useNames(protocol);
  const query = useKeyDetail(protocol, label);
  if (query.isError) {
    if (query.error instanceof IndexKeyNotFoundError) {
      return (
        <Empty label="No such key">
          The index on chain {protocol.chainId} has no key {label}. <Link to="/index">All keys →</Link>
        </Empty>
      );
    }
    return <ErrorState label="Could not read the key" error={query.error} onRetry={() => void query.refetch()} />;
  }
  const d = query.data;
  if (!d) {
    return (
      <>
        <h1 className="page-title page-title--s mono-title">{label}</h1>
        <p className="caption">Reading chain {protocol.chainId}…</p>
      </>
    );
  }
  return <KeyDetailView detail={d} names={names} />;
}

function KeyDetailView({ detail: d, names }: { readonly detail: KeyDetail; readonly names: ReadonlyMap<string, string> }) {
  const protocol = useDeployed();
  const latest = d.history[d.history.length - 1];
  const unit = valueUnitOf(d.kind);
  const suffix = valueSuffixOf(d.kind);
  const fmt = (v: bigint) => indexValueText(d.kind, v);
  const withValue = d.history.filter((h) => h.value > 0n);
  const first = withValue[0];
  const last = withValue[withValue.length - 1];
  const rows = historyRows([...d.history].reverse());
  const bounds = (p: bigint) => periodBounds(p, d.periodLength);
  const span = (p: IndexPointData) => periodRef(p.period, d.periodLength).text.replace(/ UTC$/, '');
  const h = indexHeadline({ official: d.official, latest: latest ?? null, publishedCount: d.publishedCount, periodLength: d.periodLength, now: d.head.timestamp });

  const pointOf = (r: HistoryRow): IndexPointData => (r.kind === 'point' ? r.point : r.last);
  const historyColumns: Column<HistoryRow>[] = [
    {
      key: 'period',
      header: 'Period (UTC)',
      label: 'Period',
      nowrap: true,
      primary: true,
      render: (r) =>
        r.kind === 'point' ? (
          span(r.point)
        ) : (
          <span>
            {timeCell(bounds(r.first.period).start)} – {timeCell(bounds(r.last.period).end)}
            <span className="table__sub">{plural(r.count, 'period')} without trades</span>
          </span>
        ),
    },
    { key: 'value', header: 'Value', align: 'right', render: (r) => (pointOf(r).value > 0n ? <span className="num tone-transacted">{fmt(pointOf(r).value)}</span> : <Missing why="no official value yet" />) },
    { key: 'vwap', header: 'VWAP', align: 'right', render: (r) => (pointOf(r).vwap > 0n ? <span className="num">{fmt(pointOf(r).vwap)}</span> : <Missing why="no arm's-length print" />) },
    { key: 'n', header: 'n', align: 'right', render: (r) => countText(pointOf(r).n) },
    { key: 'pairs', header: 'Pairs', align: 'right', render: (r) => countText(pointOf(r).pairs) },
    { key: 'volume', header: 'Volume', align: 'right', hidePhone: true, render: (r) => indexVolumeText(d.kind, pointOf(r).volume) },
    { key: 'flags', header: 'Flags', block: true, render: (r) => <ChipList chips={indexFlagChips(pointOf(r).flags, pointOf(r))} /> },
    { key: 'published', header: 'Published (UTC)', label: 'Published', align: 'right', hidePhone: true, render: (r) => timeCell(pointOf(r).publishedAt) },
  ];

  const excludedColumns: Column<ExcludedPrint>[] = [
    { key: 'time', header: 'Time (UTC)', label: 'Time', nowrap: true, primary: true, render: (e) => timeCell(e.timestamp) },
    { key: 'price', header: 'Price', align: 'right', render: (e) => <span className="num">{fmt(e.price)}</span> },
    { key: 'buyer', header: 'Buyer', render: (e) => <Account address={e.buyer} name={nameOf(names, protocol.chainId, e.buyer)} /> },
    { key: 'seller', header: 'Seller', render: (e) => <Account address={e.seller} name={nameOf(names, protocol.chainId, e.seller)} /> },
    { key: 'reason', header: 'Reason', mono: true, render: (e) => e.reason },
  ];

  const current = bounds(d.provisional.period);
  return (
    <>
      <div className="title-row">
        <h1 className="page-title page-title--s mono-title">{d.label}</h1>
      </div>
      <p className="terms">
        <span>{d.kind === 'slice' ? 'commitment slices, value per $1 of face' : 'graded throughput, $/M dTok'}</span>
        <span>period {countText(d.periodLength)} s</span>
        <span>{plural(d.publishedCount, 'published point')}</span>
        <span className="mono" title={d.key}>
          key {d.key.slice(0, 10)}…
        </span>
      </p>

      <div className="stats section">
        <Stat
          label="Official value"
          value={h.official ? fmt(h.official.value) : null}
          unit={suffix}
          tone="transacted"
          at={h.official?.publishedAt}
          n={h.official ? [h.official.n, h.official.n === 1 ? 'print' : 'prints'] : undefined}
          missing="no official value yet"
          note={h.official ? `period ${h.official.period.text} · ${h.official.age}` : `${h.none?.title ?? 'No official value yet'}: ${h.none?.detail ?? ''}`}
        />
        <Stat
          label="Latest period · UTC"
          size="m"
          value={h.latest ? h.latest.period.text.replace(/ UTC$/, '') : null}
          missing="no period published yet"
          at={latest?.publishedAt}
          n={latest ? [latest.n, latest.n === 1 ? 'print' : 'prints'] : undefined}
          note={h.latest ? <ChipList chips={indexFlagChips(h.latest.flags, h.latest)} /> : undefined}
        />
        <Stat
          label="This period so far"
          value={d.provisional.vwap > 0n ? fmt(d.provisional.vwap) : null}
          unit={suffix}
          tone="transacted"
          n={[d.provisional.n, d.provisional.n === 1 ? 'print' : 'prints']}
          missing="no print this period"
          note={`${plural(d.provisional.pairs, 'pair')} · ends ${timeCell(current.end)} UTC`}
        />
      </div>

      <section className="section" aria-labelledby="hist-head">
        <div className="section__head">
          <h2 className="label" id="hist-head">
            History
          </h2>
          <span className="section__note">dashed: carried forward · gaps: no official value · runs of empty periods fold into one row</span>
        </div>
        {withValue.length > 1 ? (
          <div className="cpi-spark">
            <Sparkline
              points={sparkPoints(d.history)}
              width={720}
              height={64}
              summary={`${plural(withValue.length, 'published value')}${first && last ? `, from ${fmt(first.value)} to ${fmt(last.value)} ${suffix}` : ''}`}
            />
          </div>
        ) : null}
        <DataTable
          label="Published points"
          mobile="scroll"
          columns={historyColumns}
          rows={rows}
          rowKey={(r) => (r.kind === 'point' ? String(r.point.period) : `${r.first.period}-${r.last.period}`)}
          empty={<Empty label="No published point yet">The keeper publishes each period once it has ended.</Empty>}
          caption={provenanceText({
            chainId: protocol.chainId,
            block: d.head.number,
            at: d.head.timestamp,
            n: [d.history.length, `of ${countText(d.publishedCount)} points, newest first`],
            extra: [`values ${unit}`],
          })}
        />
      </section>

      <section className="section" aria-labelledby="prov-key-head">
        <div className="section__head">
          <h2 className="label" id="prov-key-head">
            Current period · provisional
          </h2>
          <span className="section__note">
            period {String(d.provisional.period)}: {timeText(current.start)} to {timeText(current.end)}
          </span>
        </div>
        <dl className="kv kv--wrap">
          <dt>n · pairs</dt>
          <dd>
            {countText(d.provisional.n)} · {countText(d.provisional.pairs)}
          </dd>
          <dt>Volume</dt>
          <dd>{indexVolumeText(d.kind, d.provisional.volume)}</dd>
          <dt>VWAP so far</dt>
          <dd>{d.provisional.vwap > 0n ? `${fmt(d.provisional.vwap)} ${suffix}` : <Missing why="no arm's-length print this period" />}</dd>
          <dt>Flags if published now</dt>
          <dd>
            <ChipList chips={indexFlagChips(d.provisional.flags, d.official ? { value: d.official.value, vwap: d.provisional.vwap } : undefined)} />
          </dd>
        </dl>
      </section>

      <section className="section" aria-labelledby="excl-head">
        <div className="section__head">
          <h2 className="label" id="excl-head">
            Excluded prints
          </h2>
          <span className="section__note">related entities: same entity id on both sides</span>
        </div>
        <DataTable
          label="Excluded prints"
          columns={excludedColumns}
          rows={d.excluded}
          rowKey={(e) => `${e.transactionHash}-${e.price}-${e.buyer}`}
          empty={<Empty label="None excluded">Every print under this key so far was between unrelated entities.</Empty>}
          caption={provenanceText({ chainId: protocol.chainId, block: d.head.number, n: [d.excluded.length, noun(d.excluded.length, 'excluded print')], extra: [`values ${unit}`] })}
        />
      </section>

      <section className="section" aria-labelledby="feed-head">
        <div className="section__head">
          <h2 className="label" id="feed-head">
            Feed
          </h2>
          <span className="section__note">IndexFeed · AggregatorV3Interface</span>
        </div>
        {d.feed ? (
          <div className="stack">
            <dl className="kv kv--wrap">
              <dt>Address</dt>
              <dd className="addr">{d.feed.address}</dd>
              <dt>description()</dt>
              <dd className="mono">{d.feed.description}</dd>
              <dt>decimals()</dt>
              <dd>{d.feed.decimals}</dd>
              <dt>latestRoundData()</dt>
              <dd>
                {d.feed.latest ? (
                  <span className="mono">
                    round {String(d.feed.latest.roundId)} · answer <span className="tone-transacted">{fmt(d.feed.latest.answer)}</span> · updated{' '}
                    {timeText(d.feed.latest.updatedAt)}
                  </span>
                ) : (
                  <span className="mut">reverts NoData(): no official value yet</span>
                )}
              </dd>
            </dl>
            <FeedSnippet feed={d.feed.address} label={d.label} periodLength={d.periodLength} />
          </div>
        ) : (
          <Empty label="No feed for this key">
            The deployment has no IndexFeed for {d.label}. <Link to="/index">All feeds →</Link>
          </Empty>
        )}
      </section>
    </>
  );
}
