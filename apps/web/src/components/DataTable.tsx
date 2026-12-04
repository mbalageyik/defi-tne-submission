/**
 * Dense table (docs/DESIGN.md §3.2): the head in the label face over a hairline, 40 px rows (32 dense)
 * with hairlines between, numbers right-aligned in tabular figures, keys and addresses in mono, the
 * inset on hover, the provenance caption under it. A table in a night panel takes the night roles.
 * Loading, error and empty render inside the table body so the layout never jumps. Below 640 px
 * `mobile="stack"` turns rows into labelled blocks, `stack2` into labelled blocks of two label-value
 * pairs per line (for rows of short figures); `scroll` keeps the grid and scrolls inside its box. The
 * layout lives in atlas.css (`.atlas-table`), driven by the cells' data attributes.
 */
import { useEffect, useRef, type ReactNode } from 'react';

/**
 * Puts `el` in the tab order while its content overflows it sideways, and takes it out otherwise. With a
 * `label`, the focusable container is also a region named by it (a screen reader then announces what the
 * stop is, "Holdings, region"), and only while it is focusable, so fitting content adds no landmark.
 */
export function syncScrollFocus(el: Pick<HTMLElement, 'scrollWidth' | 'clientWidth' | 'setAttribute' | 'removeAttribute'>, label?: string): void {
  if (el.scrollWidth > el.clientWidth + 1) {
    el.setAttribute('tabindex', '0');
    if (label) {
      el.setAttribute('role', 'region');
      el.setAttribute('aria-label', label);
    }
  } else {
    el.removeAttribute('tabindex');
    if (label) {
      el.removeAttribute('role');
      el.removeAttribute('aria-label');
    }
  }
}

/**
 * A container that scrolls sideways takes keyboard focus (tabindex 0) while its content is wider than
 * it is, so the keyboard can scroll it too, named by `label` (syncScrollFocus); otherwise it stays out of
 * the tab order. Checked on mount, then whenever the container or its content changes size.
 */
export function useFocusWhenScrolling<E extends HTMLElement>(label?: string) {
  const ref = useRef<E | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const update = (): void => syncScrollFocus(el, label);
    update();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, [label]);
  return ref;
}

export interface Column<T> {
  readonly key: string;
  readonly header: ReactNode;
  /** Plain-text header for the stacked (phone) layout's cell labels. Default: header when a string. */
  readonly label?: string;
  readonly align?: 'left' | 'right' | 'center';
  readonly width?: string;
  /** Mono text (tickers, addresses) without right alignment. */
  readonly mono?: boolean;
  readonly nowrap?: boolean;
  /** The row's primary cell: shown first and unlabelled in the stacked layout. */
  readonly primary?: boolean;
  /** Left out below 640 px (secondary columns). */
  readonly hidePhone?: boolean;
  /** Stacked layout: the label above a left-aligned value, full width (long text). */
  readonly block?: boolean;
  readonly render: (row: T, index: number) => ReactNode;
}

export interface DataTableProps<T> {
  readonly columns: readonly Column<T>[];
  readonly rows: readonly T[] | undefined;
  readonly rowKey: (row: T, index: number) => string;
  readonly loading?: boolean;
  /** Rendered in place of rows when set (an <ErrorState/>). */
  readonly error?: ReactNode;
  /** Rendered when there are no rows (an <Empty/>). */
  readonly empty?: ReactNode;
  /** Provenance caption under the table. */
  readonly caption?: ReactNode;
  readonly mobile?: 'stack' | 'stack2' | 'scroll';
  readonly dense?: boolean;
  readonly rowClass?: (row: T) => string | undefined;
  /** Accessible name of the table. */
  readonly label?: string;
  /** More row groups after the rows (`<tbody>` elements): a summary row and the rows it folds away. */
  readonly after?: ReactNode;
}

/** The data attributes that say what a cell of column `c` holds (atlas.css lays the table out from them). */
function cellData<T>(c: Column<T>): Record<string, string | undefined> {
  return {
    'data-align': c.align === 'right' || c.align === 'center' ? c.align : undefined,
    'data-mono': c.mono ? '' : undefined,
    'data-nowrap': c.nowrap ? '' : undefined,
    'data-hide-phone': c.hidePhone ? '' : undefined,
  };
}

/** One row of cells, labelled for the stacked phone layout. */
export function TableRow<T>({ columns, row, index, className }: { readonly columns: readonly Column<T>[]; readonly row: T; readonly index: number; readonly className?: string | undefined }) {
  return (
    <tr className={className}>
      {columns.map((c) => (
        <td
          key={c.key}
          {...cellData(c)}
          data-label={c.label ?? (typeof c.header === 'string' ? c.header : undefined)}
          data-primary={c.primary ? '' : undefined}
          data-block={c.block ? '' : undefined}
        >
          {c.render(row, index)}
        </td>
      ))}
    </tr>
  );
}

export function DataTable<T>(props: DataTableProps<T>) {
  const { columns, rows, rowKey, loading, error, empty, caption, mobile = 'stack', dense, rowClass, label, after } = props;
  const wrap = useFocusWhenScrolling<HTMLDivElement>(label ?? 'Table');
  const stateRow = (content: ReactNode) => (
    <tbody data-state="">
      <tr>
        <td colSpan={columns.length}>{content}</td>
      </tr>
    </tbody>
  );
  let body: ReactNode;
  if (error) body = stateRow(error);
  else if (rows === undefined || (loading && rows.length === 0)) body = stateRow(<span className="text-caption text-fg-3">Reading the chain…</span>);
  else if (rows.length === 0) body = stateRow(empty ?? <span className="text-caption text-fg-3">Nothing to show.</span>);
  else
    body = (
      <tbody>
        {rows.map((row, i) => (
          <TableRow key={rowKey(row, i)} columns={columns} row={row} index={i} className={rowClass?.(row)} />
        ))}
      </tbody>
    );
  return (
    <div className="min-w-0">
      <div className="relative w-full min-w-0 overflow-x-auto focus-visible:outline-offset-0" ref={wrap}>
        <table className="atlas-table" data-mobile={mobile} data-dense={dense ? '' : undefined} aria-label={label}>
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c.key} {...cellData(c)} style={c.width ? { width: c.width } : undefined} scope="col">
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          {body}
          {error ? null : after}
        </table>
      </div>
      {caption ? <div className="mt-2 text-caption text-fg-3">{caption}</div> : null}
    </div>
  );
}
