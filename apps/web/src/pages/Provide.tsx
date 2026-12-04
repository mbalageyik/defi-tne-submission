/**
 * Provide (docs/DESIGN.md §4.6): the connected account's registry record (or the register form) beside
 * where its node sits on the map, collateral with deposit and withdraw, resting asks with cancel,
 * primary positions with their settlement outcome, and the node: tne-node commands for its backend and
 * what the gateway measures. Six sheets, each opened by an ink rule.
 */
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { ProviderStatus } from '@tne/sdk';
import { CollateralPanel } from '../components/provide/Collateral.js';
import { NodeMap } from '../components/provide/NodeMap.js';
import { GatewayMeasurement, NodeSetup } from '../components/provide/NodeSetup.js';
import { AsksTable, PositionsTable } from '../components/provide/Positions.js';
import { Eligibility, EMPTY_REGISTRATION, RegisterForm, RegistryRecordView } from '../components/provide/Registry.js';
import { Provenance } from '../components/atlas/Figure.js';
import { buttonClass, cx } from '../components/atlas/classes.js';
import { SellerSummary, SellerTabs } from '../components/provide/SellerDesk.js';
import { ConnectPrompt } from '../components/ConnectPrompt.js';
import { Page, PageHeader } from '../components/Page.js';
import { ProtocolGate } from '../components/ProtocolGate.js';
import { ErrorState, Loading } from '../components/States.js';
import { glueDek, glueLast, LINK, SourceLine } from '../components/use/parts.js';
import { useDeployed } from '../lib/deployedContext.js';
import { countText, lotsText, moneyText, plural } from '../lib/format.js';
import { useProviderConsole } from '../lib/pageQueries.js';
import {
  eligibilityParts,
  eligibilityText,
  positionOutcome,
  type NodeBackend,
  type ProviderConsole,
  type RegisterVia,
  type RegistrationForm,
  type RegistryRecord,
} from '../lib/provide.js';
import { useTokenSymbol } from '../lib/queries.js';
import { isSnapshotChain } from '../lib/snapshot.js';

export function ProvidePage() {
  return (
    <Page>
      <PageHeader
        kicker="Provide"
        title="Sell graded throughput"
        lede={
          <>
            Register a node, post collateral and sell primary lots of a series before its delivery window. Each position settles
            from the attested delivery report; a shortfall is paid from your collateral first, then the{' '}
            <Link to="/assurance" className={LINK}>
              Delivery Assurance Fund
            </Link>
            .
          </>
        }
        glossary={['grade', 'collateral', 'exposure', 'imbalance']}
        aside={<Provenance>{glueLast('Read from ProviderRegistry, CapacityExchange and the metering gateway')}</Provenance>}
      />
      <ProtocolGate inline>
        <ProvideView />
      </ProtocolGate>
    </Page>
  );
}

/** Seed providers offered on the local devnet: a Local homelab and a data center. */
export const PROVIDE_DEMO_ACCOUNTS = [9, 5] as const;

const backendName = (b: NodeBackend): string => (b === 'llamacpp' ? 'llama.cpp' : b);

/** The node commands follow the registered record once there is one, else the form being filled in. */
export function nodeForm(form: RegistrationForm, data: ProviderConsole | undefined): RegistrationForm {
  const p = data?.provider;
  if (!p) return form;
  return {
    ...form,
    kind: p.kind,
    region: p.region,
    name: p.metadata?.name ?? form.name,
    model: p.metadata?.models?.[0] ?? form.model,
    digest: '',
  };
}

/** The Registry sheet's dek: who the account is on the registry, in a sentence (`failed`: the read failed). */
export function registryDek(data: ProviderConsole | undefined, connected: boolean, failed = false): string {
  if (!connected || (failed && !data)) return 'Self-registration on ProviderRegistry; an attestor probes the node, then qualifies its grade and data class.';
  if (!data) return 'Reading your registry record.';
  const p = data.provider;
  if (!p) return 'Not registered yet. The form calls ProviderRegistry.register; an attestor then probes the node and qualifies its grade and data class.';
  const name = p.metadata?.name ?? 'This node';
  switch (p.status) {
    case ProviderStatus.Qualified:
    case ProviderStatus.Deranked:
      return `${name} is ${p.status === ProviderStatus.Deranked ? 'deranked' : 'qualified'}: it may sell ${eligibilityText(p)}.`;
    case ProviderStatus.Suspended:
      return `${name} is suspended: no new selling; its open positions still settle.`;
    default:
      return `${name} is provisional: an attestor probes the node, then qualifies its grade and data class, and selling starts.`;
  }
}

/**
 * Where the Node sheet's register step points for the form (lib/provide.ts RegisterVia): above it once a
 * wallet is connected, after connecting for a visitor, nowhere on the Demo snapshot (nothing is signed
 * there) or when the account could not be read.
 */
export function registerVia(connected: boolean, failed: boolean, recorded: boolean): RegisterVia {
  if (recorded) return 'none';
  if (!connected) return 'connect';
  return failed ? 'none' : 'form';
}

/**
 * The Registry dek as it reads on the page: what the provider may sell set as one piece (Eligibility), so the
 * line never breaks inside "G2–G4" or before a dot; any other dek ends on two words glued together.
 */
function RegistryDekText({ text, record }: { readonly text: string; readonly record: RegistryRecord | null | undefined }) {
  const words = record && eligibilityParts(record) ? eligibilityText(record) : null;
  const at = words === null ? -1 : text.indexOf(words);
  if (!record || words === null || at < 0) return <>{glueLast(text)}</>;
  return (
    <>
      {text.slice(0, at)}
      <Eligibility record={record} />
      {text.slice(at + words.length)}
    </>
  );
}

/** The Gateway measurement sheet's label and dek: live on a running stack, the recorded time on the Demo snapshot. */
export function measureSheet(recorded: boolean): { readonly label: string; readonly dek: string } {
  return recorded
    ? { label: 'Recorded', dek: "What the metering gateway saw of your nodes at the recorded time: connections, probes against each series' speed floor, availability." }
    : { label: 'Live', dek: "What the metering gateway sees of your nodes right now: connections, probes against each series' speed floor, availability." };
}

/** The Collateral sheet's dek: what is free, and what the rest backs. */
export function collateralDek(data: ProviderConsole): string {
  const c = data.collateral;
  if (c.deposited === 0n) return 'Nothing deposited yet. Collateral backs every primary lot you sell until it settles.';
  if (c.required > c.deposited) return `${moneyText(c.deposited)} deposited, ${moneyText(c.required - c.deposited)} short of the ${moneyText(c.required)} your open sales require.`;
  return `${moneyText(c.free)} of ${moneyText(c.deposited)} is free to withdraw; the rest backs ${moneyText(c.openNotional)} of open notional.`;
}

/** The Your asks sheet's dek. */
export function asksDek(data: ProviderConsole): string {
  if (data.asks.length === 0) return 'No resting asks. A resting primary ask reserves collateral; each fill adds its default exposure.';
  const left = data.asks.reduce((t, a) => t + a.remaining, 0n);
  return `${plural(data.asks.length, 'resting ask')}, ${lotsText(left)} left. Buyers fill only what your collateral covers.`;
}

/** The Positions sheet's dek: how the sold series stand. */
export function positionsDek(data: ProviderConsole): string {
  const n = data.positions.length;
  if (n === 0) return 'No positions yet. Settlement is permissionless once a window has ended.';
  const outcomes = data.positions.map((p) => positionOutcome(p).kind);
  const open = outcomes.filter((k) => k === 'pending' || k === 'settleable').length;
  const short = outcomes.filter((k) => k === 'short').length;
  const sold = data.positions.reduce((t, p) => t + p.lots, 0n);
  return `${plural(n, 'series', 'series')}, ${lotsText(sold)} sold: ${countText(open)} open, ${countText(n - open)} settled${short > 0 ? `, ${countText(short)} short` : ', none short'}.`;
}

/** A compact section head: the title, one line under it, and the source on the right. */
function Head({ id, title, dek, aside }: { readonly id: string; readonly title: string; readonly dek?: ReactNode; readonly aside?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2 border-b border-rule pb-3">
      <div className="min-w-0 max-w-3xl">
        <h2 id={id} className="type-display text-h3 text-fg">
          {title}
        </h2>
        {dek ? <p className="mt-1 text-pretty text-ui text-fg-2">{dek}</p> : null}
      </div>
      {aside ? <div className="min-w-0 text-caption text-fg-3">{aside}</div> : null}
    </div>
  );
}

function ProvideView() {
  const protocol = useDeployed();
  const { address } = useAccount();
  const symbol = useTokenSymbol(protocol);
  const query = useProviderConsole(protocol, address);
  const [form, setForm] = useState<RegistrationForm>(EMPTY_REGISTRATION);
  const [backend, setBackend] = useState<NodeBackend>('ollama');
  const onBackend = (b: NodeBackend): void => {
    setBackend(b);
    setForm((f) => ({ ...f, backend: backendName(b) }));
  };
  const data = query.data && address && query.data.account.toLowerCase() === address.toLowerCase() ? query.data : undefined;
  // A failed read with nothing to show; a failed refresh keeps the last record on the page.
  const failed = address !== undefined && query.isError && data === undefined;
  // The account's sheets render while they are read, so nothing jumps and the sheet numbers hold when the
  // data arrives; they leave only when the read failed (the registry sheet says why, with Retry).
  const accountSheets = address !== undefined && !failed;
  const source = (contract: string): ReactNode =>
    data ? <SourceLine source={contract} chainId={protocol.chainId} block={data.head.number} at={data.now} /> : undefined;
  const record = data?.provider ?? null;
  const recorded = isSnapshotChain(protocol.chainId);
  const measure = measureSheet(recorded);

  const scrollTo = (id: string, focus?: string): void => {
    const el = document.getElementById(id);
    el?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    if (focus) window.setTimeout(() => document.querySelector<HTMLInputElement>(focus)?.focus({ preventScroll: true }), 400);
  };
  const registrySection = (
    <section aria-labelledby="registry-head" className="min-w-0">
      <Head id="registry-head" title="Registry" dek={<RegistryDekText text={registryDek(data, address !== undefined, failed)} record={data?.provider} />} aside={source('ProviderRegistry')} />
      <div className="mt-6 min-w-0">
        {!address ? (
          <ConnectPrompt chainId={protocol.chainId} purpose="register a node and sell capacity" accounts={PROVIDE_DEMO_ACCOUNTS} />
        ) : failed ? (
          <ErrorState label="Could not read your provider record" error={query.error} onRetry={() => void query.refetch()} />
        ) : !data ? (
          <Loading chainId={protocol.chainId} />
        ) : (
          <div className="grid min-w-0 gap-x-6 gap-y-10 lg:grid-cols-12">
            <div className="min-w-0 lg:col-span-7">
              {record ? (
                <RegistryRecordView record={record} history={data.history} />
              ) : (
                <RegisterForm protocol={protocol} params={data.params} form={form} onChange={setForm} backend={backend} onBackend={onBackend} />
              )}
            </div>
            {/* Beside a long form the map stays in view (under the sticky header) as the fields fill in. */}
            <div className="min-w-0 lg:sticky lg:top-[calc(var(--a-header)+16px)] lg:col-span-5 lg:self-start">
              {record ? (
                <NodeMap name={record.metadata?.name ?? ''} hardware={record.metadata?.hardware} region={record.region} kind={record.kind} source="record" />
              ) : (
                <NodeMap name={form.name} hardware={form.hardware} region={form.region} kind={form.kind} source="form" />
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );

  return (
    <>
      {/* a registered seller: the desk first (who it is, what is free, its orders and positions); else the registry form first */}
      {data && record ? (
        <div className="flex min-w-0 flex-col gap-4 lg:-mt-10">
          <SellerSummary
            data={data}
            symbol={symbol}
            actions={
              <>
                <button type="button" className={buttonClass('primary', 'md')} onClick={() => scrollTo('collateral-head', 'section[aria-labelledby="collateral-head"] input')}>
                  Deposit collateral
                </button>
                <button type="button" className={buttonClass('secondary', 'md')} onClick={() => scrollTo('collateral-head')}>
                  Withdraw collateral
                </button>
                <Link to="/markets" className={cx(buttonClass('secondary', 'md'), 'no-underline hover:no-underline')}>
                  Place an ask
                </Link>
              </>
            }
          />
          <SellerTabs data={data} orders={<AsksTable protocol={protocol} data={data} />} positions={<PositionsTable protocol={protocol} data={data} />} />
        </div>
      ) : (
        registrySection
      )}

      {accountSheets ? (
        <section aria-labelledby="collateral-head" className="min-w-0">
          <Head id="collateral-head" title="Collateral" dek={glueDek(data ? collateralDek(data) : 'Reading your collateral: what is deposited, what your open sales require and what is free.')} aside={source('CapacityExchange')} />
          <div className="mt-6 min-w-0">
            {data ? <CollateralPanel protocol={protocol} data={data} symbol={symbol} primary={record !== null} /> : <Loading chainId={protocol.chainId} />}
          </div>
        </section>
      ) : null}

      {accountSheets && !(data && record) ? (
        <section aria-label="Your trading" className="min-w-0">
          <Head id="asks-head" title="Your asks" dek={glueDek(data ? asksDek(data) : 'Reading your resting asks.')} />
          <div className="mt-6 min-w-0">{data ? <AsksTable protocol={protocol} data={data} /> : <Loading chainId={protocol.chainId} />}</div>
          <div className="mt-10">
            <Head id="positions-head" title="Positions" dek={glueDek(data ? positionsDek(data) : 'Reading your positions and how each settled.')} />
          </div>
          <div className="mt-6 min-w-0">{data ? <PositionsTable protocol={protocol} data={data} /> : <Loading chainId={protocol.chainId} />}</div>
        </section>
      ) : null}

      {data && record ? registrySection : null}

      <section aria-labelledby="node-head" className="min-w-0">
        <Head id="node-head" title="Node" dek={glueLast('tne-node connects your backend to the gateway, which routes buyers to it and probes its speed.')} />
        <div className="mt-6 min-w-0">
          <NodeSetup
            protocol={protocol}
            account={address}
            form={nodeForm(form, data)}
            backend={backend}
            onBackend={onBackend}
            registered={data?.provider != null}
            registerVia={registerVia(address !== undefined, failed, recorded)}
          />
        </div>
      </section>

      {address ? (
        <section aria-labelledby="measure-head" className="min-w-0">
          <Head id="measure-head" title="Gateway measurement" dek={glueLast(measure.dek)} aside={<span className="type-label text-fg-3">{measure.label}</span>} />
          <div className="mt-6 min-w-0">
            <GatewayMeasurement protocol={protocol} account={address} />
          </div>
        </section>
      ) : null}
    </>
  );
}
