import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DEFAULT_VIDEO_DIR, VIDEO_FILE, VIDEO_USAGE, VideoUsageError, parseVideoArgs, videoPaths } from '../lib/videoCli.js';

describe('parseVideoArgs', () => {
  it('records on free ports with mock nodes into the default place by default', () => {
    assert.deepEqual(parseVideoArgs([]), { portBase: undefined, out: undefined, keepStack: false, backend: 'mock', help: false });
  });

  it('reads every option, in both spellings, after the -- pnpm passes on', () => {
    assert.deepEqual(parseVideoArgs(['--', '--port-base', '9100', '--out', 'out/demo.mp4', '--keep-stack', '--backend', 'ollama']), {
      portBase: '9100',
      out: 'out/demo.mp4',
      keepStack: true,
      backend: 'ollama',
      help: false,
    });
    assert.deepEqual(parseVideoArgs(['--port-base=9150', '--out=clips', '--backend=openai']), {
      portBase: '9150',
      out: 'clips',
      keepStack: false,
      backend: 'openai',
      help: false,
    });
    assert.equal(parseVideoArgs(['-h']).help, true);
    assert.equal(parseVideoArgs(['--help']).help, true);
  });

  it('rejects unknown options, missing values, a port that is no number and an unknown backend', () => {
    assert.throws(() => parseVideoArgs(['--headed']), (e: unknown) => e instanceof VideoUsageError && /unknown option "--headed"/.test(e.message));
    assert.throws(() => parseVideoArgs(['--out']), /--out needs a value/);
    assert.throws(() => parseVideoArgs(['--port-base', '--keep-stack']), /--port-base needs a value/);
    assert.throws(() => parseVideoArgs(['--port-base', 'nine']), /--port-base must be a port number/);
    assert.throws(() => parseVideoArgs(['--backend', 'bogus']), /--backend must be one of mock, ollama, openai/);
  });

  it('documents every option in the usage text', () => {
    for (const option of ['--port-base', '--out', '--keep-stack', '--backend', '--help']) assert.ok(VIDEO_USAGE.includes(option), option);
  });
});

describe('videoPaths', () => {
  it('writes into .tne/video of the repository by default', () => {
    const p = videoPaths(undefined, '/somewhere/else', '/repo');
    assert.equal(p.dir, join('/repo', DEFAULT_VIDEO_DIR));
    assert.equal(p.mp4, join('/repo', '.tne', 'video', VIDEO_FILE));
    assert.equal(p.srt, join('/repo', '.tne', 'video', 'exchange-of-ai-demo.srt'));
    assert.equal(p.chapters, join('/repo', '.tne', 'video', 'exchange-of-ai-demo.chapters.txt'));
    assert.equal(p.timeline, join('/repo', '.tne', 'video', 'exchange-of-ai-demo.timeline.json'));
    assert.equal(p.stills, join('/repo', '.tne', 'video', 'chapters'));
    assert.equal(p.raw, join('/repo', '.tne', 'video', 'raw'));
    assert.equal(p.stack, join('/repo', '.tne', 'video', 'stack'));
  });

  it('takes a directory, or an .mp4 path whose directory holds the rest, relative to the working directory', () => {
    const dir = videoPaths('clips', '/work', '/repo');
    assert.equal(dir.mp4, join('/work', 'clips', VIDEO_FILE));
    const file = videoPaths('takes/Take-3.MP4', '/work', '/repo');
    assert.equal(file.dir, join('/work', 'takes'));
    assert.equal(file.mp4, join('/work', 'takes', 'Take-3.MP4'));
    assert.equal(file.srt, join('/work', 'takes', 'Take-3.srt'));
    assert.equal(file.stills, join('/work', 'takes', 'chapters'));
    assert.equal(videoPaths('/abs/v.mp4', '/work', '/repo').dir, '/abs');
  });
});
