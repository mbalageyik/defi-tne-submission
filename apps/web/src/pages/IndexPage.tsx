/**
 * Index (docs/DESIGN.md §4.4): the Compute Price Index. Sheet 1 the keys on a night instrument (official
 * value, the change against the official value before it, period, age, n, pairs, volume, the latest
 * flags, the recent periods); Sheet 2 the running period, provisional; Sheet 3 the methodology the
 * contract enforces (thresholds, rules, the flag legend); Sheet 4 the IndexFeed adapters and a Solidity
 * reader. One key's page: the key decoded as its title (shown whatever the network's state), its
 * figures, its history as a step line in a night panel and the published points, the running period,
 * the prints the related-entity rule kept out, and its feed.
 */
import { useMemo } from 'react';
import { Link, useParams } from 'react-router-dom';
import { explorerUrl, IndexFlag, periodBounds, keyLabelName, keyLabel } from '@tne/sdk';
import { FlagDots } from '../components/cpi/Flags.js';
import { FeedSnippet, FeedsTable, Methodology } from '../components/cpi/Methodology.js';
import { endedText, KeysTable, printsSoFar, ProvisionalTable, SECONDARY_FROM_LG } from '../components/cpi/KeysTable.js';
import { useKeyHistories } from '../components/cpi/queries.js';
import { IndexMarket } from '../components/cpi/IndexMarket.js';
import { QuickTrade } from '../components/cpi/QuickTrade.js';
import { useMarket } from '../lib/queries.js';
import { isOpenPhase } from '../lib/seriesState.js';
import { AddressValue, Code, CopyValue, EditionText, glued, Kv, provenanceParts, TAP_LINK } from '../components/network/Kv.js';
import { cx, NIGHT_PANEL } from '../components/atlas/classes.js';
import { Figure, Provenance } from '../components/atlas/Figure.js';
import { LinkArrow } from '../components/atlas/icons.js';
import { NBSP } from '../components/atlas/tokens.js';
import { KeyDecoder } from '../components/atlas/KeyDecoder.js';
import { SheetHeader } from '../components/atlas/SheetHeader.js';
import { SeriesMark } from '../components/atlas/SeriesMark.js';
import { Chevron } from '../components/atlas/icons.js';
import { StatStrip } from '../components/atlas/StatStrip.js';
import { StepLine } from '../components/atlas/StepLine.js';
import { DataTable, type Column } from '../components/DataTable.js';
import { Page, PageHeader } from '../components/Page.js';
import { ProtocolGate } from '../components/ProtocolGate.js';
import { Stat } from '../components/Stat.js';
import { Empty, ErrorState } from '../components/States.js';
import { Account, Missing } from '../components/Value.js';
import { useHead, useLiveness } from '../lib/chainQueries.js';
import { DeployedContext, useDeployed } from '../lib/deployedContext.js';
import { clockText, countText, durationText, noun, plural, timeCell, timeText } from '../lib/format.js';
import { historyRows, indexHeadline, periodRef, type HistoryRow } from '../lib/headline.js';
import {
  historySteps,
  IndexKeyNotFoundError,
  indexValueText,
  isMalformedKeyLabel,
  indexVolumeText,
  keyKindOf,
  keyName,
  methodologyRules,
  snippetRow,
  valueSuffixOf,
  valueUnitOf,
  type ExcludedPrint,
  type KeyDetail,
} from '../lib/indexData.js';
import { nameOf, type IndexPointData } from '../lib/market.js';
import { useIndexKeys, useKeyDetail } from '../lib/pageQueries.js';
import { useProtocol } from '../lib/protocol.js';
import { useNames } from '../lib/queries.js';
import { safeDecode } from '../lib/routes.js';

const LEDE = 'A reference price for graded AI compute, built only from prints on chain: one value per key and period, published with the data behind it.';

/** The page's edition line: the chain and block the figures were read at, in corner brackets (from 1024 px on the right of the title). */
function EditionLine() {
  const { chainId } = useProtocol();
  const head = useHead(chainId).data;
  if (!head) return null;
  return (
    <Provenance className="text-left">
      <span className="block">
        <EditionText parts={[`chain ${chainId}`, `block ${countText(head.number)}`]} />
      </span>
      <span className="block">chain time {timeText(head.now)}</span>
    </Provenance>
  );
}

const Reading = ({ chainId }: { readonly chainId: number }) => <p className="text-caption text-fg-3">Reading chain {chainId}…</p>;

/** "All keys" and the like: a link with an arrow, kept on one line, 44 px tall on phones and touch screens. */
const BackLink = ({ to, children }: { readonly to: string; readonly children: string }) => (
  <Link to={to} className={cx('whitespace-nowrap', TAP_LINK)}>
    <LinkArrow>{children}</LinkArrow>
  </Link>
);

export function IndexPage() {
  return (
    <Page>
      <PageHeader kicker="Index" title="Compute Price Index" lede={LEDE} glossary={['print', 'vwap', 'sample', 'carried']} aside={<EditionLine />} />
      <ProtocolGate inline>
        <IndexView />
      </ProtocolGate>
    </Page>
  );
}

function IndexView() {
  const protocol = useDeployed();
  const query = useIndexKeys(protocol);
  const histories = useKeyHistories(protocol, query.data?.rows);
  const market = useMarket(protocol);
  const openSeries = useMemo(() => {
    if (!market.data) return undefined;
    const m = new Map<string, number>();
    for (const r of market.data.rows) {
      if (!isOpenPhase(r.phase)) continue;
      const k = keyLabel(r.series.grade, r.series.region, r.series.dataClass);
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    return m;
  }, [market.data]);
  if (query.isError) return <ErrorState label="Could not read the index" error={query.error} onRetry={() => void query.refetch()} />;
  const v = query.data;
  if (!v) return <Reading chainId={protocol.chainId} />;
  const snippet = snippetRow(v.rows);
  const withValue = v.rows.filter((r) => r.official !== null).length;
  const prints = printsSoFar(v);
  const current = periodRef(v.currentPeriod, v.periodLength);
  const rules = methodologyRules(v.thresholds, v.periodLength);
  const feeds = Object.keys(protocol.deployment.feeds).length;
  return (
    <>
      {/* The board is the page's instrument: no dek above it, so its rows reach the first screen (the
          board's own header says what an official value is). */}
      {/* 32 px under the page header from 1024 px (not the 96 of the sheet rhythm), so the board's rows reach the first screen */}
      {/* the market list first, right under the page header: the index as a trader reads it */}
      <div className="lg:-mt-16">
        <IndexMarket view={v} histories={histories.data} openSeries={openSeries} />
      </div>

      <section aria-labelledby="keys-head">
        <SheetHeader
          sheet={1}
          label="Keys"
          id="keys-head"
          title={withValue === v.rows.length ? `Official values of ${plural(v.rows.length, 'key')}` : `Official values: ${countText(withValue)} of ${plural(v.rows.length, 'key')}`}
        />
        <div className="mt-5">
          <KeysTable protocol={protocol} view={v} histories={histories.data} historyError={histories.isError && !histories.data ? histories.error : undefined} />
        </div>
      </section>

      <section aria-labelledby="prov-head">
        <SheetHeader
          sheet={2}
          label="Current period"
          id="prov-head"
          title={`${plural(prints, 'print')} so far this period`}
          dek={`${whole(current.text)}, period ${String(v.currentPeriod)}: what each key would publish if the period ended now. Provisional: nothing here is published until the period has ended.`}
        />
        <div className="mt-8">
          <ProvisionalTable protocol={protocol} view={v} />
        </div>
      </section>

      <section aria-labelledby="method-head">
        <SheetHeader
          sheet={3}
          label="Methodology"
          id="method-head"
          title={`${plural(rules.length, 'rule')} the contract enforces`}
          dek="IOSCO Principle 7 asks that a benchmark rest on sufficient data, and Principle 9 that each determination disclose the data behind it. Every threshold here is read from ComputePriceIndex, and every published point carries its n, pairs, volume and flags."
        />
        <div className="mt-8">
          <Methodology thresholds={v.thresholds} periodLength={v.periodLength} />
        </div>
      </section>

      <section aria-labelledby="feeds-head">
        <SheetHeader
          sheet={4}
          label="Feeds"
          id="feeds-head"
          title={`${plural(feeds, 'feed')} other contracts can read`}
          dek={glued("Each IndexFeed answers Chainlink's AggregatorV3Interface with 6 decimals, roundId = index period. latestRoundData reverts NoData() until its key has an official value.")}
        />
        <div className="mt-8 flex min-w-0 flex-col gap-10">
          <FeedsTable protocol={protocol} />
          {snippet ? <FeedSnippet feed={snippet.feed} label={snippet.label} periodLength={v.periodLength} /> : null}
        </div>
      </section>
    </>
  );
}

export function IndexKeyPage() {
  const { label } = useParams();
  const protocol = useProtocol();
  const decoded = label === undefined ? undefined : safeDecode(label);
  if (decoded === undefined || decoded.trim() === '') {
    return (
      <Page>
        <div className="flex min-w-0 flex-col gap-10">
          <PageHeader crumbs={[{ to: '/index', label: 'Index' }]} kicker={label ?? ''} title="No such key" />
          <Empty label="No such key">
            This address does not name an index key: a key reads like DGT.G1.USE.D2. <BackLink to="/index">All keys</BackLink>
          </Empty>
        </div>
      </Page>
    );
  }
  return (
    <Page>
      {/* The key's title and its way back stay on the page whatever the network says: the gate's notice
          (not deployed, RPC down) takes the figures' place under them. */}
      <div className="grid min-w-0 gap-x-8 gap-y-10 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex min-w-0 flex-col gap-10">
          <KeyHeader label={decoded} />
          <ProtocolGate inline>
            <KeyFigures label={decoded} />
          </ProtocolGate>
        </div>
        {/* buy or sell the key's series right here; Advanced opens the series' full trade screen */}
        {/* only where the market is deployed: the gate's notice beside it already says why not elsewhere */}
        {protocol.status === 'deployed' && keyKindOf(decoded) === 'dgt' && !isMalformedKeyLabel(decoded) ? (
          <DeployedContext.Provider value={protocol}>
            <div className="min-w-0 lg:sticky lg:top-[calc(var(--a-header)+16px)] lg:self-start">
              <QuickTrade label={decoded} />
            </div>
          </DeployedContext.Provider>
        ) : null}
      </div>
      <KeySheets label={decoded} />
    </Page>
  );
}

export { safeDecode };

/** Sparkline points of a key's history (null where a period published no value). */
export function sparkPoints(history: readonly IndexPointData[]) {
  return history.map((h) => (h.value > 0n ? { value: Number(h.value), carried: (h.flags & IndexFlag.CARRIED) !== 0 } : null));
}

/**
 * When a period's point was published: the clock time on the day the period ended ("published 13:01 UTC",
 * short enough for a narrow cell of the strip), with the date when it was published on a later day.
 */
export function publishedText(at: bigint, periodEnd: bigint): string {
  const day = (t: bigint) => timeCell(t).split(' ').slice(0, 2).join(' ');
  return day(at) === day(periodEnd) ? `published ${clockText(at)}` : `published ${timeCell(at)} UTC`;
}

/**
 * The source line of a figure in the key's strip: when it was published and how many prints it rests on,
 * each part kept whole so a narrow cell breaks the line between them, never inside "n = 7 prints".
 */
function StatSource({ published, n }: { readonly published?: string | undefined; readonly n: number }) {
  return (
    <span className="text-fg-3">
      <EditionText parts={[published, `n = ${countText(n)} ${n === 1 ? 'print' : 'prints'}`]} />
    </span>
  );
}

/** A short phrase kept on one line ("6 Dec 14:00–15:00 UTC"): its spaces made no-break. */
const whole = (text: string): string => text.replace(/ /g, NBSP);

/** What a key's value is, from its label and the deployment's period alone (the header stands before the chain is read). */
export function keyLede(label: string, periodSeconds: number | undefined): string | undefined {
  // a label that does not decode names no key: the page says so under the title instead
  if (isMalformedKeyLabel(label)) return undefined;
  const per = `one value per ${periodSeconds !== undefined ? `${whole(durationText(BigInt(periodSeconds)))} ` : ''}period`;
  const kind = keyKindOf(label);
  if (kind === 'dgt') return `${keyName(label)}: ${per}, in $/M${NBSP}dTok, from the primary trades of every series under this key.`;
  if (kind === 'slice') return `Commitment slices: ${per}, per $1${NBSP}face, from the settled desk slices of its instrument.`;
  return undefined;
}

/** The key page's header: the breadcrumb, the key decoded as the h1, what its value is and, on the right, the edition line. */
function KeyHeader({ label }: { readonly label: string }) {
  const protocol = useProtocol();
  const n = keyLabelName(label);
  // a DGT key by its name, in the words of its series (DESIGN §6.10); the code decoded in a disclosure under it
  const title = n ? (
    <div className="min-w-0">
      <h1 className="flex flex-wrap items-center gap-x-4 gap-y-2 type-display text-h1 text-fg">
        <SeriesMark grade={Number(label.slice(5, 6))} size={52} />
        <span>
          {n.sky}
          <span className="text-fg-2">{` · ${n.place}`}</span>
        </span>
      </h1>
      <p className="mt-2 text-ui text-fg-2">
        <span className="font-medium text-fg">{n.grade}</span>
        {` · ${n.privacy} · every ${n.sky} series in ${n.place}`}
      </p>
      <details className="group mt-2 min-w-0">
        <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 text-caption text-fg-3 hover:text-fg [&::-webkit-details-marker]:hidden">
          <span>Index key</span>
          <span className="font-mono text-fg-2">{label}</span>
          <Chevron className="shrink-0 transition-transform duration-200 ease-atlas group-open:rotate-180" />
        </summary>
        <div className="mt-3 min-w-0">
          <KeyDecoder ticker={label} as="p" size="md" />
        </div>
      </details>
    </div>
  ) : (
    <KeyDecoder ticker={label} as="h1" size="md" />
  );
  return (
    <PageHeader
      crumbs={[{ to: '/index', label: 'Index' }]}
      kicker={n ? n.title : label}
      ownHeading
      title={title}
      lede={keyLede(label, protocol.deployment?.params.indexPeriod)}
      aside={<EditionLine />}
    />
  );
}

/** The figures every part of the key page states the same way. */
function keyFacts(d: KeyDetail) {
  const latest = d.history[d.history.length - 1];
  return {
    latest,
    unit: valueUnitOf(d.kind),
    suffix: valueSuffixOf(d.kind),
    fmt: (v: bigint) => indexValueText(d.kind, v),
    h: indexHeadline({ official: d.official, latest: latest ?? null, publishedCount: d.publishedCount, periodLength: d.periodLength, now: d.head.timestamp }),
    current: periodBounds(d.provisional.period, d.periodLength),
  };
}

/** The key's figures under its title: the official value, the latest period and the running one; or why they cannot be read. */
function KeyFigures({ label }: { readonly label: string }) {
  const protocol = useDeployed();
  const query = useKeyDetail(protocol, label);
  if (query.isError) {
    if (query.error instanceof IndexKeyNotFoundError) {
      return (
        <Empty label="No such key">
          {isMalformedKeyLabel(label)
            ? `${label} does not name an index key: a key reads like DGT.G1.USE.D2.`
            : `The index on chain ${protocol.chainId} has no key ${label}: a key appears with its first print.`}{' '}
          <BackLink to="/index">All keys</BackLink>
        </Empty>
      );
    }
    return <ErrorState label="Could not read the key" error={query.error} onRetry={() => void query.refetch()} />;
  }
  const d = query.data;
  if (!d) return <Reading chainId={protocol.chainId} />;
  const { latest, suffix, fmt, h, current } = keyFacts(d);
  return (
    <StatStrip lead label="Key figures">
      <Stat
        label="Official value"
        size="xl"
        value={h.official ? fmt(h.official.value) : null}
        unit={suffix}
        tone="transacted"
        missing="no official value yet"
        note={
          h.official ? (
            <span className="flex flex-col gap-1">
              <span>
                <EditionText parts={[`period ${h.official.period.text}`, endedText(h.official.age)]} />
              </span>
              <StatSource published={publishedText(h.official.publishedAt, h.official.period.end)} n={h.official.n} />
            </span>
          ) : (
            `${h.none?.title ?? 'No official value yet'}: ${h.none?.detail ?? ''}`
          )
        }
      />
      <Stat
        label="Latest period"
        size="m"
        value={h.latest && h.latest.value > 0n ? fmt(h.latest.value) : null}
        unit={suffix}
        tone="transacted"
        missing={h.latest ? 'the latest period published no value' : 'no period published yet'}
        note={
          h.latest ? (
            <span className="flex flex-col gap-1">
              <span className="whitespace-nowrap">{h.latest.period.text}</span>
              {/* the flags' words may wrap in a narrow cell: no flag runs over the rule into the next cell */}
              <FlagDots flags={h.latest.flags} point={h.latest} wrap className="text-caption" />
              {latest ? <StatSource published={publishedText(latest.publishedAt, h.latest.period.end)} n={latest.n} /> : null}
            </span>
          ) : undefined
        }
      />
      <Stat
        label="This period so far"
        size="m"
        value={d.provisional.vwap > 0n ? fmt(d.provisional.vwap) : null}
        unit={suffix}
        tone="transacted"
        missing="no print this period"
        note={
          <span className="flex flex-col gap-1">
            <span>
              <EditionText parts={[`ends ${timeCell(current.end)} UTC`, plural(d.provisional.pairs, 'pair')]} />
            </span>
            <StatSource n={d.provisional.n} />
          </span>
        }
      />
    </StatStrip>
  );
}

/**
 * The key page's sheets, beside the gate: they render only once the key has been read on a live
 * deployment (the gate shows the notice otherwise, under the title), each a direct child of the page so
 * the sheet rhythm holds.
 */
function KeySheets({ label }: { readonly label: string }) {
  const protocol = useProtocol();
  if (protocol.status !== 'deployed') return null;
  return (
    <DeployedContext.Provider value={protocol}>
      <KeySheetsRead label={label} />
    </DeployedContext.Provider>
  );
}

function KeySheetsRead({ label }: { readonly label: string }) {
  const protocol = useDeployed();
  const live = useLiveness(protocol);
  const names = useNames(protocol);
  const query = useKeyDetail(protocol, label);
  if ((live.data && live.data.state !== 'ok') || query.isError || !query.data) return null;
  return <KeyDetailSheets detail={query.data} names={names} />;
}

/** A column head with its unit: "Value · $/M dTok", on one line from 1280 px, the unit going under the name where the table is tight. */
function HeadUnit({ name, unit }: { readonly name: string; readonly unit: string }) {
  return (
    <span className="whitespace-normal xl:whitespace-nowrap">
      {name}
      {NBSP}· <span className="whitespace-nowrap">{unit}</span>
    </span>
  );
}

function KeyDetailSheets({ detail: d, names }: { readonly detail: KeyDetail; readonly names: ReadonlyMap<string, string> }) {
  const protocol = useDeployed();
  const { unit, suffix, fmt } = keyFacts(d);
  const withValue = d.history.filter((h) => h.value > 0n);
  const carried = withValue.filter((h) => (h.flags & IndexFlag.CARRIED) !== 0).length;
  const first = withValue[0];
  const last = withValue[withValue.length - 1];
  const rows = historyRows([...d.history].reverse());
  const bounds = (p: bigint) => periodBounds(p, d.periodLength);
  const span = (p: IndexPointData) => periodRef(p.period, d.periodLength).text.replace(/ UTC$/, '');
  // the chart starts at the key's first value: the periods before it only say there was none yet
  const allSteps = historySteps(d.history, d.periodLength);
  const steps = allSteps.slice(Math.max(0, allSteps.findIndex((x) => x.value !== null)));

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
            {timeCell(bounds(r.first.period).start)}–{timeCell(bounds(r.last.period).end)}
            <span className="block text-caption text-fg-3">{plural(r.count, 'period')} without trades</span>
          </span>
        ),
    },
    {
      key: 'value',
      header: <HeadUnit name="Value" unit={unit} />,
      label: 'Value',
      align: 'right',
      render: (r) => (pointOf(r).value > 0n ? <span className="font-semibold text-fg">{fmt(pointOf(r).value)}</span> : <Missing why="no official value yet" />),
    },
    {
      key: 'vwap',
      header: <HeadUnit name="VWAP" unit={unit} />,
      label: 'VWAP',
      align: 'right',
      render: (r) => (pointOf(r).vwap > 0n ? fmt(pointOf(r).vwap) : <Missing why="no arm's-length print" />),
    },
    { key: 'n', header: 'n', align: 'right', render: (r) => countText(pointOf(r).n) },
    { key: 'pairs', header: 'Pairs', align: 'right', render: (r) => countText(pointOf(r).pairs) },
    { key: 'volume', header: 'Volume', align: 'right', render: (r) => <span className="whitespace-nowrap">{indexVolumeText(d.kind, pointOf(r).volume)}</span> },
    { key: 'flags', header: 'Flags', block: true, render: (r) => <FlagDots flags={pointOf(r).flags} point={pointOf(r)} className="text-caption" /> },
    { key: 'published', header: 'Published (UTC)', label: 'Published', align: 'right', hidePhone: true, render: (r) => <span className="whitespace-nowrap">{timeCell(pointOf(r).publishedAt)}</span> },
  ];

  const excludedColumns: Column<ExcludedPrint>[] = [
    { key: 'time', header: 'Time (UTC)', label: 'Time', nowrap: true, primary: true, render: (e) => timeCell(e.timestamp) },
    { key: 'price', header: <HeadUnit name="Price" unit={unit} />, label: 'Price', align: 'right', render: (e) => fmt(e.price) },
    { key: 'buyer', header: 'Buyer', render: (e) => <Account address={e.buyer} name={nameOf(names, protocol.chainId, e.buyer)} /> },
    { key: 'seller', header: 'Seller', render: (e) => <Account address={e.seller} name={nameOf(names, protocol.chainId, e.seller)} /> },
    { key: 'reason', header: 'Reason', mono: true, render: (e) => <Code>{e.reason}</Code> },
  ];

  return (
    <>
      <section aria-labelledby="hist-head">
        <SheetHeader
          sheet={1}
          label="Published"
          id="hist-head"
          title="History"
          dek={
            withValue.length > 0
              ? `${plural(d.history.length, 'published point')} shown: ${countText(withValue.length - carried)} sufficient, ${countText(carried)} carried, ${countText(d.history.length - withValue.length)} without a value. Runs of empty periods fold into one row.`
              : 'No published point has a value yet. The keeper publishes each period once it has ended.'
          }
        />
        <div className="mt-8 flex min-w-0 flex-col gap-10">
          {withValue.length > 1 ? (
            // a price history is an instrument: it sits in a night panel, like the board and the series chart
            <div className={cx(NIGHT_PANEL, 'min-w-0 p-5 md:p-6')}>
              <Figure
                label="Index history"
                title={first && last ? `${fmt(last.value)} ${suffix} now, from ${fmt(first.value)} on ${timeCell(periodBounds(first.period, d.periodLength).start)} UTC` : 'Published values'}
                caption="One step per period: each published value holds until the next period. Dashed steps were carried forward from an insufficient period; gaps had no official value yet. The dot is the latest point."
                provenance={<EditionText parts={[...provenanceParts({ chainId: protocol.chainId, block: d.head.number, at: d.head.timestamp }), plural(withValue.length, 'value'), unit]} />}
              >
                <StepLine
                  points={steps}
                  unit={suffix}
                  valueText={(v) => fmt(BigInt(Math.round(v)))}
                  timeText={(t) => timeText(BigInt(t))}
                  height={220}
                  label={`${d.label} history`}
                />
              </Figure>
            </div>
          ) : null}
          {/* Published steps out below 1024 px, so the table fits its box beside the flags. */}
          <div className={SECONDARY_FROM_LG}>
            <DataTable
              label="Published points"
              mobile="scroll"
              columns={historyColumns}
              rows={rows}
              rowKey={(r) => (r.kind === 'point' ? String(r.point.period) : `${r.first.period}-${r.last.period}`)}
              empty={<Empty label="No published point yet">The keeper publishes each period once it has ended.</Empty>}
              caption={
                <EditionText
                  parts={provenanceParts({
                    chainId: protocol.chainId,
                    block: d.head.number,
                    at: d.head.timestamp,
                    n: [d.history.length, `of ${countText(d.publishedCount)} points`],
                    extra: ['newest first', `values ${unit}`],
                  })}
                />
              }
            />
          </div>
        </div>
      </section>

      <section aria-labelledby="prov-key-head">
        <SheetHeader
          sheet={2}
          label="Running"
          id="prov-key-head"
          title="Current period · provisional"
          dek={`Period ${String(d.provisional.period)}, ${whole(periodRef(d.provisional.period, d.periodLength).text)}: what this key would publish if the period ended now.`}
        />
        <div className="mt-8 grid min-w-0 grid-cols-1 lg:grid-cols-12">
          <Kv
            className="lg:col-span-8"
            label="Current period"
            rows={[
              { term: 'n · pairs', value: `${countText(d.provisional.n)} · ${countText(d.provisional.pairs)}` },
              { term: 'Volume', value: indexVolumeText(d.kind, d.provisional.volume) },
              {
                term: 'VWAP so far',
                value: d.provisional.vwap > 0n ? `${fmt(d.provisional.vwap)} ${suffix}` : <Missing why="no arm's-length print this period" />,
              },
              {
                term: 'Flags if published now',
                value: <FlagDots flags={d.provisional.flags} point={d.official ? { value: d.official.value, vwap: d.provisional.vwap } : undefined} />,
              },
            ]}
          />
        </div>
      </section>

      <section aria-labelledby="excl-head">
        <SheetHeader
          sheet={3}
          label="Exclusions"
          id="excl-head"
          title="Excluded prints"
          dek="Related entities: a print between two wallets of the same entity id is logged as PrintExcluded and counts toward nothing."
        />
        <div className="mt-8">
          <DataTable
            label="Excluded prints"
            columns={excludedColumns}
            rows={d.excluded}
            rowKey={(e) => `${e.transactionHash}-${e.price}-${e.buyer}`}
            empty={<Empty label="None excluded">Every print under this key so far was between unrelated entities.</Empty>}
            caption={<EditionText parts={provenanceParts({ chainId: protocol.chainId, block: d.head.number, n: [d.excluded.length, noun(d.excluded.length, 'excluded print')], extra: [`values ${unit}`] })} />}
          />
        </div>
      </section>

      <section aria-labelledby="feed-head">
        <SheetHeader
          sheet={4}
          label="IndexFeed"
          id="feed-head"
          title="Feed"
          dek="The key's IndexFeed answers Chainlink's AggregatorV3Interface, so a contract reads the official value the way it reads any price feed."
        />
        <div className="mt-8 grid min-w-0 grid-cols-1 gap-10 lg:grid-cols-12">
          <Kv
            className="lg:col-span-9 2xl:col-span-8"
            label="Feed"
            rows={[
              {
                term: 'Index key (bytes32)',
                value: <CopyValue value={d.key} what={`${d.label} key id`} />,
              },
              d.feed
                ? {
                    term: 'Address',
                    value: <AddressValue value={d.feed.address} what={`${d.label} feed address`} href={explorerUrl(protocol.chainId, 'address', d.feed.address, protocol.explorer)} />,
                  }
                : null,
              d.feed ? { term: 'description()', value: <Code>{d.feed.description}</Code> } : null,
              d.feed ? { term: 'decimals()', value: d.feed.decimals } : null,
              d.feed
                ? {
                    term: 'latestRoundData()',
                    value: d.feed.latest ? (
                      <span>
                        <span className="whitespace-nowrap">
                          round <Code>{String(d.feed.latest.roundId)}</Code> ·
                        </span>{' '}
                        <span className="whitespace-nowrap">
                          answer <span className="font-semibold">{fmt(d.feed.latest.answer)}</span> ·
                        </span>{' '}
                        <span className="whitespace-nowrap">updated {timeText(d.feed.latest.updatedAt)}</span>
                      </span>
                    ) : (
                      <span className="text-fg-2">reverts NoData(): no official value yet</span>
                    ),
                  }
                : null,
            ]}
          />
          <div className="min-w-0 lg:col-span-12">
            {d.feed ? (
              <FeedSnippet feed={d.feed.address} label={d.label} periodLength={d.periodLength} />
            ) : (
              <Empty label="No feed for this key">
                The deployment has no IndexFeed for {d.label}. A contract reads its official value from <Code>ComputePriceIndex.keyInfo(key)</Code> with the key above.{' '}
                <BackLink to="/index">All feeds</BackLink>
              </Empty>
            )}
          </div>
        </div>
      </section>
    </>
  );
}
