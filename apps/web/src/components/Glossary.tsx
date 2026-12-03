/** A page's own terms with their one-line meanings (lib/glossary.ts), shown under the page title. */
import { GLOSSARY, type GlossaryKey } from '../lib/glossary.js';

export function Glossary({ terms }: { readonly terms: readonly GlossaryKey[] }) {
  return (
    <dl className="glossary" aria-label="Terms on this page">
      {terms.map((k) => (
        <div key={k} className="glossary__item">
          <dt>{GLOSSARY[k].term}</dt>
          <dd>{GLOSSARY[k].text}</dd>
        </div>
      ))}
    </dl>
  );
}
