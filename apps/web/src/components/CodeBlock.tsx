/**
 * A command or source snippet (docs/DESIGN.md §3.2, §6.7): a night inset with its label and a Copy
 * button in the head row, the note under it, and the code in mono. Long lines scroll inside the block
 * (never the page), and the block takes keyboard focus while it overflows so the keyboard can scroll it,
 * named by its label.
 */
import { useFocusWhenScrolling } from './DataTable.js';
import { CopyButton } from './CopyButton.js';

export function CodeBlock({ code, label, note }: { readonly code: string; readonly label: string; readonly note?: string | undefined }) {
  const scroller = useFocusWhenScrolling<HTMLPreElement>(label);
  return (
    <div className="night min-w-0 max-w-full rounded-md border border-night-line bg-night-3 text-fg">
      <div className="flex min-h-11 items-center justify-between gap-3 border-b border-rule py-1.5 pl-4 pr-1.5">
        <span className="type-label min-w-0 text-fg-3">{label}</span>
        <CopyButton text={code} what={label} />
      </div>
      {note ? <p className="max-w-none px-4 pt-3 text-caption text-fg-2">{note}</p> : null}
      <pre ref={scroller} className="m-0 max-w-full overflow-x-auto px-4 py-3 font-mono text-code text-fg">
        <code>{code}</code>
      </pre>
    </div>
  );
}
