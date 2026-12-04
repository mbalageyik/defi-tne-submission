/**
 * Recent trades of one series (docs/DESIGN.md §4.3, DataTable "Recent trades"): every fill from
 * CapacityExchange's Trade events, newest first, with the price in ink, both counterparties and the
 * transaction (an explorer link where the network has one, else the hash as text with the full value
 * as its title).
 */
import { explorerUrl, shortAddress, Source } from '@tne/sdk';
import { countText, moneyText, priceText, provenanceText, timeCell } from '../../lib/format.js';
import { nameOf, type SeriesDetail, type TradeRow } from '../../lib/market.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { ExternalMark } from '../atlas/icons.js';
import { captionText, nameText } from './caption.js';
import { DataTable, type Column } from '../DataTable.js';
import { Account } from '../Value.js';

export interface TradesProps {
  readonly protocol: DeployedProtocol;
  readonly detail: SeriesDetail;
  readonly names: ReadonlyMap<string, string>;
  readonly account: string | undefined;
}

export function Trades({ protocol, detail, names, account }: TradesProps) {
  const isYou = (a: string): boolean => account !== undefined && a.toLowerCase() === account.toLowerCase();
  const columns: Column<TradeRow>[] = [
    // the primary cell heads its block on phones, without its column label: it says UTC itself there
    {
      key: 'time',
      header: 'Time (UTC)',
      label: 'Time',
      nowrap: true,
      primary: true,
      render: (t) =>
        t.timestamp > 0n ? (
          <>
            {timeCell(t.timestamp)}
            <span className="sm:hidden"> UTC</span>
          </>
        ) : (
          `block ${t.blockNumber}`
        ),
    },
    { key: 'price', header: 'Price', align: 'right', render: (t) => <span className="text-fg tabular-nums">{priceText(t.price)}</span> },
    { key: 'lots', header: 'Lots', align: 'right', render: (t) => countText(t.lots) },
    { key: 'notional', header: 'Notional', align: 'right', render: (t) => moneyText(t.notional) },
    { key: 'source', header: 'Source', render: (t) => <span className="text-fg-2">{t.source === Source.Resale ? 'Resale' : 'Primary'}</span> },
    // on phones each name takes the card's width under its label, so a name never stacks one word a line
    { key: 'buyer', header: 'Buyer', block: true, render: (t) => <Account address={t.buyer} name={nameText(nameOf(names, protocol.chainId, t.buyer))} you={isYou(t.buyer)} /> },
    { key: 'seller', header: 'Seller', block: true, render: (t) => <Account address={t.seller} name={nameText(nameOf(names, protocol.chainId, t.seller))} you={isYou(t.seller)} /> },
    {
      key: 'tx',
      header: 'Tx',
      mono: true,
      nowrap: true,
      render: (t) => {
        const href = explorerUrl(protocol.chainId, 'tx', t.transactionHash, protocol.explorer);
        // short enough for the 768 px table beside two names (the whole hash is the title)
        const text = shortAddress(t.transactionHash, 4, 4);
        return href ? (
          <a href={href} target="_blank" rel="noreferrer" title={t.transactionHash} className="inline-flex items-center gap-1 text-fg underline decoration-rule-2 underline-offset-4 hover:decoration-fg">
            {text}
            <ExternalMark className="text-fg-3" />
          </a>
        ) : (
          <span className="font-mono text-fg-2" title={`${t.transactionHash} (no block explorer on this network)`}>
            {text}
          </span>
        );
      },
    },
  ];
  const shown = detail.trades.length;
  return (
    <DataTable
      label="Recent trades"
      mobile="stack2"
      dense
      columns={columns}
      rows={detail.trades}
      rowKey={(t) => `${t.transactionHash}:${t.logIndex}`}
      empty={<span className="text-caption text-fg-3">No trades in this series yet. The first primary fill prints here and feeds the index.</span>}
      caption={captionText(provenanceText({
        chainId: protocol.chainId,
        block: detail.head.number,
        at: detail.now,
        n: [detail.tradeCount, detail.tradeCount === 1 ? 'trade' : 'trades'],
        extra: [...(shown < detail.tradeCount ? [`latest ${shown} shown`] : []), 'prices $/M dTok', `notional ${protocol.network.tokenSymbol}`],
      }))}
    />
  );
}
