/**
 * The series header's one-row key decoder (docs/DESIGN.md §3.3 KeyDecoder `rows={1}`, §4.3): meanings sit
 * on one row under their brackets; when they do not fit, the product goes first, then the window letter,
 * then the data class, and they stay in the hidden sentence. `list={false}` leaves the phone list to the
 * page, which places `KeyMeanings` after its figures.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { decodeKey, dropOrderOf, KeyDecoder, KeyMeanings, layoutOneRow } from '../src/components/atlas/KeyDecoder.js';

/** Segment boxes of a key set at `advance` px per character (dots one character wide). */
function boxesOf(key: string, advance: number) {
  const out: { left: number; right: number; top: number }[] = [];
  let x = 0;
  for (const part of key.split('.')) {
    out.push({ left: x, right: x + part.length * advance, top: 0 });
    x += (part.length + 1) * advance;
  }
  return out;
}

const TICKER = 'DGT.G1.USE.D2.H.2026-12-05T14';
/** Meaning widths at 12 px (about 5.8 px a character). */
const widthsOf = (key: string) => decodeKey(key).segments.map((s) => (s.meaning ? Math.ceil(s.meaning.length * 5.8) : null));

describe('one-row key decoder', () => {
  it('drops the product, then the window letter, then the data class', () => {
    assert.deepEqual(dropOrderOf(decodeKey(TICKER)), [0, 4, 3]);
    assert.deepEqual(dropOrderOf(decodeKey('DGT.G2.EUW.D2')), [0, 3]);
    assert.deepEqual(dropOrderOf(decodeKey('SLICE.PTU.AZURE-OPENAI')), [0]);
    assert.deepEqual(dropOrderOf(decodeKey('NOT.A.KEY')), []);
  });

  it('keeps every meaning that fits on one row, under its own bracket, apart from its neighbours', () => {
    const wide = layoutOneRow(boxesOf(TICKER, 40), widthsOf(TICKER), 1_400, dropOrderOf(decodeKey(TICKER)))!;
    assert.ok(wide);
    assert.equal(wide.length, 6, 'all six meanings fit at 40 px a character');
    const at25 = layoutOneRow(boxesOf(TICKER, 25), widthsOf(TICKER), 760, dropOrderOf(decodeKey(TICKER)))!;
    assert.ok(at25);
    const kept = at25.map((a) => a.segment);
    assert.ok(!kept.includes(0), 'the product goes first');
    assert.ok(kept.includes(1) && kept.includes(2) && kept.includes(5), 'grade, hub and the window stay');
    for (const a of at25) {
      assert.equal(a.row, 0);
      assert.ok(a.cx >= a.x && a.cx <= a.x + a.width, 'each meaning under its bracket');
      assert.ok(a.x >= 0 && a.x + a.width <= 760);
    }
    const sorted = [...at25].sort((a, b) => a.x - b.x);
    for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i]!.x >= sorted[i - 1]!.x + sorted[i - 1]!.width + 14);
  });

  it('gives up when the key wraps or nothing left fits', () => {
    assert.equal(layoutOneRow([{ left: 0, right: 30, top: 0 }, { left: 0, right: 30, top: 40 }], [50, 50], 400, [0]), null);
    assert.equal(layoutOneRow([0, 20, 40].map((x) => ({ left: x, right: x + 18, top: 0 })), [120, 120, 120], 200, [0]), null);
    assert.deepEqual(layoutOneRow([], [], 200, []), []);
  });

  it('keeps the ticker as the heading text and the decoded sentence, and leaves the list to the page', () => {
    const out = renderToStaticMarkup(<KeyDecoder ticker={TICKER} as="h1" rows={1} list={false} />);
    assert.match(out, /<p class="sr-only">Graded throughput, G1 Frontier, US East hub, zero data retention, one-hour window, 5 Dec, 14:00–15:00 UTC<\/p>/);
    assert.ok(!out.includes('<dl'), 'no list inside the decoder');
    assert.match(renderToStaticMarkup(<KeyDecoder ticker={TICKER} rows={1} />), /<dl aria-hidden="true"/);
    const list = renderToStaticMarkup(<KeyMeanings ticker={TICKER} />);
    assert.match(list, /<dt class="type-key text-fg">USE<\/dt><dd class="text-fg-2">US East hub<\/dd>/);
    assert.equal(renderToStaticMarkup(<KeyMeanings ticker="NOT.A.KEY" />), '');
  });
});
