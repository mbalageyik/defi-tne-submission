/**
 * Recent trades of one series (docs/DESIGN.md §9.3): every fill from CapacityExchange's Trade events, newest
 * first, with the price in the transacted tone, both counterparties and the transaction.
 */
import { explorerUrl, shortAddress } from '@tne/sdk';
import { sourceChip } from '../../lib/chips.js';
import { countText, moneyText, provenanceText, timeCell } from '../../lib/format.js';
import { nameOf, type SeriesDetail, type TradeRow } from '../../lib/market.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { DataTable, type Column } from '../DataTable.js';
import { StatusChip } from '../StatusChip.js';
import { Account, Price } from '../Value.js';

export interface TradesProps {
  readonly protocol: DeployedProtocol;
  readonly detail: SeriesDetail;
  readonly names: ReadonlyMap<string, string>;
  readonly account: string | undefined;
}

export function Trades({ protocol, detail, names, account }: TradesProps) {
  const isYou = (a: string): boolean => account !== undefined && a.toLowerCase() === account.toLowerCase();
  const columns: Column<TradeRow>[] = [
    { key: 'time', header: 'Time (UTC)', label: 'Time', nowrap: true, primary: true, render: (t) => (t.timestamp > 0n ? timeCell(t.timestamp) : `block ${t.blockNumber}`) },
    { key: 'price', header: 'Price', align: 'right', render: (t) => <Price value={t.price} kind="transacted" /> },
    { key: 'lots', header: 'Lots', align: 'right', render: (t) => countText(t.lots) },
    { key: 'notional', header: 'Notional', align: 'right', render: (t) => moneyText(t.notional) },
    { key: 'source', header: 'Source', render: (t) => <StatusChip chip={sourceChip(t.source)} /> },
    { key: 'buyer', header: 'Buyer', render: (t) => <Account address={t.buyer} name={nameOf(names, protocol.chainId, t.buyer)} you={isYou(t.buyer)} /> },
    { key: 'seller', header: 'Seller', render: (t) => <Account address={t.seller} name={nameOf(names, protocol.chainId, t.seller)} you={isYou(t.seller)} /> },
    {
      key: 'tx',
      header: 'Tx',
      mono: true,
      nowrap: true,
      render: (t) => {
        const href = explorerUrl(protocol.chainId, 'tx', t.transactionHash, protocol.explorer);
        const text = shortAddress(t.transactionHash, 6, 4);
        return href ? (
          <a href={href} target="_blank" rel="noreferrer" title={t.transactionHash}>
            {text} ↗
          </a>
        ) : (
          <span className="addr" title={`${t.transactionHash} (no block explorer on this network)`}>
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
      columns={columns}
      rows={detail.trades}
      rowKey={(t) => `${t.transactionHash}:${t.logIndex}`}
      empty={<span className="caption">No trades in this series yet. The first fill prints here and feeds the index.</span>}
      caption={provenanceText({
        chainId: protocol.chainId,
        block: detail.head.number,
        at: detail.now,
        n: [detail.tradeCount, detail.tradeCount === 1 ? 'trade' : 'trades'],
        extra: [
          ...(shown < detail.tradeCount ? [`latest ${shown} shown`] : []),
          'prices $/M dTok',
          `notional ${protocol.network.tokenSymbol}`,
        ],
      })}
    />
  );
}
