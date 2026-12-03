/**
 * Index keys (docs/DESIGN.md §9.7): every key with its official value (transacted tone, unit) and the
 * period, age, n, pairs and volume behind it, then the latest published period's flags as secondary
 * information; and the running period's provisional statistics. A key without an official value says
 * so in words.
 */
import { Link } from 'react-router-dom';
import { periodBounds } from '@tne/sdk';
import { indexFlagChips } from '../../lib/chips.js';
import { keyHref } from '../../lib/routes.js';
import { countText, noun, provenanceText, timeCell, timeText } from '../../lib/format.js';
import { indexHeadline, type IndexHeadline } from '../../lib/headline.js';
import { indexValueText, indexVolumeText, valueSuffixOf, type IndexKeyRow, type IndexKeysView } from '../../lib/indexData.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { DataTable, type Column } from '../DataTable.js';
import { Empty } from '../States.js';
import { ChipList } from '../StatusChip.js';
import { Missing } from '../Value.js';

export { keyHref };

type KeyLine = IndexKeyRow & { readonly headline: IndexHeadline };

export function KeysTable({ protocol, view }: { readonly protocol: DeployedProtocol; readonly view: IndexKeysView }) {
  const rows: KeyLine[] = view.rows.map((r) => ({
    ...r,
    headline: indexHeadline({ official: r.official, latest: r.latest, publishedCount: r.publishedCount, periodLength: view.periodLength, now: view.head.timestamp }),
  }));
  const none = (r: KeyLine) => <Missing why={r.headline.none?.detail ?? 'no official value yet'} />;
  const columns: Column<KeyLine>[] = [
    { key: 'key', header: 'Key', mono: true, nowrap: true, primary: true, render: (r) => <Link to={keyHref(r.label)}>{r.label}</Link> },
    {
      key: 'value',
      header: 'Official value',
      align: 'right',
      render: (r) => {
        const o = r.headline.official;
        return o ? (
          <span className="num">
            <span className="tone-transacted">{indexValueText(r.kind, o.value)}</span> <span className="faint">{valueSuffixOf(r.kind)}</span>
          </span>
        ) : (
          <span className="mut" title={r.headline.none?.detail}>
            none yet
          </span>
        );
      },
    },
    {
      key: 'period',
      header: 'Official period (UTC)',
      label: 'Period',
      align: 'right',
      render: (r) => (r.headline.official ? r.headline.official.period.text.replace(/ UTC$/, '') : none(r)),
    },
    { key: 'age', header: 'Age', align: 'right', render: (r) => (r.headline.official ? <span className="mut">{r.headline.official.age}</span> : none(r)) },
    { key: 'n', header: 'n', align: 'right', render: (r) => (r.headline.official ? countText(r.headline.official.n) : none(r)) },
    { key: 'pairs', header: 'Pairs', align: 'right', render: (r) => (r.headline.official ? countText(r.headline.official.pairs) : none(r)) },
    {
      key: 'volume',
      header: 'Volume',
      align: 'right',
      hidePhone: true,
      render: (r) => (r.headline.official ? indexVolumeText(r.kind, r.headline.official.volume) : none(r)),
    },
    {
      key: 'latest',
      header: 'Latest period (UTC)',
      label: 'Latest period',
      block: true,
      render: (r) =>
        r.headline.latest ? (
          <span className="keys-latest">
            <span className="faint">{r.headline.latest.isOfficial ? 'official' : r.headline.latest.period.text.replace(/ UTC$/, '')}</span>
            <ChipList chips={indexFlagChips(r.headline.latest.flags, r.headline.latest)} />
          </span>
        ) : (
          <Missing why="no published point yet" />
        ),
    },
    { key: 'count', header: 'Published', align: 'right', hidePhone: true, render: (r) => countText(r.publishedCount) },
  ];
  return (
    <DataTable
      label="Index keys"
      columns={columns}
      rows={rows}
      rowKey={(r) => r.key}
      empty={<Empty label="No keys yet">A key appears with its first print: a primary trade of a series, or a settled desk slice.</Empty>}
      caption={provenanceText({
        chainId: protocol.chainId,
        block: view.head.number,
        at: view.head.timestamp,
        n: [view.rows.length, noun(view.rows.length, 'key')],
        extra: ['official value: the last period that passed every sufficiency test, carried until the next one', `period ${countText(view.periodLength)} s`],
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
    { key: 'flags', header: 'Flags if published now', label: 'Flags now', block: true, render: (r) => <ChipList chips={indexFlagChips(r.provisional.flags, r.official ? { value: r.official.value, vwap: r.provisional.vwap } : undefined)} /> },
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
        n: [view.rows.length, noun(view.rows.length, 'key')],
        extra: [`period ${view.currentPeriod}: ${timeText(bounds.start)} to ${timeText(bounds.end)}`, 'provisional: not published'],
      })}
    />
  );
}
