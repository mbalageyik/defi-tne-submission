/**
 * The parts of a lot-based ticket (docs/DESIGN.md §3.3), composed by the series page's Ticket: the lots
 * stepper (a text field labelled exactly "Lots" with 44 px minus and plus buttons and Max), the summary of
 * figures (a definition list whose total row is the large figure) and the caption lines under it
 * (balance after, allowance, collateral). The caller keeps the text of the field and parses it.
 */
import { useId, type ReactNode } from 'react';
import { buttonClass, cx, FIELD_LABEL, FIELD_NUMBER } from './classes.js';
import { MINUS } from './tokens.js';

type Count = number | bigint;

const toBig = (v: Count): bigint => (typeof v === 'bigint' ? v : BigInt(Math.trunc(v)));

/** The whole number in a lots field, or null when it is not one. */
export function parseLots(text: string): bigint | null {
  const t = text.trim().replace(/[,_\s]/g, '');
  return /^\d{1,18}$/.test(t) ? BigInt(t) : null;
}

/** The field's text after one step down or up, kept within [min, max]. An unreadable field steps from min. */
export function stepLots(text: string, step: -1 | 1, min: Count, max?: Count): string {
  const lo = toBig(min);
  const hi = max === undefined ? undefined : toBig(max);
  const cur = parseLots(text);
  let next = cur === null ? lo : cur + BigInt(step);
  if (next < lo) next = lo;
  if (hi !== undefined && hi >= lo && next > hi) next = hi;
  return next.toString();
}

export interface LotStepperProps {
  readonly id?: string | undefined;
  /** The field's label: exactly "Lots" in the ticket (the e2e journeys select it by that name). */
  readonly label?: string | undefined;
  readonly value: string;
  readonly onChange: (text: string) => void;
  readonly min: Count;
  /** The most lots this order can take: bounds the + button and fills Max. */
  readonly max?: Count | undefined;
  readonly error?: string | undefined;
  readonly hint?: ReactNode | undefined;
  /** Text after the number inside the field: "of 6", "lots". */
  readonly unitText?: string | undefined;
  readonly disabled?: boolean | undefined;
  /** Overrides what Max fills in (defaults to `max`). */
  readonly onMax?: (() => void) | undefined;
  readonly className?: string | undefined;
}

export function LotStepper({ id, label = 'Lots', value, onChange, min, max, error, hint, unitText, disabled = false, onMax, className }: LotStepperProps) {
  const auto = useId();
  const inputId = id ?? `${auto}-lots`;
  const describedBy = error ? `${inputId}-error` : hint ? `${inputId}-hint` : undefined;
  const cur = parseLots(value);
  const lo = toBig(min);
  const hi = max === undefined ? undefined : toBig(max);
  const canLess = !disabled && (cur === null || cur > lo);
  const canMore = !disabled && (hi === undefined || cur === null || cur < hi);
  const showMax = onMax !== undefined || hi !== undefined;
  return (
    <div className={cx('min-w-0', className)}>
      <label htmlFor={inputId} className={FIELD_LABEL}>
        {label}
      </label>
      <div className="flex items-stretch gap-2">
        <div className="relative flex min-w-0 flex-1 items-stretch">
          <button
            type="button"
            aria-label="One lot fewer"
            className={cx(buttonClass('ghost', 'md'), 'absolute top-0 left-0 z-10 h-full w-11 rounded-r-none px-0 max-md:h-full')}
            disabled={!canLess}
            onClick={() => onChange(stepLots(value, -1, min, max))}
          >
            <span aria-hidden="true" className="text-body">
              {MINUS}
            </span>
          </button>
          <input
            id={inputId}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            value={value}
            disabled={disabled}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            onChange={(e) => onChange(e.target.value)}
            className={cx(FIELD_NUMBER, 'h-11 pr-20 pl-12 text-fig-s font-semibold')}
          />
          {unitText ? (
            <span aria-hidden="true" className="pointer-events-none absolute top-1/2 right-12 -translate-y-1/2 text-caption text-fg-3">
              {unitText}
            </span>
          ) : null}
          <button
            type="button"
            aria-label="One lot more"
            className={cx(buttonClass('ghost', 'md'), 'absolute top-0 right-0 z-10 h-full w-11 rounded-l-none px-0 max-md:h-full')}
            disabled={!canMore}
            onClick={() => onChange(stepLots(value, 1, min, max))}
          >
            <span aria-hidden="true" className="text-body">
              +
            </span>
          </button>
        </div>
        {showMax ? (
          <button type="button" className={cx(buttonClass('secondary', 'md'), 'h-11')} disabled={disabled} onClick={() => (onMax ? onMax() : hi !== undefined ? onChange(hi.toString()) : undefined)}>
            Max
          </button>
        ) : null}
      </div>
      {unitText ? <span className="sr-only">{unitText}</span> : null}
      {error ? (
        <p id={`${inputId}-error`} className="mt-1.5 text-caption text-down">
          {error}
        </p>
      ) : hint ? (
        <p id={`${inputId}-hint`} className="mt-1.5 text-caption text-fg-3">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export interface SummaryRow {
  readonly label: ReactNode;
  readonly value: ReactNode;
  /** A line under the label (the formula, a rate). */
  readonly note?: ReactNode | undefined;
  /** The total: large figure, above a hairline. */
  readonly strong?: boolean | undefined;
}

/** The ticket's figures as a definition list, figures right-aligned; the total row as the large figure. */
export function TicketSummary({ rows, className }: { readonly rows: readonly SummaryRow[]; readonly className?: string }) {
  return (
    <dl className={cx('grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 text-ui', className)}>
      {rows.map((r, i) => (
        <div key={i} className={cx('col-span-2 grid grid-cols-subgrid items-baseline', r.strong ? 'mt-2 border-t border-rule pt-3' : 'py-1')}>
          <dt className={cx('min-w-0', r.strong ? 'font-semibold text-fg' : 'text-fg-2')}>
            {r.label}
            {r.note ? <span className="block text-caption text-fg-3">{r.note}</span> : null}
          </dt>
          <dd className={cx('text-right tabular-nums', r.strong ? 'type-figure text-fig-l text-fg' : 'text-fg')}>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Caption lines under the ticket: balance after, allowance, units held, collateral. */
export function TicketNote({ children, className }: { readonly children: ReactNode; readonly className?: string }) {
  return <div className={cx('space-y-1 text-caption text-fg-3', className)}>{children}</div>;
}
