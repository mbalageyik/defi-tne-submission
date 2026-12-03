/**
 * Renders a page only when the selected network carries a live deployment; otherwise the full-width
 * notices of docs/DESIGN.md §7: "Not deployed on …" (with buttons to the networks that have one) and
 * "Cannot reach …" / "Contracts not found on …" (RPC down or a stale deployments file).
 */
import type { ReactNode } from 'react';
import { errorSummary } from '@tne/sdk';
import { rpcUrlOf } from '../lib/chains.js';
import { DeployedContext } from '../lib/deployedContext.js';
import { useProtocol, type DeployedProtocol, type MissingProtocol } from '../lib/protocol.js';
import { useLiveness } from '../lib/chainQueries.js';
import { useSelectNetwork } from './NetworkSelector.js';
import { Notice } from './States.js';

/** `inline`: the notice renders in place (inside a page) instead of as the whole page. */
export function ProtocolGate({ children, inline = false }: { readonly children: ReactNode; readonly inline?: boolean }) {
  const protocol = useProtocol();
  if (protocol.status === 'not-deployed') return <NotDeployed protocol={protocol} inline={inline} />;
  return (
    <Live protocol={protocol} inline={inline}>
      {children}
    </Live>
  );
}

const Frame = ({ inline, children }: { readonly inline: boolean; readonly children: ReactNode }) =>
  inline ? <div className="section">{children}</div> : <div className="wrap page">{children}</div>;

function SwitchButtons({ protocol }: { readonly protocol: MissingProtocol }) {
  const select = useSelectNetwork();
  if (protocol.elsewhere.length === 0) return null;
  return (
    <>
      {protocol.elsewhere.map((n) => (
        <button key={n.id} type="button" className="btn btn--primary" onClick={() => select(n.id)}>
          Switch to {n.name}
        </button>
      ))}
    </>
  );
}

function NotDeployed({ protocol, inline }: { readonly protocol: MissingProtocol; readonly inline: boolean }) {
  const { network, deployment, missing } = protocol;
  return (
    <Frame inline={inline}>
      <Notice
        kicker="Network"
        title={`Not deployed on ${network.name} (${network.id})`}
        actions={<SwitchButtons protocol={protocol} />}
      >
        {deployment ? (
          <p>
            The {deployment.mode} deployment on this chain lists {Object.keys(deployment.contracts).join(', ')} but not the market
            contracts ({missing.join(', ')}). In l1 mode the market runs on the T&amp;E L1; pick it in the network selector.
          </p>
        ) : (
          <p>
            This build carries no deployment for chain {network.id}. To run the market on your machine, start the whole local stack
            with <code>pnpm dev</code> (chain, contracts, seed, gateway, keeper and this app); to deploy elsewhere, run{' '}
            <code>pnpm --filter @tne/contracts run deploy</code> and rebuild the app.
          </p>
        )}
        {protocol.elsewhere.length === 0 ? <p className="caption">No network in this build has a deployment yet.</p> : null}
      </Notice>
    </Frame>
  );
}

function Live({ protocol, inline, children }: { readonly protocol: DeployedProtocol; readonly inline: boolean; readonly children: ReactNode }) {
  const live = useLiveness(protocol);
  const state = live.data;
  if (state && state.state !== 'ok') {
    const url = rpcUrlOf(protocol.chainId) ?? 'the RPC';
    const name = `${protocol.network.name} (${protocol.chainId})`;
    let title: string;
    let body: ReactNode;
    if (state.state === 'down') {
      title = `Cannot reach ${name}`;
      body = (
        <p>
          The RPC at <code>{url}</code> did not answer ({errorSummary(state.error)}).{' '}
          {protocol.network.local ? (
            <>
              Start the local stack with <code>pnpm dev</code>, or pick another network.
            </>
          ) : (
            'Try again shortly, or pick another network.'
          )}
        </p>
      );
    } else if (state.state === 'wrong-chain') {
      title = `${url} is not ${protocol.network.name}`;
      body = (
        <p>
          The RPC serves chain {state.rpcChainId}, but the deployment is for chain {protocol.chainId}. Point the build at the right
          RPC (VITE_LOCAL_RPC_URL, VITE_FUJI_RPC_URL or VITE_L1_RPC_URL).
        </p>
      );
    } else {
      title = `Contracts not found on ${name}`;
      body = (
        <p>
          No code at {state.missing.map((m) => `${m.name} (${m.address})`).join(', ')}. The deployments file is stale: was the
          local chain restarted? Redeploy with <code>pnpm dev</code>, then reload.
        </p>
      );
    }
    return (
      <Frame inline={inline}>
        <Notice
          kicker="Network"
          title={title}
          actions={
            <button type="button" className="btn" onClick={() => void live.refetch()}>
              Retry
            </button>
          }
        >
          {body}
        </Notice>
      </Frame>
    );
  }
  return <DeployedContext.Provider value={protocol}>{children}</DeployedContext.Provider>;
}
