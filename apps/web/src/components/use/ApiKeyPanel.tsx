/**
 * API key (docs/DESIGN.md §9.5): the holding wallet signs a key with @tne/sdk apiKey (personal_sign,
 * no server secret). A new key is shown once, to copy; it then stays in this tab's memory only, masked,
 * for the usage panel and the try-it box. A key saved earlier can be pasted back in.
 */
import { useState } from 'react';
import type { Address } from 'viem';
import { useSignMessage } from 'wagmi';
import { explainError } from '../../lib/errors.js';
import { timeText } from '../../lib/format.js';
import { useSelectedChainId } from '../../lib/network.js';
import { isSnapshotChain, SNAPSHOT_READ_ONLY } from '../../lib/snapshot.js';
import { checkApiKey, KEY_LIFETIMES, keyStore, maskKey, signApiKey, useHeldKey } from '../../lib/use.js';
import { CopyButton } from '../CopyButton.js';
import { TextField } from '../TextField.js';

const wallSeconds = (): number => Math.floor(Date.now() / 1000);

export function ApiKeyPanel({ account }: { readonly account: Address }) {
  const held = useHeldKey();
  const { signMessageAsync } = useSignMessage();
  const [days, setDays] = useState(30);
  const [busy, setBusy] = useState(false);
  // The Demo snapshot is a recording: there is no wallet to sign with.
  const readOnly = isSnapshotChain(useSelectedChainId());
  const [error, setError] = useState<string | undefined>(undefined);
  const [pasted, setPasted] = useState('');
  const check = held ? checkApiKey(held.key, account, wallSeconds()) : null;
  const pastedCheck = pasted.trim() ? checkApiKey(pasted, account, wallSeconds()) : null;

  const sign = async (): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      const k = await signApiKey(account, (args) => signMessageAsync(args), days);
      keyStore.set({ key: k.key, buyer: k.payload.buyer, exp: k.payload.exp, revealed: true });
    } catch (e) {
      setError(explainError(e).title);
    } finally {
      setBusy(false);
    }
  };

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
        Signed by your wallet with personal_sign: the gateway checks the signature and expiry, then that this wallet holds units
        of a series in delivery. No transaction, no fee.
      </p>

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
                  keyStore.set({ key: pasted.trim(), buyer: pastedCheck.buyer, exp: pastedCheck.exp, revealed: false });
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
