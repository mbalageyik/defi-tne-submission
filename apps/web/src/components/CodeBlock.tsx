/** A command or source snippet in mono on the sunk ground, with its label and a copy button. */
import { CopyButton } from './CopyButton.js';

export function CodeBlock({ code, label, note }: { readonly code: string; readonly label: string; readonly note?: string | undefined }) {
  return (
    <div className="codeblock">
      <div className="codeblock__head">
        <span className="codeblock__label">{label}</span>
        <CopyButton text={code} />
      </div>
      {note ? <p className="codeblock__note">{note}</p> : null}
      <pre className="code">
        <code>{code}</code>
      </pre>
    </div>
  );
}
