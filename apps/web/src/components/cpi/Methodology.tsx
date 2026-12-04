/**
 * Methodology and feeds (docs/DESIGN.md §4.4): the thresholds the ComputePriceIndex enforces as a ruled
 * list of figures read from the contract, the rules in words, the flag legend as StatusDots, and the
 * IndexFeed adapters (Chainlink AggregatorV3Interface) with a Solidity reader of one.
 */
import type { Address } from 'viem';
import { explorerUrl, INDEX_FLAG_INFO } from '@tne/sdk';
import { DRIFT_HOLD_CHIP } from '../../lib/chips.js';
import { noun } from '../../lib/format.js';
import { aggregatorSnippet, keyKindOf, methodologyRules, thresholdRows, type IndexThresholds } from '../../lib/indexData.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { StatusDot } from '../atlas/StatusDot.js';
import { CodeBlock } from '../CodeBlock.js';
import { DataTable, type Column } from '../DataTable.js';
import { NBSP } from '../atlas/tokens.js';
import { AddressValue, EditionText, glued } from '../network/Kv.js';
import { Empty } from '../States.js';
import { FLAG_LOOK, plainText } from './Flags.js';
import { KeyLink } from './KeyLink.js';

/** Every flag with its look and description, the drift hold beside the outlier hold (the legend). */
const LEGEND = INDEX_FLAG_INFO.flatMap((f) => {
  const item = { key: f.name, label: f.label, text: plainText(f.description) ?? '', ...FLAG_LOOK[f.name] };
  return f.name === 'OUTLIER_HOLD' ? [item, { ...item, key: 'DRIFT_HOLD', label: DRIFT_HOLD_CHIP.label, text: plainText(DRIFT_HOLD_CHIP.title) ?? '' }] : [item];
});

export function Methodology({ thresholds, periodLength }: { readonly thresholds: IndexThresholds; readonly periodLength: bigint }) {
  return (
    <div className="grid min-w-0 grid-cols-1 gap-x-6 gap-y-12 lg:grid-cols-12">
      <div className="min-w-0 lg:col-span-4">
        <h3 className="type-label text-fg-3">Thresholds · read from the contract</h3>
        <dl aria-label="Thresholds" className="mt-3 border-t border-fg">
          {thresholdRows(thresholds, periodLength).map((t) => (
            <div key={t.label} className="flex items-baseline justify-between gap-4 border-b border-rule py-3">
              <dt className="min-w-0 text-ui text-fg-2">
                {t.label}
                {t.note ? <span className="block text-pretty text-caption text-fg-3">{glued(t.note)}</span> : null}
              </dt>
              <dd className="m-0 shrink-0 type-figure text-fig-m text-fg">{t.value}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="min-w-0 lg:col-span-8">
        <h3 className="type-label text-fg-3">Rules</h3>
        <dl aria-label="Rules" className="mt-3 grid grid-cols-1 gap-x-8 border-t border-fg md:grid-cols-2">
          {methodologyRules(thresholds, periodLength).map((r) => (
            <div key={r.title} className="min-w-0 border-b border-rule py-4">
              <dt className="text-ui font-semibold text-fg">{r.title}</dt>
              <dd className="m-0 mt-1.5 max-w-none text-pretty text-body text-fg-2">{glued(r.text)}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="min-w-0 lg:col-span-12">
        <h3 className="type-label text-fg-3">Flags on a published point</h3>
        <ul aria-label="Flags" className="mt-3 grid grid-cols-1 gap-x-8 border-t border-fg sm:grid-cols-2 xl:grid-cols-3">
          {LEGEND.map((f) => (
            <li key={f.key} className="flex min-w-0 flex-col gap-1 border-b border-rule py-3">
              <StatusDot tone={f.tone} hollow={f.hollow} label={f.label} className="text-ui font-medium text-fg" />
              <span className="text-pretty text-caption text-fg-2">{glued(f.text)}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

interface FeedRow {
  readonly label: string;
  readonly address: Address;
}

export function FeedsTable({ protocol }: { readonly protocol: DeployedProtocol }) {
  const rows: FeedRow[] = Object.entries(protocol.deployment.feeds)
    .map(([label, address]) => ({ label, address }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const columns: Column<FeedRow>[] = [
    {
      key: 'label',
      header: 'Key',
      nowrap: true,
      primary: true,
      render: (r) => <KeyLink label={r.label} whole code />,
    },
    // one line: the unit and its decimals never part
    { key: 'unit', header: 'Answer', render: (r) => <span className="whitespace-nowrap">{keyKindOf(r.label) === 'slice' ? 'per $1 face, 6 decimals' : '$/M dTok, 6 decimals'}</span> },
    {
      key: 'address',
      header: 'IndexFeed',
      block: true,
      render: (r) => <AddressValue value={r.address} what={`${r.label} feed address`} href={explorerUrl(protocol.chainId, 'address', r.address, protocol.explorer)} />,
    },
  ];
  return (
    <DataTable
      label="Feeds"
      columns={columns}
      rows={rows}
      rowKey={(r) => r.label}
      empty={<Empty label="No feeds in this deployment">The deployment file lists no IndexFeed adapter.</Empty>}
      caption={
        <>
          <EditionText parts={[`chain ${protocol.chainId}`, `n = ${rows.length} ${noun(rows.length, 'feed')}`, 'roundId = index period']} />
          <span className="block text-pretty">latestRoundData reverts NoData() until a key has an official{NBSP}value.</span>
        </>
      }
    />
  );
}

export function FeedSnippet({ feed, label, periodLength }: { readonly feed: Address; readonly label: string; readonly periodLength: bigint }) {
  return (
    <CodeBlock
      label={`Solidity · ${label}`}
      code={aggregatorSnippet(feed, label, keyKindOf(label), 2n * periodLength)}
      note="AggregatorV3Interface: refuse a stale or empty answer before using it; MAX_AGE is two index periods."
    />
  );
}
