/**
 * Network selector: which chain the app reads. Marks networks without a market deployment. A demo
 * account follows the selection between local chains and the Demo snapshot (a recording of one, where
 * it views read-only) and disconnects when a public network is picked (demo accounts exist on the local
 * devnet only); a browser wallet is asked to switch when it writes.
 */
import { useId } from 'react';
import { useAccount, useDisconnect, useSwitchChain } from 'wagmi';
import { CHAINS } from '../lib/chains.js';
import { isDemoConnector } from '../lib/demoAccounts.js';
import { setSelectedChainId, useSelectedChainId } from '../lib/network.js';
import { MARKET_CONTRACTS } from '../lib/protocol.js';
import { appDeployments, isDemoChain, isRecordingBuild, isSnapshotChain, loadSnapshotMeta, snapshotMeta } from '../lib/snapshot.js';

const hasMarket = (chainId: number): boolean => {
  const d = appDeployments().find((x) => x.chainId === chainId);
  return d !== undefined && MARKET_CONTRACTS.every((name) => d.contracts[name] !== undefined);
};

/** A network as the selector lists it: "Avalanche Fuji · 43113", with "no market" where nothing is deployed; the snapshot by its name (its id is the app's own). */
export function networkOptionText(chainId: number, name: string, deployed: boolean): string {
  if (isSnapshotChain(chainId)) return name;
  return `${name.replace(/^T&E Compute L1/, 'T&E L1')} · ${chainId}${deployed ? '' : ' · no market'}`;
}

export function useSelectNetwork(): (chainId: number) => void {
  const { connector } = useAccount();
  const { switchChain } = useSwitchChain();
  const { disconnect } = useDisconnect();
  return (chainId: number) => {
    const apply = (): void => {
      setSelectedChainId(chainId);
      if (isDemoConnector(connector)) {
        if (isDemoChain(chainId)) switchChain({ chainId: chainId as never });
        else disconnect({ connector: connector as never });
      }
    };
    // The Demo snapshot's deployment (one small file) loads first, so its pages render at once.
    if (isSnapshotChain(chainId) && !isRecordingBuild() && !snapshotMeta()) void loadSnapshotMeta().catch(() => undefined).finally(apply);
    else apply();
  };
}

export function NetworkSelector() {
  const id = useId();
  const chainId = useSelectedChainId();
  const select = useSelectNetwork();
  return (
    <span className="row">
      <label className="visually-hidden" htmlFor={id}>
        Network
      </label>
      <select id={id} className="select select--network" value={chainId} onChange={(e) => select(Number(e.target.value))}>
        {CHAINS.map((c) => (
          <option key={c.id} value={c.id}>
            {networkOptionText(c.id, c.name, hasMarket(c.id))}
          </option>
        ))}
      </select>
    </span>
  );
}
