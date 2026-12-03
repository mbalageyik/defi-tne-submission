/**
 * Network (docs/DESIGN.md §9.9): the selected chain (RPC, block, chain time, deployment mode), every
 * contract of its deployment with explorer links and code checks, the index feeds, the T&E Compute
 * L1 (chain id 202612, precompiles, validators, add-network), the ICM link, and on the local devnet
 * the chain-time controls. Works on networks without a market deployment too.
 */
import { Link } from 'react-router-dom';
import { isLocalChain, TNE_L1_CHAIN_ID } from '@tne/sdk';
import { AddNetworkButton, ContractsTable, DevnetPanel, IcmPanel, L1Panel } from '../components/network/Panels.js';
import { DataTable, type Column } from '../components/DataTable.js';
import { Empty, ErrorState } from '../components/States.js';
import { StatusChip } from '../components/StatusChip.js';
import { Missing } from '../components/Value.js';
import { CHAINS, rpcUrlOf } from '../lib/chains.js';
import { countText, provenanceText, timeText } from '../lib/format.js';
import { feedRows, MODE_TEXT, type ContractRow } from '../lib/networkInfo.js';
import { useNetworkLive } from '../lib/pageQueries.js';
import { useProtocol } from '../lib/protocol.js';
import { isSnapshotChain } from '../lib/snapshot.js';
import { CopyButton } from '../components/CopyButton.js';

export function NetworkPage() {
  return (
    <div className="wrap page">
      <div className="page-kicker">Network</div>
      <h1 className="page-title">Chain and contracts</h1>
      <p className="lede">
        Where the market runs: the selected chain, the contracts of its deployment, the index feeds other contracts read, and the
        T&amp;E Compute L1 we are building for institutional throughput, linked to C-Chain over Interchain Messaging.
      </p>
      <NetworkView />
    </div>
  );
}

/** The deployment's timing parameters, each only when the deployment file states it. */
export function paramsText(params: { readonly indexPeriod?: number | undefined; readonly reportGrace?: number | undefined }): string {
  const parts = [
    params.indexPeriod !== undefined ? `${countText(params.indexPeriod)} s` : null,
    params.reportGrace !== undefined ? `report grace ${countText(params.reportGrace)} s` : null,
  ].filter((p): p is string => p !== null);
  return parts.length > 0 ? parts.join(' · ') : 'not stated in the deployment file';
}

function NetworkView() {
  const protocol = useProtocol();
  const { chainId } = protocol;
  const deployment = protocol.deployment;
  const explorer = protocol.status === 'deployed' ? protocol.explorer : deployment?.explorer ?? null;
  const live = useNetworkLive(chainId, deployment);
  const chain = CHAINS.find((c) => c.id === chainId);
  const l1 = CHAINS.find((c) => c.id === TNE_L1_CHAIN_ID);
  const l = live.data;
  const mismatch = l && l.rpcChainId !== chainId;
  const feeds = deployment ? feedRows(deployment, explorer) : [];

  const feedColumns: Column<ContractRow>[] = [
    { key: 'name', header: 'Key', mono: true, nowrap: true, primary: true, render: (r) => <Link to={`/index/${encodeURIComponent(r.name)}`}>{r.name}</Link> },
    {
      key: 'address',
      header: 'IndexFeed',
      mono: true,
      block: true,
      render: (r) => (
        <span className="row net-address">
          {r.href ? (
            <a className="addr" href={r.href} target="_blank" rel="noreferrer" title={r.address}>
              {r.address} ↗
            </a>
          ) : (
            <span className="addr" title={`${r.address} (no block explorer on this network)`}>
              {r.address}
            </span>
          )}
          <CopyButton text={r.address} what={`${r.name} feed address`} />
        </span>
      ),
    },
  ];

  return (
    <>
      <section className="section" aria-labelledby="chain-head">
        <div className="section__head">
          <h2 className="label" id="chain-head">
            Chain
          </h2>
          {isLocalChain(chainId) ? <StatusChip tone="neutral" variant="dashed" label="Local devnet" title="test tokens, no value" /> : null}
          {isSnapshotChain(chainId) ? <StatusChip tone="neutral" variant="dashed" label="Recorded snapshot" title="a read-only recording of a local run" /> : null}
        </div>
        {live.isError ? (
          <ErrorState label={`Cannot reach ${protocol.network.name} (${chainId})`} error={live.error} onRetry={() => void live.refetch()} />
        ) : null}
        <div className="split">
          <dl className="kv kv--wrap">
            <dt>Network</dt>
            <dd>
              {protocol.network.name} · chain id <span className="num">{chainId}</span>
            </dd>
            <dt>RPC</dt>
            <dd className="addr">{rpcUrlOf(chainId) ?? '—'}</dd>
            <dt>Explorer</dt>
            <dd>
              {explorer ? (
                <a href={explorer} target="_blank" rel="noreferrer">
                  {explorer} ↗
                </a>
              ) : (
                <Missing why="local chains have no block explorer" />
              )}
            </dd>
            <dt>Block</dt>
            <dd className="num">{l ? countText(l.head.number) : <Missing why="reading the chain" />}</dd>
            <dt>Chain time</dt>
            <dd>{l ? timeText(l.head.timestamp) : <Missing why="reading the chain" />}</dd>
            {mismatch ? (
              <>
                <dt>RPC reports</dt>
                <dd className="tone-critical">chain id {l.rpcChainId}: the RPC URL points at another chain</dd>
              </>
            ) : null}
          </dl>
          <dl className="kv kv--wrap">
            <dt>Deployment</dt>
            <dd>{deployment ? MODE_TEXT[deployment.mode] : 'none in this build'}</dd>
            <dt>Deployed</dt>
            <dd>{deployment ? `${timeText(BigInt(Math.floor(Date.parse(deployment.deployedAt) / 1000)))} · block ${countText(deployment.blockNumber)}` : '—'}</dd>
            <dt>Deployer</dt>
            <dd className="addr">{deployment?.deployer ?? '—'}</dd>
            <dt>Index period</dt>
            <dd>{deployment ? paramsText(deployment.params) : '—'}</dd>
            <dt>Wallet</dt>
            <dd>{isSnapshotChain(chainId) ? 'none: a read-only recording' : chain ? <AddNetworkButton chain={chain} /> : '—'}</dd>
          </dl>
        </div>
        {l ? <p className="caption">{provenanceText({ chainId, block: l.head.number, at: l.head.timestamp })}</p> : null}
      </section>

      <section className="section" aria-labelledby="contracts-head">
        <div className="section__head">
          <h2 className="label" id="contracts-head">
            Contracts
          </h2>
          <span className="section__note">{explorer ? 'addresses link to the explorer' : 'no explorer on this network'}</span>
        </div>
        {deployment ? (
          <ContractsTable deployment={deployment} explorer={explorer} live={l} />
        ) : (
          <Empty label={`No deployment on ${protocol.network.name}`}>
            This build carries no deployment for chain {chainId}. Pick another network in the header, or deploy and rebuild.
          </Empty>
        )}
      </section>

      {feeds.length > 0 ? (
        <section className="section" aria-labelledby="netfeeds-head">
          <div className="section__head">
            <h2 className="label" id="netfeeds-head">
              Index feeds
            </h2>
            <span className="section__note">AggregatorV3Interface, 6 decimals, roundId = period</span>
          </div>
          <DataTable label="Index feeds" columns={feedColumns} rows={feeds} rowKey={(r) => r.name} caption={`chain ${chainId} · n = ${feeds.length} feeds`} />
        </section>
      ) : null}

      <section className="section" aria-labelledby="l1-head">
        <div className="section__head">
          <h2 className="label" id="l1-head">
            T&amp;E Compute L1
          </h2>
          <span className="section__note">an Avalanche L1 with KYB-gated senders; genesis in l1/genesis.local.json</span>
        </div>
        {l1 ? <L1Panel chain={l1} /> : <Empty label="The L1 is not in this build" />}
      </section>

      <section className="section" aria-labelledby="icm-head">
        <div className="section__head">
          <h2 className="label" id="icm-head">
            ICM
          </h2>
          <span className="section__note">Interchain Messaging between the L1 and C-Chain</span>
        </div>
        {live.isLoading && deployment?.icm ? <p className="caption">Reading chain {chainId}…</p> : <IcmPanel icm={l?.icm ?? null} mode={deployment?.mode} />}
      </section>

      {isLocalChain(chainId) ? (
        <section className="section" aria-labelledby="devnet-head">
          <div className="section__head">
            <h2 className="label" id="devnet-head">
              Local devnet
            </h2>
            <span className="section__note">keeper dev server: fast-forward chain time</span>
          </div>
          <DevnetPanel chainId={chainId} />
        </section>
      ) : null}
    </>
  );
}
