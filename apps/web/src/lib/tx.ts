/**
 * Contract writes with feedback (docs/DESIGN.md §7): each step is simulated first (so a revert is
 * explained before the wallet opens), sent, and awaited; a toast follows it from "Confirm in wallet…"
 * through "Pending…" to "Confirmed in block n" or the failure in plain words, with an explorer link.
 * Multi-step plans (approve, then act) label each step "Step 1 of 2 · Approve tUSDC". Every confirmed
 * step refetches the chain data.
 */
import { useCallback, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAccount } from 'wagmi';
import { getPublicClient, simulateContract, switchChain, waitForTransactionReceipt, writeContract } from 'wagmi/actions';
import type { Abi, Address, Hex } from 'viem';
import { explorerUrl, TxError } from '@tne/sdk';
import { useToasts, type ToastApi } from '../components/Toast.js';
import { observeHead } from './clock.js';
import { explainError } from './errors.js';
import { countText } from './format.js';
import type { DeployedProtocol } from './protocol.js';
import { isSnapshotChain, SNAPSHOT_READ_ONLY } from './snapshotReplay.js';
import { wagmiConfig } from './wagmi.js';

export interface WriteRequest {
  readonly address: Address;
  readonly abi: Abi;
  readonly functionName: string;
  readonly args?: readonly unknown[];
}

export interface TxStep {
  /** Short imperative label: "Approve tUSDC", "Buy 2 lots". */
  readonly label: string;
  readonly request: WriteRequest;
}

export interface TxPlan {
  readonly steps: readonly TxStep[];
}

export type TxPhase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'switching' }
  | { readonly kind: 'confirm'; readonly step: number; readonly total: number; readonly label: string }
  | { readonly kind: 'pending'; readonly step: number; readonly total: number; readonly label: string; readonly hash: Hex };

/** "Step 1 of 2 · Approve tUSDC", or just the label for a single step. */
export function stepTitle(step: number, total: number, label: string): string {
  return total > 1 ? `Step ${step + 1} of ${total} · ${label}` : label;
}

export interface UseTx {
  readonly phase: TxPhase;
  readonly busy: boolean;
  /** Runs the plan; resolves true when every step confirmed. */
  run(plan: TxPlan): Promise<boolean>;
}

/** A write request ready for simulation: arguments filled in, sender and chain fixed. */
export interface PreparedWrite extends WriteRequest {
  readonly args: readonly unknown[];
  readonly account: Address;
  readonly chainId: number;
}

/** Everything executePlan needs from the wallet, the chain and the UI (wagmi in the app, fakes in tests). */
export interface TxDeps {
  readonly account: Address | undefined;
  readonly walletChainId: number | undefined;
  /** The chain the protocol is deployed on. */
  readonly chainId: number;
  readonly explorer: string | null;
  switchChain(chainId: number): Promise<void>;
  /** Simulates the call (a revert throws, decoded) and hands back the request to send. */
  simulate(request: PreparedWrite): Promise<unknown>;
  write(request: unknown): Promise<Hex>;
  wait(hash: Hex): Promise<{ readonly status: 'success' | 'reverted'; readonly blockNumber: bigint }>;
  /** Number and timestamp of a block (feeds the chain clock), undefined when unavailable. */
  block(blockNumber: bigint): Promise<{ readonly number: bigint; readonly timestamp: bigint } | undefined>;
  readonly toasts: Pick<ToastApi, 'push' | 'update'>;
  /** Refetches chain data after a confirmed step. */
  invalidate(): Promise<void>;
  setPhase(phase: TxPhase): void;
}

/**
 * Runs `plan` step by step: switch the wallet to the protocol's chain when needed, then per step
 * simulate, send, await the receipt, record the block time and refetch, with a toast following each
 * step. Stops at the first failure. True when every step confirmed.
 */
export async function executePlan(plan: TxPlan, deps: TxDeps): Promise<boolean> {
  const { account, chainId, toasts } = deps;
  if (isSnapshotChain(chainId)) {
    toasts.push({ kind: 'error', title: SNAPSHOT_READ_ONLY });
    return false;
  }
  if (!account) {
    toasts.push({ kind: 'error', title: 'Connect a wallet first' });
    return false;
  }
  const link = (hash: Hex): string | null => explorerUrl(chainId, 'tx', hash, deps.explorer);
  try {
    if (deps.walletChainId !== chainId) {
      deps.setPhase({ kind: 'switching' });
      try {
        await deps.switchChain(chainId);
      } catch (error) {
        const why = explainError(error);
        toasts.push({ kind: 'error', title: `Could not switch the wallet: ${why.title}`, detail: why.detail });
        return false;
      }
    }
    const total = plan.steps.length;
    for (let i = 0; i < total; i++) {
      const step = plan.steps[i]!;
      const title = stepTitle(i, total, step.label);
      deps.setPhase({ kind: 'confirm', step: i, total, label: step.label });
      const id = toasts.push({ kind: 'pending', title, body: 'Confirm in wallet…' });
      let hash: Hex | undefined;
      try {
        const request = await deps.simulate({ ...step.request, args: step.request.args ?? [], account, chainId });
        hash = await deps.write(request);
        deps.setPhase({ kind: 'pending', step: i, total, label: step.label, hash });
        toasts.update(id, { kind: 'pending', title, body: 'Pending…', hash, href: link(hash) });
        const receipt = await deps.wait(hash);
        if (receipt.status !== 'success') throw new TxError(`${step.label} reverted`, { hash });
        const block = await deps.block(receipt.blockNumber).catch(() => undefined);
        if (block) observeHead(chainId)(block);
        toasts.update(id, { kind: 'ok', title: `${title} · confirmed in block ${countText(receipt.blockNumber)}`, hash, href: link(hash) });
        await deps.invalidate();
      } catch (error) {
        const why = explainError(error, { functionName: step.request.functionName });
        toasts.update(id, { kind: 'error', title: `${title}: ${why.title}`, detail: why.detail, hash, href: hash ? link(hash) : null });
        return false;
      }
    }
    return true;
  } finally {
    deps.setPhase({ kind: 'idle' });
  }
}

export function useTx(protocol: DeployedProtocol): UseTx {
  const toasts = useToasts();
  const queryClient = useQueryClient();
  const { address, chainId: walletChainId } = useAccount();
  const [phase, setPhase] = useState<TxPhase>({ kind: 'idle' });
  const { chainId, explorer } = protocol;

  const run = useCallback(
    (plan: TxPlan): Promise<boolean> =>
      executePlan(plan, {
        account: address,
        walletChainId,
        chainId,
        explorer,
        switchChain: async (id) => {
          await switchChain(wagmiConfig, { chainId: id as never });
        },
        simulate: async (request) => (await simulateContract(wagmiConfig, request as never)).request,
        write: (request) => writeContract(wagmiConfig, request as never),
        wait: (hash) => waitForTransactionReceipt(wagmiConfig, { hash, chainId: chainId as never }),
        block: async (blockNumber) => {
          const block = await getPublicClient(wagmiConfig, { chainId: chainId as never })?.getBlock({ blockNumber });
          return block ? { number: block.number ?? blockNumber, timestamp: block.timestamp } : undefined;
        },
        toasts,
        invalidate: () => queryClient.invalidateQueries(),
        setPhase,
      }),
    [address, walletChainId, chainId, explorer, toasts, queryClient],
  );

  return { phase, busy: phase.kind !== 'idle', run };
}
