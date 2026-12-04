import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { seriesTicker } from '../src/dgt.js';
import { keyLabelName, seriesName, seriesNameOfTicker, windowWhen } from '../src/seriesName.js';

const at = (iso: string): bigint => BigInt(Date.parse(iso) / 1000);

describe('series names', () => {
  it('names an hourly series by grade, window, hub, time and data terms', () => {
    const n = seriesName({ grade: 2, region: 1, dataClass: 2, window: 0, start: at('2026-12-06T14:00:00Z'), end: at('2026-12-06T15:00:00Z') });
    assert.deepEqual(n, {
      title: 'Pulsar Flare',
      grade: 'G2 Workhorse',
      length: '1 hour',
      place: 'EU West',
      when: '6 Dec, 14:00–15:00 UTC',
      privacy: 'Zero retention',
      short: 'Pulsar Flare · EU West',
      full: 'Pulsar Flare · EU West · 6 Dec, 14:00–15:00 UTC · Zero retention',
    });
  });

  it('names every grade and window from the sky, brightest and shortest first', () => {
    const at0 = at('2026-12-07T00:00:00Z');
    const titles = [1, 2, 3, 4].map((grade) => seriesName({ grade, region: 0, dataClass: 0, window: 0, start: at0, end: at0 + 3600n }).title);
    assert.deepEqual(titles, ['Nova Flare', 'Pulsar Flare', 'Comet Flare', 'Spark Flare']);
    const ends = [at0 + 3600n, at0 + 86_400n, at0 + 7n * 86_400n, at('2027-01-01T00:00:00Z'), at('2027-04-01T00:00:00Z')];
    const events = [0, 1, 2, 3, 4].map((window, i) => seriesName({ grade: 1, region: 0, dataClass: 0, window, start: at0, end: ends[i]! }));
    assert.deepEqual(events.map((n) => n.title), ['Nova Flare', 'Nova Orbit', 'Nova Transit', 'Nova Eclipse', 'Nova Epoch']);
    assert.deepEqual(events.map((n) => n.length), ['1 hour', '1 day', '1 week', '1 month', '1 quarter']);
  });

  it('says each window in words', () => {
    assert.equal(windowWhen(0, at('2026-12-06T23:00:00Z'), at('2026-12-07T00:00:00Z')), '6 Dec, 23:00–00:00 UTC');
    assert.equal(windowWhen(1, at('2026-12-05T00:00:00Z'), at('2026-12-06T00:00:00Z')), '5 Dec 2026');
    assert.equal(windowWhen(2, at('2026-12-07T00:00:00Z'), at('2026-12-14T00:00:00Z')), '7–13 Dec 2026');
    assert.equal(windowWhen(2, at('2026-12-28T00:00:00Z'), at('2027-01-04T00:00:00Z')), '28 Dec – 3 Jan 2027');
    assert.equal(windowWhen(3, at('2026-12-01T00:00:00Z'), at('2027-01-01T00:00:00Z')), 'December 2026');
    assert.equal(windowWhen(4, at('2027-01-01T00:00:00Z'), at('2027-04-01T00:00:00Z')), 'Q1 2027');
  });

  it('reads the same name back from a ticker, and nothing from other text', () => {
    const terms = { grade: 1, region: 0, dataClass: 1, window: 0, start: at('2026-12-06T16:00:00Z'), end: at('2026-12-06T17:00:00Z') } as const;
    const ticker = seriesTicker(terms);
    assert.equal(ticker, 'DGT.G1.USE.D1.H.2026-12-06T16');
    assert.deepEqual(seriesNameOfTicker(ticker), seriesName(terms));
    assert.equal(seriesNameOfTicker(ticker)?.full, 'Nova Flare · US East · 6 Dec, 16:00–17:00 UTC · No training');
    assert.equal(seriesNameOfTicker('DGT.G2.EUW.D2'), undefined);
  });

  it('gives two series that differ in any term two different full names', () => {
    const base = { grade: 3, region: 1, dataClass: 1, window: 0, start: at('2026-12-06T14:00:00Z'), end: at('2026-12-06T15:00:00Z') };
    const names = new Set([
      seriesName(base).full,
      seriesName({ ...base, dataClass: 0 }).full,
      seriesName({ ...base, region: 0 }).full,
      seriesName({ ...base, grade: 4 }).full,
      seriesName({ ...base, start: base.start + 3600n, end: base.end + 3600n }).full,
    ]);
    assert.equal(names.size, 5);
  });
});

describe('index key names', () => {
  it('names a key in the words of its series', () => {
    assert.deepEqual(keyLabelName('DGT.G1.USE.D2'), {
      sky: 'Nova',
      grade: 'G1 Frontier',
      place: 'US East',
      privacy: 'Zero retention',
      title: 'Nova · US East',
      full: 'Nova · US East · Zero retention',
    });
    assert.equal(keyLabelName('DGT.G3.EUW.D1')?.full, 'Comet · EU West · No training');
    const series = seriesName({ grade: 2, region: 1, dataClass: 2, window: 0, start: at('2026-12-06T14:00:00Z'), end: at('2026-12-06T15:00:00Z') });
    assert.ok(series.title.startsWith(keyLabelName('DGT.G2.EUW.D2')!.sky), 'a series name starts with its key name');
  });

  it('names nothing but DGT keys', () => {
    assert.equal(keyLabelName('SLICE.PTU.AZURE-OPENAI'), undefined);
    assert.equal(keyLabelName('DGT.G9.XXX.D9'), undefined);
  });
});
