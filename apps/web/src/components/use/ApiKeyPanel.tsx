/**
 * API key (docs/DESIGN.md §9.5): the holding wallet signs a key with @tne/sdk apiKey (personal_sign,
 * no server secret). Every key names the gateway it is for and the chain that gateway serves, and lives
 * at most 90 days; it works nowhere else. A new key is shown once, to copy; it then stays in this tab's
 * memory only, masked, for the usage panel and the try-it box. A key saved earlier can be pasted back
 * in. "Revoke keys" sends a signed revocation to the gateway: every key this wallet signed for it until
 * now is refused from then on.
 */
import { useState } from 'react';
import type { Address } from 'viem';
import { useSignMessage } from 'wagmi';
import { createKeyRevocation } from '@tne/sdk';
import { DEFAULT_GATEWAY_URL } from '../../lib/env.js';
import { explainError } from '../../lib/errors.js';
import { timeText } from '../../lib/format.js';
import { revokeKeys } from '../../lib/gateway.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { useGatewayStatus } from '../../lib/services.js';
import { isSnapshotChain, liveGatewayBase, SNAPSHOT_READ_ONLY } from '../../lib/snapshot.js';
import {
  checkApiKey,
  issueTimeAfter,
  KEY_LIFETIMES,
  keyBinding,
  keyStore,
  maskKey,
  MAX_KEY_DAYS,
  signApiKey,
  useHeldKey,
  useKeyRevocation,
} from '../../lib/use.js';
import { CopyButton } from '../CopyButton.js';
import { TextField } from '../TextField.js';

const wallSeconds = (): number => Math.floor(Date.now() / 1000);

type Revoke = { readonly kind: 'idle' } | { readonly kind: 'confirm' } | { readonly kind: 'signing' } | { readonly kind: 'sending' };

export function ApiKeyPanel({ account, protocol }: { readonly account: Address; readonly protocol: DeployedProtocol }) {
  const held = useHeldKey();
  const revocation = useKeyRevocation();
  const { signMessageAsync } = useSignMessage();
  const [days, setDays] = useState(30);
  const [busy, setBusy] = useState(false);
  const [revoke, setRevoke] = useState<Revoke>({ kind: 'idle' });
  // The Demo snapshot is a recording: there is no wallet to sign with.
  const readOnly = isSnapshotChain(protocol.chainId);
  const configured = liveGatewayBase(protocol.chainId);
  // Without a gateway in this build, keys are for the local gateway pnpm dev starts (as the quickstart says).
  const base = configured ?? DEFAULT_GATEWAY_URL;
  const binding = keyBinding(protocol.chainId, base);
  const gateway = useGatewayStatus(protocol.chainId);
  const [error, setError] = useState<string | undefined>(undefined);
  const [pasted, setPasted] = useState('');
  const check = held ? checkApiKey(held.key, account, wallSeconds(), binding) : null;
  const pastedCheck = pasted.trim() ? checkApiKey(pasted, account, wallSeconds(), binding) : null;
  const mine = revocation && revocation.buyer.toLowerCase() === account.toLowerCase() && revocation.gateway === binding.gateway ? revocation : null;

  const sign = async (): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      const k = await signApiKey(account, (args) => signMessageAsync(args), days, binding, issueTimeAfter(wallSeconds(), revocation, account, binding));
      keyStore.set({ key: k.key, buyer: k.payload.buyer, exp: k.payload.exp, iat: k.payload.v === 2 ? k.payload.iat : null, revealed: true });
    } catch (e) {
      setError(explainError(e).title);
    } finally {
      setBusy(false);
    }
  };

  const sendRevocation = async (): Promise<void> => {
    setError(undefined);
    setRevoke({ kind: 'signing' });
    try {
      const signed = await createKeyRevocation({ signer: { address: account, signMessage: (args) => signMessageAsync(args) }, chainId: binding.chainId, gateway: binding.gateway, now: wallSeconds() });
      setRevoke({ kind: 'sending' });
      const result = await revokeKeys(base, signed);
      keyStore.noteRevocation({ buyer: result.buyer, gateway: binding.gateway, chainId: binding.chainId, before: result.revokedBefore });
    } catch (e) {
      setError(`Revocation failed: ${explainError(e).title}`);
    } finally {
      setRevoke({ kind: 'idle' });
    }
  };

  const revokeBlocker = readOnly ? SNAPSHOT_READ_ONLY : gateway.state === 'up' ? undefined : `The gateway at ${binding.gateway} does not answer: a revocation is sent to it`;

  return (
    <div className="ticket stack use-key">
      {held && held.revealed ? (
        <div className="stack">
          <div className="notice use-key__once" role="status">
            <span className="label">Copy this key now</span>
            <span>It is shown once. It is not stored anywhere: reloading the page forgets it.</span>
          </div>
          <div className="use-key__value mono" aria-label="API key">
            {held.key}
          </div>
          <div className="row">
            <CopyButton text={held.key} label="Copy key" />
            <button type="button" className="btn btn--small" onClick={() => keyStore.hide()}>
              I have copied it
            </button>
            <span className="caption">expires {timeText(BigInt(held.exp))}</span>
          </div>
        </div>
      ) : held ? (
        <div className="stack">
          <dl className="kv">
            <dt>Key in use</dt>
            <dd className="mono">{maskKey(held.key)}</dd>
            <dt>Signed by</dt>
            <dd className="addr" title={held.buyer}>
              {held.buyer}
            </dd>
            <dt>For</dt>
            <dd>{check?.ok && check.gateway !== null ? `${check.gateway} · chain ${check.chainId}` : check?.ok ? 'no gateway named (local devnets only)' : '—'}</dd>
            <dt>Expires</dt>
            <dd>{timeText(BigInt(held.exp))}</dd>
          </dl>
          {check && !check.ok ? <div className="reason reason--critical">{check.reason}</div> : null}
          <div className="row">
            <button type="button" className="btn btn--small btn--quiet" onClick={() => keyStore.set(null)}>
              Forget this key
            </button>
          </div>
        </div>
      ) : null}

      <dl className="kv">
        <dt>Keys here are for</dt>
        <dd>
          <span className="mono">{binding.gateway}</span> · chain {binding.chainId}
        </dd>
      </dl>
      <div className="row use-key__sign">
        <span className="field__label">Lifetime</span>
        <span className="seg" role="group" aria-label="Key lifetime">
          {KEY_LIFETIMES.map((l) => (
            <button key={l.days} type="button" aria-pressed={days === l.days} onClick={() => setDays(l.days)}>
              {l.label}
            </button>
          ))}
        </span>
        <button type="button" className="btn btn--primary" disabled={busy || readOnly} title={readOnly ? SNAPSHOT_READ_ONLY : undefined} onClick={() => void sign()}>
          {busy ? 'Confirm in wallet…' : held ? 'Sign a new key' : 'Sign API key'}
        </button>
      </div>
      {readOnly ? <div className="reason">{SNAPSHOT_READ_ONLY}</div> : error ? <div className="reason reason--critical">{error}</div> : null}
      <p className="caption">
        Signed by your wallet with personal_sign: the key names this gateway and chain and works nowhere else, for at most{' '}
        {MAX_KEY_DAYS} days. The gateway checks the signature, the gateway, the chain and the expiry, then that this wallet holds
        units of a series in delivery. No transaction, no fee.
      </p>

      <div className="stack">
        {revoke.kind === 'confirm' ? (
          <div className="notice" role="group" aria-label="Revoke keys">
            <span>
              Revoke every key this wallet signed for {binding.gateway} until now, the one in use included? Programs that call the
              gateway with them get 401 from then on.
            </span>
            <span className="row">
              <button type="button" className="btn btn--small btn--danger" onClick={() => void sendRevocation()}>
                Revoke
              </button>
              <button type="button" className="btn btn--small btn--quiet" onClick={() => setRevoke({ kind: 'idle' })}>
                Keep them
              </button>
            </span>
          </div>
        ) : (
          <div className="row">
            <button
              type="button"
              className="btn btn--small"
              disabled={revoke.kind !== 'idle' || revokeBlocker !== undefined}
              aria-busy={revoke.kind === 'signing' || revoke.kind === 'sending' || undefined}
              onClick={() => setRevoke({ kind: 'confirm' })}
            >
              {revoke.kind === 'signing' ? 'Confirm in wallet…' : revoke.kind === 'sending' ? 'Sending to the gateway…' : 'Revoke keys'}
            </button>
            {revokeBlocker && !readOnly ? <span className="reason">{revokeBlocker}</span> : null}
          </div>
        )}
        {mine ? (
          <div className="notice" role="status">
            <span className="label">Revoked</span>
            <span>
              The gateway refuses every key this wallet signed for it until {timeText(BigInt(mine.before))}. Sign a new key to keep
              calling it.
            </span>
          </div>
        ) : (
          <p className="caption">A leaked key? Revoke: the gateway then refuses every key this wallet signed for it until now. Signing is free.</p>
        )}
      </div>

      {!held ? (
        <div className="stack">
          <TextField
            label="Or use a key you saved"
            mono
            value={pasted}
            onChange={setPasted}
            placeholder="tne_…"
            error={pastedCheck && !pastedCheck.ok ? pastedCheck.reason : undefined}
          />
          {pastedCheck?.ok ? (
            <div className="row">
              <button
                type="button"
                className="btn btn--small"
                onClick={() => {
                  keyStore.set({ key: pasted.trim(), buyer: pastedCheck.buyer, exp: pastedCheck.exp, iat: pastedCheck.iat, revealed: false });
                  setPasted('');
                }}
              >
                Use this key
              </button>
              <span className="caption">valid until {timeText(BigInt(pastedCheck.exp))}</span>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
