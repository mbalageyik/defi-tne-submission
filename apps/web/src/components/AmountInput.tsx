/**
 * Amount field (docs/DESIGN.md §5): mono, right-aligned, unit inside on the right, numeric keyboard,
 * exact parsing by the caller (lib/input.ts), one inline error line, optional MAX.
 */
import { useId } from 'react';

export interface AmountInputProps {
  readonly label: string;
  readonly value: string;
  readonly onChange: (text: string) => void;
  readonly unit?: string;
  readonly mode?: 'decimal' | 'integer';
  readonly error?: string | undefined;
  readonly hint?: string | undefined;
  readonly onMax?: (() => void) | undefined;
  readonly disabled?: boolean;
  readonly placeholder?: string;
}

export function AmountInput({ label, value, onChange, unit, mode = 'decimal', error, hint, onMax, disabled, placeholder }: AmountInputProps) {
  const id = useId();
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      <div className={`input${error ? ' input--error' : ''}`}>
        <input
          id={id}
          type="text"
          inputMode={mode === 'integer' ? 'numeric' : 'decimal'}
          autoComplete="off"
          spellCheck={false}
          value={value}
          placeholder={placeholder}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          onChange={(e) => onChange(e.target.value)}
        />
        {unit ? <span className="input__unit">{unit}</span> : null}
        {onMax ? (
          <button type="button" className="input__max" onClick={onMax} disabled={disabled}>
            MAX
          </button>
        ) : null}
      </div>
      {error ? (
        <div className="field__error" id={`${id}-error`}>
          {error}
        </div>
      ) : hint ? (
        <div className="field__hint" id={`${id}-hint`}>
          {hint}
        </div>
      ) : null}
    </div>
  );
}
