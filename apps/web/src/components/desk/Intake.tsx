/**
 * Desk intake, KYB and the desk's rules (docs/DESIGN.md §4.8): a seller opens a slice of a corporate
 * commitment (the title NFT is minted to them; the terms are public JSON), a KYB-role holder clears or
 * revokes accounts (buyers are cleared before they can match), and the desk's parameters sit alongside
 * as a ruled list with the fees of each sale mode in a small table. Forms are day panels with their
 * labels in sentence case (FIELD_LABEL, through the shared fields).
 */
import { useState } from 'react';
import { isAddress, type Address } from 'viem';
import { useAccount } from 'wagmi';
import { DESK_FEES, REGION_INFO, SALE_MODE_LABELS } from '@tne/sdk';
import { checkIntake, KNOWN_INSTRUMENTS, planIntake, planSetKyb, type DeskSnapshot, type IntakeCheck, type IntakeForm } from '../../lib/desk.js';
import { bpsText, moneyText } from '../../lib/format.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { cx, FIELD_LABEL, LABEL, PANEL } from '../atlas/classes.js';
import { StatusDot } from '../atlas/StatusDot.js';
import { NBSP } from '../atlas/tokens.js';
import { SelectField, TextField } from '../TextField.js';
import { TxButton } from '../TxButton.js';
import { Missing } from '../Value.js';
import { keepLast, spanText } from './glue.js';
import { Kv } from './Kv.js';

export const EMPTY_INTAKE: IntakeForm = { instrument: KNOWN_INSTRUMENTS[0] ?? '', region: 0, units: '', unit: 'PTU', termMonths: '', billing: 'prepaid' };

/** Why Open slice is disabled: the wallet first (a visitor connects before anything else), then the first missing field. */
export function intakeReason(connected: boolean, errors: IntakeCheck['errors']): string | undefined {
  return connected ? Object.values(errors)[0] : 'Connect a wallet';
}

/**
 * A choice between a few options with a line of meaning each: native radios, sentence-case labels. The
 * label is glued to the separator after it and the note's last two words to each other, so a line never
 * starts with the separator or ends on one word (DESIGN §6.5). Each option is at least 44 px tall below
 * 768 px and on touch screens (§6.9).
 */
export function Choice<V extends string>({
  legend,
  name,
  value,
  options,
  onChange,
}: {
  readonly legend: string;
  readonly name: string;
  readonly value: V;
  readonly options: readonly { readonly value: V; readonly label: string; readonly note: string }[];
  readonly onChange: (value: V) => void;
}) {
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0">
      <legend className={FIELD_LABEL}>{legend}</legend>
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:gap-x-6">
        {options.map((o) => (
          <label key={o.value} className="flex cursor-pointer items-start gap-2.5 py-1 max-md:min-h-11 pointer-coarse:min-h-11">
            <input type="radio" name={name} checked={value === o.value} onChange={() => onChange(o.value)} className="mt-0.5 size-4 shrink-0 accent-fg" />
            <span className="min-w-0 text-pretty text-ui text-fg">
              {o.label}
              {NBSP}
              <span className="text-fg-3">· {keepLast(o.note)}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function IntakePanel({ protocol }: { readonly protocol: DeployedProtocol }) {
  const { address } = useAccount();
  const [form, setForm] = useState<IntakeForm>(EMPTY_INTAKE);
  const set = <K extends keyof IntakeForm>(k: K, v: IntakeForm[K]): void => setForm({ ...form, [k]: v });
  const check = checkIntake(form);
  const e = check.errors;
  const touched = form.units !== '' || form.termMonths !== '';
  return (
    <div className={cx(PANEL, 'flex min-w-0 flex-col gap-5 p-5 md:p-6')}>
      <div className="grid min-w-0 gap-4 md:grid-cols-2">
        <TextField
          label="Instrument family"
          mono
          value={form.instrument}
          onChange={(v) => set('instrument', v.toUpperCase())}
          error={touched ? e.instrument : undefined}
          hint={keepLast('e.g. PTU.AZURE-OPENAI: its keccak256 is the instrument id')}
        />
        <SelectField
          label="Hub"
          value={form.region}
          options={Object.entries(REGION_INFO).map(([v, r]) => ({ value: Number(v), label: `${r.code} · ${r.name}` }))}
          onChange={(v) => set('region', v)}
        />
      </div>
      <div className="grid min-w-0 gap-4 sm:grid-cols-3">
        <TextField label="Units" value={form.units} onChange={(v) => set('units', v)} error={touched ? e.units : undefined} placeholder="e.g. 50" />
        <TextField label="Unit" value={form.unit} onChange={(v) => set('unit', v)} error={touched ? e.unit : undefined} />
        <TextField label="Months left" value={form.termMonths} onChange={(v) => set('termMonths', v)} error={touched ? e.termMonths : undefined} placeholder="e.g. 4" />
      </div>
      <Choice
        legend="Billing"
        name="intake-billing"
        value={form.billing}
        onChange={(v) => set('billing', v)}
        options={[
          { value: 'prepaid', label: 'Prepaid', note: 'the provider bills nothing more' },
          { value: 'monthly', label: 'Monthly', note: 'the provider still bills the rest' },
        ]}
      />
      <div className="border-t border-rule pt-5">
        <TxButton
          protocol={protocol}
          label="Open slice"
          plan={check.args ? planIntake(protocol, check.args) : null}
          reason={intakeReason(address !== undefined, e)}
          note={keepLast('mints the title NFT to you; an attestor reviews the documents next')}
        />
      </div>
    </div>
  );
}

export function KybPanel({ protocol, snapshot }: { readonly protocol: DeployedProtocol; readonly snapshot: DeskSnapshot }) {
  const [text, setText] = useState('');
  const a = snapshot.account;
  const target = text.trim();
  const valid = isAddress(target);
  const error = target && !valid ? 'Not an address' : undefined;
  const can = a?.roles.kyb ? undefined : a ? 'Needs the KYB role' : 'Connect a wallet';
  const roles = a ? [a.roles.attestor ? 'attestor' : null, a.roles.kyb ? 'KYB' : null, a.roles.operator ? 'operator' : null].filter(Boolean).join(' · ') || 'none' : <Missing why="no wallet connected" />;
  return (
    <div className={cx(PANEL, 'flex min-w-0 flex-col gap-4 p-5 md:p-6')}>
      <Kv
        items={[
          {
            label: 'This account',
            value: a ? (
              a.kybCleared ? (
                <StatusDot tone="ink" label="KYB-cleared" />
              ) : (
                keepLast('not KYB-cleared: buyers are cleared by the desk before matching')
              )
            ) : (
              'no wallet connected'
            ),
          },
          { label: 'Roles', value: roles },
        ]}
      />
      <TextField label="Account to clear or revoke" mono value={text} onChange={setText} error={error} placeholder="0x…" />
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <TxButton protocol={protocol} small variant="secondary" label="Clear KYB" plan={valid ? planSetKyb(protocol, target as Address, true) : null} reason={can ?? (valid ? undefined : 'Enter an address')} />
        <TxButton protocol={protocol} small variant="danger" label="Revoke" plan={valid ? planSetKyb(protocol, target as Address, false) : null} reason={can ?? (valid ? undefined : 'Enter an address')} />
      </div>
    </div>
  );
}

export function DeskParams({ snapshot, symbol }: { readonly snapshot: DeskSnapshot; readonly symbol: string }) {
  return (
    <div className="min-w-0">
      <Kv
        label="Desk rules"
        wide
        items={[
          { label: 'Listing bond', value: `${moneyText(snapshot.listingBond)} ${symbol}` },
          { label: 'Execution window', value: `${spanText(snapshot.executionWindow)} after consent` },
          snapshot.maxTransferWindow !== undefined ? { label: 'Transfer by', value: `at most ${spanText(snapshot.maxTransferWindow)} after listing` } : null,
          snapshot.floorParams
            ? {
                label: 'Stolen-inventory floor',
                value:
                  snapshot.floorParams.bps === 0n
                    ? 'off'
                    : `asks at least ${Number(snapshot.floorParams.bps) / 100}% of the official slice index value, while it is at most ${spanText(snapshot.floorParams.maxReferenceAge)} old`,
              }
            : null,
          {
            label: 'Trading',
            value: snapshot.paused ? <StatusDot tone="caution" label="paused by governance" /> : 'open',
          },
        ]}
      />
      <table aria-label="Fees by sale mode" className="mt-5 w-full border-collapse text-ui">
        <caption className={cx(LABEL, 'pb-2 text-left')}>Fees by sale mode, charged only on success</caption>
        <thead>
          <tr className="border-b border-rule">
            <th scope="col" className={cx(LABEL, 'py-2 pr-4 text-left font-medium')}>
              Mode
            </th>
            <th scope="col" className={cx(LABEL, 'py-2 pr-4 text-right font-medium')}>
              Seller fee
            </th>
            <th scope="col" className={cx(LABEL, 'py-2 text-right font-medium')}>
              Buyer fee
            </th>
          </tr>
        </thead>
        <tbody>
          {Object.entries(DESK_FEES).map(([mode, f]) => (
            <tr key={mode} className="border-b border-rule">
              <th scope="row" className="py-2 pr-4 text-left font-medium text-fg">
                {SALE_MODE_LABELS[Number(mode) as keyof typeof SALE_MODE_LABELS]}
              </th>
              <td className="py-2 pr-4 text-right tabular-nums text-fg">{bpsText(f.sellerFeeBps)}</td>
              <td className="py-2 text-right tabular-nums text-fg">{bpsText(f.buyerFeeBps)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
