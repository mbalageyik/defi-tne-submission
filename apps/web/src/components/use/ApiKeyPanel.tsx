/**
 * API key (docs/DESIGN.md §4.7): the holding wallet signs a key with @tne/sdk apiKey (personal_sign,
 * no server secret). Every key names the gateway it is for and the chain that gateway serves, and lives
 * at most 90 days; it works nowhere else. A new key is shown once, to copy; it then stays in this tab's
 * memory only, masked, for the usage panel and the try-it box. A key saved earlier can be pasted back
 * in. "Revoke keys" sends a signed revocation to the gateway: every key this wallet signed for it until
 * now is refused from then on. Where this build names no gateway for the network, nothing is signed:
 * a key would name a gateway nobody can call.
 */
import { useState, type ReactNode } from 'react';
import type { Address } from 'viem';
import { useSignMessage } from 'wagmi';
import { createKeyRevocation } from '@tne/sdk';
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
import { buttonClass, cx, FIELD_LABEL, LABEL, PANEL, SEGMENT, SEGMENT_ITEM } from '../atlas/classes.js';
import { CopyButton } from '../CopyButton.js';
import { TextField } from '../TextField.js';
import { NBSP } from '../atlas/tokens.js';
import { CautionText, glueLast, KeyValues } from './parts.js';

const wallSeconds = (): number => Math.floor(Date.now() / 1000);

/** "http://127.0.0.1:7102 · chain 31337": the dot glued to the address, the chain id to its word. */
const gatewayOnChain = (gateway: string, chainId: number | null): string => `${gateway}${NBSP}· chain${NBSP}${chainId ?? '—'}`;

/** Why no key can be signed here when this build names no gateway for the network (and it is not the Demo snapshot). */
export const NO_GATEWAY_FOR_KEYS = 'This build names no gateway for this network: a key is signed for one gateway and works only there';

type Revoke = { readonly kind: 'idle' } | { readonly kind: 'confirm' } | { readonly kind: 'signing' } | { readonly kind: 'sending' };

/**
 * A notice whose label and sentence are separate blocks with a space between them, so the label never
 * runs into the sentence in innerText or for a screen reader ("NOWIt is shown once" was a bug).
 */
function Note({ label, children, tone = 'plain', role }: { readonly label: string; readonly children: ReactNode; readonly tone?: 'plain' | 'caution'; readonly role?: 'status' }) {
  return (
    <div role={role} className={cx('rounded-sm p-4', tone === 'caution' ? 'bg-caution-wash' : 'bg-inset')}>
      <p className={tone === 'caution' ? 'type-label text-caution' : LABEL}>{label}</p>{' '}
      <p className="mt-1 max-w-none text-ui text-fg">{children}</p>
    </div>
  );
}

export function ApiKeyPanel({ account, protocol }: { readonly account: Address; readonly protocol: DeployedProtocol }) {
  const held = useHeldKey();
  const revocation = useKeyRevocation();
  const { signMessageAsync } = useSignMessage();
  const [days, setDays] = useState(30);
  const [busy, setBusy] = useState(false);
  const [revoke, setRevoke] = useState<Revoke>({ kind: 'idle' });
  // The Demo snapshot is a recording: there is no wallet to sign with.
  const readOnly = isSnapshotChain(protocol.chainId);
  // Keys are for a gateway people can call: the configured one (the local stack's on a local devnet).
  const live = liveGatewayBase(protocol.chainId);
  const binding = live === null ? null : keyBinding(protocol.chainId, live);
  const gateway = useGatewayStatus(protocol.chainId);
  const [error, setError] = useState<string | undefined>(undefined);
  const [pasted, setPasted] = useState('');
  const check = held ? checkApiKey(held.key, account, wallSeconds(), binding ?? undefined) : null;
  const pastedCheck = pasted.trim() && binding ? checkApiKey(pasted, account, wallSeconds(), binding) : null;
  const mine = binding && revocation && revocation.buyer.toLowerCase() === account.toLowerCase() && revocation.gateway === binding.gateway ? revocation : null;
  const signBlocker = readOnly ? SNAPSHOT_READ_ONLY : binding === null ? NO_GATEWAY_FOR_KEYS : undefined;

  const sign = async (): Promise<void> => {
    if (!binding) return;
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
    if (!binding || live === null) return;
    setError(undefined);
    setRevoke({ kind: 'signing' });
    try {
      const signed = await createKeyRevocation({ signer: { address: account, signMessage: (args) => signMessageAsync(args) }, chainId: binding.chainId, gateway: binding.gateway, now: wallSeconds() });
      setRevoke({ kind: 'sending' });
      const result = await revokeKeys(live, signed);
      keyStore.noteRevocation({ buyer: result.buyer, gateway: binding.gateway, chainId: binding.chainId, before: result.revokedBefore });
    } catch (e) {
      setError(`Revocation failed: ${explainError(e).title}`);
    } finally {
      setRevoke({ kind: 'idle' });
    }
  };

  const revokeBlocker =
    signBlocker ?? (binding && gateway.state !== 'up' ? `The gateway at ${binding.gateway} does not answer: a revocation is sent to it` : undefined);

  return (
    <div className={cx(PANEL, 'flex min-w-0 flex-col gap-5 p-5 md:p-6')}>
      {held && held.revealed ? (
        <div className="flex min-w-0 flex-col gap-3">
          <Note label="Copy this key now" tone="caution" role="status">
            {glueLast('It is shown once. It is not stored anywhere: reloading the page forgets it.')}
          </Note>
          <dl className="min-w-0">
            <dt className={LABEL}>New API key</dt>
            <dd className="mt-1.5 select-all break-code rounded-sm border border-rule bg-inset px-3 py-2.5 font-mono text-code text-fg">{held.key}</dd>
          </dl>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <CopyButton text={held.key} label="Copy key" />
            <button type="button" className={buttonClass('ghost', 'sm')} onClick={() => keyStore.hide()}>
              I have copied it
            </button>
            <span className="text-caption text-fg-3">expires {timeText(BigInt(held.exp))}</span>
          </div>
        </div>
      ) : held ? (
        <div className="flex min-w-0 flex-col gap-3">
          <KeyValues
            columns={1}
            items={[
              { label: 'Key in use', value: maskKey(held.key), code: true, title: 'masked: the key is shown in full only once' },
              { label: 'Signed by', value: held.buyer, code: true },
              {
                label: 'For',
                value: check?.ok && check.gateway !== null ? gatewayOnChain(check.gateway, check.chainId) : check?.ok ? glueLast('no gateway named (local devnets only)') : '—',
              },
              { label: 'Expires', value: timeText(BigInt(held.exp)) },
            ]}
          />
          {check && !check.ok ? (
            <p className="max-w-none text-ui">
              <CautionText>{check.reason}</CautionText>
            </p>
          ) : null}
          <div>
            <button type="button" className={buttonClass('ghost', 'sm')} onClick={() => keyStore.set(null)}>
              Forget this key
            </button>
          </div>
        </div>
      ) : null}

      {binding ? (
        <KeyValues columns={1} items={[{ label: 'Keys here are for', value: gatewayOnChain(binding.gateway, binding.chainId), code: true }]} />
      ) : null}

      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex min-w-0 flex-wrap items-end gap-x-4 gap-y-3">
          <div className="min-w-0">
            <p className={FIELD_LABEL}>Lifetime</p>
            <div role="group" aria-label="Key lifetime" className={SEGMENT}>
              {KEY_LIFETIMES.map((l) => (
                <button key={l.days} type="button" className={SEGMENT_ITEM} aria-pressed={days === l.days} onClick={() => setDays(l.days)}>
                  {l.label}
                </button>
              ))}
            </div>
          </div>
          <button
            type="button"
            className={buttonClass('primary', 'md')}
            disabled={busy || signBlocker !== undefined}
            title={signBlocker}
            aria-busy={busy || undefined}
            onClick={() => void sign()}
          >
            {busy ? 'Confirm in wallet…' : held ? 'Sign a new key' : 'Sign an API key'}
          </button>
        </div>
        {signBlocker ? (
          <p className="max-w-none text-caption text-fg-2">{glueLast(signBlocker)}</p>
        ) : error ? (
          <p className="max-w-none text-caption">
            <CautionText>{error}</CautionText>
          </p>
        ) : null}
        <p className="max-w-prose text-caption text-fg-3">
          Signed by your wallet with personal_sign: the key names this gateway and chain and works nowhere else, for at most{' '}
          {MAX_KEY_DAYS} days. The gateway checks the signature, the gateway, the chain and the expiry, then that this wallet holds
          units of a series in delivery. No transaction, no{NBSP}fee.
        </p>
      </div>

      <div className="flex min-w-0 flex-col gap-3 border-t border-rule pt-5">
        {revoke.kind === 'confirm' && binding ? (
          <div role="group" aria-label="Revoke keys" className="flex flex-col gap-3 rounded-sm bg-inset p-4">
            <p className="max-w-none text-ui text-fg">
              Revoke every key this wallet signed for {binding.gateway} until now, the one in use included? Programs that call the gateway
              with them get 401 from then{NBSP}on.
            </p>
            <span className="flex flex-wrap gap-3">
              <button type="button" className={buttonClass('danger', 'sm')} onClick={() => void sendRevocation()}>
                Revoke
              </button>
              <button type="button" className={buttonClass('ghost', 'sm')} onClick={() => setRevoke({ kind: 'idle' })}>
                Keep them
              </button>
            </span>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <button
              type="button"
              className={buttonClass('danger', 'sm')}
              disabled={revoke.kind !== 'idle' || revokeBlocker !== undefined}
              aria-busy={revoke.kind === 'signing' || revoke.kind === 'sending' || undefined}
              onClick={() => setRevoke({ kind: 'confirm' })}
            >
              {revoke.kind === 'signing' ? 'Confirm in wallet…' : revoke.kind === 'sending' ? 'Sending to the gateway…' : 'Revoke keys'}
            </button>
            {revokeBlocker && revokeBlocker !== signBlocker ? <span className="text-caption text-fg-2">{glueLast(revokeBlocker)}</span> : null}
          </div>
        )}
        {mine ? (
          <Note label="Revoked" role="status">
            The gateway refuses every key this wallet signed for it until {timeText(BigInt(mine.before))}. Sign a new key to keep calling{NBSP}it.
          </Note>
        ) : (
          <p className="max-w-prose text-caption text-fg-3">{glueLast('A leaked key? Revoke: the gateway then refuses every key this wallet signed for it until now. Signing is free.')}</p>
        )}
      </div>

      {!held && binding ? (
        <div className="flex min-w-0 flex-col gap-3 border-t border-rule pt-5">
          <TextField
            label="Or use a key you saved"
            mono
            value={pasted}
            onChange={setPasted}
            placeholder="tne_…"
            error={pastedCheck && !pastedCheck.ok ? pastedCheck.reason : undefined}
          />
          {pastedCheck?.ok ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <button
                type="button"
                className={buttonClass('secondary', 'sm')}
                onClick={() => {
                  keyStore.set({ key: pasted.trim(), buyer: pastedCheck.buyer, exp: pastedCheck.exp, iat: pastedCheck.iat, revealed: false });
                  setPasted('');
                }}
              >
                Use this key
              </button>
              <span className="text-caption text-fg-3">valid until {timeText(BigInt(pastedCheck.exp))}</span>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
