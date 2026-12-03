/**
 * The keys of the Compute Price Index as a night instrument (docs/DESIGN.md §3.3 IndexBoard `wide`, §4.4):
 * one row per key with its official value (the VWAP of its last sufficient period, carried until the next
 * one) and the change against the value before it, the period, age, n, pairs and volume behind it, the
 * latest published period's flags as StatusDots, the last 24 periods as a step line, and the count of
 * published points. Each key links to its page by its label. From 1024 px a table; below, each row is a
 * block (one DOM for every width). The running period's provisional figures are a table of their own.
 */
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { Hex } from 'viem';
import { periodBounds } from '@tne/sdk';
import { keyHref } from '../../lib/routes.js';
import { clockText, countText, durationText, noun, provenanceText, timeCell, timeText } from '../../lib/format.js';
import { indexHeadline, type IndexHeadline } from '../../lib/headline.js';
import {
  BOARD_HISTORY,
  historySteps,
  indexValueText,
  indexVolumeText,
  keyName,
  officialChange,
  valueSuffixOf,
  type IndexKeyRow,
  type IndexKeysView,
} from '../../lib/indexData.js';
import type { IndexPointData } from '../../lib/market.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { isSnapshotChain } from '../../lib/snapshot.js';
import { cx, NIGHT_PANEL } from '../atlas/classes.js';
import { Delta } from '../atlas/Delta.js';
import { Provenance } from '../atlas/Figure.js';
import { KeyText } from '../atlas/KeyDecoder.js';
import { StatusDot } from '../atlas/StatusDot.js';
import { StepLine } from '../atlas/StepLine.js';
import { DataTable, type Column } from '../DataTable.js';
import { Empty } from '../States.js';
import { Missing } from '../Value.js';
import { FlagDots } from './Flags.js';

export { keyHref };

type KeyLine = IndexKeyRow & { readonly headline: IndexHeadline };

/** Whether a key's latest point holds an official value of its own period, carries one, or there is none. */
export type KeyStatus = 'sufficient' | 'carried' | 'none';

export function keyStatus(h: IndexHeadline): KeyStatus {
  if (!h.official) return 'none';
  return h.latest?.isOfficial ? 'sufficient' : 'carried';
}

/** The mark before a key: filled for an official value of the latest period, hollow when carried, dashed when there is none. */
function KeyMark({ status, className }: { readonly status: KeyStatus; readonly className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cx(
        'inline-block size-1.5 shrink-0 rounded-full',
        status === 'sufficient' ? 'bg-fg' : status === 'carried' ? 'border border-fg' : 'border border-dashed border-fg-3',
        className,
      )}
    />
  );
}

const TH = 'px-3 py-2.5 type-label font-medium text-fg-3';
/** A body cell: a padded table cell from 1024 px, a grid item of the row's block below. */
const TD = 'px-3 py-3 align-top text-ui text-fg-2 max-lg:p-0';
/** The label a cell carries in the block layout (the table head names it from 1024 px). */
const CellLabel = ({ children }: { readonly children: ReactNode }) => <span className="mb-0.5 block type-label text-fg-3 lg:hidden">{children}</span>;

/** A key's name in words, its parts kept whole ("D2 ZDR" never splits), the line breaking only after a separator. */
function NameParts({ name }: { readonly name: string }) {
  const parts = name.split(' · ');
  return (
    <>
      {parts.map((p, i) => (
        <span key={i}>
          <span className="whitespace-nowrap">
            {p}
            {i < parts.length - 1 ? ' ·' : ''}
          </span>
          {i < parts.length - 1 ? ' ' : ''}
        </span>
      ))}
    </>
  );
}

export interface KeysTableProps {
  readonly protocol: DeployedProtocol;
  readonly view: IndexKeysView;
  /** The recent published points of each key (the step lines and changes); undefined while they are read. */
  readonly histories?: ReadonlyMap<Hex, readonly IndexPointData[]> | undefined;
  /** Why the recent points could not be read. */
  readonly historyError?: unknown;
}

export function KeysTable({ protocol, view, histories, historyError }: KeysTableProps) {
  const recorded = isSnapshotChain(protocol.chainId);
  const rows: KeyLine[] = view.rows.map((r) => ({
    ...r,
    headline: indexHeadline({ official: r.official, latest: r.latest, publishedCount: r.publishedCount, periodLength: view.periodLength, now: view.head.timestamp }),
  }));
  const live = (r: KeyLine): boolean => !recorded && r.provisional.n > 0;
  const anyNone = rows.some((r) => keyStatus(r.headline) === 'none');
  const anyLive = rows.some(live);
  const historyWhy = historyError ? 'could not read the recent points' : 'reading the chain';
  const none = (r: KeyLine) => <Missing why={r.headline.none?.detail ?? 'no official value yet'} />;

  return (
    <div className="min-w-0">
      <div className={cx(NIGHT_PANEL, 'min-w-0')}>
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 border-b border-rule px-4 py-3">
          <div className="min-w-0">
            <p className="type-label text-fg">Compute Price Index</p>
            <p className="mt-1 text-caption text-fg-3">
              Official values · one per {durationText(view.periodLength)} period · {countText(view.rows.length)} {noun(view.rows.length, 'key')}
            </p>
          </div>
          <StatusDot
            tone={recorded ? 'ink' : 'live'}
            pulse={!recorded}
            title={recorded ? 'chain time of the recording' : 'chain time of the latest read'}
            label={<span className="font-mono text-label text-fg-2">{recorded ? `${clockText(view.head.timestamp)} · recorded` : clockText(view.head.timestamp)}</span>}
          />
        </div>
        {rows.length === 0 ? (
          <div className="p-4">
            <Empty label="No keys yet">A key appears with its first print: a primary trade of a series, or a settled desk slice.</Empty>
          </div>
        ) : (
          <table aria-label="Index keys" className="w-full border-collapse text-left">
            <thead className="max-lg:sr-only">
              <tr className="border-b border-rule">
                <th scope="col" className={cx(TH, 'pl-4')}>
                  Key
                </th>
                <th scope="col" className={cx(TH, 'text-right')}>
                  Official value
                </th>
                <th scope="col" className={TH}>
                  Official period (UTC)
                </th>
                <th scope="col" className={cx(TH, 'text-right')}>
                  n
                </th>
                <th scope="col" className={cx(TH, 'text-right')}>
                  Pairs
                </th>
                <th scope="col" className={cx(TH, 'text-right lg:max-xl:hidden')}>
                  Volume
                </th>
                <th scope="col" className={TH}>
                  Latest period (UTC)
                </th>
                <th scope="col" className={cx(TH, 'lg:max-xl:hidden')}>
                  Last {BOARD_HISTORY} periods
                </th>
                <th scope="col" className={cx(TH, 'pr-4 text-right lg:max-2xl:hidden')}>
                  Published
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const status = keyStatus(r.headline);
                const o = r.headline.official;
                const recent = histories?.get(r.key);
                // the line starts at the first period with a value: those before it only say there was none yet
                const allSteps = recent ? historySteps(recent, view.periodLength) : [];
                const steps = allSteps.slice(Math.max(0, allSteps.findIndex((x) => x.value !== null)));
                const change = recent ? officialChange(r.official, recent) : null;
                const fmt = (v: number) => indexValueText(r.kind, BigInt(Math.round(v)));
                return (
                  <tr
                    key={r.key}
                    className="border-b border-rule last:border-b-0 max-lg:grid max-lg:gap-x-3 max-lg:gap-y-3 max-lg:px-4 max-lg:py-4 max-md:grid-cols-6 md:max-lg:grid-cols-12"
                  >
                    <th scope="row" className="py-3 pl-4 pr-3 text-left align-top font-normal max-lg:p-0 max-md:col-span-4 md:max-lg:col-span-8">
                      <span className="flex min-w-0 items-start gap-2">
                        <KeyMark status={status} className="mt-1.5" />
                        <span className="min-w-0">
                          <Link to={keyHref(r.label)} className="text-fg underline decoration-rule-2 underline-offset-4 hover:decoration-fg">
                            <KeyText text={r.label} />
                          </Link>
                          <span className="mt-0.5 block text-caption text-fg-3">
                            <NameParts name={keyName(r.label)} />
                          </span>
                        </span>
                      </span>
                    </th>
                    <td className={cx(TD, 'text-right max-md:col-span-2 md:max-lg:col-span-4')}>
                      {o ? (
                        <span className="lg:whitespace-nowrap">
                          <span className="type-figure text-fig-s text-fg">{indexValueText(r.kind, o.value)}</span>{' '}
                          <span className="whitespace-nowrap text-caption text-fg-3 max-lg:block">{valueSuffixOf(r.kind)}</span>
                        </span>
                      ) : (
                        <span className="text-fg-3" title={r.headline.none?.detail}>
                          none yet
                        </span>
                      )}
                      {o ? (
                        <span className="mt-1 flex justify-end">
                          <Delta value={change} size="sm" missing={recent ? 'no earlier value in the recent periods' : historyWhy} />
                        </span>
                      ) : null}
                    </td>
                    <td className={cx(TD, 'max-md:col-span-6 md:max-lg:col-span-4')}>
                      <CellLabel>Official period (UTC)</CellLabel>
                      {o ? (
                        <>
                          <span className="whitespace-nowrap text-fg">{o.period.text.replace(/ UTC$/, '')}</span>
                          <span className="block text-caption text-fg-3">{o.age}</span>
                        </>
                      ) : (
                        none(r)
                      )}
                    </td>
                    <td className={cx(TD, 'text-right tabular-nums max-lg:col-span-2 max-lg:text-left')}>
                      <CellLabel>n</CellLabel>
                      {o ? countText(o.n) : none(r)}
                    </td>
                    <td className={cx(TD, 'text-right tabular-nums max-lg:col-span-2 max-lg:text-left')}>
                      <CellLabel>Pairs</CellLabel>
                      {o ? countText(o.pairs) : none(r)}
                    </td>
                    <td className={cx(TD, 'whitespace-nowrap text-right tabular-nums lg:max-xl:hidden max-lg:text-left max-md:col-span-2 md:max-lg:col-span-4')}>
                      <CellLabel>Volume</CellLabel>
                      {o ? indexVolumeText(r.kind, o.volume) : none(r)}
                    </td>
                    <td className={cx(TD, 'max-lg:col-span-6')}>
                      <CellLabel>Latest period (UTC)</CellLabel>
                      {r.headline.latest ? (
                        <>
                          <span className="block text-caption text-fg-3">{r.headline.latest.isOfficial ? 'the official period' : r.headline.latest.period.text.replace(/ UTC$/, '')}</span>
                          <FlagDots flags={r.headline.latest.flags} point={r.headline.latest} outlierBandBps={view.thresholds.outlierBandBps} className="mt-1 text-caption text-fg-2" />
                        </>
                      ) : (
                        <Missing why="no published point yet" />
                      )}
                    </td>
                    <td className={cx(TD, 'lg:max-xl:hidden max-md:col-span-4 md:max-lg:col-span-4')}>
                      <CellLabel>Last {BOARD_HISTORY} periods</CellLabel>
                      {steps.some((s) => s.value !== null) ? (
                        <StepLine
                          spark
                          sparkWidth={96}
                          height={24}
                          points={steps}
                          unit={valueSuffixOf(r.kind)}
                          valueText={fmt}
                          timeText={(t) => timeText(BigInt(t))}
                          live={live(r)}
                          label={`${r.label}, last ${countText(steps.length)} periods`}
                        />
                      ) : recent ? (
                        <Missing why="no official value in the recent periods" />
                      ) : (
                        <Missing why={historyWhy} />
                      )}
                    </td>
                    <td className={cx(TD, 'pr-4 text-right tabular-nums lg:max-2xl:hidden max-lg:col-span-2 max-lg:pr-0 max-lg:text-left')}>
                      <CellLabel>Published</CellLabel>
                      {countText(r.publishedCount)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 border-t border-rule px-4 py-3 text-caption text-fg-2">
          <span className="inline-flex items-center gap-1.5">
            <KeyMark status="sufficient" />
            Official value of the latest period
          </span>
          <span className="inline-flex items-center gap-1.5">
            <KeyMark status="carried" />
            Carried forward
          </span>
          {anyNone ? (
            <span className="inline-flex items-center gap-1.5">
              <KeyMark status="none" />
              No official value yet
            </span>
          ) : null}
          {anyLive ? (
            <span className="inline-flex items-center gap-1.5 lg:max-xl:hidden">
              <svg width={20} height={8} viewBox="0 0 20 8" aria-hidden="true" focusable="false" className="block shrink-0">
                <line x1={0} x2={16} y1={4} y2={4} stroke="var(--a-fg-3)" strokeWidth={1.25} />
                <circle cx={16} cy={4} r={2.25} fill="var(--a-live-mark)" />
              </svg>
              Prints this period
            </span>
          ) : null}
        </div>
      </div>
      <Provenance className="mt-3">
        {provenanceText({
          chainId: protocol.chainId,
          block: view.head.number,
          at: view.head.timestamp,
          n: [view.rows.length, noun(view.rows.length, 'key')],
          extra: [`period ${countText(view.periodLength)} s`],
        })}
      </Provenance>
    </div>
  );
}

export function ProvisionalTable({ protocol, view }: { readonly protocol: DeployedProtocol; readonly view: IndexKeysView }) {
  const bounds = periodBounds(view.currentPeriod, view.periodLength);
  const columns: Column<IndexKeyRow>[] = [
    {
      key: 'key',
      header: 'Key',
      nowrap: true,
      primary: true,
      render: (r) => (
        <Link to={keyHref(r.label)} className="whitespace-nowrap text-fg underline decoration-rule-2 underline-offset-4 hover:decoration-fg">
          <KeyText text={r.label} />
        </Link>
      ),
    },
    { key: 'n', header: 'n so far', label: 'n', align: 'right', render: (r) => countText(r.provisional.n) },
    { key: 'pairs', header: 'Pairs', align: 'right', render: (r) => countText(r.provisional.pairs) },
    { key: 'volume', header: 'Volume', align: 'right', render: (r) => indexVolumeText(r.kind, r.provisional.volume) },
    {
      key: 'vwap',
      header: 'VWAP so far',
      align: 'right',
      render: (r) =>
        r.provisional.vwap > 0n ? (
          <span>
            <span className="whitespace-nowrap font-semibold text-fg">{indexValueText(r.kind, r.provisional.vwap)}</span>{' '}
            <span className="whitespace-nowrap text-caption text-fg-3">{valueSuffixOf(r.kind)}</span>
          </span>
        ) : (
          <Missing why="no arm's-length print this period" />
        ),
    },
    {
      key: 'flags',
      header: 'Flags if published now',
      label: 'Flags now',
      block: true,
      render: (r) => (
        <FlagDots flags={r.provisional.flags} point={r.official ? { value: r.official.value, vwap: r.provisional.vwap } : undefined} outlierBandBps={view.thresholds.outlierBandBps} className="text-caption" />
      ),
    },
    {
      key: 'last',
      header: 'Last print (UTC)',
      label: 'Last print',
      align: 'right',
      hidePhone: true,
      render: (r) => (r.lastPrint ? <span className="whitespace-nowrap">{timeCell(r.lastPrint.timestamp)}</span> : <Missing why="no arm's-length print yet" />),
    },
  ];
  return (
    <DataTable
      label="Current period, provisional"
      mobile="stack2"
      columns={columns}
      rows={view.rows}
      rowKey={(r) => r.key}
      empty={<Empty label="No keys yet">A key appears with its first print: a primary trade of a series, or a settled desk slice.</Empty>}
      caption={provenanceText({
        chainId: protocol.chainId,
        block: view.head.number,
        at: view.head.timestamp,
        n: [view.rows.length, noun(view.rows.length, 'key')],
        extra: [`period ${view.currentPeriod}: ${timeText(bounds.start)} to ${timeText(bounds.end)}`, 'provisional: not published'],
      })}
    />
  );
}

/** The sum of the running period's arm's-length prints over every key. */
export const printsSoFar = (view: IndexKeysView): number => view.rows.reduce((s, r) => s + r.provisional.n, 0);

