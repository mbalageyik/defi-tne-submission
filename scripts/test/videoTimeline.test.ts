import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../lib/stack.js';
import { END_MARGIN_SECONDS, SHOT_LIST, timedShots } from '../lib/videoShots.js';
import {
  MAX_VIDEO_SECONDS,
  clockText,
  finalTime,
  mergeSpans,
  parseShotTimes,
  readingMs,
  scheduleShots,
  spansDuration,
  srtTime,
  toRawSeconds,
  toSrt,
  youtubeChapters,
} from '../lib/videoTimeline.js';

describe('readingMs', () => {
  it('gives short captions the minimum and longer ones time per character', () => {
    assert.equal(readingMs('Buy'), 2_000);
    const short = readingMs('A lot is 10,000 dTok per minute for the hour');
    const long = readingMs('A lot is 10,000 dTok per minute for the whole hour; prices are $ per million dTok, and a buyer pays a fee');
    assert.ok(long > short && short >= 2_000);
    // 300 ms to notice it, then 20 characters a second
    assert.equal(readingMs('x'.repeat(100)), 300 + 5_000);
    assert.equal(readingMs('x'.repeat(95), { cps: 10, leadMs: 0 }), 9_500);
    assert.equal(readingMs('  spaced   out  '), readingMs('spaced out'));
  });
});

describe('spans', () => {
  it('merges overlapping and touching spans, drops empty ones and sorts', () => {
    assert.deepEqual(
      mergeSpans([
        { start: 50, end: 60 },
        { start: 0, end: 10 },
        { start: 10, end: 20 },
        { start: 30, end: 30 },
        { start: 15, end: 25 },
      ]),
      [
        { start: 0, end: 25 },
        { start: 50, end: 60 },
      ],
    );
    assert.deepEqual(mergeSpans([{ start: 0, end: 10 }, { start: 12, end: 20 }], 2), [{ start: 0, end: 20 }]);
    assert.equal(spansDuration([{ start: 0, end: 25 }, { start: 50, end: 60 }]), 35);
  });

  it('maps wall-clock spans to seconds of the raw recording, dropping what came before it', () => {
    const started = 1_000_000;
    assert.deepEqual(
      toRawSeconds(
        [
          { start: started - 500, end: started - 100 },
          { start: started + 1_234.4, end: started + 5_000 },
          { start: started + 4_000, end: started + 7_500.6 },
        ],
        started,
      ),
      [{ start: 1.234, end: 7.501 }],
    );
  });

  it('places a moment of the recording in the final video: kept time before it, a cut collapses to its edge', () => {
    const kept = [
      { start: 1_000, end: 3_000 },
      { start: 10_000, end: 11_000 },
    ];
    assert.equal(finalTime(500, kept), 0);
    assert.equal(finalTime(2_000, kept), 1);
    assert.equal(finalTime(5_000, kept), 2);
    assert.equal(finalTime(10_500, kept), 2.5);
    assert.equal(finalTime(20_000, kept), 3);
  });
});

describe('captions and chapters as text', () => {
  it('writes SubRip times and cues, leaving out empty ones', () => {
    assert.equal(srtTime(0), '00:00:00,000');
    assert.equal(srtTime(75.25), '00:01:15,250');
    assert.equal(srtTime(3_723.0004), '01:02:03,000');
    assert.equal(
      toSrt([
        { start: 0, end: 4.5, text: 'First caption' },
        { start: 4.5, end: 4.5, text: 'never shown' },
        { start: 5, end: 9.75, text: ' Second ' },
      ]),
      '1\n00:00:00,000 --> 00:00:04,500\nFirst caption\n\n2\n00:00:05,000 --> 00:00:09,750\nSecond\n',
    );
  });

  it('writes YouTube chapters, the first at 0:00', () => {
    assert.equal(clockText(0), '0:00');
    assert.equal(clockText(75.9), '1:15');
    assert.equal(clockText(149.6), '2:29');
    assert.equal(
      youtubeChapters([
        { title: 'Overview', start: 0.4 },
        { title: 'Provide', start: 12 },
        { title: 'Settle', start: 75 },
      ]),
      '0:00 Overview\n0:12 Provide\n1:15 Settle\n',
    );
  });
});

describe('the shot schedule', () => {
  it('lays shots back to back and refuses more than the limit', () => {
    const s = scheduleShots([
      { id: 'a', title: 'A', seconds: 10 },
      { id: 'b', title: 'B', seconds: 5 },
    ]);
    assert.deepEqual(
      s.map((x) => [x.id, x.start, x.end]),
      [
        ['a', 0, 10],
        ['b', 10, 15],
      ],
    );
    assert.throws(() => scheduleShots([{ id: 'a', title: 'A', seconds: 151 }]), /more than the 150 s/);
    assert.throws(() => scheduleShots([{ id: 'a', title: 'A', seconds: 0 }]), /positive length/);
  });

  it('reads the time codes of a shot-list table', () => {
    const md = '| Time | Screen |\n|---|---|\n| 0:00–0:12 | Overview |\n| 0:12-0:32 | Provide |\n| 2:17–2:30 | Network |\n';
    assert.deepEqual(parseShotTimes(md), [
      { start: 0, end: 12 },
      { start: 12, end: 32 },
      { start: 137, end: 150 },
    ]);
  });

  it('follows the time codes of docs/DEMO-SCRIPT.md, ending just inside 2:30', () => {
    const doc = parseShotTimes(readFileSync(join(REPO_ROOT, 'docs', 'DEMO-SCRIPT.md'), 'utf8'));
    const shots = timedShots();
    assert.equal(doc.length, SHOT_LIST.length, 'one table row per shot');
    for (const [i, s] of shots.entries()) {
      assert.equal(s.start, doc[i]!.start, `${s.id} starts at its time code`);
      assert.ok(Math.abs(s.end - doc[i]!.end) <= END_MARGIN_SECONDS + 1e-9, `${s.id} ends at its time code`);
    }
    const last = shots[shots.length - 1]!;
    assert.equal(last.end, MAX_VIDEO_SECONDS - END_MARGIN_SECONDS);
    assert.deepEqual(
      shots.map((s) => s.kicker),
      ['01 · Overview', '02 · Provide', '03 · Buy', '04 · Use', '05 · Settle', '06 · Desk', '07 · Index', '08 · Network'],
    );
  });
});
