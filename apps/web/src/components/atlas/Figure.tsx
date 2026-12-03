/**
 * The frame of every chart (docs/DESIGN.md §3.3): a label in the label face, a title, the chart, a
 * caption that says what the chart shows and what one mark is (required), and the provenance line in
 * corner brackets like a map's edition line. Works on the day page and inside a night panel.
 */
import { useId, type ReactNode } from 'react';
import { cx } from './classes.js';

export interface FigureProps {
  /** Short label above the title ("Prints by hour"). */
  readonly label?: string | undefined;
  readonly title: ReactNode;
  /** What the chart shows and what one mark is. */
  readonly caption: ReactNode;
  /** Where the numbers come from: chain, block, chain time. */
  readonly provenance?: ReactNode | undefined;
  /** Controls on the right of the head (range buttons, a link). */
  readonly aside?: ReactNode | undefined;
  readonly level?: 3 | 4 | undefined;
  readonly children: ReactNode;
  readonly className?: string | undefined;
}

export function Figure({ label, title, caption, provenance, aside, level = 3, children, className }: FigureProps) {
  const id = useId();
  const Heading = level === 4 ? 'h4' : 'h3';
  return (
    <figure aria-labelledby={`${id}-title`} className={cx('m-0 min-w-0', className)}>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div className="min-w-0">
          {label ? <p className="type-label text-fg-3">{label}</p> : null}
          <Heading id={`${id}-title`} className={cx('type-display text-fg', level === 4 ? 'text-fig-s' : 'text-h3', label && 'mt-1')}>
            {title}
          </Heading>
        </div>
        {aside ? <div className="min-w-0">{aside}</div> : null}
      </div>
      <div className="mt-4 min-w-0">{children}</div>
      <figcaption className="mt-3 max-w-prose text-caption text-fg-2">{caption}</figcaption>
      {provenance ? <Provenance className="mt-3">{provenance}</Provenance> : null}
    </figure>
  );
}

/** A provenance line in corner brackets (four 8 px L-shaped hairlines). */
export function Provenance({ children, className }: { readonly children: ReactNode; readonly className?: string }) {
  return (
    <div className={cx('relative inline-block max-w-full px-3 py-2 font-mono text-label text-fg-3', className)}>
      <span aria-hidden="true" className="absolute top-0 left-0 size-2 border-t border-l border-fg-3" />
      <span aria-hidden="true" className="absolute top-0 right-0 size-2 border-t border-r border-fg-3" />
      <span aria-hidden="true" className="absolute bottom-0 left-0 size-2 border-b border-l border-fg-3" />
      <span aria-hidden="true" className="absolute right-0 bottom-0 size-2 border-r border-b border-fg-3" />
      <div className="break-code">{children}</div>
    </div>
  );
}
