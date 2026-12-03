/**
 * Dense table (docs/DESIGN.md §5): caption-style head, hairline rows, numbers right-aligned in mono,
 * colour only on semantic cells. Loading, error and empty render inside the table body so the layout
 * never jumps. Below 640 px `mobile="stack"` turns rows into labelled blocks, `stack2` into labelled
 * blocks of two label-value pairs per line (for rows of short figures); `scroll` keeps the grid and
 * scrolls inside its container.
 */
import { useEffect, useRef, type ReactNode } from 'react';

/** Puts `el` in the tab order while its content overflows it sideways, and takes it out otherwise. */
export function syncScrollFocus(el: Pick<HTMLElement, 'scrollWidth' | 'clientWidth' | 'setAttribute' | 'removeAttribute'>): void {
  if (el.scrollWidth > el.clientWidth + 1) el.setAttribute('tabindex', '0');
  else el.removeAttribute('tabindex');
}

/**
 * A container that scrolls sideways takes keyboard focus (tabindex 0) while its content is wider than
 * it is, so the keyboard can scroll it too; otherwise it stays out of the tab order.
 */
export function useFocusWhenScrolling<E extends HTMLElement>() {
  const ref = useRef<E | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const update = (): void => syncScrollFocus(el);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, []);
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

/** The class of a cell of column `c`. */
function cellClass<T>(c: Column<T>): string | undefined {
  return (
    [
      c.align === 'right' ? 'is-num' : '',
      c.align === 'center' ? 'is-center' : '',
      c.mono ? 'is-mono' : '',
      c.nowrap ? 'is-nowrap' : '',
      c.hidePhone ? 'hide-phone' : '',
    ]
      .filter(Boolean)
      .join(' ') || undefined
  );
}

/** One row of cells, labelled for the stacked phone layout. */
export function TableRow<T>({ columns, row, index, className }: { readonly columns: readonly Column<T>[]; readonly row: T; readonly index: number; readonly className?: string | undefined }) {
  return (
    <tr className={className}>
      {columns.map((c) => (
        <td
          key={c.key}
          className={cellClass(c)}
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
  const wrap = useFocusWhenScrolling<HTMLDivElement>();
  const stateRow = (content: ReactNode) => (
    <tbody className="table-state">
      <tr>
        <td colSpan={columns.length}>{content}</td>
      </tr>
    </tbody>
  );
  let body: ReactNode;
  if (error) body = stateRow(error);
  else if (rows === undefined || (loading && rows.length === 0)) body = stateRow(<span className="caption">Reading the chain…</span>);
  else if (rows.length === 0) body = stateRow(empty ?? <span className="caption">Nothing to show.</span>);
  else
    body = (
      <tbody>
        {rows.map((row, i) => (
          <TableRow key={rowKey(row, i)} columns={columns} row={row} index={i} className={rowClass?.(row)} />
        ))}
      </tbody>
    );
  return (
    <div>
      <div className="table-wrap" ref={wrap}>
        <table
          className={`table ${mobile === 'stack2' ? 'table--stack table--stack2' : `table--${mobile}`}${dense ? ' table--dense' : ''}`}
          aria-label={label}
        >
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c.key} className={cellClass(c)} style={c.width ? { width: c.width } : undefined} scope="col">
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          {body}
          {error ? null : after}
        </table>
      </div>
      {caption ? <div className="table-caption caption">{caption}</div> : null}
    </div>
  );
}
