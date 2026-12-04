/**
 * Copy rules (docs/DESIGN.md §8) over the app's prose: comments, string literals and JSX text of src/
 * and scripts/, the stylesheets, index.html and docs/DESIGN.md (outside §8, which quotes the words it
 * bans). UI files use only the glyphs the self-hosted font subsets carry (docs/DESIGN.md §2).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const APP = fileURLToPath(new URL('..', import.meta.url));
const DESIGN = join(APP, '..', '..', 'docs', 'DESIGN.md');

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
}

const SOURCES = [...walk(join(APP, 'src')), ...walk(join(APP, 'scripts'))].filter((f) => /\.(ts|tsx|cjs|css)$/.test(f));

interface Prose {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

/** Comments, string literals, template text and JSX text of a script, with their line numbers. */
export function scriptProse(file: string, source: string): Prose[] {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : file.endsWith('.cjs') ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const out: Prose[] = [];
  const seen = new Set<number>();
  const add = (pos: number, text: string): void => {
    out.push({ file, line: sf.getLineAndCharacterOfPosition(pos).line + 1, text });
  };
  const comments = (ranges: readonly ts.CommentRange[] | undefined): void => {
    for (const r of ranges ?? []) {
      if (seen.has(r.pos)) continue;
      seen.add(r.pos);
      add(r.pos, source.slice(r.pos, r.end));
    }
  };
  const visit = (node: ts.Node): void => {
    comments(ts.getLeadingCommentRanges(source, node.getFullStart()));
    comments(ts.getTrailingCommentRanges(source, node.getEnd()));
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateLiteralToken(node) || ts.isJsxText(node)) {
      add(node.getStart(sf), node.text);
    }
    for (const child of node.getChildren(sf)) visit(child);
  };
  visit(sf);
  return out;
}

/** Every line of a text file as prose. */
const lines = (file: string, source: string): Prose[] => source.split('\n').map((text, i) => ({ file, line: i + 1, text }));

/** docs/DESIGN.md without §8, which lists the banned words. */
function designProse(): Prose[] {
  let inCopyRules = false;
  return lines(DESIGN, readFileSync(DESIGN, 'utf8')).filter((p) => {
    if (p.text.startsWith('## ')) inCopyRules = /^## 8 · Copy/.test(p.text);
    return !inCopyRules;
  });
}

function allProse(): Prose[] {
  const fromSources = SOURCES.flatMap((f) => {
    const source = readFileSync(f, 'utf8');
    return f.endsWith('.css') ? lines(f, source) : scriptProse(f, source);
  });
  const html = join(APP, 'index.html');
  return [...fromSources, ...lines(html, readFileSync(html, 'utf8')), ...designProse()];
}

/** BUILD.md and the task's banned words and phrases. */
const BANNED: readonly RegExp[] = [
  /\breturns?\b/i,
  /\bROI\b/i,
  /\binvestments?\b/i,
  /\byields?\b/i,
  /\bAPY\b/i,
  /\bguaranteed savings\b/i,
  /\bdemocrati[sz](e|es|ed|ing)\b/i,
  /\bseamless(ly)?\b/i,
  /\brevolution(ary|i[sz]e|i[sz]es|i[sz]ing)\b/i,
  /\bunlock(s|ed|ing)?\b/i,
  /\block in today'?s price\b/i,
  /\byour credits appreciate\b/i,
  /\basset class\b/i,
  /\bportfolios?\b/i,
  /\bposition value\b/i,
  /\bwe (buy|resell) credits\b/i,
  /\bsave \d+(\.\d+)?%/i,
  /\byour auditor will require this\b/i,
  /\bprices will rise\b/i,
  /\bget ahead of the increase\b/i,
  /\bcutting-edge\b/i,
  /\bgame-changing\b/i,
  /\bwe (operate|clear)\b/i,
  /\bwe publish an index\b/i,
  /\bour (members|exchange)\b/i,
];

/** "exchange" as a common noun (the product name "Exchange of AI" and contract names are fine). */
const EXCHANGE_NOUN: readonly RegExp[] = [/\b(?:[Tt]he|[Aa]n?|[Oo]ur|[Tt]his|[Tt]hat|[Ee]very|[Aa]ny)\s+exchange\b/, /\bexchanges\b/];

const where = (p: Prose, match: string): string => `${relative(join(APP, '..', '..'), p.file)}:${p.line}: "${match}" in ${JSON.stringify(p.text.trim().slice(0, 120))}`;

describe('copy', () => {
  const prose = allProse();

  it('reads prose from every source file, stylesheet, index.html and the design doc', () => {
    const files = new Set(prose.map((p) => relative(APP, p.file)));
    for (const f of ['src/App.tsx', 'src/lib/market.ts', 'src/styles/atlas.css', 'scripts/screenshots.cjs', 'index.html']) assert.ok(files.has(f), f);
    assert.ok(prose.some((p) => p.file === DESIGN));
  });

  it('finds comments, strings and JSX text, but not code', () => {
    const found = scriptProse(
      'x.tsx',
      "/** Doc comment. */\nconst a = 'single'; // trailing\nconst b = `tmpl ${a} tail`;\nexport const C = () => <p title=\"attr\">Some text</p>;\nfunction returns() { return 1; }\n",
    ).map((p) => p.text.trim());
    assert.deepEqual(found.sort(), ['/** Doc comment. */', '// trailing', 'Some text', 'attr', 'single', 'tail', 'tmpl'].sort());
  });

  it('recognises the banned phrasing in samples, and lets the product and contract names through', () => {
    const banned = (s: string): boolean => BANNED.some((re) => re.test(s));
    const noun = (s: string): boolean => EXCHANGE_NOUN.some((re) => re.test(s));
    for (const s of ['steady returns', 'Unlocked capacity', 'a seamless flow', 'save 30% today', 'we operate the venue', 'our exchange']) assert.ok(banned(s), s);
    for (const s of ['the exchange settles', 'compare exchanges', 'An exchange for compute']) assert.ok(noun(s), s);
    for (const s of ['Exchange of AI', 'the Exchange of AI team', 'CapacityExchange emits Trade', 'protocol.addresses.exchange']) assert.ok(!noun(s) && !banned(s), s);
  });

  it('uses none of the banned words', () => {
    const hits = prose.flatMap((p) => BANNED.flatMap((re) => (re.exec(p.text) ? [where(p, re.exec(p.text)![0])] : [])));
    assert.deepEqual(hits, []);
  });

  it('never uses "exchange" as a common noun', () => {
    const hits = prose.flatMap((p) => EXCHANGE_NOUN.flatMap((re) => (re.exec(p.text) ? [where(p, re.exec(p.text)![0])] : [])));
    assert.deepEqual(hits, []);
  });

  it('keeps UI files to the glyphs the font subsets carry (comments may also cite § and draw ─ rules)', () => {
    // what the three faces carry (docs/DESIGN.md §2.3): no arrows, no comparison signs (inline SVG and words
    // instead), and the minus sign U+2212 (also written MINUS or '\u2212')
    const subset = new Set([...'·—–…×°\u2212']);
    const inComments = new Set(['§', '─']);
    const hits: string[] = [];
    for (const file of [...SOURCES, join(APP, 'index.html')]) {
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((text, i) => {
          const comment = /^\s*(\/\/|\/\*|\*|\{\/\*)/.test(text);
          for (const ch of text) {
            if (ch.charCodeAt(0) < 128 || subset.has(ch) || (comment && inComments.has(ch))) continue;
            hits.push(where({ file, line: i + 1, text }, ch));
          }
        });
    }
    assert.deepEqual(hits, []);
  });
});
