import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../lib/stack.js';
import { muxVoiceArgs } from '../lib/videoFfmpeg.js';
import { END_MARGIN_SECONDS, timedShots } from '../lib/videoShots.js';
import { parseShotTimes } from '../lib/videoTimeline.js';

const voiceover = readFileSync(join(REPO_ROOT, 'docs', 'VOICEOVER.md'), 'utf8');

describe('docs/VOICEOVER.md', () => {
  it('times both narrations to the shots the recorder plays', () => {
    const shots = timedShots();
    const rows = parseShotTimes(voiceover);
    assert.equal(rows.length, shots.length * 2, 'an English and a Turkish row per shot');
    for (const half of [rows.slice(0, shots.length), rows.slice(shots.length)]) {
      for (const [i, s] of shots.entries()) {
        assert.equal(half[i]!.start, s.start, `${s.id} starts on its time code`);
        assert.ok(Math.abs(half[i]!.end - s.end) <= END_MARGIN_SECONDS + 1e-9, `${s.id} ends on its time code`);
      }
    }
  });

  it('fits each English line into its shot at 150 words a minute', () => {
    const shots = timedShots();
    const english = voiceover.slice(voiceover.indexOf('## English'), voiceover.indexOf('## Türkçe'));
    const lines = [...english.matchAll(/^\|\s*\d+:\d{2}[–-]\d+:\d{2}\s*\|[^|]*\|\s*(.+?)\s*\|$/gm)].map((m) => m[1]!);
    assert.equal(lines.length, shots.length);
    for (const [i, s] of shots.entries()) {
      const words = lines[i]!.split(/\s+/).length;
      assert.ok(words / 150 * 60 <= s.end - s.start, `${s.id}: ${words} words in ${s.end - s.start} s`);
    }
  });

  it('gives the same mux command the recorder library builds', () => {
    const filter = muxVoiceArgs({ video: 'v', voice: 'a', output: 'o' })[muxVoiceArgs({ video: 'v', voice: 'a', output: 'o' }).indexOf('-filter_complex') + 1]!;
    assert.ok(voiceover.includes(`"${filter}"`), 'the filter of muxVoiceArgs');
    for (const flag of ['-map 0:v:0', '-c:v copy', '-c:a aac -b:a 192k -ar 48000 -shortest', '-movflags +faststart']) assert.ok(voiceover.includes(flag), flag);
  });

  it('follows the copy rules, in both languages', () => {
    assert.doesNotMatch(voiceover, /\b(returns?|roi|investments?|yields?|apy|guaranteed savings|democrati[sz]e\w*|seamless\w*|revolutionary|unlock\w*|we operate)\b/i);
    assert.doesNotMatch(voiceover, /yatırım|getiri|garantili|sorunsuz|devrim|kilidini|demokratikleş/i);
  });
});
