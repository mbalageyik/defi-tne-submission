/**
 * The keys of the Compute Price Index as a night instrument (docs/DESIGN.md §3.3 IndexBoard `wide`, §4.4):
 * one row per key with its official value (the VWAP of its last sufficient period, carried until the next
 * one) and the change against the official value before it, the period, age, n, pairs and volume behind
 * it, the latest published period's flags as StatusDots, the recent periods as a step line (with the
 * running period as a live mark after it while it has prints) over the count of published points. Each
 * key links to its page by its label. From 1024 px a table; below, each row is a block (one DOM for every
 * width). The running period's provisional figures are a table of their own.
 */
import type { ReactNode } from 'react';
import type { Hex } from 'viem';
import { keyLabelName } from '@tne/sdk';
import { keyHref } from '../../lib/routes.js';
import { clockText, countText, durationText, noun, timeCell, timeText } from '../../lib/format.js';
import { indexHeadline, periodRef, type IndexHeadline } from '../../lib/headline.js';
import {
  historySteps,
  indexValueText,
  indexVolumeShort,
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
import { Tri } from '../atlas/icons.js';
import { StatusDot } from '../atlas/StatusDot.js';
import { StepLine } from '../atlas/StepLine.js';
import { NBSP } from '../atlas/tokens.js';
import { DataTable, type Column } from '../DataTable.js';
import { EditionText, provenanceParts } from '../network/Kv.js';
import { Empty } from '../States.js';
import { Missing } from '../Value.js';
import { FlagDots, FlagSummary } from './Flags.js';
import { KeyLink } from './KeyLink.js';

export { keyHref };

type KeyLine = IndexKeyRow & { readonly headline: IndexHeadline };

/** Whether a key's latest point holds an official value of its own period, carries one, or there is none. */
export type KeyStatus = 'sufficient' | 'carried' | 'none';

export function keyStatus(h: IndexHeadline): KeyStatus {
  if (!h.official) return 'none';
  return h.latest?.isOfficial ? 'sufficient' : 'carried';
}

/** How long ago a period ended, as words under it ("ended 2 h 3 min ago"; age from lib/headline.ts). */
export const endedText = (age: string): string => (age === 'now' ? 'just ended' : `ended ${age}`);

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

/** A head: one line from 1280 px (a wide flag cell never folds it); below, where every column is tight, it may take two. */
const TH = 'px-1.5 py-1.5 type-label font-medium text-fg-3 xl:whitespace-nowrap xl:px-3 xl:py-2';
/** A body cell: a padded table cell from 1024 px, a grid item of the row's block below. */
const TD = 'px-1.5 py-2 align-top text-ui text-fg-2 xl:px-3 max-lg:p-0';
/** The label a cell carries in the block layout (the table head names it from 1024 px). */
const CellLabel = ({ children }: { readonly children: ReactNode }) => <span className="mb-0.5 block type-label text-fg-3 lg:hidden">{children}</span>;

/**
 * A key's name in words ("G2 Workhorse · EU West · D2 ZDR"): each part kept whole ("D2 ZDR" never splits),
 * the line breaking only after a separator.
 */
function NameParts({ name }: { readonly name: string }) {
  return <EditionText parts={name.split(' · ')} />;
}

/** Under a key's name: its rulebook grade and data terms ("G1 Frontier · Zero retention"); a slice key's own words. */
export function keySub(label: string): string {
  const n = keyLabelName(label);
  if (n) return `${n.grade} · ${n.privacy}`;
  return label.startsWith('SLICE.') ? 'Commitment Desk · per $1 face' : keyName(label);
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
  // Live is a data state (docs/DESIGN.md §2.2.1): the running period has an arm's-length print, and the
  // chain is not a recording. Its value so far is drawn as its own mark after the published line.
  const running = (r: KeyLine): { readonly value: number } | undefined => (!recorded && r.provisional.n > 0 && r.provisional.vwap > 0n ? { value: Number(r.provisional.vwap) } : undefined);
  const anyNone = rows.some((r) => keyStatus(r.headline) === 'none');
  const anyLive = rows.some((r) => running(r) !== undefined);
  const anyChange = rows.some((r) => r.headline.official !== null);
  const historyWhy = historyError ? 'could not read the recent points' : 'reading the chain';
  const none = (r: KeyLine) => <Missing why={r.headline.none?.detail ?? 'no official value yet'} />;

  return (
    <div className="min-w-0">
      <div className={cx(NIGHT_PANEL, 'min-w-0')}>
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 border-b border-rule px-4 py-2">
          {/* one line from 1024 px, the chain time beside it: the board's rows reach the first screen */}
          <p className="min-w-0 max-w-none text-pretty text-caption text-fg-3">
            <span className="mr-3 type-label text-fg">Compute Price Index</span>{' '}
            <span>
              Official value: the VWAP of a key&apos;s last sufficient{' '}
              <span className="whitespace-nowrap">{durationText(view.periodLength).replace(/ /g, NBSP)} period,</span> carried until the next
            </span>
          </p>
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
                <th scope="col" className={cx(TH, 'text-right')}>
                  Volume
                </th>
                <th scope="col" className={TH}>
                  Latest period (UTC)
                </th>
                <th scope="col" className={cx(TH, 'pr-4')}>
                  Recent periods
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
                    <th scope="row" className="py-2 pl-4 pr-1.5 text-left align-top font-normal xl:pr-3 max-lg:p-0 max-md:col-span-4 md:max-lg:col-span-8">
                      {/* the mark sits on the key's line: centred on the 44 px link on phones and touch screens */}
                      <span className="flex min-w-0 items-start gap-2 max-md:items-center pointer-coarse:items-center">
                        <KeyMark status={status} className="mt-1.5 max-md:mt-0 pointer-coarse:mt-0" />
                        <KeyLink label={r.label} whole />
                      </span>
                      <span className="mt-0.5 block pl-3.5 text-caption text-fg-3 max-md:mt-0 pointer-coarse:mt-0">
                        <NameParts name={keySub(r.label)} />
                      </span>
                    </th>
                    <td className={cx(TD, 'text-right max-md:col-span-2 md:max-lg:col-span-4')}>
                      {o ? (
                        // the unit beside the value from 1024 px (a slice key's longer unit from 1280 px), so a row
                        // keeps to two lines; on phones it goes under the value, whole
                        <span className={r.kind === 'slice' ? 'xl:whitespace-nowrap' : 'lg:whitespace-nowrap'}>
                          <span className="type-figure text-fig-m text-fg">{indexValueText(r.kind, o.value)}</span>{' '}
                          <span className="whitespace-nowrap text-caption text-fg-3 max-md:block">{valueSuffixOf(r.kind)}</span>
                        </span>
                      ) : (
                        <span className="text-fg-3" title={r.headline.none?.detail}>
                          none yet
                        </span>
                      )}
                      {o ? (
                        <span className="mt-0.5 flex justify-end">
                          <Delta value={change} size="sm" missing={recent ? 'no earlier official value in the recent periods' : historyWhy} />
                        </span>
                      ) : null}
                    </td>
                    <td className={cx(TD, 'max-md:col-span-6 md:max-lg:col-span-4')}>
                      <CellLabel>Official period (UTC)</CellLabel>
                      {o ? (
                        <>
                          <span className="whitespace-nowrap text-fg">{o.period.text.replace(/ UTC$/, '')}</span>
                          <span className="block whitespace-nowrap text-caption text-fg-3">{endedText(o.age)}</span>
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
                    <td className={cx(TD, 'text-right tabular-nums max-lg:text-left max-md:col-span-2 md:max-lg:col-span-4 md:whitespace-nowrap')}>
                      <CellLabel>Volume</CellLabel>
                      {o ? <span title={indexVolumeText(r.kind, o.volume)}>{indexVolumeShort(r.kind, o.volume)}</span> : none(r)}
                    </td>
                    <td className={cx(TD, 'max-lg:col-span-6')}>
                      <CellLabel>Latest period (UTC)</CellLabel>
                      {r.headline.latest ? (
                        <>
                          <span className="block whitespace-nowrap text-caption text-fg-3">{r.headline.latest.isOfficial ? 'the official period' : r.headline.latest.period.text.replace(/ UTC$/, '')}</span>
                          {/* one line: failed sufficiency tests fold into one caution dot (the key page lists each) */}
                          <FlagSummary flags={r.headline.latest.flags} point={r.headline.latest} outlierBandBps={view.thresholds.outlierBandBps} className="mt-1 text-caption text-fg-2" />
                        </>
                      ) : (
                        <Missing why="no published point yet" />
                      )}
                    </td>
                    <td className={cx(TD, 'pr-4 max-lg:col-span-6 max-lg:pr-0')}>
                      <CellLabel>Recent periods</CellLabel>
                      {steps.some((s) => s.value !== null) ? (
                        <StepLine
                          spark
                          sparkWidth={96}
                          height={24}
                          points={steps}
                          unit={valueSuffixOf(r.kind)}
                          valueText={fmt}
                          timeText={(t) => timeText(BigInt(t))}
                          running={running(r)}
                          label={`${r.label}, last ${countText(steps.length)} periods`}
                        />
                      ) : recent ? (
                        <Missing why="no official value in the recent periods" />
                      ) : (
                        <Missing why={historyWhy} />
                      )}
                      <span className="mt-1 block whitespace-nowrap text-caption text-fg-3">{countText(r.publishedCount)} published</span>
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
          {anyChange ? (
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className="inline-flex items-center gap-0.5">
                <Tri dir="up" className="text-up" />
                <Tri dir="down" className="text-down" />
              </span>
              Change from the key&apos;s previous official value
            </span>
          ) : null}
          {anyLive ? (
            <span className="inline-flex items-center gap-1.5">
              <svg width={20} height={8} viewBox="0 0 20 8" aria-hidden="true" focusable="false" className="block shrink-0">
                <line x1={0} x2={8} y1={4} y2={4} stroke="var(--a-fg-3)" strokeWidth={1.25} />
                <circle cx={8} cy={4} r={2.25} fill="var(--a-fg)" />
                <circle cx={16} cy={4} r={2.25} fill="var(--a-live-mark)" />
              </svg>
              After the line: this period so far, not yet published
            </span>
          ) : null}
        </div>
      </div>
      <Provenance className="mt-3">
        <EditionText
          parts={provenanceParts({
            chainId: protocol.chainId,
            block: view.head.number,
            at: view.head.timestamp,
            n: [view.rows.length, noun(view.rows.length, 'key')],
            extra: [`period ${countText(view.periodLength)} s`],
          })}
        />
      </Provenance>
    </div>
  );
}

export function ProvisionalTable({ protocol, view }: { readonly protocol: DeployedProtocol; readonly view: IndexKeysView }) {
  const current = periodRef(view.currentPeriod, view.periodLength);
  const columns: Column<IndexKeyRow>[] = [
    {
      key: 'key',
      header: 'Key',
      nowrap: true,
      primary: true,
      render: (r) => <KeyLink label={r.label} whole />,
    },
    // the heads of these narrow figure columns may fold onto two lines where the table is tight (below 1280 px)
    { key: 'n', header: <HeadFold>{`n so${NBSP}far`}</HeadFold>, label: 'n', align: 'right', render: (r) => countText(r.provisional.n) },
    { key: 'pairs', header: 'Pairs', align: 'right', render: (r) => countText(r.provisional.pairs) },
    { key: 'volume', header: 'Volume', align: 'right', render: (r) => indexVolumeText(r.kind, r.provisional.volume) },
    {
      key: 'vwap',
      header: <HeadFold>{`VWAP so${NBSP}far`}</HeadFold>,
      label: 'VWAP so far',
      align: 'right',
      render: (r) =>
        r.provisional.vwap > 0n ? (
          <span>
            <span className="whitespace-nowrap font-semibold text-fg">{indexValueText(r.kind, r.provisional.vwap)}</span>{' '}
            {/* under the value below 1024 px, so the column stays narrow beside the flags */}
            <span className="whitespace-nowrap text-caption text-fg-3 max-lg:block">{valueSuffixOf(r.kind)}</span>
          </span>
        ) : (
          <Missing why="no arm's-length print this period" />
        ),
    },
    {
      key: 'flags',
      header: <HeadFold>{`Flags if published${NBSP}now`}</HeadFold>,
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
    // The secondary column (Last print) steps out below 1024 px, so the keys stay whole beside the flags.
    <div className={SECONDARY_FROM_LG}>
      <DataTable
        label="Current period, provisional"
        mobile="stack2"
        columns={columns}
        rows={view.rows}
        rowKey={(r) => r.key}
        empty={<Empty label="No keys yet">A key appears with its first print: a primary trade of a series, or a settled desk slice.</Empty>}
        caption={
          <EditionText
            parts={provenanceParts({
              chainId: protocol.chainId,
              block: view.head.number,
              at: view.head.timestamp,
              n: [view.rows.length, noun(view.rows.length, 'key')],
              extra: [`period ${view.currentPeriod}: ${current.text}`, 'provisional: not published'],
            })}
          />
        }
      />
    </div>
  );
}

/**
 * On a wrapper of a DataTable: the columns marked `hidePhone` (hidden below 640 px by the table itself)
 * also step out below 1024 px, where the table layout is too narrow for them beside a column of flags.
 */
export const SECONDARY_FROM_LG = 'min-w-0 max-lg:[&_[data-hide-phone]]:hidden';

/** A column head that may fold onto two lines (a right-aligned head stays on one line otherwise). */
function HeadFold({ children }: { readonly children: string }) {
  return <span className="whitespace-normal xl:whitespace-nowrap">{children}</span>;
}

/** The sum of the running period's arm's-length prints over every key. */
export const printsSoFar = (view: IndexKeysView): number => view.rows.reduce((s, r) => s + r.provisional.n, 0);

