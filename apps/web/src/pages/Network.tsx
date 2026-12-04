/**
 * Network (docs/DESIGN.md §4.5): where the market runs. Sheet 1 the selected chain: a map of the deployment
 * drawn from its record (one chain, or the L1 and C-Chain joined by ICM), the chain's facts and its
 * Avalanche IDs when it is an L1; Sheet 2 every contract with what it does, its address and whether code is
 * there; Sheet 3 the index feeds; Sheet 4 the T&E Compute L1 as its genesis defines it; Sheet 5 the ICM
 * link; Sheet 6 on the local devnet, the chain-time controls. Works on networks without a market deployment.
 */
import { explorerUrl, isLocalChain, listDeployments, TNE_L1_CHAIN_ID } from '@tne/sdk';
import { cx } from '../components/atlas/classes.js';
import { Provenance } from '../components/atlas/Figure.js';
import { SheetHeader } from '../components/atlas/SheetHeader.js';
import { StatusDot } from '../components/atlas/StatusDot.js';
import { KeyLink } from '../components/cpi/KeyLink.js';
import { DeploymentMap } from '../components/network/DeploymentMap.js';
import { AddressValue, Code, EditionText, glued, Kv, TAP_LINK } from '../components/network/Kv.js';
import { AddNetworkButton, ContractsTable, DevnetPanel, IcmPanel, L1Panel } from '../components/network/Panels.js';
import { DataTable, type Column } from '../components/DataTable.js';
import { Page, PageHeader } from '../components/Page.js';
import { Empty, ErrorState } from '../components/States.js';
import { Missing } from '../components/Value.js';
import { CHAINS, networkInfo, rpcUrlOf } from '../lib/chains.js';
import { countText, noun, provenanceText, timeText } from '../lib/format.js';
import { avalancheIds, deploymentMap, feedRows, MODE_TEXT, networkLede, type ContractRow } from '../lib/networkInfo.js';
import { useNetworkLive } from '../lib/pageQueries.js';
import { useProtocol } from '../lib/protocol.js';
import { isSnapshotChain } from '../lib/snapshot.js';

/** The deployment's timing parameters, each only when the deployment file states it. */
export function paramsText(params: { readonly indexPeriod?: number | undefined; readonly reportGrace?: number | undefined }): string {
  const parts = [
    params.indexPeriod !== undefined ? `${countText(params.indexPeriod)} s` : null,
    params.reportGrace !== undefined ? `report grace ${countText(params.reportGrace)} s` : null,
  ].filter((p): p is string => p !== null);
  return parts.length > 0 ? parts.join(' · ') : 'not stated in the deployment file';
}

export function NetworkPage() {
  const protocol = useProtocol();
  return (
    <Page>
      <PageHeader kicker="Network" title="Chain and contracts" lede={networkLede(protocol.deployment, protocol.network.name)} aside={<NetworkEdition />} />
      <NetworkView />
    </Page>
  );
}

/** The edition line: the chain and block read, in corner brackets. */
function NetworkEdition() {
  const protocol = useProtocol();
  const live = useNetworkLive(protocol.chainId, protocol.deployment).data;
  if (!live) return null;
  return (
    <Provenance className="text-left">
      <span className="block">
        <EditionText parts={[`chain ${protocol.chainId}`, `block ${countText(live.head.number)}`]} />
      </span>
      <span className="block">chain time {timeText(live.head.timestamp)}</span>
    </Provenance>
  );
}

function NetworkView() {
  const protocol = useProtocol();
  const { chainId } = protocol;
  const deployment = protocol.deployment;
  const chain = CHAINS.find((c) => c.id === chainId);
  // the deployment's explorer, else the chain's own (Snowtrace on Fuji); local chains have none
  const explorer = (protocol.status === 'deployed' ? protocol.explorer : deployment?.explorer) ?? chain?.blockExplorers?.default.url ?? null;
  const live = useNetworkLive(chainId, deployment);
  const l1 = CHAINS.find((c) => c.id === TNE_L1_CHAIN_ID);
  const l = live.data;
  const mismatch = l && l.rpcChainId !== chainId;
  const feeds = deployment ? feedRows(deployment, explorer) : [];
  const ids = avalancheIds(deployment);
  const snapshot = isSnapshotChain(chainId);
  const map = deployment ? deploymentMap(deployment, listDeployments(), (id) => networkInfo(id).name) : null;
  const deployedAt = deployment ? BigInt(Math.floor(Date.parse(deployment.deployedAt) / 1000)) : null;
  // what the chain rows say while there is no head: the alert above names the failure in the same words
  const headWhy = live.isError ? 'the RPC is not answering' : 'reading the chain';

  const feedColumns: Column<ContractRow>[] = [
    {
      key: 'name',
      header: 'Key',
      nowrap: true,
      primary: true,
      render: (r) => <KeyLink label={r.name} whole code />,
    },
    { key: 'address', header: 'IndexFeed', block: true, render: (r) => <AddressValue value={r.address} what={`${r.name} feed address`} href={r.href} /> },
  ];

  return (
    <>
      <section aria-labelledby="chain-head">
        <SheetHeader
          sheet={1}
          label="Chain"
          id="chain-head"
          title={`${protocol.network.name}, chain ${chainId}`}
          dek={deployment ? `${MODE_TEXT[deployment.mode]}.` : 'No deployment of the market for this chain in this build.'}
          aside={
            isLocalChain(chainId) ? (
              <StatusDot tone="muted" hollow label={`${protocol.network.name}: test tokens, no value`} title="a chain on this machine: every token on it is a test token with no value" />
            ) : snapshot ? (
              <StatusDot tone="ink" label="Recorded snapshot" title="a read-only recording of a local run" />
            ) : null
          }
        />
        <div className="mt-8 flex min-w-0 flex-col gap-10">
          {live.isError ? <ErrorState label={`Cannot reach ${protocol.network.name} (${chainId})`} error={live.error} onRetry={() => void live.refetch()} /> : null}
          {map ? <DeploymentMap model={map} /> : null}
          <div className="grid min-w-0 grid-cols-1 gap-x-12 gap-y-6 lg:grid-cols-2">
            <Kv
              label="The chain"
              rows={[
                { term: 'Network', value: `${protocol.network.name} · chain id ${chainId}` },
                ...ids.map((id) => ({
                  term: id.label,
                  value: <AddressValue value={id.id} what={`${protocol.network.name} ${id.label}`} href={id.href} hrefLabel="P-Chain" noExplorer="no P-Chain explorer known" />,
                })),
                {
                  term: 'RPC',
                  value: snapshot ? (
                    // the recording answers every read: there is no RPC to point a wallet or a script at
                    <span>
                      none: replayed from the recording (<Code>{rpcUrlOf(chainId) ?? 'snapshot/rpc.json.gz'}</Code>)
                    </span>
                  ) : (
                    <Code>{rpcUrlOf(chainId) ?? '—'}</Code>
                  ),
                },
                {
                  term: 'Explorer',
                  value: explorer ? (
                    <a href={explorer} target="_blank" rel="noreferrer" className={cx('type-key break-code text-fg underline decoration-rule-2 underline-offset-4 hover:decoration-fg', TAP_LINK)}>
                      {explorer}
                    </a>
                  ) : (
                    <Missing why={isLocalChain(chainId) ? 'local chains have no block explorer' : 'no block explorer known for this network'} />
                  ),
                },
                { term: 'Block', value: l ? <span className="tabular-nums">{countText(l.head.number)}</span> : <Missing why={headWhy} /> },
                { term: 'Chain time', value: l ? timeText(l.head.timestamp) : <Missing why={headWhy} /> },
                mismatch ? { term: 'RPC reports', value: <span className="text-down">chain id {l.rpcChainId}: the RPC URL points at another chain</span> } : null,
              ]}
            />
            <Kv
              label="The deployment"
              rows={[
                { term: 'Deployment', value: deployment ? MODE_TEXT[deployment.mode] : 'none in this build' },
                { term: 'Deployed', value: deployment && deployedAt !== null ? `${timeText(deployedAt)} · block ${countText(deployment.blockNumber)}` : '—' },
                {
                  term: 'Deployer',
                  value: deployment ? <AddressValue value={deployment.deployer} what="deployer address" href={explorerUrl(chainId, 'address', deployment.deployer, explorer)} /> : '—',
                },
                { term: 'Index period', value: deployment ? paramsText(deployment.params) : '—' },
                { term: 'Wallet', value: snapshot ? 'none: a read-only recording' : chain ? <AddNetworkButton chain={chain} /> : '—' },
              ]}
            />
          </div>
          {l ? <p className="text-caption text-fg-3">{provenanceText({ chainId, block: l.head.number, at: l.head.timestamp })}</p> : null}
        </div>
      </section>

      <section aria-labelledby="contracts-head">
        <SheetHeader
          sheet={2}
          label="Deployment"
          id="contracts-head"
          title="Contracts"
          dek={
            deployment && deployedAt !== null
              ? `${countText(Object.keys(deployment.contracts).length)} contracts deployed at block ${countText(deployment.blockNumber)} on ${timeText(deployedAt)}: what each does, its address and whether its code is there now.`
              : undefined
          }
          aside={deployment ? (explorer ? 'addresses link to the explorer' : 'no explorer on this network') : undefined}
        />
        <div className="mt-8">
          {deployment ? (
            <ContractsTable deployment={deployment} explorer={explorer} live={l} />
          ) : (
            <Empty label={`No deployment on ${protocol.network.name}`}>
              This build carries no deployment for chain {chainId}. Pick another network in the header, or deploy and rebuild.
            </Empty>
          )}
        </div>
      </section>

      {feeds.length > 0 ? (
        <section aria-labelledby="netfeeds-head">
          <SheetHeader
            sheet={3}
            label="Reference prices"
            id="netfeeds-head"
            title="Index feeds"
            dek={glued('One IndexFeed per key, for other contracts: AggregatorV3Interface, 6 decimals, roundId = period. Open a key for its history.')}
          />
          <div className="mt-8">
            <DataTable label="Index feeds" columns={feedColumns} rows={feeds} rowKey={(r) => r.name} caption={`chain ${chainId} · n = ${feeds.length} ${noun(feeds.length, 'feed')}`} />
          </div>
        </section>
      ) : null}

      <section aria-labelledby="l1-head">
        <SheetHeader
          sheet={feeds.length > 0 ? 4 : 3}
          label="Avalanche L1"
          id="l1-head"
          title="T&E Compute L1"
          dek="The Avalanche L1 we are building for institutional throughput: KYB-gated senders, its own gas token and ICM to C-Chain, as its genesis defines it (l1/genesis.local.json)."
        />
        <div className="mt-8">{l1 ? <L1Panel chain={l1} readerLocal={isLocalChain(chainId)} /> : <Empty label="The L1 is not in this build" />}</div>
      </section>

      <section aria-labelledby="icm-head">
        <SheetHeader
          sheet={feeds.length > 0 ? 5 : 4}
          label="Messaging"
          id="icm-head"
          title="Interchain Messaging"
          dek="How the L1 and C-Chain pass index points and USDC to each other when the market runs on the L1."
        />
        <div className="mt-8">
          {!deployment ? (
            <Empty label="No ICM link">
              This build carries no deployment of the market on {protocol.network.name}, so there is no ICM link to read here.
            </Empty>
          ) : live.isLoading && deployment.icm ? (
            <p className="text-caption text-fg-3">Reading chain {chainId}…</p>
          ) : (
            <IcmPanel icm={l?.icm ?? null} mode={deployment.mode} chainId={chainId} explorer={explorer} />
          )}
        </div>
      </section>

      {isLocalChain(chainId) ? (
        <section aria-labelledby="devnet-head">
          <SheetHeader
            sheet={feeds.length > 0 ? 6 : 5}
            label="Local devnet"
            id="devnet-head"
            title="Chain time and the keeper"
            dek="On the local devnet the keeper's dev server moves chain time forward; the keeper then lists, publishes and settles what fell due."
          />
          <div className="mt-8">
            <DevnetPanel chainId={chainId} />
          </div>
        </section>
      ) : null}
    </>
  );
}
