/**
 * The index headline (Overview tiles, Index keys, key page): the official value with the period, age
 * and sample behind it, the latest period as secondary information, plain words for keys without an
 * official value, and the key history with runs of empty periods folded into one row.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { IndexFlag, indexKey } from '@tne/sdk';
import { historyRows, indexHeadline, officialCaption, periodRef } from '../src/lib/headline.js';
import type { IndexPointData, IndexTile } from '../src/lib/market.js';
import { IndexBoard } from '../src/components/atlas/IndexBoard.js';
import { boardRows } from '../src/lib/overview.js';
import { HOUR, START } from './fixtures.js';

const PERIOD = START / HOUR;

const point = (period: bigint, over: Partial<IndexPointData> = {}): IndexPointData => ({
  period,
  value: 2_460_000n,
  vwap: 2_460_000n,
  publishedAt: (period + 1n) * HOUR + 30n,
  n: 14,
  pairs: 4,
  flags: IndexFlag.SUFFICIENT,
  volume: 8_400_000n,
  ...over,
});

/** A period without prints that carried the official value forward. */
const carried = (period: bigint, value = 2_460_000n): IndexPointData =>
  point(period, { value, vwap: 0n, n: 0, pairs: 0, volume: 0n, flags: IndexFlag.CARRIED | IndexFlag.NO_TRADES });

const text = (markup: string): string =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

describe('periodRef', () => {
  it('gives the UTC span of a period', () => {
    const r = periodRef(PERIOD, HOUR);
    assert.deepEqual([r.start, r.end], [START, START + HOUR]);
    assert.equal(r.text, '4 Dec 11:00–12:00 UTC');
    assert.equal(periodRef(PERIOD + 12n, HOUR).text, '4 Dec 23:00–00:00 UTC');
  });
});

describe('indexHeadline', () => {
  it('headlines the official value with its own period, age and sample when the latest period was empty', () => {
    const official = { value: 2_460_000n, period: PERIOD - 3n, point: point(PERIOD - 3n) };
    const h = indexHeadline({ official, latest: carried(PERIOD - 1n), publishedCount: 9, periodLength: HOUR, now: START + 1_800n });
    assert.equal(h.none, null);
    assert.deepEqual([h.official?.value, h.official?.period.period, h.official?.n, h.official?.pairs, h.official?.volume], [2_460_000n, PERIOD - 3n, 14, 4, 8_400_000n]);
    // The official period ended at START - 2 h; chain time is START + 30 min.
    assert.equal(h.official?.age, '2 h 30 min ago');
    assert.equal(officialCaption(h.official!), '4 Dec 08:00–09:00 UTC · 2 h 30 min ago · n = 14 · 4 pairs');
    // The empty period is secondary: its own span and flags, never the headline's n.
    assert.deepEqual([h.latest?.period.text, h.latest?.flags, h.latest?.n, h.latest?.isOfficial], ['4 Dec 10:00–11:00 UTC', IndexFlag.CARRIED | IndexFlag.NO_TRADES, 0, false]);
  });

  it('marks the latest period as the official one when it set the value', () => {
    const official = { value: 2_460_000n, period: PERIOD - 1n, point: point(PERIOD - 1n, { pairs: 1 }) };
    const h = indexHeadline({ official, latest: official.point, publishedCount: 3, periodLength: HOUR, now: START + 30n });
    assert.equal(h.latest?.isOfficial, true);
    assert.equal(h.official?.age, 'now');
    assert.equal(officialCaption(h.official!), '4 Dec 10:00–11:00 UTC · now · n = 14 · 1 pair');
  });

  it('says in words when a key has no official value, and why', () => {
    const thin = indexHeadline({ official: null, latest: point(PERIOD - 1n, { value: 0n, n: 2, pairs: 2, flags: IndexFlag.LOW_N | IndexFlag.LOW_PAIRS }), publishedCount: 58, periodLength: HOUR, now: START });
    assert.equal(thin.official, null);
    assert.deepEqual(thin.none, { title: 'No official value yet', detail: 'none of 58 published periods passed the sufficiency tests' });
    assert.equal(thin.latest?.flags, IndexFlag.LOW_N | IndexFlag.LOW_PAIRS);
    const one = indexHeadline({ official: null, latest: point(PERIOD - 1n, { value: 0n }), publishedCount: 1, periodLength: HOUR, now: START });
    assert.equal(one.none?.detail, 'none of 1 published period passed the sufficiency tests');
    const fresh = indexHeadline({ official: null, latest: null, publishedCount: 0, periodLength: HOUR, now: START });
    assert.deepEqual([fresh.latest, fresh.none?.detail], [null, 'no period published yet']);
  });
});

describe('historyRows', () => {
  it('folds three or more consecutive empty periods with the same value and flags into one row', () => {
    // Newest first: two sufficient periods, a day of carried empty hours, then the sufficient start.
    const rows = historyRows([point(PERIOD), point(PERIOD - 1n), ...Array.from({ length: 24 }, (_, i) => carried(PERIOD - 2n - BigInt(i))), point(PERIOD - 26n)]);
    assert.deepEqual(
      rows.map((r) => (r.kind === 'point' ? `p${r.point.period - PERIOD}` : `q${r.count}:${r.last.period - PERIOD}..${r.first.period - PERIOD}`)),
      ['p0', 'p-1', 'q24:-2..-25', 'p-26'],
    );
  });

  it('keeps short runs, breaks runs where the value, the flags or the sequence change', () => {
    const noOfficial = (period: bigint) => point(period, { value: 0n, vwap: 0n, n: 0, pairs: 0, volume: 0n, flags: IndexFlag.NO_TRADES });
    const rows = historyRows([
      carried(PERIOD),
      carried(PERIOD - 1n),
      point(PERIOD - 2n),
      carried(PERIOD - 3n, 2_400_000n),
      carried(PERIOD - 4n, 2_400_000n),
      carried(PERIOD - 5n, 2_400_000n),
      noOfficial(PERIOD - 6n),
      noOfficial(PERIOD - 7n),
      noOfficial(PERIOD - 9n),
    ]);
    assert.deepEqual(
      rows.map((r) => (r.kind === 'point' ? 'p' : `q${r.count}`)),
      ['p', 'p', 'p', 'q3', 'p', 'p', 'p'],
    );
    assert.deepEqual(historyRows([]), []);
  });
});

describe('Overview index tile', () => {
  // The Overview's tile is now a row of the index board (docs/DESIGN.md §3.3 IndexBoard): the same
  // behaviour, drawn as a board row whose link names the official value with its period and sample.
  const KEY = indexKey(2, 1, 2);
  const tile = (over: Partial<IndexTile>): IndexTile => ({
    spec: { label: 'DGT.G2.EUW.D2', key: KEY, kind: 'dgt' },
    latest: null,
    history: [],
    official: null,
    publishedCount: 0,
    ...over,
  });
  const render = (t: IndexTile): string =>
    renderToStaticMarkup(
      <MemoryRouter>
        <IndexBoard variant="hero" caption="Official values · hourly" rows={boardRows({ tiles: [t], periodLength: HOUR, head: { number: 1n, timestamp: START + 1_800n } }, new Set())} />
      </MemoryRouter>,
    );

  it('headlines the official value over an empty latest period, with the latest period carried', () => {
    const history = [point(PERIOD - 3n, { value: 2_400_000n }), point(PERIOD - 2n), carried(PERIOD - 1n)];
    const out = render(tile({ latest: carried(PERIOD - 1n), history, official: { value: 2_460_000n, period: PERIOD - 2n, point: point(PERIOD - 2n) }, publishedCount: 3 }));
    assert.match(out, /href="\/index\/DGT\.G2\.EUW\.D2"/);
    assert.match(out, />\$2\.460</);
    const t = text(out);
    assert.ok(t.includes('DGT.G2.EUW.D2 G2 Workhorse · EU West') && t.includes('Carried forward'), t);
    // the link names the official value, the change against the official value before it, and the period, age and sample behind it
    assert.match(out, /aria-label="DGT\.G2\.EUW\.D2, G2 Workhorse · EU West, \$2\.460 \/M dTok, up 2\.50%, carried forward, official 4 Dec 09:00–10:00 UTC · 1 h 30 min ago · n = 14 · 4 pairs"/);
    assert.ok(!out.includes('n = 0'), 'the empty period never captions the value');
    assert.ok(!out.includes('$0.000'));
    // the row's spark is drawn for the eye only: the link's name already says the value, its change and its period
    assert.match(out, /<span aria-hidden="true" class="contents"><span role="img" aria-label="Recent official values: 3 periods/);
    assert.equal((out.match(/role="img"/g) ?? []).length, (out.match(/aria-hidden="true" class="contents"><span role="img"/g) ?? []).length);
  });

  it('says plainly when a key has no official value yet', () => {
    const out = render(tile({ latest: point(PERIOD - 1n, { value: 0n, flags: IndexFlag.LOW_N }), history: [point(PERIOD - 1n, { value: 0n, flags: IndexFlag.LOW_N })], publishedCount: 1 }));
    assert.match(out, /aria-label="DGT\.G2\.EUW\.D2, G2 Workhorse · EU West, no official value yet: none of 1 published period passed the sufficiency tests, no official value"/);
    assert.ok(!out.includes('$0.000'));
    assert.match(render(tile({})), /no official value yet: no period published yet/);
  });
});
