/**
 * Header tool that depends on the network: fast-forward (local devnet with the keeper's dev server
 * running). The tUSDC faucet is in Faucet.tsx, loaded once a wallet is connected.
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isLocalChain } from '@tne/sdk';
import { advanceTime } from '../lib/devtools.js';
import { appEnv } from '../lib/env.js';
import { explainError } from '../lib/errors.js';
import { countText } from '../lib/format.js';
import { useKeeperService } from '../lib/services.js';
import { useToasts } from './Toast.js';

const STEPS: readonly { readonly seconds: number; readonly label: string }[] = [
  { seconds: 3_600, label: '+1 h' },
  { seconds: 86_400, label: '+1 d' },
];

/**
 * +1 h / +1 d on the local devnet while the keeper's dev server answers. Otherwise nothing in the
 * header: the Network page's Local devnet section says how to start it (`pnpm dev`).
 */
export function FastForward({ chainId }: { readonly chainId: number }) {
  const keeper = useKeeperService(chainId);
  const queryClient = useQueryClient();
  const toasts = useToasts();
  const [busy, setBusy] = useState<number | null>(null);
  if (!isLocalChain(chainId) || keeper.state !== 'up') return null;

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

  return (
    <span className="row" role="group" aria-label="Fast-forward chain time (local devnet)">
      {STEPS.map((s) => (
        <button
          key={s.seconds}
          type="button"
          className="btn"
          disabled={busy !== null}
          aria-busy={busy === s.seconds || undefined}
          aria-label={`Move chain time ${s.label.slice(1)} forward`}
          title={`Move the local chain ${s.label.slice(1)} forward (keeper time travel)`}
          onClick={() => void go(s.seconds, s.label)}
        >
          {busy === s.seconds ? `${s.label}…` : s.label}
        </button>
      ))}
    </span>
  );
}
