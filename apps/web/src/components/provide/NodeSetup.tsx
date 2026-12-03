/**
 * Node setup and live measurement (docs/DESIGN.md §9.4): the tne-node commands for the provider's
 * backend (Ollama, vLLM, llama.cpp or the mock), filled in from the register form, and what the
 * gateway measures right now: the provider's connected nodes and its seats in series in delivery
 * with probe results (GET /v1/providers).
 */
import type { Address } from 'viem';
import { rpcUrlOf } from '../../lib/chains.js';
import { demoAccountOf } from '../../lib/demoAccounts.js';
import { DEFAULT_GATEWAY_URL } from '../../lib/env.js';
import { bpsText, countText, noun, provenanceText, timeCell } from '../../lib/format.js';
import { measurementOf, nodeSocketUrl, type GatewayNode, type GatewaySeller, type GatewaySeries } from '../../lib/gateway.js';
import { gatewayBase, useGatewayProviders } from '../../lib/pageQueries.js';
import { useGatewayStatus } from '../../lib/services.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { isDemoChain, isSnapshotChain, liveGatewayBase } from '../../lib/snapshot.js';
import { NODE_BACKENDS, nodeCommands, type NodeBackend, type RegistrationForm } from '../../lib/provide.js';
import { CodeBlock } from '../CodeBlock.js';
import { DataTable, type Column } from '../DataTable.js';
import { ServiceNotice } from '../ServiceNotice.js';
import { Empty, ErrorState } from '../States.js';
import { StatusChip } from '../StatusChip.js';
import { Missing } from '../Value.js';

export interface NodeSetupProps {
  readonly protocol: DeployedProtocol;
  readonly account: Address | undefined;
  readonly form: RegistrationForm;
  readonly backend: NodeBackend;
  readonly onBackend: (backend: NodeBackend) => void;
  readonly registered: boolean;
}

/** The commands to run, in order, for the chosen backend. */
export function NodeSetup({ protocol, account, form, backend, onBackend, registered }: NodeSetupProps) {
  // The Demo snapshot only replays a gateway: the commands point at the local stack's.
  const base = liveGatewayBase(protocol.chainId);
  const local = isDemoChain(protocol.chainId);
  const demo = local ? demoAccountOf(account) : undefined;
  const blocks = nodeCommands({
    backend,
    kind: form.kind,
    region: form.region,
    name: form.name,
    entity: form.entity,
    model: form.model,
    digest: form.digest,
    hardware: form.hardware,
    gatewaySocket: nodeSocketUrl(base ?? DEFAULT_GATEWAY_URL),
    rpcUrl: (isSnapshotChain(protocol.chainId) ? undefined : rpcUrlOf(protocol.chainId)) ?? 'http://127.0.0.1:8545',
    devAccount: demo?.index,
    registered,
  });
  const info = NODE_BACKENDS.find((b) => b.id === backend);
  return (
    <div className="stack">
      <div className="row">
        <span className="field__label">Backend</span>
        <span className="seg" role="group" aria-label="Backend">
          {NODE_BACKENDS.map((b) => (
            <button key={b.id} type="button" aria-pressed={backend === b.id} onClick={() => onBackend(b.id)} title={b.note}>
              {b.label}
            </button>
          ))}
        </span>
        {info ? <span className="caption">{info.note}</span> : null}
      </div>
      {blocks.map((b, i) => (
        <CodeBlock key={b.title} label={`${i + 1} · ${b.title}`} note={b.note} code={b.lines.join('\n')} />
      ))}
      <p className="caption">
        Run from the repository root.{' '}
        {demo
          ? `--dev-account ${demo.index} signs with ${demo.name}'s public Hardhat test key (local devnet only).`
          : 'The node signs with its own key file; it never sees a wallet.'}{' '}
        {base === null ? `This build knows no hosted gateway for this network: the commands use the local one that pnpm dev starts, ${nodeSocketUrl(DEFAULT_GATEWAY_URL)}.` : `Gateway ${base}.`}
      </p>
    </div>
  );
}

const tokText = (v: number | null): string => (v === null ? '—' : `${v.toFixed(1)} tok/s`);
const isoSeconds = (iso: string): bigint => BigInt(Math.floor(Date.parse(iso) / 1000));

/** The provider's nodes and seats as the gateway measures them, or why there is nothing to show. */
export function GatewayMeasurement({ protocol, account }: { readonly protocol: DeployedProtocol; readonly account: Address }) {
  const gateway = useGatewayStatus(protocol.chainId);
  const base = gatewayBase(protocol.chainId);
  const q = useGatewayProviders(protocol.chainId, gateway.state === 'up');
  if (base === null || gateway.state !== 'up') {
    return (
      <ServiceNotice
        service="gateway"
        status={gateway}
        what="Live measurement (your connected nodes, their probes and availability per series) comes from the metering gateway."
      />
    );
  }
  if (q.error) return <ErrorState label={`The gateway at ${base} is not reachable`} error={q.error} onRetry={() => void q.refetch()} />;
  const view = q.data;
  const m = view ? measurementOf(view, account) : undefined;

  const nodeColumns: Column<GatewayNode>[] = [
    { key: 'conn', header: 'Connection', mono: true, nowrap: true, primary: true, render: (n) => <span title={n.connectionId}>{n.connectionId.slice(0, 8)}</span> },
    { key: 'backend', header: 'Backend', mono: true, render: (n) => `${n.backend} ${n.version}` },
    {
      key: 'models',
      header: 'Models',
      mono: true,
      block: true,
      render: (n) => (n.models.length ? n.models.map((mo) => mo.id).join(', ') : <Missing why="the node announced no model" />),
    },
    { key: 'since', header: 'Connected (UTC)', label: 'Connected', align: 'right', hidePhone: true, render: (n) => timeCell(isoSeconds(n.connectedAt)) },
    { key: 'jobs', header: 'Jobs ok / failed', label: 'Jobs', align: 'right', render: (n) => `${countText(n.jobsCompleted)} / ${countText(n.jobsFailed)}` },
    { key: 'inflight', header: 'In flight', align: 'right', hidePhone: true, render: (n) => countText(n.inflight) },
    { key: 'speed', header: 'Last speed', align: 'right', render: (n) => (n.tokPerSec === null ? <Missing why="no job or probe yet" /> : tokText(n.tokPerSec)) },
  ];

  type Seat = { readonly series: GatewaySeries; readonly seller: GatewaySeller };
  const seatColumns: Column<Seat>[] = [
    { key: 'series', header: 'Series', mono: true, nowrap: true, primary: true, render: (s) => s.series.ticker },
    { key: 'lots', header: 'Lots', align: 'right', render: (s) => countText(s.seller.lots) },
    {
      key: 'connected',
      header: 'Node',
      render: (s) => (s.seller.connected ? <StatusChip tone="ok" label="Connected" /> : <StatusChip tone="critical" variant="dashed" label="Offline" title="no node of this provider is connected" />),
    },
    { key: 'probes', header: 'Probes passed', label: 'Probes', align: 'right', render: (s) => `${countText(s.seller.probesPassed)} / ${countText(s.seller.probes)}` },
    {
      key: 'availability',
      header: 'Availability',
      align: 'right',
      render: (s) =>
        s.seller.probes === 0 ? (
          <Missing why="no probe yet" />
        ) : (
          <span
            className={s.seller.availabilityBps === 10_000 ? 'tone-ok' : 'tone-critical'}
            title="probes passed / probes; the delivery report counts at most this share as delivered"
          >
            {bpsText(s.seller.availabilityBps)}
          </span>
        ),
    },
    {
      key: 'last',
      header: 'Last probe',
      block: true,
      render: (s) => {
        const p = s.seller.lastProbe;
        if (!p) return <Missing why="no probe yet" />;
        return (
          <span title={p.error ?? undefined}>
            <StatusChip tone={p.passed ? 'ok' : 'critical'} label={p.passed ? 'Pass' : 'Fail'} /> {tokText(p.tokPerSec)} vs floor {tokText(p.floorTokPerSec)}
            <span className="faint"> · {timeCell(isoSeconds(p.at))} UTC</span>
          </span>
        );
      },
    },
  ];

  const caption = (n: number, what: string) =>
    view
      ? provenanceText({
          chainId: protocol.chainId,
          at: view.chainTime,
          n: [n, what],
          extra: [`gateway ${base}`, `probes every ${view.probeIntervalSeconds} s`, `${countText(view.nodes.length)} nodes connected in all`],
        })
      : undefined;

  return (
    <div className="stack">
      <DataTable
        label="Your connected nodes"
        columns={nodeColumns}
        rows={m?.nodes}
        loading={q.isLoading}
        rowKey={(n) => n.connectionId}
        empty={
          <Empty label="No node connected">
            None of the gateway's connected nodes signs as this account. Start one with the commands above; it shows here within
            seconds.
          </Empty>
        }
        caption={caption(m?.nodes.length ?? 0, noun(m?.nodes.length ?? 0, 'node'))}
      />
      <DataTable
        label="Your seats in delivery"
        columns={seatColumns}
        rows={m?.seats}
        loading={q.isLoading}
        rowKey={(s) => `${s.series.seriesId}`}
        empty={
          <Empty label="No seat in delivery">
            A seat appears while a series you sold is inside its delivery window: the gateway routes buyers' requests to your node
            and probes it against the series' speed floor.
          </Empty>
        }
        caption={caption(m?.seats.length ?? 0, noun(m?.seats.length ?? 0, 'seat'))}
      />
    </div>
  );
}
