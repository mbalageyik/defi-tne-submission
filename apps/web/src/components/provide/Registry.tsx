/**
 * The provider's registry record (docs/DESIGN.md §4.6): status as a dot and its word with what it means
 * for selling, the qualification laid out like the title block of a drawing (kind, hub, grade, class,
 * track, what it may sell), the identity it registered (name, models, entity and model digest) and the
 * qualification history as a route, newest first. For an account that is not registered, the register
 * form: Local or Data center (with the collateral each needs), hub, the data class applied for, the
 * entity name hashed to the entity id, model and weights, backend and hardware.
 */
import {
  DATA_CLASS_INFO,
  modelDigest,
  PROVIDER_KIND_LABELS,
  ProviderKind,
  ProviderStatus,
  providerEntityId,
  REGION_INFO,
  VERIFICATION_TRACK_DESCRIPTIONS,
  VERIFICATION_TRACK_LABELS,
  type ExchangeParams,
} from '@tne/sdk';
import { providerStatusChip } from '../../lib/chips.js';
import { dataClassText, gradeText, regionText, timeCell, timeText } from '../../lib/format.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import {
  checkRegistration,
  collateralRuleText,
  eligibilityText,
  NODE_BACKENDS,
  planRegister,
  statusMeaning,
  type NodeBackend,
  type RegistrationCheck,
  type RegistrationForm,
  type RegistryRecord,
  type RegistryEvent,
} from '../../lib/provide.js';
import { cx, FIELD_LABEL, PANEL } from '../atlas/classes.js';
import { Symbol } from '../atlas/icons.js';
import { StatusDot, type StatusTone } from '../atlas/StatusDot.js';
import { useMinWidth } from '../atlas/useMediaQuery.js';
import { CopyButton } from '../CopyButton.js';
import { SelectField, TextField } from '../TextField.js';
import { TxButton } from '../TxButton.js';
import { Missing } from '../Value.js';
import { KeyValues } from '../use/parts.js';

const ZERO = '0x0000000000000000000000000000000000000000';

/** Why the entity matters (ProviderRegistry.entityOf, security review C17). */
const ENTITY_NOTE =
  "Prints between wallets of one entity never count in the index. A declared entity counts only once an attestor confirms it, so nobody can split or merge identities to pass or trip the index's concentration tests.";
const short = (h: string): string => `${h.slice(0, 10)}…${h.slice(-6)}`;

/**
 * How a registry status reads (docs/DESIGN.md §2.2): provisional is hollow (waiting on the attestor),
 * qualified is ink, deranked is caution (at risk: it still sells, a grade lower), suspended is a failure.
 */
export function statusTone(status: number): { readonly tone: StatusTone; readonly hollow: boolean } {
  switch (status) {
    case ProviderStatus.Qualified:
      return { tone: 'ink', hollow: false };
    case ProviderStatus.Deranked:
      return { tone: 'caution', hollow: false };
    case ProviderStatus.Suspended:
      return { tone: 'down', hollow: false };
    default:
      return { tone: 'muted', hollow: true };
  }
}

/** The status's meaning without its leading word when the dot already says it ("Qualified: may place …" → "May place …"). */
export function meaningAfter(label: string, meaning: string): string {
  const prefix = `${label}: `;
  if (!meaning.startsWith(prefix)) return meaning;
  const rest = meaning.slice(prefix.length);
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

/** A hash shortened to its ends, the full value as the title and a copy button beside it. */
function Hash({ value, what }: { readonly value: string; readonly what: string }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="font-mono text-caption" title={value}>
        {short(value)}
      </span>
      <CopyButton text={value} what={what} />
    </span>
  );
}

export function RegistryRecordView({ record, history }: { readonly record: RegistryRecord; readonly history: readonly RegistryEvent[] }) {
  const chip = providerStatusChip(record.status);
  const qualified = record.grade > 0;
  const meta = record.metadata;
  const { tone, hollow } = statusTone(record.status);
  const kind = PROVIDER_KIND_LABELS[record.kind as keyof typeof PROVIDER_KIND_LABELS] ?? `kind ${record.kind}`;
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-2">
        <StatusDot tone={tone} hollow={hollow} size="md" label={chip.label} title={statusMeaning(record.status)} className="font-display text-fig-s" />
        <p className="max-w-prose text-ui text-fg-2">{meaningAfter(chip.label, statusMeaning(record.status))}</p>
      </div>
      <KeyValues
        className="mt-5"
        columns={3}
        items={[
          { label: 'Kind', value: kind },
          { label: 'Hub', value: regionText(record.region) },
          { label: 'Grade', value: qualified ? gradeText(record.grade) : <Missing why="set by the attestor at qualification" /> },
          {
            label: 'Data class',
            value: qualified ? (
              dataClassText(record.dataClass)
            ) : record.requestedDataClass !== null ? (
              <span title="the class applied for; the attestor qualifies the class after its probes">applied for {dataClassText(record.requestedDataClass)}</span>
            ) : (
              <Missing why="set by the attestor at qualification" />
            ),
          },
          {
            label: 'Verification',
            value: qualified ? VERIFICATION_TRACK_LABELS[record.track as keyof typeof VERIFICATION_TRACK_LABELS] ?? `track ${record.track}` : <Missing why="set at qualification" />,
            title: qualified ? VERIFICATION_TRACK_DESCRIPTIONS[record.track as keyof typeof VERIFICATION_TRACK_DESCRIPTIONS] : undefined,
          },
          { label: 'May sell', value: eligibilityText(record) },
        ]}
      />
      <KeyValues
        className="mt-6"
        items={[
          { label: 'Name', value: meta?.name ?? <Missing why="no name in the metadata" /> },
          { label: 'Models', value: meta?.models?.length ? <span className="break-code font-mono text-caption">{meta.models.join(', ')}</span> : <Missing why="no model in the metadata" /> },
          { label: 'Entity id', value: <Hash value={record.entityId} what="entity id" /> },
          ...(record.entityConfirmed !== undefined
            ? [
                {
                  label: 'Entity',
                  title: ENTITY_NOTE,
                  value: record.entityConfirmed
                    ? 'confirmed by an attestor: the index counts your wallets as one entity'
                    : 'declared, not confirmed yet: until an attestor confirms it (qualification does), the index counts this wallet as its own entity',
                },
              ]
            : []),
          { label: 'Model digest', value: <Hash value={record.modelDigest} what="model digest" /> },
          { label: 'Hardware', value: meta?.hardware ? meta.hardware : <Missing why="no hardware in the metadata" /> },
          { label: 'Registered', value: timeText(record.registeredAt) },
          { label: 'Updated', value: timeText(record.updatedAt) },
        ]}
      />
      {history.length > 0 ? (
        <div className="mt-6">
          <p className="type-label text-fg-3">History</p>
          <ol aria-label="Registry history" className="mt-3 ml-1 border-l border-fg">
            {[...history].reverse().map((e) => (
              <li key={`${e.transactionHash}-${e.kind}`} className="relative pb-3 pl-5 last:pb-0">
                <span aria-hidden="true" className="absolute top-1.5 -left-[4.5px] size-2 rounded-full border border-fg bg-fg" />
                <time className="block font-mono text-label text-fg-3">{timeCell(e.timestamp)} UTC</time> <span className="text-ui text-fg">{e.text}</span>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </div>
  );
}

const KINDS = [ProviderKind.Local, ProviderKind.DataCenter] as const;
const KIND_NOTES: Readonly<Record<number, string>> = {
  [ProviderKind.Local]: 'personal or community hardware: a GPU box or a Mac running open weights',
  [ProviderKind.DataCenter]: 'institutional capacity: neocloud, colocation or an enterprise cluster',
};

export interface RegisterFormProps {
  readonly protocol: DeployedProtocol;
  readonly params: ExchangeParams;
  readonly form: RegistrationForm;
  readonly onChange: (form: RegistrationForm) => void;
  readonly backend: NodeBackend;
  readonly onBackend: (backend: NodeBackend) => void;
}

/** The register() form; the entity id and model digest it will store are shown as they are typed. */
export function RegisterForm({ protocol, params, form, onChange, backend, onBackend }: RegisterFormProps) {
  const set = <K extends keyof RegistrationForm>(key: K, value: RegistrationForm[K]): void => onChange({ ...form, [key]: value });
  const check = checkRegistration(form);
  // Field errors show once something is typed; until then the button names the first missing field.
  const touched = [form.name, form.entity, form.model, form.digest, form.hardware].some((v) => v !== '');
  const e: RegistrationCheck['errors'] = touched ? check.errors : {};
  const entityId = form.entity.trim() ? providerEntityId(ZERO, form.entity) : null;
  const digest = form.model.trim() && !e.model && !e.digest ? modelDigest(form.model.trim(), form.digest.trim() || null) : null;
  const firstError = Object.values(check.errors)[0];
  // Phones: the form is one column and Register spans it.
  const phone = !useMinWidth('md', true);
  return (
    <section aria-label="Register as a provider" className={cx(PANEL, 'min-w-0 p-5 md:p-6')}>
      <fieldset className="min-w-0">
        <legend className={FIELD_LABEL}>Kind</legend>
        <div className="grid gap-3 md:grid-cols-2">
          {KINDS.map((k) => (
            <label
              key={k}
              className="flex min-w-0 cursor-pointer gap-3 rounded-sm border border-rule bg-surface p-4 transition-colors duration-150 ease-atlas hover:border-edge has-checked:border-fg"
            >
              <input type="radio" name="provider-kind" checked={form.kind === k} onChange={() => set('kind', k)} className="mt-0.5 size-4 shrink-0 accent-fg" />
              <span className="min-w-0">
                <span className="flex items-center gap-2 text-ui font-semibold text-fg">
                  <Symbol kind={k === ProviderKind.DataCenter ? 'dc' : 'local'} />
                  {PROVIDER_KIND_LABELS[k]}
                </span>{' '}
                <span className="mt-1 block text-caption text-fg-2">{KIND_NOTES[k]}</span>{' '}
                <span className="mt-1 block text-caption text-fg-3">Collateral: {collateralRuleText(k, params)}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="mt-6 grid min-w-0 gap-x-6 gap-y-5 md:grid-cols-2">
        <SelectField
          label="Delivery hub"
          value={form.region}
          options={Object.entries(REGION_INFO).map(([v, r]) => ({ value: Number(v), label: `${r.code} · ${r.name}` }))}
          onChange={(v) => set('region', v)}
          hint={REGION_INFO[form.region as keyof typeof REGION_INFO]?.description}
        />
        <SelectField
          label="Data class applied for"
          value={form.dataClass}
          options={Object.entries(DATA_CLASS_INFO).map(([v, d]) => ({ value: Number(v), label: `${d.code} · ${d.name}` }))}
          onChange={(v) => set('dataClass', v)}
          hint={DATA_CLASS_INFO[form.dataClass as keyof typeof DATA_CLASS_INFO]?.description}
        />
        <TextField label="Name buyers see" value={form.name} onChange={(v) => set('name', v)} error={e.name} placeholder="Lisbon Homelab" />
        <TextField
          label="Entity (operator or company)"
          value={form.entity}
          onChange={(v) => set('entity', v)}
          error={e.entity}
          placeholder="Lisbon Homelab Lda"
          hint={
            entityId
              ? `entity id ${short(entityId)}: keccak256 of the lower-cased name; it counts for the index once an attestor confirms it (qualification does)`
              : 'Wallets of one operator are one entity to the index, once an attestor confirms it'
          }
        />
        <TextField label="Model id" mono value={form.model} onChange={(v) => set('model', v)} error={e.model} placeholder="llama3.1:8b" />
        <TextField
          label="Weights digest (sha256, optional)"
          mono
          value={form.digest}
          onChange={(v) => set('digest', v)}
          error={e.digest}
          placeholder="sha256:…"
          hint={digest ? `model digest ${short(digest)}${form.digest.trim() ? '' : ': derived from the model id until you give the weights digest'}` : 'Ollama shows it in /api/tags; leave empty to derive one from the model id'}
        />
        <SelectField label="Backend" value={backend} options={NODE_BACKENDS.map((b) => ({ value: b.id, label: b.label }))} onChange={onBackend} hint={NODE_BACKENDS.find((b) => b.id === backend)?.note} />
        <TextField
          label="Hardware (optional)"
          value={form.hardware}
          onChange={(v) => set('hardware', v)}
          error={e.hardware}
          placeholder="RTX 4090 24 GB, Lisbon"
          hint={e.hardware ? undefined : 'End with the city ("…, Lisbon") to place the node on the map'}
        />
      </div>
      <div className="mt-6 border-t border-rule pt-5">
        <TxButton
          protocol={protocol}
          label="Register"
          plan={check.args ? planRegister(protocol, check.args) : null}
          reason={firstError}
          note="status becomes provisional until an attestor qualifies the node"
          block={phone}
        />
      </div>
    </section>
  );
}

/** The form's starting values. */
export const EMPTY_REGISTRATION: RegistrationForm = {
  kind: ProviderKind.Local,
  region: 1,
  dataClass: 0,
  name: '',
  entity: '',
  model: '',
  digest: '',
  hardware: '',
  backend: 'ollama',
};
