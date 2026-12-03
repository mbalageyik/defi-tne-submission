/**
 * Network panels (docs/DESIGN.md §9.9): contracts with explorer links and whether each has code, the
 * T&E Compute L1 as its genesis defines it with an add-network button, the ICM link, and the local
 * devnet's chain-time controls through the keeper's dev server.
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Chain } from 'viem';
import { isLocalChain, type Deployment } from '@tne/sdk';
import { advanceTime } from '../../lib/devtools.js';
import { appEnv } from '../../lib/env.js';
import { explainError } from '../../lib/errors.js';
import { countText, durationText, moneyText, timeText } from '../../lib/format.js';
import { addChainToWallet, contractRows, injectedWallet, L1_FACTS, PRECOMPILES, type ContractRow, type IcmView, type NetworkLive, type Precompile } from '../../lib/networkInfo.js';
import { useKeeperStatus, useKeeperTime } from '../../lib/pageQueries.js';
import { useKeeperHealth } from '../../lib/queries.js';
import { CopyButton } from '../CopyButton.js';
import { DataTable, type Column } from '../DataTable.js';
import { Empty } from '../States.js';
import { StatusChip } from '../StatusChip.js';
import { useToasts } from '../Toast.js';
import { Missing } from '../Value.js';

export function ContractsTable({ deployment, explorer, live }: { readonly deployment: Deployment; readonly explorer: string | null; readonly live: NetworkLive | undefined }) {
  const rows = contractRows(deployment, explorer);
  const columns: Column<ContractRow>[] = [
    { key: 'name', header: 'Contract', mono: true, nowrap: true, primary: true, render: (r) => r.name },
    { key: 'role', header: 'What it does', block: true, render: (r) => <span className="mut">{r.role}</span> },
    {
      key: 'address',
      header: 'Address',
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
          <CopyButton text={r.address} />
        </span>
      ),
    },
    {
      key: 'code',
      header: 'Code',
      render: (r) => {
        const has = live?.code[r.name];
        if (has === undefined) return <Missing why="reading the chain" />;
        return has ? <StatusChip tone="ok" label="Deployed" /> : <StatusChip tone="critical" label="No code" title="nothing at this address: a stale deployments file or another chain" />;
      },
    },
  ];
  return (
    <DataTable
      label="Contracts"
      columns={columns}
      rows={rows}
      rowKey={(r) => r.name}
      caption={`chain ${deployment.chainId} · ${deployment.mode} deployment · block ${countText(deployment.blockNumber)} · ${timeText(BigInt(Math.floor(Date.parse(deployment.deployedAt) / 1000)))} · n = ${rows.length} contracts`}
    />
  );
}

/** Asks the browser wallet to add a chain; says why when it cannot. */
export function AddNetworkButton({ chain }: { readonly chain: Chain }) {
  const toasts = useToasts();
  const [busy, setBusy] = useState(false);
  const wallet = injectedWallet();
  if (!wallet) {
    return (
      <span className="row">
        <button type="button" className="btn btn--small" disabled>
          Add {chain.name} to wallet
        </button>
        <span className="reason">No browser wallet found</span>
      </span>
    );
  }
  return (
    <button
      type="button"
      className="btn btn--small"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        addChainToWallet(wallet, chain)
          .then(() => toasts.push({ kind: 'info', title: `${chain.name} added to the wallet`, body: `chain id ${chain.id}` }))
          .catch((e: unknown) => {
            const why = explainError(e);
            toasts.push({ kind: 'error', title: `Could not add ${chain.name}: ${why.title}`, detail: why.detail });
          })
          .finally(() => setBusy(false));
      }}
    >
      {busy ? 'Confirm in wallet…' : `Add ${chain.name} to wallet`}
    </button>
  );
}

export function L1Panel({ chain }: { readonly chain: Chain }) {
  const f = L1_FACTS.feeConfig;
  const columns: Column<Precompile>[] = [
    { key: 'name', header: 'Precompile', primary: true, render: (p) => p.name },
    { key: 'address', header: 'Address', mono: true, block: true, render: (p) => <span className="addr">{p.address}</span> },
    { key: 'what', header: 'Why it is on', block: true, render: (p) => <span className="mut">{p.what}</span> },
    { key: 'key', header: 'Genesis key', mono: true, hidePhone: true, render: (p) => p.configKey },
  ];
  return (
    <div className="stack">
      <div className="split">
        <dl className="kv kv--wrap">
          <dt>Chain id</dt>
          <dd className="num">{L1_FACTS.chainId}</dd>
          <dt>VM</dt>
          <dd>{L1_FACTS.vm}</dd>
          <dt>Gas token</dt>
          <dd>{L1_FACTS.gasToken} · gas only, allocated by the native minter</dd>
          <dt>Validators</dt>
          <dd>{L1_FACTS.validators}</dd>
          <dt>Admin</dt>
          <dd className="addr">{L1_FACTS.admin}</dd>
          <dt>RPC</dt>
          <dd className="addr">{chain.rpcUrls.default.http[0] ?? '—'}</dd>
        </dl>
        <dl className="kv kv--wrap">
          <dt>Block gas limit</dt>
          <dd className="num">{countText(f.gasLimit)}</dd>
          <dt>Target block rate</dt>
          <dd>{f.targetBlockRate} s</dd>
          <dt>Min base fee</dt>
          <dd className="num">{countText(f.minBaseFee)} wei</dd>
          <dt>Target gas</dt>
          <dd className="num">{countText(f.targetGas)} per 10 s</dd>
          <dt>Warp quorum</dt>
          <dd>
            {L1_FACTS.warp.quorumNumerator}% of validator weight{L1_FACTS.warp.requirePrimaryNetworkSigners ? ' · Primary Network signers required' : ''}
          </dd>
          <dt>Allowlisted senders</dt>
          <dd className="num">{L1_FACTS.txAllowListEnabled} at genesis</dd>
        </dl>
      </div>
      <DataTable label="Precompiles" columns={columns} rows={PRECOMPILES} rowKey={(p) => p.address} caption="enabled in the L1 genesis (l1/genesis.local.json) at the fixed subnet-evm addresses" />
      <div className="row">
        <AddNetworkButton chain={chain} />
        <span className="caption">adds the L1 with this build's RPC URL (wallet_addEthereumChain)</span>
      </div>
    </div>
  );
}

const hex = (h: string): string => `${h.slice(0, 10)}…${h.slice(-6)}`;

export function IcmPanel({ icm, mode }: { readonly icm: IcmView | null; readonly mode: Deployment['mode'] | undefined }) {
  if (!icm) {
    return (
      <Empty label="Single chain: no ICM">
        {mode === 'single'
          ? 'This deployment runs every contract on one chain. In l1 mode the market runs on the T&E Compute L1 and ICM carries published index points to an IndexMirror on C-Chain and moves USDC between a SettlementTokenHome on C-Chain and its remote on the L1.'
          : 'The deployment for this network lists no ICM messenger.'}
      </Empty>
    );
  }
  return (
    <div className="stack">
      <dl className="kv kv--wrap">
        <dt>Messenger</dt>
        <dd className="addr">
          {icm.messenger} {icm.messengerHasCode ? null : <StatusChip tone="critical" label="No code" />}
        </dd>
        <dt>This blockchain ID</dt>
        <dd className="mono" title={icm.blockchainID}>
          {hex(icm.blockchainID)}
        </dd>
        <dt>Peer chain</dt>
        <dd>{icm.peerChainId ?? <Missing why="no peer chain in the deployment" />}</dd>
        {icm.broadcaster ? (
          <>
            <dt>IndexBroadcaster</dt>
            <dd>
              <span className="addr">{icm.broadcaster.address}</span> → mirror <span className="addr">{icm.broadcaster.mirror}</span> on{' '}
              <span className="mono">{hex(icm.broadcaster.destinationBlockchainID)}</span> · epoch {String(icm.broadcaster.destinationEpoch)}
            </dd>
          </>
        ) : null}
        {icm.mirror ? (
          <>
            <dt>IndexMirror</dt>
            <dd>
              <span className="addr">{icm.mirror.address}</span> from broadcaster <span className="addr">{icm.mirror.broadcaster}</span> · {countText(icm.mirror.keys)} keys
              mirrored
            </dd>
          </>
        ) : null}
        {icm.home ? (
          <>
            <dt>SettlementTokenHome</dt>
            <dd>
              <span className="addr">{icm.home.address}</span> · {moneyText(icm.home.locked)} locked for the remote <span className="addr">{icm.home.remote}</span>
            </dd>
          </>
        ) : null}
        {icm.remote ? (
          <>
            <dt>SettlementTokenRemote</dt>
            <dd>
              <span className="addr">{icm.remote.address}</span> · {moneyText(icm.remote.totalSupply)} minted against the home <span className="addr">{icm.remote.home}</span>
            </dd>
          </>
        ) : null}
      </dl>
    </div>
  );
}

const FORWARD: readonly { readonly seconds: number; readonly label: string }[] = [
  { seconds: 600, label: '+10 min' },
  { seconds: 3_600, label: '+1 h' },
  { seconds: 86_400, label: '+1 d' },
  { seconds: 7 * 86_400, label: '+7 d' },
];

export function DevnetPanel({ chainId }: { readonly chainId: number }) {
  const health = useKeeperHealth(chainId);
  const time = useKeeperTime(chainId);
  const status = useKeeperStatus(chainId);
  const queryClient = useQueryClient();
  const toasts = useToasts();
  const [busy, setBusy] = useState<number | null>(null);
  if (!isLocalChain(chainId)) return null;
  if (health.data !== true) {
    return (
      <Empty label="Keeper dev server not reachable">
        Fast-forward needs the keeper with time travel on at {appEnv.keeperUrl} (VITE_KEEPER_URL): <code>pnpm dev</code> starts it.
      </Empty>
    );
  }
  const go = async (seconds: number, label: string): Promise<void> => {
    setBusy(seconds);
    try {
      await advanceTime(appEnv.keeperUrl, seconds);
      await queryClient.invalidateQueries();
      toasts.push({ kind: 'info', title: `Chain time moved ${label.slice(1)} forward`, body: `${countText(seconds)} s · the keeper ran its tick` });
    } catch (error) {
      const why = explainError(error);
      toasts.push({ kind: 'error', title: `Fast-forward failed: ${why.title}`, detail: why.detail });
    } finally {
      setBusy(null);
    }
  };
  const t = time.data;
  const s = status.data;
  return (
    <div className="stack">
      <div className="row" role="group" aria-label="Fast-forward chain time">
        {FORWARD.map((f) => (
          <button key={f.seconds} type="button" className="btn" disabled={busy !== null} onClick={() => void go(f.seconds, f.label)}>
            {busy === f.seconds ? '…' : f.label}
          </button>
        ))}
        <span className="caption">mines a block at the new time; the keeper then lists, publishes and settles what fell due</span>
      </div>
      <div className="split">
        <dl className="kv kv--wrap">
          <dt>Chain time</dt>
          <dd>{t ? timeText(t.now) : <Missing why="reading the keeper" />}</dd>
          <dt>Ahead of wall clock</dt>
          <dd>{t ? durationText(BigInt(Math.max(0, t.aheadOfWallClockSeconds))) : <Missing why="reading the keeper" />}</dd>
          <dt>Chains moved</dt>
          <dd>{t ? t.chains.map((c) => `${c.chainId} at ${timeText(c.timestamp)}`).join(' · ') : <Missing why="reading the keeper" />}</dd>
        </dl>
        <dl className="kv kv--wrap">
          <dt>Keeper</dt>
          <dd>{s ? `${countText(s.ticks)} ticks · ${s.running ? 'ticking now' : 'idle between ticks'}` : <Missing why="reading the keeper" />}</dd>
          <dt>Done so far</dt>
          <dd>
            {s
              ? `${countText(s.totals.listed)} listed · ${countText(s.totals.published)} published · ${countText(s.totals.settled)} settled · ${countText(s.totals.broadcasts)} broadcasts`
              : '—'}
          </dd>
          <dt>Errors</dt>
          <dd className={s && s.totals.errors > 0 ? 'tone-critical' : undefined}>{s ? countText(s.totals.errors) : '—'}</dd>
          <dt>Last tick</dt>
          <dd>{s?.lastTick ? `${timeText(s.lastTick.chainTime)} · ${countText(s.lastTick.durationMs)} ms` : <Missing why="no tick yet" />}</dd>
          <dt>Listing · settling</dt>
          <dd>{s ? `${s.listing} · via ${s.settleVia}` : '—'}</dd>
        </dl>
      </div>
    </div>
  );
}
