/**
 * Quickstart and usage (docs/DESIGN.md §4.7, §6.7): curl and OpenAI SDK snippets for the gateway's
 * OpenAI-compatible endpoint (the key read from $TNE_API_KEY) in a night code card, against the gateway
 * people can call on this network or a placeholder (never a local address on a public network or the
 * Demo snapshot); and what the gateway metered for the key's wallet (GET /v1/usage): entitlements with
 * their rate buckets, usage per series, recent receipts.
 */
import { SeriesLabel } from '../atlas/SeriesLabel.js';
import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { formatDecimal } from '@tne/sdk';
import { countText, provenanceText, timeCell } from '../../lib/format.js';
import type { GatewayReceipt, GatewayUsage } from '../../lib/gateway.js';
import { nameOf } from '../../lib/market.js';
import { gatewayBase, useGatewayUsage } from '../../lib/pageQueries.js';
import { useGatewayStatus } from '../../lib/services.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { isSnapshotChain, liveGatewayBase } from '../../lib/snapshot.js';
import { placeholderNote, quickstart, sampleGateway } from '../../lib/use.js';
import { cx, LABEL, NIGHT_PANEL, TAB_ITEM, TAB_LIST } from '../atlas/classes.js';
import { StatusDot, type StatusTone } from '../atlas/StatusDot.js';
import { NBSP } from '../atlas/tokens.js';
import { CodeBlock } from '../CodeBlock.js';
import { DataTable, type Column } from '../DataTable.js';
import { ServiceNotice } from '../ServiceNotice.js';
import { Empty, ErrorState } from '../States.js';
import { Account, Missing } from '../Value.js';
import { CaptionLine, CodeWord, glueLast, Head2, PanelHead, PlaceholderNote, useGatewayNow } from './parts.js';

type Lang = 'curl' | 'javascript' | 'python';
const LANGS: readonly { readonly id: Lang; readonly label: string; readonly title: string }[] = [
  { id: 'curl', label: 'curl', title: 'Shell, streamed' },
  { id: 'javascript', label: 'OpenAI SDK · JS', title: 'npm install openai' },
  { id: 'python', label: 'OpenAI SDK · Python', title: 'pip install openai' },
];

/** The line above the snippets when this build names no gateway for the network (kept for callers; see placeholderNote). */
export const LOCAL_GATEWAY_NOTE = placeholderNote(false);

/**
 * What goes with the snippets: the key's variable, the "auto" model and the series pin, the names set as
 * code words that never break inside ("X-TNE-Series" stays whole), each " ·" glued to the words before it.
 */
export function SnippetNote({ seriesId }: { readonly seriesId: bigint | undefined }) {
  return (
    <>
      Set <CodeWord>TNE_API_KEY</CodeWord> to the key you signed{`${NBSP}· `}model <CodeWord>auto</CodeWord> serves whatever your series'
      sellers{NBSP}run
      {seriesId !== undefined ? (
        <>
          {`${NBSP}· `}
          <CodeWord>X-TNE-Series</CodeWord> pins series{NBSP}#{String(seriesId)}
        </>
      ) : null}
    </>
  );
}

/** The index of the tab an arrow key, Home or End moves to in a row of `n` tabs (null for other keys). */
export function nextTab(key: string, at: number, n: number): number | null {
  if (key === 'ArrowRight') return (at + 1) % n;
  if (key === 'ArrowLeft') return (at - 1 + n) % n;
  if (key === 'Home') return 0;
  if (key === 'End') return n - 1;
  return null;
}

export function Quickstart({ chainId, seriesId }: { readonly chainId: number; readonly seriesId: bigint | undefined }) {
  const [lang, setLang] = useState<Lang>('curl');
  const id = useId();
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const live = liveGatewayBase(chainId);
  const q = quickstart(sampleGateway(live), seriesId);
  const info = LANGS.find((l) => l.id === lang);
  const at = LANGS.findIndex((l) => l.id === lang);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const next = nextTab(e.key, at, LANGS.length);
    if (next === null) return;
    e.preventDefault();
    const l = LANGS[next];
    if (!l) return;
    setLang(l.id);
    tabs.current[next]?.focus();
  };
  return (
    <div className={cx(NIGHT_PANEL, 'flex min-w-0 flex-col gap-4 p-4 md:p-6')}>
      <PanelHead label="Quickstart" caption="OpenAI-compatible: change the base URL and the key" />
      {live === null ? (
        <p className="max-w-none text-pretty text-caption text-fg-2">
          <PlaceholderNote snapshot={isSnapshotChain(chainId)} />
        </p>
      ) : null}
      <div role="tablist" aria-label="Language" className={cx(TAB_LIST, 'flex-wrap gap-y-1 max-md:gap-x-4')} onKeyDown={onKeyDown}>
        {LANGS.map((l, i) => (
          <button
            key={l.id}
            ref={(el) => {
              tabs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`${id}-${l.id}`}
            aria-selected={lang === l.id}
            aria-controls={`${id}-panel`}
            tabIndex={lang === l.id ? 0 : -1}
            title={l.title}
            className={TAB_ITEM}
            onClick={() => setLang(l.id)}
          >
            {l.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${lang}`} className="flex min-w-0 flex-col gap-3">
        <CodeBlock label={info?.title ?? lang} code={q[lang]} />
        <p className="max-w-none text-pretty text-caption text-fg-2">
          <SnippetNote seriesId={seriesId} />
        </p>
      </div>
    </div>
  );
}

/** dTok amounts arrive as decimal strings; shown with thousands separators and at most 2 decimals. */
export function dTokText(decimal: string): string {
  const [whole = '0', frac = ''] = decimal.split('.');
  const scaled = BigInt(whole) * 100n + BigInt((frac + '00').slice(0, 2));
  return formatDecimal(scaled, { decimals: 2, dp: frac === '' || /^0*$/.test(frac) ? 0 : 2 });
}

const STATUS_TONES: Readonly<Record<GatewayReceipt['status'], StatusTone>> = { ok: 'ink', failed: 'down', cancelled: 'muted' };
const STATUS_WORDS: Readonly<Record<GatewayReceipt['status'], string>> = { ok: 'ok', failed: 'failed', cancelled: 'cancelled' };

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
  // The captions' "now" is the app's chain clock, like every other caption on the page (docs/DESIGN.md §6.2),
  // kept level with the gateway's chain time so a receipt is never later than it.
  const now = useGatewayNow(protocol.chainId, q.data?.chainTime);
  if (base === null || gateway.state !== 'up') {
    return <ServiceNotice service="gateway" status={gateway} what="Usage (requests, metered dTok and receipts per series) is counted by the metering gateway." />;
  }
  if (apiKey === undefined) {
    return isSnapshotChain(protocol.chainId) ? (
      <Empty label="No key in the recording">{glueLast("The gateway answers usage questions for a signed key's wallet only, and nothing can be signed on the Demo snapshot.")}</Empty>
    ) : (
      <Empty label="No key yet">{glueLast("Sign an API key above: the gateway answers usage questions for the key's wallet only.")}</Empty>
    );
  }
  const shown = liveGatewayBase(protocol.chainId);
  if (q.error) return <ErrorState label={shown ? `The gateway at ${shown} did not answer` : 'The recorded gateway did not answer'} error={q.error} onRetry={() => void q.refetch()} />;
  const u: GatewayUsage | undefined = q.data;
  const ticker = (id: bigint): string => tickers.get(id) ?? u?.entitlements.find((e) => e.seriesId === id)?.ticker ?? `#${id}`;
  // The gateway's address heads the sheet and dTok is in the page's glossary: the captions keep the chain,
  // the time and the count.
  const caption = (n: number, what: string) => (u ? <CaptionLine text={provenanceText({ chainId: protocol.chainId, at: now, n: [n, what] })} /> : undefined);

  type Entitlement = GatewayUsage['entitlements'][number];
  const entitlementColumns: Column<Entitlement>[] = [
    { key: 'series', header: 'Series', primary: true, render: (e) => <SeriesLabel ticker={e.ticker} /> },
    { key: 'lots', header: 'Units', align: 'right', render: (e) => countText(e.lots) },
    { key: 'rate', header: <Head2 first="Rate" second="dTok/min" always />, label: 'Rate dTok/min', align: 'right', render: (e) => dTokText(e.ratePerMinuteDTok) },
    {
      key: 'bucket',
      header: <Head2 first="Available" second="now dTok" always />,
      label: 'Available now dTok',
      align: 'right',
      render: (e) => {
        const b = u?.buckets.find((k) => k.seriesId === e.seriesId);
        return b ? dTokText(b.levelDTok) : <Missing why="no request drawn on this series yet: the bucket is full" />;
      },
    },
    { key: 'end', header: <Head2 first="Window ends" second="(UTC)" always />, label: 'Window ends (UTC)', align: 'right', nowrap: true, render: (e) => timeCell(e.end) },
  ];

  type SeriesUsage = GatewayUsage['series'][number];
  const usageColumns: Column<SeriesUsage>[] = [
    { key: 'series', header: 'Series', primary: true, render: (s) => <SeriesLabel ticker={ticker(s.seriesId)} /> },
    { key: 'requests', header: 'Requests', align: 'right', render: (s) => countText(s.requests) },
    { key: 'failed', header: 'Failed', align: 'right', render: (s) => <span className={s.failed > 0 ? 'text-down' : undefined}>{countText(s.failed)}</span> },
    { key: 'dtok', header: <Head2 first="Metered" second="dTok" always />, label: 'Metered dTok', align: 'right', render: (s) => dTokText(s.dTok) },
  ];

  const receiptColumns: Column<GatewayReceipt>[] = [
    {
      key: 'at',
      header: 'Time (UTC)',
      label: 'Time (UTC)',
      nowrap: true,
      primary: true,
      // The chain time the gateway routed the request at, on the page's clock (never the gateway's wall time).
      render: (r) => (r.chainTime === null ? <Missing why="the gateway sent no chain time for this request" /> : timeCell(r.chainTime)),
    },
    { key: 'series', header: 'Series', render: (r) => <SeriesLabel ticker={ticker(r.seriesId)} sub={false} /> },
    { key: 'seller', header: 'Served by', render: (r) => <Account address={r.seller} name={nameOf(names, protocol.chainId, r.seller)} /> },
    { key: 'model', header: 'Model', mono: true, hidePhone: true, render: (r) => <span className="break-code">{r.model}</span> },
    { key: 'status', header: 'Status', render: (r) => <StatusDot tone={STATUS_TONES[r.status]} label={STATUS_WORDS[r.status]} title={r.error ?? undefined} /> },
    { key: 'dtok', header: 'dTok', align: 'right', render: (r) => dTokText(r.dTok) },
    { key: 'speed', header: 'tok/s', align: 'right', hidePhone: true, render: (r) => (r.tokPerSec === null ? <Missing why="not measured" /> : r.tokPerSec.toFixed(1)) },
  ];

  return (
    <div className="flex min-w-0 flex-col gap-10">
      <div className="grid min-w-0 gap-10 xl:grid-cols-2 xl:gap-x-6">
        <div className="min-w-0">
          <h3 className={LABEL}>Entitlements</h3>
          <div className="mt-2 min-w-0">
            <DataTable
              label="Entitlements"
              mobile="stack2"
              columns={entitlementColumns}
              rows={u?.entitlements}
              loading={q.isLoading}
              rowKey={(e) => String(e.seriesId)}
              empty={<Empty label="Nothing to draw now">{glueLast("The key's wallet holds no units of a series inside its delivery window.")}</Empty>}
              caption={caption(u?.entitlements.length ?? 0, 'series in delivery')}
            />
          </div>
        </div>
        <div className="min-w-0">
          <h3 className={LABEL}>Usage per series</h3>
          <div className="mt-2 min-w-0">
            <DataTable
              label="Usage per series"
              mobile="stack2"
              columns={usageColumns}
              rows={u?.series}
              loading={q.isLoading}
              rowKey={(s) => String(s.seriesId)}
              empty={<Empty label="No requests yet">{glueLast('Send one with the quickstart or the console above.')}</Empty>}
              caption={caption(u?.series.length ?? 0, 'series used since the gateway started')}
            />
          </div>
        </div>
      </div>
      <div className="min-w-0">
        <h3 className={LABEL}>Recent requests</h3>
        <div className="mt-2 min-w-0">
          <DataTable
            label="Recent requests"
            mobile="stack2"
            columns={receiptColumns}
            rows={u ? [...u.recent].reverse() : undefined}
            loading={q.isLoading}
            rowKey={(r) => r.id}
            empty={<Empty label="No receipts yet">{glueLast('Each request through the gateway leaves a receipt here: who served it and what it metered.')}</Empty>}
            caption={caption(u?.recent.length ?? 0, 'receipts, newest first')}
          />
        </div>
      </div>
    </div>
  );
}
