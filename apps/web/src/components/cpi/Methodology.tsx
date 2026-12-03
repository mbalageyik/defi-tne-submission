/**
 * Methodology and feeds (docs/DESIGN.md §9.7): the rules the ComputePriceIndex enforces with the
 * thresholds read from the contract, the flag legend, and the IndexFeed adapters (Chainlink
 * AggregatorV3Interface) with a Solidity snippet that reads one.
 */
import type { Address } from 'viem';
import { explorerUrl } from '@tne/sdk';
import { ALL_INDEX_FLAG_CHIPS } from '../../lib/chips.js';
import { aggregatorSnippet, keyKindOf, methodologyRules, type IndexThresholds } from '../../lib/indexData.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { CodeBlock } from '../CodeBlock.js';
import { CopyButton } from '../CopyButton.js';
import { DataTable, type Column } from '../DataTable.js';
import { Empty } from '../States.js';
import { StatusChip } from '../StatusChip.js';

/** Typographic apostrophes in SDK prose become plain ones in body text. */
const plainText = (s: string | undefined): string | undefined => s?.replace(/\u2019/g, "'");

export function Methodology({ thresholds, periodLength }: { readonly thresholds: IndexThresholds; readonly periodLength: bigint }) {
  return (
    <div className="stack">
      <dl className="cpi-rules">
        {methodologyRules(thresholds, periodLength).map((r) => (
          <div key={r.title} className="cpi-rules__item">
            <dt className="label">{r.title}</dt>
            <dd>{r.text}</dd>
          </div>
        ))}
      </dl>
      <div className="cpi-legend" aria-label="Flags">
        {ALL_INDEX_FLAG_CHIPS.map((c) => (
          <span key={c.label} className="cpi-legend__item">
            <StatusChip chip={c} />
            <span className="caption">{plainText(c.title)}</span>
          </span>
        ))}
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
    { key: 'label', header: 'Key', mono: true, nowrap: true, primary: true, render: (r) => r.label },
    { key: 'unit', header: 'Answer', render: (r) => (keyKindOf(r.label) === 'slice' ? 'per $1 face, 6 decimals' : '$/M dTok, 6 decimals') },
    {
      key: 'address',
      header: 'IndexFeed',
      mono: true,
      block: true,
      render: (r) => {
        const href = explorerUrl(protocol.chainId, 'address', r.address, protocol.explorer);
        return (
          <span className="row">
            {href ? (
              <a className="addr" href={href} target="_blank" rel="noreferrer" title={r.address}>
                {r.address} ↗
              </a>
            ) : (
              <span className="addr" title={`${r.address} (no block explorer on this network)`}>
                {r.address}
              </span>
            )}
            <CopyButton text={r.address} what={`${r.label} feed address`} />
          </span>
        );
      },
    },
  ];
  return (
    <DataTable
      label="Feeds"
      columns={columns}
      rows={rows}
      rowKey={(r) => r.label}
      empty={<Empty label="No feeds in this deployment">The deployment file lists no IndexFeed adapter.</Empty>}
      caption={`chain ${protocol.chainId} · n = ${rows.length} feeds · roundId = index period · latestRoundData reverts NoData() until a key has an official value`}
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
