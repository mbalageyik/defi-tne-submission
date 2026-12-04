/**
 * A compact section head (docs/DESIGN.md §3.4, revision): the h2 with its id (the section's
 * aria-labelledby), one line under it, and the source on the right, over a hairline. Used where a page reads
 * like a trading app (Provide, Use) instead of the sheet rhythm.
 */
import type { ReactNode } from 'react';

/** A compact section head: the title, one line under it, and the source on the right. */
export function SectionHead({ id, title, dek, aside }: { readonly id: string; readonly title: string; readonly dek?: ReactNode; readonly aside?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2 border-b border-rule pb-3">
      <div className="min-w-0 max-w-3xl">
        <h2 id={id} className="type-display text-h3 text-fg">
          {title}
        </h2>
        {dek ? <p className="mt-1 text-pretty text-ui text-fg-2">{dek}</p> : null}
      </div>
      {aside ? <div className="min-w-0 text-caption text-fg-3">{aside}</div> : null}
    </div>
  );
}

