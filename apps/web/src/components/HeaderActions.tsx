/**
 * Header tools that depend on the network: the tUSDC faucet (test networks: shown when the settlement
 * token is MockUSDC) and fast-forward (local devnet with the keeper's dev server running).
 */
import { useState } from 'react';
import { useAccount } from 'wagmi';
import { useQueryClient } from '@tanstack/react-query';
import { isLocalChain, mockUsdcAbi } from '@tne/sdk';
import { advanceTime } from '../lib/devtools.js';
import { appEnv } from '../lib/env.js';
import { explainError } from '../lib/errors.js';
import { countText, moneyText } from '../lib/format.js';
import type { DeployedProtocol } from '../lib/protocol.js';
import { useKeeperHealth, useToken } from '../lib/queries.js';
import { useTx } from '../lib/tx.js';
import { useToasts } from './Toast.js';

export function FaucetButton({ protocol }: { readonly protocol: DeployedProtocol }) {
  const token = useToken(protocol);
  const { address } = useAccount();
  const tx = useTx(protocol);
  const limit = token.data?.faucetLimit;
  // Account-specific: offered once a wallet is connected (the faucet mints to the caller).
  if (!limit || !token.data || !address) return null;
  const amount = `${moneyText(limit).replace(/^\$/, '')} ${token.data.symbol}`;
  return (
    <button
      type="button"
      className="btn"
      disabled={tx.busy}
      title={`Mint ${amount} (test tokens, no value) to your account`}
      onClick={() =>
        void tx.run({
          steps: [
            {
              label: `Faucet ${amount}`,
              request: { address: protocol.addresses.usdc, abi: mockUsdcAbi, functionName: 'faucet', args: [limit] },
            },
          ],
        })
      }
    >
      {tx.busy ? 'Pending…' : 'Faucet'}
    </button>
  );
}

const STEPS: readonly { readonly seconds: number; readonly label: string }[] = [
  { seconds: 3_600, label: '+1 h' },
  { seconds: 86_400, label: '+1 d' },
];

export function FastForward({ chainId }: { readonly chainId: number }) {
  const health = useKeeperHealth(chainId);
  const queryClient = useQueryClient();
  const toasts = useToasts();
  const [busy, setBusy] = useState<number | null>(null);
  if (!isLocalChain(chainId) || health.data !== true) return null;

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
          title={`Move the local chain ${s.label.slice(1)} forward (keeper time travel)`}
          onClick={() => void go(s.seconds, s.label)}
        >
          {busy === s.seconds ? '…' : s.label}
        </button>
      ))}
    </span>
  );
}
