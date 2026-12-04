/**
 * Node setup and live measurement (docs/DESIGN.md §4.6): the tne-node commands for the provider's
 * backend (Ollama, vLLM, llama.cpp or the mock), filled in from the register form, and what the
 * gateway measures right now in a night instrument panel: the provider's connected nodes and its seats
 * in series in delivery with probe results (GET /v1/providers).
 */
import type { Address } from 'viem';
import { rpcUrlOf } from '../../lib/chains.js';
import { demoAccountOf } from '../../lib/demoAccounts.js';
import { bpsText, countText, noun, provenanceText, timeCell } from '../../lib/format.js';
import { measurementOf, nodeSocketUrl, type GatewayNode, type GatewaySeller, type GatewaySeries } from '../../lib/gateway.js';
import { gatewayBase, useGatewayProviders } from '../../lib/pageQueries.js';
import { useGatewayStatus } from '../../lib/services.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { isDemoChain, isSnapshotChain, liveGatewayBase } from '../../lib/snapshot.js';
import { NODE_BACKENDS, nodeCommands, type NodeBackend, type RegisterVia, type RegistrationForm } from '../../lib/provide.js';
import { sampleGateway } from '../../lib/use.js';
import { cx, FIELD_LABEL, LABEL, NIGHT_PANEL, SEGMENT, SEGMENT_ITEM } from '../atlas/classes.js';
import { KeyText } from '../atlas/KeyDecoder.js';
import { StatusDot } from '../atlas/StatusDot.js';
import { NBSP } from '../atlas/tokens.js';
import { CodeBlock } from '../CodeBlock.js';
import { DataTable, type Column } from '../DataTable.js';
import { ServiceNotice } from '../ServiceNotice.js';
import { Empty, ErrorState } from '../States.js';
import { Missing } from '../Value.js';
import { CaptionLine, CautionText, CodeWord, glueLast, glueTime, Head2, PanelHead, PlaceholderNote, useGatewayNow } from '../use/parts.js';

export interface NodeSetupProps {
  readonly protocol: DeployedProtocol;
  readonly account: Address | undefined;
  readonly form: RegistrationForm;
  readonly backend: NodeBackend;
  readonly onBackend: (backend: NodeBackend) => void;
  readonly registered: boolean;
  /** Where the register form is for someone who would rather not run the register command (lib/provide.ts RegisterVia; default 'form'). */
  readonly registerVia?: RegisterVia | undefined;
}

/** The commands to run, in order, for the chosen backend. */
export function NodeSetup({ protocol, account, form, backend, onBackend, registered, registerVia }: NodeSetupProps) {
  // The commands point at a gateway people can reach: the configured one (the local stack's on a local
  // devnet), else a placeholder; never a local address on a public network or the Demo snapshot.
  const live = liveGatewayBase(protocol.chainId);
  const recorded = isSnapshotChain(protocol.chainId);
  // A seed account's public test key signs only on the local devnet; the Demo snapshot's commands are the
  // ones any provider runs (a key file of its own), since nothing there can run them.
  const demo = isDemoChain(protocol.chainId) && !recorded ? demoAccountOf(account) : undefined;
  const blocks = nodeCommands({
    backend,
    kind: form.kind,
    region: form.region,
    name: form.name,
    entity: form.entity,
    model: form.model,
    digest: form.digest,
    hardware: form.hardware,
    gatewaySocket: nodeSocketUrl(sampleGateway(live)),
    rpcUrl: (recorded ? undefined : rpcUrlOf(protocol.chainId)) ?? 'http://127.0.0.1:8545',
    devAccount: demo?.index,
    registered,
    registerVia,
  });
  const info = NODE_BACKENDS.find((b) => b.id === backend);
  return (
    <div className="grid min-w-0 gap-8 lg:grid-cols-12 lg:gap-x-6">
      <div className="min-w-0 lg:col-span-4">
        <p className={FIELD_LABEL}>Backend</p>
        <div role="group" aria-label="Backend" className={SEGMENT}>
          {NODE_BACKENDS.map((b) => (
            <button key={b.id} type="button" className={SEGMENT_ITEM} aria-pressed={backend === b.id} title={b.note} onClick={() => onBackend(b.id)}>
              {b.label}
            </button>
          ))}
        </div>
        {info ? <p className="mt-3 text-ui text-fg-2">{glueLast(`${info.note}.`)}</p> : null}
        <p className="mt-4 text-caption text-fg-3">
          Run from the repository root.{' '}
          {demo ? (
            <>
              <CodeWord>{`--dev-account ${demo.index}`}</CodeWord>
              {glueLast(` signs with ${demo.name}'s public Hardhat test key (local devnet only).`)}
            </>
          ) : (
            glueLast('The node signs with its own key file; it never sees a wallet.')
          )}{' '}
          {live === null ? (
            <PlaceholderNote snapshot={recorded} />
          ) : (
            <>
              Gateway{NBSP}
              <CodeWord>{live}</CodeWord>.
            </>
          )}
        </p>
      </div>
      <ol className="flex min-w-0 flex-col gap-4 lg:col-span-8" aria-label="Commands, in order">
        {blocks.map((b, i) => (
          <li key={b.title} className="min-w-0">
            <CodeBlock label={`${i + 1} · ${b.title}`} note={b.note} code={b.lines.join('\n')} />
          </li>
        ))}
      </ol>
    </div>
  );
}

/** A speed: "480.0 tok/s". In a sentence the unit is glued to the figure; alone in a narrow cell it may wrap under it. */
const tokText = (v: number | null, glued = true): string => (v === null ? '—' : `${v.toFixed(1)}${glued ? NBSP : ' '}tok/s`);

/** The provider's nodes and seats as the gateway measures them, or why there is nothing to show. */
export function GatewayMeasurement({ protocol, account }: { readonly protocol: DeployedProtocol; readonly account: Address }) {
  const gateway = useGatewayStatus(protocol.chainId);
  const base = gatewayBase(protocol.chainId);
  const q = useGatewayProviders(protocol.chainId, gateway.state === 'up');
  // The captions' "now" is the app's chain clock, like every other caption on the page (docs/DESIGN.md §6.2),
  // kept level with the gateway's chain time so a probe is never later than it.
  const now = useGatewayNow(protocol.chainId, q.data?.chainTime);
  if (base === null || gateway.state !== 'up') {
    return (
      <ServiceNotice
        service="gateway"
        status={gateway}
        what="Live measurement (your connected nodes, their probes and availability per series) comes from the metering gateway."
      />
    );
  }
  const recorded = isSnapshotChain(protocol.chainId);
  // The address people can reach; the Demo snapshot's gateway is a recording with none.
  const shownBase = liveGatewayBase(protocol.chainId);
  if (q.error) return <ErrorState label={shownBase ? `The gateway at ${shownBase} is not reachable` : 'The recorded gateway did not answer'} error={q.error} onRetry={() => void q.refetch()} />;
  const view = q.data;
  const m = view ? measurementOf(view, account) : undefined;

  const nodeColumns: Column<GatewayNode>[] = [
    { key: 'conn', header: 'Connection', mono: true, nowrap: true, primary: true, render: (n) => <span title={n.connectionId}>{n.connectionId.slice(0, 8)}</span> },
    {
      key: 'backend',
      header: 'Backend',
      mono: true,
      // A full row in the stacked phone layout; the version never breaks at its hyphen ("tne-" / "node/0.1.0").
      block: true,
      render: (n) => (
        <span>
          <span className="whitespace-nowrap">{n.backend}</span> <span className="whitespace-nowrap">{n.version}</span>
        </span>
      ),
    },
    {
      key: 'models',
      header: 'Models',
      mono: true,
      block: true,
      render: (n) => (n.models.length ? <span className="break-code">{n.models.map((mo) => mo.id).join(', ')}</span> : <Missing why="the node announced no model" />),
    },
    { key: 'jobs', header: <Head2 first="Jobs ok" second="/ failed" />, label: `Jobs ok${NBSP}/${NBSP}failed`, align: 'right', render: (n) => `${countText(n.jobsCompleted)} / ${countText(n.jobsFailed)}` },
    { key: 'inflight', header: <Head2 first="In" second="flight" />, label: 'In flight', align: 'right', hidePhone: true, render: (n) => countText(n.inflight) },
    { key: 'speed', header: <Head2 first="Last" second="speed" />, label: 'Last speed', align: 'right', nowrap: true, render: (n) => (n.tokPerSec === null ? <Missing why="no job or probe yet" /> : tokText(n.tokPerSec, false)) },
  ];

  type Seat = { readonly series: GatewaySeries; readonly seller: GatewaySeller };
  const seatColumns: Column<Seat>[] = [
    { key: 'series', header: 'Series', primary: true, render: (s) => <KeyText text={s.series.ticker} /> },
    { key: 'lots', header: 'Lots', align: 'right', render: (s) => countText(s.seller.lots) },
    {
      key: 'connected',
      header: 'Node',
      render: (s) =>
        s.seller.connected ? <StatusDot tone="ink" label="Connected" /> : <StatusDot tone="down" hollow label="Offline" title="no node of this provider is connected" />,
    },
    { key: 'probes', header: <Head2 first="Probes" second="passed" />, label: 'Probes passed', align: 'right', render: (s) => `${countText(s.seller.probesPassed)} / ${countText(s.seller.probes)}` },
    {
      key: 'availability',
      header: 'Availability',
      align: 'right',
      render: (s) =>
        s.seller.probes === 0 ? (
          <Missing why="no probe yet" />
        ) : s.seller.availabilityBps === 10_000 ? (
          <span title="probes passed / probes; the delivery report counts at most this share as delivered">{bpsText(s.seller.availabilityBps)}</span>
        ) : (
          <CautionText title="probes passed / probes; the delivery report counts at most this share as delivered">{bpsText(s.seller.availabilityBps)}</CautionText>
        ),
    },
    {
      key: 'last',
      header: 'Last probe',
      block: true,
      render: (s) => {
        const p = s.seller.lastProbe;
        if (!p) return <Missing why="no probe yet" />;
        // One run of text: the probe's chain time is glued to the speed before it, so a line never starts with "·".
        return (
          <span title={p.error ?? undefined} className="inline-flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <StatusDot tone={p.passed ? 'ink' : 'down'} label={p.passed ? 'Pass' : 'Fail'} />
            <span className="min-w-0">
              {tokText(p.tokPerSec)} vs floor {tokText(p.floorTokPerSec)}
              {p.chainTime !== null ? <span className="text-fg-3">{`${NBSP}· ${glueTime(timeCell(p.chainTime))}${NBSP}UTC`}</span> : null}
            </span>
          </span>
        );
      },
    },
  ];

  // The panel's head names the gateway and how often it probes: the captions keep the chain, the time and the count.
  const caption = (n: number, what: string) => (view ? <CaptionLine text={provenanceText({ chainId: protocol.chainId, at: now, n: [n, what] })} /> : undefined);

  return (
    <div className={cx(NIGHT_PANEL, 'min-w-0 p-5 md:p-6')}>
      <PanelHead
        label="Metering gateway"
        caption={
          view ? (
            <>
              <CaptionLine text={`${countText(view.nodes.length)} ${noun(view.nodes.length, 'node')} connected in all · probes every ${view.probeIntervalSeconds} s`} />
              {/* The address on a line of its own: a long word never left alone after a dot. */}
              {shownBase ? (
                <span className="block">
                  <CodeWord>{shownBase}</CodeWord>
                </span>
              ) : null}
            </>
          ) : (
            'Asking the gateway…'
          )
        }
        aside={recorded ? <StatusDot tone="ink" label="Recorded" /> : <StatusDot tone="live" label="Live" />}
      />
      <h3 className={cx(LABEL, 'mt-6')}>Your connected nodes</h3>
      <div className="mt-2 min-w-0">
        <DataTable
          label="Your connected nodes"
          mobile="stack2"
          columns={nodeColumns}
          rows={m?.nodes}
          loading={q.isLoading}
          rowKey={(n) => n.connectionId}
          empty={
            <Empty label="No node connected">
              {glueLast("None of the gateway's connected nodes signs as this account. Start one with the commands above; it shows here within seconds.")}
            </Empty>
          }
          caption={caption(m?.nodes.length ?? 0, noun(m?.nodes.length ?? 0, 'node'))}
        />
      </div>
      <h3 className={cx(LABEL, 'mt-8')}>Your seats in delivery</h3>
      <div className="mt-2 min-w-0">
        <DataTable
          label="Your seats in delivery"
          mobile="stack2"
          columns={seatColumns}
          rows={m?.seats}
          loading={q.isLoading}
          rowKey={(s) => `${s.series.seriesId}`}
          empty={
            <Empty label="No seat in delivery">
              {glueLast("A seat appears while a series you sold is inside its delivery window: the gateway routes buyers' requests to your node and probes it against the series' speed floor.")}
            </Empty>
          }
          caption={caption(m?.seats.length ?? 0, noun(m?.seats.length ?? 0, 'seat'))}
        />
      </div>
    </div>
  );
}
