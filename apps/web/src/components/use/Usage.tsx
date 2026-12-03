/**
 * Quickstart and usage (docs/DESIGN.md §9.5): curl and OpenAI SDK snippets for the gateway's
 * OpenAI-compatible endpoint (the key read from $TNE_API_KEY), and what the gateway metered for the
 * key's wallet (GET /v1/usage): entitlements with their rate buckets, usage per series, recent receipts.
 */
import { useState } from 'react';
import { formatDecimal } from '@tne/sdk';
import { countText, provenanceText, timeCell } from '../../lib/format.js';
import type { GatewayReceipt, GatewayUsage } from '../../lib/gateway.js';
import { nameOf } from '../../lib/market.js';
import { DEFAULT_GATEWAY_URL } from '../../lib/env.js';
import { gatewayBase, useGatewayUsage } from '../../lib/pageQueries.js';
import { useGatewayStatus } from '../../lib/services.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { liveGatewayBase } from '../../lib/snapshot.js';
import { quickstart } from '../../lib/use.js';
import { CodeBlock } from '../CodeBlock.js';
import { DataTable, type Column } from '../DataTable.js';
import { ServiceNotice } from '../ServiceNotice.js';
import { Empty, ErrorState } from '../States.js';
import { StatusChip } from '../StatusChip.js';
import { Account, Missing } from '../Value.js';

type Lang = 'curl' | 'javascript' | 'python';
const LANGS: readonly { readonly id: Lang; readonly label: string; readonly title: string }[] = [
  { id: 'curl', label: 'curl', title: 'Shell, streamed' },
  { id: 'javascript', label: 'OpenAI SDK · JS', title: 'npm install openai' },
  { id: 'python', label: 'OpenAI SDK · Python', title: 'pip install openai' },
];

/** The line above the snippets when this build has no gateway for the network. */
export const LOCAL_GATEWAY_NOTE = 'These point at the local gateway that pnpm dev starts; this public build hosts no gateway.';

export function Quickstart({ chainId, seriesId }: { readonly chainId: number; readonly seriesId: bigint | undefined }) {
  const [lang, setLang] = useState<Lang>('curl');
  const configured = liveGatewayBase(chainId);
  // Without a gateway for this network, the snippets still show the API: against the local stack's.
  const base = configured ?? DEFAULT_GATEWAY_URL;
  const q = quickstart(base, seriesId);
  const info = LANGS.find((l) => l.id === lang);
  return (
    <div className="stack">
      {configured === null ? <p className="caption">{LOCAL_GATEWAY_NOTE}</p> : null}
      <span className="seg" role="tablist" aria-label="Language">
        {LANGS.map((l) => (
          <button key={l.id} type="button" role="tab" aria-selected={lang === l.id} title={l.title} onClick={() => setLang(l.id)}>
            {l.label}
          </button>
        ))}
      </span>
      <CodeBlock
        label={info?.title ?? lang}
        code={q[lang]}
        note={`export TNE_API_KEY=<the key you signed> · model "auto" serves whatever your series' sellers run${seriesId !== undefined ? ` · X-TNE-Series pins series #${seriesId}` : ''}`}
      />
    </div>
  );
}

/** dTok amounts arrive as decimal strings; shown with thousands separators and at most 2 decimals. */
export function dTokText(decimal: string): string {
  const [whole = '0', frac = ''] = decimal.split('.');
  const scaled = BigInt(whole) * 100n + BigInt((frac + '00').slice(0, 2));
  return formatDecimal(scaled, { decimals: 2, dp: frac === '' || /^0*$/.test(frac) ? 0 : 2 });
}

const STATUS_TONES: Readonly<Record<GatewayReceipt['status'], 'ok' | 'critical' | 'neutral'>> = { ok: 'ok', failed: 'critical', cancelled: 'neutral' };
const isoSeconds = (iso: string): bigint => BigInt(Math.floor(Date.parse(iso) / 1000));

export function UsagePanel({
  protocol,
  apiKey,
  names,
  tickers,
}: {
  readonly protocol: DeployedProtocol;
  readonly apiKey: string | undefined;
  readonly names: ReadonlyMap<string, string>;
  /** Series tickers by id (from the holdings) for usage rows. */
  readonly tickers: ReadonlyMap<bigint, string>;
}) {
  const gateway = useGatewayStatus(protocol.chainId);
  const base = gatewayBase(protocol.chainId);
  const q = useGatewayUsage(protocol.chainId, apiKey, gateway.state === 'up');
  if (base === null || gateway.state !== 'up') {
    return <ServiceNotice service="gateway" status={gateway} what="Usage (requests, metered dTok and receipts per series) is counted by the metering gateway." />;
  }
  if (apiKey === undefined) {
    return <Empty label="No key yet">Sign an API key above: the gateway answers usage questions for the key's wallet only.</Empty>;
  }
  if (q.error) return <ErrorState label={`The gateway at ${base} did not answer`} error={q.error} onRetry={() => void q.refetch()} />;
  const u: GatewayUsage | undefined = q.data;
  const ticker = (id: bigint): string => tickers.get(id) ?? u?.entitlements.find((e) => e.seriesId === id)?.ticker ?? `#${id}`;
  const caption = (n: number, what: string) =>
    u ? provenanceText({ chainId: protocol.chainId, at: u.chainTime, n: [n, what], extra: [`gateway ${base}`, 'dTok = normalized tokens'] }) : undefined;

  type Entitlement = GatewayUsage['entitlements'][number];
  const entitlementColumns: Column<Entitlement>[] = [
    { key: 'series', header: 'Series', mono: true, nowrap: true, primary: true, render: (e) => e.ticker },
    { key: 'lots', header: 'Units', align: 'right', render: (e) => countText(e.lots) },
    { key: 'rate', header: 'Rate dTok/min', label: 'Rate', align: 'right', render: (e) => dTokText(e.ratePerMinuteDTok) },
    {
      key: 'bucket',
      header: 'Available now dTok',
      label: 'Available now',
      align: 'right',
      render: (e) => {
        const b = u?.buckets.find((k) => k.seriesId === e.seriesId);
        return b ? dTokText(b.levelDTok) : <Missing why="no request drawn on this series yet: the bucket is full" />;
      },
    },
    { key: 'end', header: 'Window ends (UTC)', label: 'Ends', align: 'right', render: (e) => timeCell(e.end) },
  ];

  type SeriesUsage = GatewayUsage['series'][number];
  const usageColumns: Column<SeriesUsage>[] = [
    { key: 'series', header: 'Series', mono: true, nowrap: true, primary: true, render: (s) => ticker(s.seriesId) },
    { key: 'requests', header: 'Requests', align: 'right', render: (s) => countText(s.requests) },
    { key: 'failed', header: 'Failed', align: 'right', render: (s) => <span className={s.failed > 0 ? 'tone-critical' : undefined}>{countText(s.failed)}</span> },
    { key: 'dtok', header: 'Metered dTok', label: 'Metered', align: 'right', render: (s) => dTokText(s.dTok) },
  ];

  const receiptColumns: Column<GatewayReceipt>[] = [
    { key: 'at', header: 'Time (UTC)', label: 'Time', nowrap: true, primary: true, render: (r) => timeCell(isoSeconds(r.at)) },
    { key: 'series', header: 'Series', mono: true, nowrap: true, render: (r) => ticker(r.seriesId) },
    { key: 'seller', header: 'Served by', render: (r) => <Account address={r.seller} name={nameOf(names, protocol.chainId, r.seller)} /> },
    { key: 'model', header: 'Model', mono: true, hidePhone: true, render: (r) => r.model },
    { key: 'status', header: 'Status', render: (r) => <StatusChip tone={STATUS_TONES[r.status]} label={r.status} title={r.error ?? undefined} /> },
    { key: 'dtok', header: 'dTok', align: 'right', render: (r) => dTokText(r.dTok) },
    { key: 'speed', header: 'tok/s', align: 'right', hidePhone: true, render: (r) => (r.tokPerSec === null ? <Missing why="not measured" /> : r.tokPerSec.toFixed(1)) },
  ];

  return (
    <div className="stack">
      <DataTable
        label="Entitlements"
        mobile="stack2"
        columns={entitlementColumns}
        rows={u?.entitlements}
        loading={q.isLoading}
        rowKey={(e) => String(e.seriesId)}
        empty={<Empty label="Nothing to draw now">The key's wallet holds no units of a series inside its delivery window.</Empty>}
        caption={caption(u?.entitlements.length ?? 0, 'series in delivery')}
      />
      <DataTable
        label="Usage per series"
        mobile="stack2"
        columns={usageColumns}
        rows={u?.series}
        loading={q.isLoading}
        rowKey={(s) => String(s.seriesId)}
        empty={<Empty label="No requests yet">Send one with the quickstart or the box below.</Empty>}
        caption={caption(u?.series.length ?? 0, 'series used since the gateway started')}
      />
      <DataTable
        label="Recent requests"
        columns={receiptColumns}
        rows={u ? [...u.recent].reverse() : undefined}
        loading={q.isLoading}
        rowKey={(r) => r.id}
        empty={<Empty label="No receipts yet" />}
        caption={caption(u?.recent.length ?? 0, 'receipts, newest first')}
      />
    </div>
  );
}
