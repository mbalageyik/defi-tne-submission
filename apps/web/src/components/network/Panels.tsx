/**
 * Network panels (docs/DESIGN.md §4.5): the deployment's contracts with what each does, its address (copy,
 * explorer) and whether code is there now; the T&E Compute L1 as its genesis defines it, with its
 * precompiles and an add-network button; the ICM link; and the local devnet's chain-time controls through
 * the keeper's dev server.
 */
import { useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Chain } from 'viem';
import { explorerUrl, isLocalChain, type Deployment } from '@tne/sdk';
import { advanceTime } from '../../lib/devtools.js';
import { appEnv } from '../../lib/env.js';
import { explainError } from '../../lib/errors.js';
import { countText, durationText, moneyText, noun, plural, timeText } from '../../lib/format.js';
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
import { AddressValue, Code, CopyValue, EditionText, Kv, Prose } from './Kv.js';

export function ContractsTable({ deployment, explorer, live }: { readonly deployment: Deployment; readonly explorer: string | null; readonly live: NetworkLive | undefined }) {
  const rows = contractRows(deployment, explorer);
  const columns: Column<ContractRow>[] = [
    { key: 'name', header: 'Contract', nowrap: true, primary: true, render: (r) => <span className="type-key text-fg">{r.name}</span> },
    // prose: never one word alone on its last line, ERC-4626 and the like never broken at their hyphen
    { key: 'role', header: 'What it does', block: true, render: (r) => <Prose className="text-fg-2">{r.role}</Prose> },
    {
      key: 'address',
      header: 'Address',
      block: true,
      // from 1024 px each address is whole on one line beside its Copy button (13 px up to 1279 px, so the
      // column stays narrow enough for what the contract does)
      render: (r) => <AddressValue value={r.address} what={`${r.name} address`} href={r.href} className="lg:max-xl:text-code" wholeFromLg />,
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
      caption={`chain ${deployment.chainId} · ${deployment.mode} deployment · block ${countText(deployment.blockNumber)} · ${timeText(BigInt(Math.floor(Date.parse(deployment.deployedAt) / 1000)))} · n = ${rows.length} ${noun(rows.length, 'contract')}`}
    />
  );
}

export { AddNetworkButton };

/**
 * The precompiles the L1 genesis enables, as a ruled legend (two columns from 1024 px): the name, its
 * fixed address, why it is on and its genesis key, each whole on its own line, so no column squeezes an
 * address or a key into broken pieces.
 */
function PrecompileList() {
  return (
    <div className="min-w-0">
      <h3 className="type-label text-fg-3">Precompiles · enabled at genesis</h3>
      <ul aria-label="Precompiles" className="mt-3 grid min-w-0 grid-cols-1 gap-x-12 border-t border-fg lg:grid-cols-2">
        {PRECOMPILES.map((p: Precompile) => (
          <li key={p.address} className="flex min-w-0 flex-col gap-1 border-b border-rule py-3">
            <span className="text-ui font-semibold text-fg">{p.name}</span>
            {/* 13 px: the 42 characters fit one line at 390 px */}
            <Code className="text-code">{p.address}</Code>
            <span className="text-caption text-fg-2">{p.what}</span>
            <span className="text-caption text-fg-3">
              genesis key <Code className="text-fg-2">{p.configKey}</Code>
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-caption text-fg-3">enabled in the L1 genesis (l1/genesis.local.json) at the fixed subnet-evm addresses</p>
    </div>
  );
}

export function L1Panel({
  chain,
  readerLocal = true,
}: {
  readonly chain: Chain;
  /**
   * The page is read on a local chain. Off one (Fuji, the Demo snapshot) the L1 in this build is the one
   * run on a developer's machine: its RPC is a 127.0.0.1 address a visitor cannot reach, so the panel says
   * how to run it instead of showing the address or offering to add it to a wallet.
   */
  readonly readerLocal?: boolean | undefined;
}) {
  const f = L1_FACTS.feeConfig;
  const rpc = chain.rpcUrls.default.http[0];
  const onThisMachine = rpc !== undefined && /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(rpc);
  const runLocally = !readerLocal && onThisMachine;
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
            { term: 'Admin', value: <CopyValue value={L1_FACTS.admin} what="L1 admin address" /> },
            {
              term: 'RPC',
              value: runLocally ? (
                <span>
                  on your machine: <Code className="whitespace-nowrap">pnpm dev:multichain</Code> runs it
                </span>
              ) : (
                <Code>{rpc ?? '—'}</Code>
              ),
            },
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
      <PrecompileList />
      {runLocally ? (
        <p className="max-w-prose text-caption text-fg-3">
          This build&apos;s L1 runs on a developer&apos;s machine. Start the local stack with <Code className="whitespace-nowrap">pnpm dev:multichain</Code> and open this page there to add it to a wallet.
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <AddNetworkButton chain={chain} />
          <span className="text-caption text-fg-3">adds the L1 with this build's RPC URL (wallet_addEthereumChain)</span>
        </div>
      )}
    </div>
  );
}

/** What a value of the ICM link says under its address, in one caption line. */
const Says = ({ children }: { readonly children: ReactNode }) => <span className="block text-caption text-fg-2">{children}</span>;

/**
 * The ICM link of an `l1` or `multichain-local` deployment: the messenger, this chain's blockchain ID, the
 * peer chain, and the index broadcaster or mirror and the USDC bridge home or remote that this chain holds.
 * Every address and ID is whole (copy, and the explorer for this chain's own contracts); the far side's
 * addresses are named in the caption under each.
 */
export function IcmPanel({
  icm,
  mode,
  chainId,
  explorer = null,
}: {
  readonly icm: IcmView | null;
  readonly mode: Deployment['mode'] | undefined;
  /** This chain, for explorer links to its own contracts. */
  readonly chainId?: number | undefined;
  readonly explorer?: string | null | undefined;
}) {
  if (!icm) {
    return (
      <Empty label="Single chain: no ICM">
        {mode === 'single' ? (
          <>
            This deployment runs every contract on one chain. When the market runs on the T&amp;E Compute L1 (the l1 deployment mode), ICM carries published index points to
            an IndexMirror on C-Chain and moves USDC between a SettlementTokenHome on C-Chain and its remote on the L1.
          </>
        ) : (
          'The deployment for this network lists no ICM messenger.'
        )}
      </Empty>
    );
  }
  const href = (a: string): string | null => (chainId === undefined ? null : explorerUrl(chainId, 'address', a, explorer));
  return (
    <Kv
      label="ICM link"
      rows={[
        {
          term: 'Messenger',
          value: (
            <span className="flex flex-col gap-1.5">
              <AddressValue value={icm.messenger} what="ICM messenger address" href={href(icm.messenger)} />
              {icm.messengerHasCode ? null : <StatusDot tone="down" label="No code" title="nothing at this address: no messenger deployed on this chain" />}
            </span>
          ),
        },
        { term: 'This blockchain ID', value: <CopyValue value={icm.blockchainID} what="this chain's blockchain ID" /> },
        { term: 'Peer chain', value: icm.peerChainId ?? <Missing why="no peer chain in the deployment" /> },
        icm.broadcaster
          ? {
              term: 'IndexBroadcaster',
              value: (
                <span className="flex flex-col gap-1.5">
                  <AddressValue value={icm.broadcaster.address} what="IndexBroadcaster address" href={href(icm.broadcaster.address)} />
                  <Says>
                    to the mirror <Code>{icm.broadcaster.mirror}</Code> on <Code>{icm.broadcaster.destinationBlockchainID}</Code> · epoch {String(icm.broadcaster.destinationEpoch)}
                  </Says>
                </span>
              ),
            }
          : null,
        icm.mirror
          ? {
              term: 'IndexMirror',
              value: (
                <span className="flex flex-col gap-1.5">
                  <AddressValue value={icm.mirror.address} what="IndexMirror address" href={href(icm.mirror.address)} />
                  <Says>
                    from the broadcaster <Code>{icm.mirror.broadcaster}</Code> · {plural(icm.mirror.keys, 'key')} mirrored
                  </Says>
                </span>
              ),
            }
          : null,
        icm.home
          ? {
              term: 'SettlementTokenHome',
              value: (
                <span className="flex flex-col gap-1.5">
                  <AddressValue value={icm.home.address} what="SettlementTokenHome address" href={href(icm.home.address)} />
                  <Says>
                    {moneyText(icm.home.locked)} locked for the remote <Code>{icm.home.remote}</Code>
                  </Says>
                </span>
              ),
            }
          : null,
        icm.remote
          ? {
              term: 'SettlementTokenRemote',
              value: (
                <span className="flex flex-col gap-1.5">
                  <AddressValue value={icm.remote.address} what="SettlementTokenRemote address" href={href(icm.remote.address)} />
                  <Says>
                    {moneyText(icm.remote.totalSupply)} minted against the home <Code>{icm.remote.home}</Code>
                  </Says>
                </span>
              ),
            }
          : null,
      ]}
    />
  );
}

/**
 * The panel's own steps. Its group is named apart from the chain strip's "Fast-forward chain time (local
 * devnet)", so the /Fast-forward/ group the e2e journeys click stays one per page (docs/DESIGN.md §4.11);
 * each button's name starts with its visible label (WCAG 2.5.3).
 */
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
        <div role="group" aria-label="Chain time controls" className="flex flex-wrap gap-2">
          {FORWARD.map((f) => (
            <button
              key={f.seconds}
              type="button"
              className={buttonClass('secondary', 'md')}
              disabled={busy !== null}
              aria-busy={busy === f.seconds || undefined}
              aria-label={`${f.label}: move chain time ${f.label.slice(1)} forward`}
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
            // the keeper's own estimate of chain time (its last block plus the time since); the chain sheet shows the last block's
            { term: "Keeper's chain clock", value: t ? timeText(t.now) : <Missing why="reading the keeper" /> },
            { term: 'Ahead of wall clock', value: t ? durationText(BigInt(Math.max(0, t.aheadOfWallClockSeconds))) : <Missing why="reading the keeper" /> },
            { term: 'Latest block time', value: t ? t.chains.map((c) => `chain ${c.chainId}: ${timeText(c.timestamp)}`).join(' · ') : <Missing why="reading the keeper" /> },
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
                <EditionText
                  parts={[`${countText(s.totals.listed)} listed`, `${countText(s.totals.published)} published`, `${countText(s.totals.settled)} settled`, plural(s.totals.broadcasts, 'broadcast')]}
                />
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
