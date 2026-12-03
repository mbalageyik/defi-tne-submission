/**
 * Provide (docs/DESIGN.md §9.4): the connected account's registry record or the register form,
 * collateral with deposit and withdraw, resting asks with cancel, primary positions with their
 * settlement outcome, and the node: tne-node commands for its backend and what the gateway measures.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { CollateralPanel } from '../components/provide/Collateral.js';
import { GatewayMeasurement, NodeSetup } from '../components/provide/NodeSetup.js';
import { AsksTable, PositionsTable } from '../components/provide/Positions.js';
import { EMPTY_REGISTRATION, RegisterForm, RegistryRecordView } from '../components/provide/Registry.js';
import { ConnectPrompt } from '../components/ConnectPrompt.js';
import { Glossary } from '../components/Glossary.js';
import { ProtocolGate } from '../components/ProtocolGate.js';
import { ErrorState } from '../components/States.js';
import { useDeployed } from '../lib/deployedContext.js';
import { useProviderConsole } from '../lib/pageQueries.js';
import type { NodeBackend, ProviderConsole, RegistrationForm } from '../lib/provide.js';
import { useTokenSymbol } from '../lib/queries.js';

export function ProvidePage() {
  return (
    <div className="wrap page">
      <div className="page-kicker">Provide</div>
      <h1 className="page-title">Sell graded throughput</h1>
      <p className="lede">
        Register a node, post collateral and sell primary lots of a series before its delivery window. Each position settles
        from the attested delivery report; a shortfall is paid from your collateral first, then the{' '}
        <Link to="/assurance">Delivery Assurance Fund</Link>.
      </p>
      <Glossary terms={['grade', 'collateral', 'exposure', 'imbalance']} />
      <ProtocolGate inline>
        <ProvideView />
      </ProtocolGate>
    </div>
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
  const reading = address !== undefined && data === undefined && !query.isError;

  const head = (id: string, title: string, note?: string) => (
    <div className="section__head">
      <h2 className="label" id={id}>
        {title}
      </h2>
      {note ? <span className="section__note">{note}</span> : null}
    </div>
  );

  return (
    <>
      <section className="section" aria-labelledby="registry-head">
        {head('registry-head', 'Registry', 'self-registration; an attestor qualifies grade and data class after probes')}
        {!address ? (
          <ConnectPrompt chainId={protocol.chainId} purpose="register a node and sell capacity" accounts={PROVIDE_DEMO_ACCOUNTS} />
        ) : query.isError ? (
          <ErrorState label="Could not read your provider record" error={query.error} onRetry={() => void query.refetch()} />
        ) : reading || !data ? (
          <p className="caption">Reading chain {protocol.chainId}…</p>
        ) : data.provider ? (
          <RegistryRecordView record={data.provider} history={data.history} />
        ) : (
          <RegisterForm protocol={protocol} params={data.params} form={form} onChange={setForm} backend={backend} onBackend={onBackend} />
        )}
      </section>

      {data ? (
        <>
          <section className="section" aria-labelledby="collateral-head">
            {head('collateral-head', 'Collateral', 'required = max(minimum, rate × open notional, default exposure); only the free part withdraws')}
            <CollateralPanel protocol={protocol} data={data} symbol={symbol} />
          </section>

          <section className="section" aria-labelledby="asks-head">
            {head('asks-head', 'Your asks', 'a resting primary ask reserves collateral; each fill adds its default exposure, so buyers fill only what your collateral covers')}
            <AsksTable protocol={protocol} data={data} />
          </section>

          <section className="section" aria-labelledby="positions-head">
            {head('positions-head', 'Positions', 'per series; settlement is permissionless once the window has ended')}
            <PositionsTable protocol={protocol} data={data} />
          </section>
        </>
      ) : null}

      <section className="section" aria-labelledby="node-head">
        {head('node-head', 'Node', 'tne-node connects your backend to the gateway, which routes buyers and probes your speed')}
        <NodeSetup
          protocol={protocol}
          account={address}
          form={nodeForm(form, data)}
          backend={backend}
          onBackend={onBackend}
          registered={data?.provider != null}
        />
      </section>

      {address ? (
        <section className="section" aria-labelledby="measure-head">
          {head('measure-head', 'Gateway measurement', 'live from the gateway: your nodes, probes and availability')}
          <GatewayMeasurement protocol={protocol} account={address} />
        </section>
      ) : null}
    </>
  );
}
