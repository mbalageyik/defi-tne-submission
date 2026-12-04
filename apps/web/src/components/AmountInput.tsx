/**
 * Amount field (docs/DESIGN.md §3.2): the label in sentence case above the field (its DOM text is what
 * the page passes: "Price", "Ask", "Deposit · tUSDC"), a right-aligned number with tabular figures, the
 * unit inside the field on the right, a numeric keyboard, exact parsing by the caller (lib/input.ts),
 * one error line (the down colour, with the words) or hint line, and an optional Max.
 */
import { useId } from 'react';
import { FIELD_LABEL } from './atlas/classes.js';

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
    <div className="min-w-0">
      <label className={FIELD_LABEL} htmlFor={id}>
        {label}
      </label>
      <div className="flex min-w-0 items-stretch gap-2">
        <div className="flex h-10 min-w-0 flex-1 items-center rounded-md border border-edge bg-surface has-[input:disabled]:bg-inset has-[input[aria-invalid=true]]:border-down has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-focus max-md:h-11 pointer-coarse:h-11">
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
            // on phones and touch screens the input covers its box's 1 px edge too, so the tap target is the full 44 px
            className="h-full min-w-0 flex-1 rounded-md bg-transparent px-3 text-right text-ui tabular-nums text-fg placeholder:text-fg-3 focus-visible:outline-none disabled:text-fg-3 max-md:-my-px max-md:h-11 pointer-coarse:-my-px pointer-coarse:h-11"
          />
          {unit ? <span className="shrink-0 whitespace-nowrap pr-3 text-caption text-fg-3">{unit}</span> : null}
        </div>
        {onMax ? (
          <button
            type="button"
            className="inline-flex h-10 shrink-0 items-center rounded-md border border-edge bg-surface px-3 text-ui font-semibold text-fg transition-colors duration-150 ease-atlas hover:border-fg disabled:border-rule disabled:text-fg-3 max-md:h-11 pointer-coarse:h-11"
            onClick={onMax}
            disabled={disabled}
          >
            Max
          </button>
        ) : null}
      </div>
      {error ? (
        <div className="mt-1.5 text-caption text-down" id={`${id}-error`}>
          {error}
        </div>
      ) : hint ? (
        <div className="mt-1.5 text-caption text-fg-3" id={`${id}-hint`}>
          {hint}
        </div>
      ) : null}
    </div>
  );
}
