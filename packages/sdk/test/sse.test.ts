import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SSE_DONE, SseParser, encodeSseComment, encodeSseEvent, readSseStream } from '../src/sse.js';

describe('server-sent events', () => {
  it('encodes JSON and multi-line data, event names and ids', () => {
    assert.equal(encodeSseEvent({ a: 1 }), 'data: {"a":1}\n\n');
    assert.equal(encodeSseEvent(SSE_DONE), 'data: [DONE]\n\n');
    assert.equal(encodeSseEvent('a\nb', { event: 'x', id: '7' }), 'event: x\nid: 7\ndata: a\ndata: b\n\n');
    assert.equal(encodeSseComment('keep-alive'), ': keep-alive\n\n');
    assert.throws(() => encodeSseEvent('x', { event: 'a\nb' }), TypeError);
  });

  it('round-trips through the parser', () => {
    const p = new SseParser();
    const events = p.feed(encodeSseEvent({ n: 1 }) + encodeSseEvent('two\nlines', { event: 'e', id: '9' }) + encodeSseEvent(SSE_DONE));
    assert.deepEqual(events, [
      { event: 'message', data: '{"n":1}' },
      { event: 'e', data: 'two\nlines', id: '9' },
      { event: 'message', data: '[DONE]', id: '9' },
    ]);
  });

  it('handles pieces split anywhere, CRLF split across pieces, CR-only lines, BOM and comments', () => {
    const wire = '﻿: comment\r\ndata: hello\r\n\r\ndata:no-space\r\rdata: x\ndata: y\n\n';
    const whole = new SseParser().feed(wire);
    assert.deepEqual(
      whole.map((e) => e.data),
      ['hello', 'no-space', 'x\ny'],
    );
    for (let cut = 0; cut <= wire.length; cut++) {
      const p = new SseParser();
      const got = [...p.feed(wire.slice(0, cut)), ...p.feed(wire.slice(cut))];
      assert.deepEqual(
        got.map((e) => e.data),
        ['hello', 'no-space', 'x\ny'],
        `cut at ${cut}`,
      );
    }
    // one character at a time
    const p = new SseParser();
    const got = [...wire].flatMap((c) => p.feed(c));
    assert.deepEqual(
      got.map((e) => e.data),
      ['hello', 'no-space', 'x\ny'],
    );
  });

  it('ignores events without data and discards an unterminated event at end of stream', () => {
    const p = new SseParser();
    assert.deepEqual(p.feed('event: ping\n\nretry: 1500\ndata: a\n\ndata: partial'), [{ event: 'message', data: 'a', retry: 1500 }]);
    p.end();
    assert.deepEqual(p.feed('\n\n'), []);
  });

  it('reads a byte stream with multi-byte characters split across chunks', async () => {
    const bytes = new TextEncoder().encode(encodeSseEvent({ text: 'Grüße 🌍' }) + encodeSseEvent(SSE_DONE));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 3) controller.enqueue(bytes.slice(i, i + 3));
        controller.close();
      },
    });
    const data: string[] = [];
    for await (const event of readSseStream(stream)) data.push(event.data);
    assert.deepEqual(data, ['{"text":"Grüße 🌍"}', '[DONE]']);
  });

  it('cancels the stream when the reader stops early', async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode('data: tick\n\n'));
      },
      cancel() {
        cancelled = true;
      },
    });
    for await (const event of readSseStream(stream)) {
      assert.equal(event.data, 'tick');
      break;
    }
    assert.equal(cancelled, true);
  });
});
