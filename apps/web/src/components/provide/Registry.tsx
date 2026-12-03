/**
 * The provider's registry record (docs/DESIGN.md §9.4): status with what it means for selling, the
 * qualified grade, hub and data class, entity and model digest, and the qualification history; for an
 * account that is not registered, the register form: Local or Data center (with the collateral each
 * needs), hub, the data class applied for, the entity name hashed to the entity id, model and weights.
 */
import {
  DATA_CLASS_INFO,
  modelDigest,
  PROVIDER_KIND_LABELS,
  ProviderKind,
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
import { StatusChip } from '../StatusChip.js';
import { SelectField, TextField } from '../TextField.js';
import { TxButton } from '../TxButton.js';
import { Missing } from '../Value.js';

const ZERO = '0x0000000000000000000000000000000000000000';

/** Why the entity matters (ProviderRegistry.entityOf, security review C17). */
const ENTITY_NOTE =
  "Prints between wallets of one entity never count in the index. A declared entity counts only once an attestor confirms it, so nobody can split or merge identities to pass or trip the index's concentration tests.";
const short = (h: string): string => `${h.slice(0, 10)}…${h.slice(-6)}`;

export function RegistryRecordView({ record, history }: { readonly record: RegistryRecord; readonly history: readonly RegistryEvent[] }) {
  const chip = providerStatusChip(record.status);
  const qualified = record.grade > 0;
  const meta = record.metadata;
  return (
    <div className="provide-registry">
      <div className="title-row">
        <StatusChip chip={chip} title={statusMeaning(record.status)} />
        <span className="mut">{statusMeaning(record.status)}</span>
      </div>
      <div className="provide-registry__grid">
        <dl className="kv">
          <dt>Kind</dt>
          <dd>{PROVIDER_KIND_LABELS[record.kind as keyof typeof PROVIDER_KIND_LABELS] ?? `kind ${record.kind}`}</dd>
          <dt>Hub</dt>
          <dd>{regionText(record.region)}</dd>
          <dt>Grade</dt>
          <dd>{qualified ? gradeText(record.grade) : <Missing why="set by the attestor at qualification" />}</dd>
          <dt>Data class</dt>
          <dd>
            {qualified ? (
              dataClassText(record.dataClass)
            ) : record.requestedDataClass !== null ? (
              <span title="the class applied for; the attestor qualifies the class after its probes">applied for {dataClassText(record.requestedDataClass)}</span>
            ) : (
              <Missing why="set by the attestor at qualification" />
            )}
          </dd>
          <dt>Verification</dt>
          <dd title={qualified ? VERIFICATION_TRACK_DESCRIPTIONS[record.track as keyof typeof VERIFICATION_TRACK_DESCRIPTIONS] : undefined}>
            {qualified ? VERIFICATION_TRACK_LABELS[record.track as keyof typeof VERIFICATION_TRACK_LABELS] ?? `track ${record.track}` : <Missing why="set at qualification" />}
          </dd>
          <dt>May sell</dt>
          <dd>{eligibilityText(record)}</dd>
        </dl>
        <dl className="kv">
          <dt>Name</dt>
          <dd>{meta?.name ?? <Missing why="no name in the metadata" />}</dd>
          <dt>Models</dt>
          <dd className="provide-registry__wrap">{meta?.models?.length ? meta.models.join(', ') : <Missing why="no model in the metadata" />}</dd>
          <dt>Entity id</dt>
          <dd title={record.entityId}>{short(record.entityId)}</dd>
          {record.entityConfirmed !== undefined ? (
            <>
              <dt>Entity</dt>
              <dd title={ENTITY_NOTE}>
                {record.entityConfirmed ? 'confirmed by an attestor: the index counts your wallets as one entity' : 'declared, not confirmed yet: until an attestor confirms it (qualification does), the index counts this wallet as its own entity'}
              </dd>
            </>
          ) : null}
          <dt>Model digest</dt>
          <dd title={record.modelDigest}>{short(record.modelDigest)}</dd>
          <dt>Registered</dt>
          <dd>{timeText(record.registeredAt)}</dd>
          <dt>Updated</dt>
          <dd>{timeText(record.updatedAt)}</dd>
        </dl>
      </div>
      {history.length > 0 ? (
        <ol className="plain-list provide-history" aria-label="Registry history">
          {[...history].reverse().map((e) => (
            <li key={`${e.transactionHash}-${e.kind}`}>
              <span className="mono faint">{timeCell(e.timestamp)} UTC</span> {e.text}
            </li>
          ))}
        </ol>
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
  return (
    <div className="ticket provide-register" aria-label="Register as a provider">
      <fieldset className="provide-kinds">
        <legend className="field__label">Kind</legend>
        <div className="provide-kinds__options">
          {KINDS.map((k) => (
            <label key={k} className={`provide-kind${form.kind === k ? ' is-selected' : ''}`}>
              <input type="radio" name="provider-kind" checked={form.kind === k} onChange={() => set('kind', k)} />
              <span className="provide-kind__name">{PROVIDER_KIND_LABELS[k]}</span>
              <span className="provide-kind__note">{KIND_NOTES[k]}</span>
              <span className="provide-kind__rule">Collateral: {collateralRuleText(k, params)}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="ticket__grid">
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
      </div>
      <div className="ticket__grid">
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
      </div>
      <div className="ticket__grid">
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
      </div>
      <div className="ticket__grid">
        <SelectField label="Backend" value={backend} options={NODE_BACKENDS.map((b) => ({ value: b.id, label: b.label }))} onChange={onBackend} hint={NODE_BACKENDS.find((b) => b.id === backend)?.note} />
        <TextField label="Hardware (optional)" value={form.hardware} onChange={(v) => set('hardware', v)} error={e.hardware} placeholder="RTX 4090 24 GB" />
      </div>
      <TxButton
        protocol={protocol}
        label="Register"
        plan={check.args ? planRegister(protocol, check.args) : null}
        reason={firstError}
        note="status becomes provisional until an attestor qualifies the node"
      />
    </div>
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
