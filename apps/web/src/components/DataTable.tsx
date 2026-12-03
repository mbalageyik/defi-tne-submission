/**
 * Dense table (docs/DESIGN.md §5): caption-style head, hairline rows, numbers right-aligned in mono,
 * colour only on semantic cells. Loading, error and empty render inside the table body so the layout
 * never jumps. Below 640 px `mobile="stack"` turns rows into labelled blocks, `stack2` into labelled
 * blocks of two label-value pairs per line (for rows of short figures); `scroll` keeps the grid and
 * scrolls inside its container.
 */
import type { ReactNode } from 'react';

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
}

export function DataTable<T>(props: DataTableProps<T>) {
  const { columns, rows, rowKey, loading, error, empty, caption, mobile = 'stack', dense, rowClass, label } = props;
  const cellClass = (c: Column<T>): string | undefined =>
    [
      c.align === 'right' ? 'is-num' : '',
      c.align === 'center' ? 'is-center' : '',
      c.mono ? 'is-mono' : '',
      c.nowrap ? 'is-nowrap' : '',
      c.hidePhone ? 'hide-phone' : '',
    ]
      .filter(Boolean)
      .join(' ') || undefined;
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
          <tr key={rowKey(row, i)} className={rowClass?.(row)}>
            {columns.map((c) => (
              <td
                key={c.key}
                className={cellClass(c)}
                data-label={c.label ?? (typeof c.header === 'string' ? c.header : undefined)}
                data-primary={c.primary ? '' : undefined}
                data-block={c.block ? '' : undefined}
              >
                {c.render(row, i)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    );
  return (
    <div>
      <div className="table-wrap">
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
        </table>
      </div>
      {caption ? <div className="table-caption caption">{caption}</div> : null}
    </div>
  );
}
