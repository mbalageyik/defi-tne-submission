/**
 * Server-sent events (text/event-stream): an encoder for the gateway's OpenAI-compatible streaming
 * responses and an incremental parser (WHATWG HTML §9.2.6 "event stream interpretation") used by the
 * node agent to read OpenAI-compatible backends and by clients of the gateway. Browser-safe.
 */

/** Data of the last event of an OpenAI-compatible stream. */
export const SSE_DONE = '[DONE]';

export interface SseEvent {
  /** Event type; "message" when the stream did not name one. */
  readonly event: string;
  /** Data lines joined with "\n". */
  readonly data: string;
  /** Last event id seen so far, if any. */
  readonly id?: string;
  /** Reconnection time the server asked for, milliseconds. */
  readonly retry?: number;
}

export interface SseEncodeOptions {
  readonly event?: string;
  readonly id?: string;
}

/**
 * One event as wire text. Objects are JSON-encoded; multi-line strings become several `data:` lines.
 * Event names and ids must not contain line breaks.
 */
export function encodeSseEvent(data: string | object, options: SseEncodeOptions = {}): string {
  const text = typeof data === 'string' ? data : JSON.stringify(data);
  let out = '';
  if (options.event !== undefined) {
    if (/[\r\n]/.test(options.event)) throw new TypeError('SSE event name must not contain line breaks');
    out += `event: ${options.event}\n`;
  }
  if (options.id !== undefined) {
    if (/[\r\n\0]/.test(options.id)) throw new TypeError('SSE id must not contain line breaks or NUL');
    out += `id: ${options.id}\n`;
  }
  for (const line of text.split(/\r\n|\r|\n/)) out += `data: ${line}\n`;
  return `${out}\n`;
}

/** A comment line (ignored by parsers); useful as a keep-alive. */
export function encodeSseComment(text = ''): string {
  return `: ${text.replace(/[\r\n]+/g, ' ')}\n\n`;
}

/**
 * Incremental event-stream parser. Feed decoded text in arbitrary pieces (a CRLF may be split across
 * pieces); complete events are returned as they are dispatched. Call `end()` when the stream closes:
 * per the specification an event without its terminating blank line is discarded.
 */
export class SseParser {
  private buffer = '';
  private pendingCR = false;
  private bomChecked = false;
  private eventType = '';
  private dataLines: string[] = [];
  private hasData = false;
  private lastEventId: string | undefined;
  private retry: number | undefined;

  feed(text: string): SseEvent[] {
    if (!this.bomChecked && text.length > 0) {
      this.bomChecked = true;
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    }
    const events: SseEvent[] = [];
    let start = 0;
    let i = 0;
    const input = this.buffer + text;
    this.buffer = '';
    if (this.pendingCR && input.startsWith('\n')) {
      // second half of a CRLF split across pieces
      start = 1;
      i = 1;
    }
    this.pendingCR = false;
    for (; i < input.length; i++) {
      const c = input.charCodeAt(i);
      if (c !== 10 && c !== 13) continue;
      this.line(input.slice(start, i), events);
      if (c === 13) {
        if (i + 1 < input.length) {
          if (input.charCodeAt(i + 1) === 10) i++;
        } else {
          this.pendingCR = true;
        }
      }
      start = i + 1;
    }
    this.buffer = input.slice(start);
    return events;
  }

  /** Discards any incomplete event (end of stream). */
  end(): void {
    this.buffer = '';
    this.pendingCR = false;
    this.resetEvent();
  }

  private resetEvent(): void {
    this.eventType = '';
    this.dataLines = [];
    this.hasData = false;
  }

  private line(line: string, events: SseEvent[]): void {
    if (line === '') {
      if (this.hasData) {
        const event: { event: string; data: string; id?: string; retry?: number } = {
          event: this.eventType || 'message',
          data: this.dataLines.join('\n'),
        };
        if (this.lastEventId !== undefined) event.id = this.lastEventId;
        if (this.retry !== undefined) event.retry = this.retry;
        events.push(event);
      }
      this.resetEvent();
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    switch (field) {
      case 'event':
        this.eventType = value;
        break;
      case 'data':
        this.dataLines.push(value);
        this.hasData = true;
        break;
      case 'id':
        if (!value.includes('\0')) this.lastEventId = value;
        break;
      case 'retry':
        if (/^\d+$/.test(value)) this.retry = Number(value);
        break;
      default:
        break;
    }
  }
}

/**
 * Reads a byte stream (e.g. `fetch(...).body`) as server-sent events until the stream ends. Leaving
 * the loop early cancels the stream.
 */
export async function* readSseStream(stream: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const parser = new SseParser();
  let finished = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      for (const event of parser.feed(decoder.decode(value, { stream: true }))) yield event;
    }
    finished = true;
    for (const event of parser.feed(decoder.decode())) yield event;
    parser.end();
  } finally {
    if (!finished) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
