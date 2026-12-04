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
import { buttonClass, cx } from './atlas/classes.js';
import { PAGE_COLUMN } from './Page.js';
import { Command, Notice } from './States.js';

/**
 * A network named with its chain id for a notice's title: "Avalanche Fuji (43113)"; a name that already
 * ends in brackets takes the id after a dot, "T&E Compute L1 (local) · chain 202612", never two pairs of
 * brackets (exported for tests).
 */
export function networkWithId(name: string, chainId: number): string {
  return name.trimEnd().endsWith(')') ? `${name} · chain ${chainId}` : `${name} (${chainId})`;
}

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

/** Inline: in place inside the page; otherwise the notice is the whole page, in the page column. */
const Frame = ({ inline, children }: { readonly inline: boolean; readonly children: ReactNode }) =>
  inline ? <div className="min-w-0">{children}</div> : <div className={cx(PAGE_COLUMN, 'pb-24 pt-10')}>{children}</div>;

function SwitchButtons({ protocol }: { readonly protocol: MissingProtocol }) {
  const select = useSelectNetwork();
  if (protocol.elsewhere.length === 0) return null;
  return (
    <>
      {protocol.elsewhere.map((n) => (
        <button key={n.id} type="button" className={buttonClass('ink', 'md')} onClick={() => select(n.id)}>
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
        title={`Not deployed on ${networkWithId(network.name, network.id)}`}
        level={inline ? 2 : 1}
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
            with <Command>pnpm dev</Command> (chain, contracts, seed, gateway, keeper and this app); to deploy elsewhere, run{' '}
            <Command>pnpm --filter @tne/contracts run deploy</Command> and rebuild the app.
          </p>
        )}
        {protocol.elsewhere.length === 0 ? <p className="text-caption text-fg-3">No network in this build has a deployment yet.</p> : null}
      </Notice>
    </Frame>
  );
}

function Live({ protocol, inline, children }: { readonly protocol: DeployedProtocol; readonly inline: boolean; readonly children: ReactNode }) {
  const live = useLiveness(protocol);
  const state = live.data;
  if (state && state.state !== 'ok') {
    const url = rpcUrlOf(protocol.chainId) ?? 'the RPC';
    const name = networkWithId(protocol.network.name, protocol.chainId);
    let title: string;
    let body: ReactNode;
    if (state.state === 'down') {
      title = `Cannot reach ${name}`;
      body = (
        <p>
          The RPC at <code>{url}</code> did not answer ({errorSummary(state.error)}).{' '}
          {protocol.network.local ? (
            <>
              Start the local stack with <Command>pnpm dev</Command>, or pick another network.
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
          local chain restarted? Redeploy with <Command>pnpm dev</Command>, then reload.
        </p>
      );
    }
    return (
      <Frame inline={inline}>
        <Notice
          kicker="Network"
          title={title}
          level={inline ? 2 : 1}
          actions={
            <button type="button" className={buttonClass('secondary', 'md')} onClick={() => void live.refetch()}>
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
