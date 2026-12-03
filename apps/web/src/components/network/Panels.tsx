/**
 * Network panels (docs/DESIGN.md §4.5): the deployment's contracts with what each does, its address (copy,
 * explorer) and whether code is there now; the T&E Compute L1 as its genesis defines it, with its
 * precompiles and an add-network button; the ICM link; and the local devnet's chain-time controls through
 * the keeper's dev server.
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Chain } from 'viem';
import { isLocalChain, type Deployment } from '@tne/sdk';
import { advanceTime } from '../../lib/devtools.js';
import { appEnv } from '../../lib/env.js';
import { explainError } from '../../lib/errors.js';
import { countText, durationText, moneyText, timeText } from '../../lib/format.js';
import { contractRows, L1_FACTS, PRECOMPILES, type ContractRow, type IcmView, type NetworkLive, type Precompile } from '../../lib/networkInfo.js';
import { useKeeperStatus, useKeeperTime } from '../../lib/pageQueries.js';
import { useKeeperService } from '../../lib/services.js';
import { buttonClass } from '../atlas/classes.js';
import { StatusDot } from '../atlas/StatusDot.js';
import { ServiceNotice } from '../ServiceNotice.js';
import { DataTable, type Column } from '../DataTable.js';
import { Empty } from '../States.js';
import { useToasts } from '../Toast.js';
import { AddNetworkButton } from '../Wallet.js';
import { Missing } from '../Value.js';
import { AddressValue, Code, Kv } from './Kv.js';

export function ContractsTable({ deployment, explorer, live }: { readonly deployment: Deployment; readonly explorer: string | null; readonly live: NetworkLive | undefined }) {
  const rows = contractRows(deployment, explorer);
  const columns: Column<ContractRow>[] = [
    { key: 'name', header: 'Contract', nowrap: true, primary: true, render: (r) => <span className="type-key text-fg">{r.name}</span> },
    { key: 'role', header: 'What it does', block: true, render: (r) => <span className="text-fg-2">{r.role}</span> },
    {
      key: 'address',
      header: 'Address',
      block: true,
      render: (r) => <AddressValue value={r.address} what={`${r.name} address`} href={r.href} />,
    },
    {
      key: 'code',
      header: 'Code',
      render: (r) => {
        const has = live?.code[r.name];
        if (has === undefined) return <Missing why="reading the chain" />;
        return has ? (
          <StatusDot tone="ink" label="Deployed" title="the address holds contract code on this chain" />
        ) : (
          <StatusDot tone="down" label="No code" title="nothing at this address: a stale deployments file or another chain" />
        );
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

export { AddNetworkButton };

export function L1Panel({ chain }: { readonly chain: Chain }) {
  const f = L1_FACTS.feeConfig;
  const columns: Column<Precompile>[] = [
    { key: 'name', header: 'Precompile', primary: true, render: (p) => <span className="font-medium text-fg">{p.name}</span> },
    { key: 'address', header: 'Address', block: true, render: (p) => <Code>{p.address}</Code> },
    { key: 'what', header: 'Why it is on', block: true, render: (p) => <span className="text-fg-2">{p.what}</span> },
    { key: 'key', header: 'Genesis key', hidePhone: true, render: (p) => <Code className="text-fg-2">{p.configKey}</Code> },
  ];
  return (
    <div className="flex min-w-0 flex-col gap-10">
      <div className="grid min-w-0 grid-cols-1 gap-x-12 gap-y-6 lg:grid-cols-2">
        <Kv
          label="The L1"
          rows={[
            { term: 'Chain id', value: <span className="tabular-nums">{L1_FACTS.chainId}</span> },
            { term: 'VM', value: <Code>{L1_FACTS.vm}</Code> },
            { term: 'Gas token', value: `${L1_FACTS.gasToken} · gas only, allocated by the native minter` },
            { term: 'Validators', value: L1_FACTS.validators },
            { term: 'Admin', value: <Code>{L1_FACTS.admin}</Code> },
            { term: 'RPC', value: <Code>{chain.rpcUrls.default.http[0] ?? '—'}</Code> },
          ]}
        />
        <Kv
          label="Fee market and Warp"
          rows={[
            { term: 'Block gas limit', value: <span className="tabular-nums">{countText(f.gasLimit)}</span> },
            { term: 'Target block rate', value: `${f.targetBlockRate} s` },
            { term: 'Min base fee', value: <span className="tabular-nums">{countText(f.minBaseFee)} wei</span> },
            { term: 'Target gas', value: <span className="tabular-nums">{countText(f.targetGas)} per 10 s</span> },
            {
              term: 'Warp quorum',
              value: `${L1_FACTS.warp.quorumNumerator}% of validator weight${L1_FACTS.warp.requirePrimaryNetworkSigners ? ' · Primary Network signers required' : ''}`,
            },
            { term: 'Allowlisted senders', value: <span className="tabular-nums">{L1_FACTS.txAllowListEnabled} at genesis</span> },
          ]}
        />
      </div>
      <DataTable label="Precompiles" columns={columns} rows={PRECOMPILES} rowKey={(p) => p.address} caption="enabled in the L1 genesis (l1/genesis.local.json) at the fixed subnet-evm addresses" />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <AddNetworkButton chain={chain} />
        <span className="text-caption text-fg-3">adds the L1 with this build's RPC URL (wallet_addEthereumChain)</span>
      </div>
    </div>
  );
}

const hex = (h: string): string => `${h.slice(0, 10)}…${h.slice(-6)}`;

export function IcmPanel({ icm, mode }: { readonly icm: IcmView | null; readonly mode: Deployment['mode'] | undefined }) {
  if (!icm) {
    return (
      <Empty label="Single chain: no ICM">
        {mode === 'single' ? (
          <>
            This deployment runs every contract on one chain. In <Code>l1</Code> mode the market runs on the T&amp;E Compute L1 and ICM carries published index points to an
            IndexMirror on C-Chain and moves USDC between a SettlementTokenHome on C-Chain and its remote on the L1.
          </>
        ) : (
          'The deployment for this network lists no ICM messenger.'
        )}
      </Empty>
    );
  }
  return (
    <Kv
      label="ICM link"
      rows={[
        {
          term: 'Messenger',
          value: (
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Code>{icm.messenger}</Code>
              {icm.messengerHasCode ? null : <StatusDot tone="down" label="No code" />}
            </span>
          ),
        },
        {
          term: 'This blockchain ID',
          value: (
            <Code title={icm.blockchainID}>
              {hex(icm.blockchainID)}
            </Code>
          ),
        },
        { term: 'Peer chain', value: icm.peerChainId ?? <Missing why="no peer chain in the deployment" /> },
        icm.broadcaster
          ? {
              term: 'IndexBroadcaster',
              value: (
                <span>
                  <Code>{icm.broadcaster.address}</Code> to the mirror <Code>{icm.broadcaster.mirror}</Code> on <Code title={icm.broadcaster.destinationBlockchainID}>{hex(icm.broadcaster.destinationBlockchainID)}</Code> · epoch{' '}
                  {String(icm.broadcaster.destinationEpoch)}
                </span>
              ),
            }
          : null,
        icm.mirror
          ? {
              term: 'IndexMirror',
              value: (
                <span>
                  <Code>{icm.mirror.address}</Code> from the broadcaster <Code>{icm.mirror.broadcaster}</Code> · {countText(icm.mirror.keys)} keys mirrored
                </span>
              ),
            }
          : null,
        icm.home
          ? {
              term: 'SettlementTokenHome',
              value: (
                <span>
                  <Code>{icm.home.address}</Code> · {moneyText(icm.home.locked)} locked for the remote <Code>{icm.home.remote}</Code>
                </span>
              ),
            }
          : null,
        icm.remote
          ? {
              term: 'SettlementTokenRemote',
              value: (
                <span>
                  <Code>{icm.remote.address}</Code> · {moneyText(icm.remote.totalSupply)} minted against the home <Code>{icm.remote.home}</Code>
                </span>
              ),
            }
          : null,
      ]}
    />
  );
}

const FORWARD: readonly { readonly seconds: number; readonly label: string }[] = [
  { seconds: 600, label: '+10 min' },
  { seconds: 3_600, label: '+1 h' },
  { seconds: 86_400, label: '+1 d' },
  { seconds: 7 * 86_400, label: '+7 d' },
];

export function DevnetPanel({ chainId }: { readonly chainId: number }) {
  const keeper = useKeeperService(chainId);
  const time = useKeeperTime(chainId);
  const status = useKeeperStatus(chainId);
  const queryClient = useQueryClient();
  const toasts = useToasts();
  const [busy, setBusy] = useState<number | null>(null);
  if (!isLocalChain(chainId)) return null;
  if (keeper.state !== 'up') {
    return (
      <ServiceNotice
        service="keeper"
        status={keeper}
        what="Fast-forward moves chain time through the keeper's dev server, which then lists, publishes and settles what fell due."
      />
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
    <div className="flex min-w-0 flex-col gap-8">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div role="group" aria-label="Fast-forward chain time" className="flex flex-wrap gap-2">
          {FORWARD.map((f) => (
            <button
              key={f.seconds}
              type="button"
              className={buttonClass('secondary', 'md')}
              disabled={busy !== null}
              aria-busy={busy === f.seconds || undefined}
              aria-label={`Move chain time ${f.label.slice(1)} forward`}
              onClick={() => void go(f.seconds, f.label)}
            >
              {busy === f.seconds ? `${f.label}…` : f.label}
            </button>
          ))}
        </div>
        <span className="max-w-prose text-caption text-fg-3">mines a block at the new time; the keeper then lists, publishes and settles what fell due</span>
      </div>
      <div className="grid min-w-0 grid-cols-1 gap-x-12 gap-y-6 lg:grid-cols-2">
        <Kv
          label="Chain time"
          rows={[
            { term: 'Chain time', value: t ? timeText(t.now) : <Missing why="reading the keeper" /> },
            { term: 'Ahead of wall clock', value: t ? durationText(BigInt(Math.max(0, t.aheadOfWallClockSeconds))) : <Missing why="reading the keeper" /> },
            { term: 'Chains moved', value: t ? t.chains.map((c) => `${c.chainId} at ${timeText(c.timestamp)}`).join(' · ') : <Missing why="reading the keeper" /> },
          ]}
        />
        <Kv
          label="Keeper"
          rows={[
            {
              term: 'Keeper',
              value: s ? (
                <span className="flex flex-wrap items-center gap-x-3">
                  <StatusDot tone="ink" hollow={!s.running} label={s.running ? 'ticking now' : 'idle between ticks'} />
                  <span>{countText(s.ticks)} ticks</span>
                </span>
              ) : (
                <Missing why="reading the keeper" />
              ),
            },
            {
              term: 'Done so far',
              value: s ? (
                `${countText(s.totals.listed)} listed · ${countText(s.totals.published)} published · ${countText(s.totals.settled)} settled · ${countText(s.totals.broadcasts)} broadcasts`
              ) : (
                <Missing why="reading the keeper" />
              ),
            },
            { term: 'Errors', value: s ? <span className={s.totals.errors > 0 ? 'text-down' : undefined}>{countText(s.totals.errors)}</span> : <Missing why="reading the keeper" /> },
            { term: 'Last tick', value: s?.lastTick ? `${timeText(s.lastTick.chainTime)} · ${countText(s.lastTick.durationMs)} ms` : <Missing why="no tick yet" /> },
            { term: 'Listing · settling', value: s ? `${s.listing} · via ${s.settleVia}` : <Missing why="reading the keeper" /> },
          ]}
        />
      </div>
    </div>
  );
}
