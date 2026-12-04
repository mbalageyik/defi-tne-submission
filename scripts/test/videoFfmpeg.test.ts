import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MARKER, encodeArgs, findMarkerFrame, markerProbeArgs, muxVoiceArgs, parseProbe, probeArgs, selectExpression, stillArgs } from '../lib/videoFfmpeg.js';

const option = (args: readonly string[], name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

describe('selectExpression', () => {
  it('keeps each span with between(), to the millisecond', () => {
    assert.equal(
      selectExpression([
        { start: 0.5, end: 12.3456 },
        { start: 20, end: 21 },
      ]),
      'between(t,0.500,12.346)+between(t,20.000,21.000)',
    );
  });

  it('refuses nothing to keep, empty spans and negative times', () => {
    assert.throws(() => selectExpression([]), /nothing to keep/);
    assert.throws(() => selectExpression([{ start: 3, end: 3 }]), /empty span/);
    assert.throws(() => selectExpression([{ start: -1, end: 3 }]), /not a time/);
  });
});

describe('encodeArgs', () => {
  const args = encodeArgs({ input: 'raw.webm', output: 'out.mp4', spans: [{ start: 1, end: 2 }], maxSeconds: 150 });

  it('makes an H.264 MP4 at 30 fps in yuv420p, without audio, index first, capped at the limit', () => {
    assert.equal(option(args, '-i'), 'raw.webm');
    assert.equal(args[args.length - 1], 'out.mp4');
    assert.equal(option(args, '-c:v'), 'libx264');
    assert.equal(option(args, '-pix_fmt'), 'yuv420p');
    assert.equal(option(args, '-profile:v'), 'high');
    assert.equal(option(args, '-r'), '30');
    assert.equal(option(args, '-crf'), '18');
    assert.equal(option(args, '-movflags'), '+faststart');
    assert.equal(option(args, '-t'), '150.000');
    assert.ok(args.includes('-an'));
    assert.ok(args.includes('-y'));
  });

  it('converts to a constant rate before selecting, then retimes the kept frames back to back', () => {
    const filter = option(args, '-vf')!;
    assert.equal(filter, "fps=30,select='between(t,1.000,2.000)',setpts=N/(30*TB),scale=1920:1080:flags=lanczos,format=yuv420p");
    const other = encodeArgs({ input: 'a', output: 'b', spans: [{ start: 0, end: 1 }], fps: 25, crf: 20, preset: 'slow' });
    assert.ok(option(other, '-vf')!.startsWith('fps=25,') && option(other, '-vf')!.includes('setpts=N/(25*TB)'));
    assert.equal(option(other, '-preset'), 'slow');
    assert.equal(option(other, '-t'), undefined);
  });
});

describe('stills and probes', () => {
  it('takes one frame at a time and asks ffprobe for JSON', () => {
    const still = stillArgs({ input: 'v.mp4', output: 'c/01-overview.png', at: 6.25 });
    assert.equal(option(still, '-ss'), '6.250');
    assert.equal(option(still, '-frames:v'), '1');
    assert.ok(still.indexOf('-ss') < still.indexOf('-i'), 'seeks before opening the input (fast)');
    assert.deepEqual(probeArgs('v.mp4'), ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', 'v.mp4']);
  });

  it('reads duration, size, frame rate and the creation time to the millisecond', () => {
    const info = parseProbe(
      JSON.stringify({
        streams: [
          { codec_type: 'audio', codec_name: 'aac' },
          { codec_type: 'video', codec_name: 'vp8', width: 1920, height: 1080, avg_frame_rate: '25/1', r_frame_rate: '25/1' },
        ],
        format: { duration: '182.440000', size: '9123456', tags: { creation_time: '2026-12-03T20:58:03.783000Z' } },
      }),
    );
    assert.deepEqual(info, {
      durationSeconds: 182.44,
      createdAtMs: Date.parse('2026-12-03T20:58:03.783Z'),
      width: 1920,
      height: 1080,
      codec: 'vp8',
      fps: 25,
      sizeBytes: 9_123_456,
    });
    const bare = parseProbe(JSON.stringify({ streams: [{ codec_type: 'video', avg_frame_rate: '0/0', r_frame_rate: '30000/1001' }], format: { duration: '1.5' } }));
    assert.equal(bare.createdAtMs, undefined);
    assert.ok(Math.abs(bare.fps! - 29.97) < 0.01);
    assert.throws(() => parseProbe('{"format":{}}'), /no duration/);
  });
});

describe('muxVoiceArgs', () => {
  it('copies the picture and adds the voice, cleaned up, normalised and padded to the picture', () => {
    const args = muxVoiceArgs({ video: 'v.mp4', voice: 'vo.wav', output: 'final.mp4' });
    assert.deepEqual(
      args.filter((a, i) => a === '-i' || args[i - 1] === '-i'),
      ['-i', 'v.mp4', '-i', 'vo.wav'],
    );
    assert.equal(option(args, '-filter_complex'), '[1:a]highpass=f=80,loudnorm=I=-16:TP=-1.5:LRA=11,apad[voice]');
    assert.equal(option(args, '-c:v'), 'copy');
    assert.equal(option(args, '-c:a'), 'aac');
    assert.ok(args.includes('-shortest'));
    assert.equal(args[args.length - 1], 'final.mp4');
  });
});

describe('the sync marker', () => {
  it('samples the middle of the marker square, one rgb pixel per frame, for the first seconds', () => {
    const args = markerProbeArgs('raw.webm', 12.5);
    assert.equal(option(args, '-t'), '12.500');
    assert.equal(option(args, '-vf'), `crop=16:16:${(MARKER.size - 16) / 2}:${(MARKER.size - 16) / 2},scale=1:1:flags=area`);
    assert.equal(option(args, '-pix_fmt'), 'rgb24');
    assert.equal(args[args.length - 1], '-');
  });

  it('finds the first frame that shows magenta, past blurred and page colours', () => {
    const frames = [
      [243, 245, 245], // the page
      [190, 120, 190], // the encoder blending into it
      [250, 12, 247], // the marker
      [255, 0, 255],
    ];
    assert.equal(findMarkerFrame(new Uint8Array(frames.flat())), 2);
    assert.equal(findMarkerFrame(new Uint8Array([243, 245, 245, 11, 21, 25])), undefined);
    assert.equal(findMarkerFrame(new Uint8Array([])), undefined);
  });
});
