/**
 * Desk intake and KYB (docs/DESIGN.md §9.6): a seller opens a slice of a corporate commitment (the
 * title NFT is minted to them; the terms are public JSON), and a KYB-role holder clears or revokes
 * accounts (buyers must be cleared before they can match). The desk's parameters sit alongside.
 */
import { Fragment, useState } from 'react';
import { isAddress, type Address } from 'viem';
import { DESK_FEES, REGION_INFO, SALE_MODE_LABELS } from '@tne/sdk';
import { checkIntake, KNOWN_INSTRUMENTS, planIntake, planSetKyb, type DeskSnapshot, type IntakeForm } from '../../lib/desk.js';
import { bpsText, durationText, moneyText } from '../../lib/format.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { SelectField, TextField } from '../TextField.js';
import { TxButton } from '../TxButton.js';

export const EMPTY_INTAKE: IntakeForm = { instrument: KNOWN_INSTRUMENTS[0] ?? '', region: 0, units: '', unit: 'PTU', termMonths: '', billing: 'prepaid' };

export function IntakePanel({ protocol }: { readonly protocol: DeployedProtocol }) {
  const [form, setForm] = useState<IntakeForm>(EMPTY_INTAKE);
  const set = <K extends keyof IntakeForm>(k: K, v: IntakeForm[K]): void => setForm({ ...form, [k]: v });
  const check = checkIntake(form);
  const e = check.errors;
  const touched = form.units !== '' || form.termMonths !== '';
  return (
    <div className="ticket stack" aria-label="Open a slice">
      <div className="ticket__grid">
        <TextField label="Instrument family" mono value={form.instrument} onChange={(v) => set('instrument', v.toUpperCase())} error={touched ? e.instrument : undefined} hint="e.g. PTU.AZURE-OPENAI: its keccak256 is the instrument id" />
        <SelectField
          label="Hub"
          value={form.region}
          options={Object.entries(REGION_INFO).map(([v, r]) => ({ value: Number(v), label: `${r.code} · ${r.name}` }))}
          onChange={(v) => set('region', v)}
        />
      </div>
      <div className="ticket__grid">
        <TextField label="Units" value={form.units} onChange={(v) => set('units', v)} error={touched ? e.units : undefined} placeholder="e.g. 50" />
        <TextField label="Unit" value={form.unit} onChange={(v) => set('unit', v)} error={touched ? e.unit : undefined} />
        <TextField label="Months left" value={form.termMonths} onChange={(v) => set('termMonths', v)} error={touched ? e.termMonths : undefined} placeholder="e.g. 4" />
      </div>
      <div className="radio-row">
        <label>
          <input type="radio" name="intake-billing" checked={form.billing === 'prepaid'} onChange={() => set('billing', 'prepaid')} />
          Prepaid <span className="faint">· the provider bills nothing more</span>
        </label>
        <label>
          <input type="radio" name="intake-billing" checked={form.billing === 'monthly'} onChange={() => set('billing', 'monthly')} />
          Monthly <span className="faint">· the provider still bills the rest</span>
        </label>
      </div>
      <TxButton
        protocol={protocol}
        label="Open slice"
        plan={check.args ? planIntake(protocol, check.args) : null}
        reason={Object.values(e)[0]}
        note="mints the title NFT to you; an attestor reviews the documents next"
      />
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
  return (
    <div className="ticket stack" aria-label="KYB">
      <dl className="kv">
        <dt>This account</dt>
        <dd>{a ? (a.kybCleared ? <span className="tone-ok">KYB-cleared</span> : 'not KYB-cleared: buyers are cleared by the desk before matching') : 'no wallet connected'}</dd>
        <dt>Roles</dt>
        <dd>
          {a
            ? [a.roles.attestor ? 'attestor' : null, a.roles.kyb ? 'KYB' : null, a.roles.operator ? 'operator' : null].filter(Boolean).join(' · ') || 'none'
            : '—'}
        </dd>
      </dl>
      <TextField label="Account to clear or revoke" mono value={text} onChange={setText} error={error} placeholder="0x…" />
      <div className="row">
        <TxButton protocol={protocol} small label="Clear KYB" plan={valid ? planSetKyb(protocol, target as Address, true) : null} reason={can ?? (valid ? undefined : 'Enter an address')} />
        <TxButton protocol={protocol} small variant="danger" label="Revoke" plan={valid ? planSetKyb(protocol, target as Address, false) : null} reason={can ?? (valid ? undefined : 'Enter an address')} />
      </div>
    </div>
  );
}

export function DeskParams({ snapshot, symbol }: { readonly snapshot: DeskSnapshot; readonly symbol: string }) {
  return (
    <dl className="kv">
      <dt>Listing bond</dt>
      <dd>
        {moneyText(snapshot.listingBond)} {symbol}
      </dd>
      <dt>Execution window</dt>
      <dd>{durationText(snapshot.executionWindow)} after consent</dd>
      {snapshot.maxTransferWindow !== undefined ? (
        <>
          <dt>Transfer by</dt>
          <dd>at most {durationText(snapshot.maxTransferWindow)} after listing</dd>
        </>
      ) : null}
      {snapshot.floorParams ? (
        <>
          <dt>Stolen-inventory floor</dt>
          <dd>
            {snapshot.floorParams.bps === 0n
              ? 'off'
              : `asks at least ${Number(snapshot.floorParams.bps) / 100}% of the official slice index value, while it is at most ${durationText(snapshot.floorParams.maxReferenceAge)} old`}
          </dd>
        </>
      ) : null}
      {Object.entries(DESK_FEES).map(([mode, f]) => (
        <Fragment key={mode}>
          <dt>{SALE_MODE_LABELS[Number(mode) as keyof typeof SALE_MODE_LABELS]} fees</dt>
          <dd>
            seller {bpsText(f.sellerFeeBps)} · buyer {bpsText(f.buyerFeeBps)}
          </dd>
        </Fragment>
      ))}
      <dt>Trading</dt>
      <dd>{snapshot.paused ? <span className="tone-critical">paused by governance</span> : 'open'}</dd>
    </dl>
  );
}
