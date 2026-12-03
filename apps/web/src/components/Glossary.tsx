/**
 * A page's own terms with their one-line meanings (lib/glossary.ts), under the page title (docs/DESIGN.md
 * §3.2): a definition list labelled "Terms on this page", laid out like a map legend in two to four
 * columns with a hairline over each term. From 768 px it is always open; on phones it is a closed
 * disclosure, "Terms on this page", whose content stays in the DOM.
 */
import { useState } from 'react';
import { GLOSSARY, type GlossaryKey } from '../lib/glossary.js';
import { cx } from './atlas/classes.js';
import { Chevron } from './atlas/icons.js';
import { useMinWidth } from './atlas/useMediaQuery.js';

/** Columns from 1024 px: as many as there are terms up to four; five or six terms take three (then five at 1440). */
const WIDE_COLUMNS: Readonly<Record<number, string>> = {
  1: 'lg:grid-cols-1',
  2: 'lg:grid-cols-2',
  3: 'lg:grid-cols-3',
  4: 'lg:grid-cols-4',
  5: 'lg:grid-cols-3 2xl:grid-cols-5',
  6: 'lg:grid-cols-3',
};

export function Glossary({ terms }: { readonly terms: readonly GlossaryKey[] }) {
  const wide = useMinWidth('md');
  const [open, setOpen] = useState(false);
  if (terms.length === 0) return null;
  return (
    <details
      className="group"
      open={wide || open}
      onToggle={(e) => {
        if (!wide) setOpen(e.currentTarget.open);
      }}
    >
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 border-y border-rule text-ui font-medium text-fg md:hidden [&::-webkit-details-marker]:hidden">
        Terms on this page
        <Chevron className="text-fg-3 transition-transform duration-200 ease-atlas group-open:rotate-180" />
      </summary>
      <dl aria-label="Terms on this page" className={cx('grid grid-cols-1 gap-x-6 gap-y-4 max-md:gap-y-0 md:grid-cols-2', WIDE_COLUMNS[terms.length] ?? 'lg:grid-cols-4')}>
        {terms.map((k) => (
          <div key={k} className="min-w-0 border-b border-rule py-3 md:border-b-0 md:border-t md:pb-0 md:pt-3">
            <dt className="type-label text-fg">{GLOSSARY[k].term}</dt>
            <dd className="mt-1 max-w-none text-caption text-fg-2">{GLOSSARY[k].text}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
