/**
 * Index keys (docs/DESIGN.md §9.7): every key with its latest published value (transacted tone, unit),
 * the end of that period, n, pairs, volume and flags; and the running period's provisional statistics.
 */
import { Link } from 'react-router-dom';
import { periodBounds } from '@tne/sdk';
import { indexFlagChips } from '../../lib/chips.js';
import { countText, provenanceText, timeCell, timeText } from '../../lib/format.js';
import { indexValueText, indexVolumeText, valueSuffixOf, type IndexKeyRow, type IndexKeysView } from '../../lib/indexData.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { DataTable, type Column } from '../DataTable.js';
import { Empty } from '../States.js';
import { ChipList } from '../StatusChip.js';
import { Missing } from '../Value.js';

export const keyHref = (label: string): string => `/index/${encodeURIComponent(label)}`;

export function KeysTable({ protocol, view }: { readonly protocol: DeployedProtocol; readonly view: IndexKeysView }) {
  const columns: Column<IndexKeyRow>[] = [
    { key: 'key', header: 'Key', mono: true, nowrap: true, primary: true, render: (r) => <Link to={keyHref(r.label)}>{r.label}</Link> },
    {
      key: 'value',
      header: 'Latest value',
      align: 'right',
      render: (r) =>
        r.latest && r.latest.value > 0n ? (
          <span className="num">
            <span className="tone-transacted">{indexValueText(r.kind, r.latest.value)}</span> <span className="faint">{valueSuffixOf(r.kind)}</span>
          </span>
        ) : (
          <Missing why={r.latest ? 'published without an official value yet' : 'no published point yet'} />
        ),
    },
    { key: 'end', header: 'Period end (UTC)', label: 'Period end', align: 'right', render: (r) => (r.periodEnd !== null ? timeCell(r.periodEnd) : <Missing why="no published point yet" />) },
    { key: 'n', header: 'n', align: 'right', render: (r) => (r.latest ? countText(r.latest.n) : <Missing why="no published point yet" />) },
    { key: 'pairs', header: 'Pairs', align: 'right', render: (r) => (r.latest ? countText(r.latest.pairs) : <Missing why="no published point yet" />) },
    { key: 'volume', header: 'Volume', align: 'right', hidePhone: true, render: (r) => (r.latest ? indexVolumeText(r.kind, r.latest.volume) : <Missing why="no published point yet" />) },
    { key: 'flags', header: 'Flags', block: true, render: (r) => (r.latest ? <ChipList chips={indexFlagChips(r.latest.flags)} /> : <Missing why="no published point yet" />) },
    { key: 'count', header: 'Published', align: 'right', hidePhone: true, render: (r) => countText(r.publishedCount) },
  ];
  return (
    <DataTable
      label="Index keys"
      columns={columns}
      rows={view.rows}
      rowKey={(r) => r.key}
      empty={<Empty label="No keys yet">A key appears with its first print: a primary trade of a series, or a settled desk slice.</Empty>}
      caption={provenanceText({
        chainId: protocol.chainId,
        block: view.head.number,
        at: view.head.timestamp,
        n: [view.rows.length, 'keys'],
        extra: ['values are official published points', `period ${countText(view.periodLength)} s`],
      })}
    />
  );
}

export function ProvisionalTable({ protocol, view }: { readonly protocol: DeployedProtocol; readonly view: IndexKeysView }) {
  const bounds = periodBounds(view.currentPeriod, view.periodLength);
  const columns: Column<IndexKeyRow>[] = [
    { key: 'key', header: 'Key', mono: true, nowrap: true, primary: true, render: (r) => <Link to={keyHref(r.label)}>{r.label}</Link> },
    { key: 'n', header: 'n so far', label: 'n', align: 'right', render: (r) => countText(r.provisional.n) },
    { key: 'pairs', header: 'Pairs', align: 'right', render: (r) => countText(r.provisional.pairs) },
    { key: 'volume', header: 'Volume', align: 'right', render: (r) => indexVolumeText(r.kind, r.provisional.volume) },
    {
      key: 'vwap',
      header: 'VWAP so far',
      align: 'right',
      render: (r) => (r.provisional.vwap > 0n ? <span className="num tone-transacted">{indexValueText(r.kind, r.provisional.vwap)}</span> : <Missing why="no arm's-length print this period" />),
    },
    { key: 'flags', header: 'Flags if published now', label: 'Flags now', block: true, render: (r) => <ChipList chips={indexFlagChips(r.provisional.flags)} /> },
    {
      key: 'last',
      header: 'Last print (UTC)',
      label: 'Last print',
      align: 'right',
      hidePhone: true,
      render: (r) => (r.lastPrint ? timeCell(r.lastPrint.timestamp) : <Missing why="no arm's-length print yet" />),
    },
  ];
  return (
    <DataTable
      label="Current period, provisional"
      mobile="stack2"
      columns={columns}
      rows={view.rows}
      rowKey={(r) => r.key}
      empty={<Empty label="No keys yet" />}
      caption={provenanceText({
        chainId: protocol.chainId,
        block: view.head.number,
        at: view.head.timestamp,
        n: [view.rows.length, 'keys'],
        extra: [`period ${view.currentPeriod}: ${timeText(bounds.start)} to ${timeText(bounds.end)}`, 'provisional: not published'],
      })}
    />
  );
}
