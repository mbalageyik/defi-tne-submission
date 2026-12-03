/**
 * Text field and select (docs/DESIGN.md §3.2): the label in sentence case above the field, the Atlas
 * field (40 px, 44 on phones and touch screens, a red edge when invalid), one error line (the down
 * colour) or hint line. `mono` for identifiers (model ids, digests, addresses). A select stays a native
 * `<select>` whose option values are the ids the e2e journeys pick.
 */
import { useId } from 'react';
import { cx, FIELD, FIELD_LABEL } from './atlas/classes.js';
import { Chevron } from './atlas/icons.js';

export interface TextFieldProps {
  readonly label: string;
  readonly value: string;
  readonly onChange: (text: string) => void;
  readonly error?: string | undefined;
  readonly hint?: string | undefined;
  readonly placeholder?: string;
  readonly mono?: boolean;
  readonly disabled?: boolean;
  /** Multi-line text (documents pasted as text). */
  readonly rows?: number;
}

function Message({ id, error, hint }: { readonly id: string; readonly error?: string | undefined; readonly hint?: string | undefined }) {
  if (error) {
    return (
      <div className="mt-1.5 text-caption text-down" id={`${id}-error`}>
        {error}
      </div>
    );
  }
  if (hint) {
    return (
      <div className="mt-1.5 text-caption text-fg-3" id={`${id}-hint`}>
        {hint}
      </div>
    );
  }
  return null;
}

export function TextField({ label, value, onChange, error, hint, placeholder, mono, disabled, rows }: TextFieldProps) {
  const id = useId();
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  const common = {
    id,
    value,
    placeholder,
    disabled,
    spellCheck: false,
    autoComplete: 'off',
    'aria-invalid': error ? true : undefined,
    'aria-describedby': describedBy,
  } as const;
  return (
    <div className="min-w-0">
      <label className={FIELD_LABEL} htmlFor={id}>
        {label}
      </label>
      {rows ? (
        <textarea
          {...common}
          rows={rows}
          onChange={(e) => onChange(e.target.value)}
          className={cx(
            'block min-h-20 w-full min-w-0 rounded-md border border-edge bg-surface px-3 py-2 text-ui text-fg placeholder:text-fg-3 disabled:bg-inset disabled:text-fg-3 aria-invalid:border-down',
            mono && 'font-mono text-code',
          )}
        />
      ) : (
        <input {...common} type="text" onChange={(e) => onChange(e.target.value)} className={cx(FIELD, mono && 'font-mono')} />
      )}
      <Message id={id} error={error} hint={hint} />
    </div>
  );
}

export interface SelectFieldProps<V extends string | number> {
  readonly label: string;
  readonly value: V;
  readonly options: readonly { readonly value: V; readonly label: string }[];
  readonly onChange: (value: V) => void;
  readonly hint?: string | undefined;
}

/** A labelled select of a few fixed options (hub, data class, backend). */
export function SelectField<V extends string | number>({ label, value, options, onChange, hint }: SelectFieldProps<V>) {
  const id = useId();
  return (
    <div className="min-w-0">
      <label className={FIELD_LABEL} htmlFor={id}>
        {label}
      </label>
      <div className="relative min-w-0">
        <select
          id={id}
          className={cx(FIELD, 'cursor-pointer appearance-none pr-9')}
          value={String(value)}
          aria-describedby={hint ? `${id}-hint` : undefined}
          onChange={(e) => {
            const picked = options.find((o) => String(o.value) === e.target.value);
            if (picked) onChange(picked.value);
          }}
        >
          {options.map((o) => (
            <option key={String(o.value)} value={String(o.value)}>
              {o.label}
            </option>
          ))}
        </select>
        <Chevron className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-fg-3" />
      </div>
      <Message id={id} hint={hint} />
    </div>
  );
}
