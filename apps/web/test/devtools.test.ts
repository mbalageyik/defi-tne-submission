/** The keeper dev server and gateway delivery clients (lib/devtools.ts), over a fake fetch. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { advanceTime, fetchDelivery, keeperHealth, parseDelivery } from '../src/lib/devtools.js';
import { ADDR } from './fixtures.js';

type Call = { url: string; init: RequestInit };

/** A fetch that answers every request with `status` and `body` (a string is sent as is). */
function fakeFetch(status: number, body: unknown) {
  const calls: Call[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    return new Response(text, { status, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const neverAnswers = (async (_url: string, init: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  })) as unknown as typeof fetch;

describe('keeperHealth', () => {
  it('is true only for {"ok": true} from GET /health', async () => {
    const ok = fakeFetch(200, { ok: true });
    assert.equal(await keeperHealth('http://127.0.0.1:8788', ok.impl), true);
    assert.equal(ok.calls[0]?.url, 'http://127.0.0.1:8788/health');
    assert.equal(ok.calls[0]?.init.method, 'GET');
    assert.equal(await keeperHealth('http://k', fakeFetch(200, { ok: 'yes' }).impl), false);
    assert.equal(await keeperHealth('http://k', fakeFetch(503, { ok: true }).impl), false);
    assert.equal(await keeperHealth('http://k', fakeFetch(200, '<html>').impl), false);
  });

  it('is false when nothing answers in time', async () => {
    assert.equal(await keeperHealth('http://k', neverAnswers, 20), false);
  });
});

describe('advanceTime', () => {
  it('posts the seconds to /dev/advance and waits for the keeper tick', async () => {
    const f = fakeFetch(200, { ok: true, seconds: 3600 });
    await advanceTime('http://k', 3_600, f.impl);
    assert.equal(f.calls[0]?.url, 'http://k/dev/advance');
    assert.equal(f.calls[0]?.init.method, 'POST');
    assert.deepEqual(JSON.parse(String(f.calls[0]?.init.body)), { seconds: 3600, wait: true });
  });

  it("raises the server's error message, or the HTTP status", async () => {
    await assert.rejects(advanceTime('http://k', 60, fakeFetch(403, { error: { message: 'dev endpoints are disabled' } }).impl), /dev endpoints are disabled/);
    await assert.rejects(advanceTime('http://k', 60, fakeFetch(500, {}).impl), /answered HTTP 500/);
    await assert.rejects(advanceTime('http://k', 60, fakeFetch(502, 'Bad gateway').impl), /HTTP 502 with a body that is not JSON/);
  });

  it('refuses a non-positive or fractional number of seconds without calling the server', async () => {
    const f = fakeFetch(200, {});
    await assert.rejects(advanceTime('http://k', 0, f.impl), RangeError);
    await assert.rejects(advanceTime('http://k', 1.5, f.impl), RangeError);
    assert.equal(f.calls.length, 0);
  });
});

describe('gateway delivery', () => {
  const body = {
    seriesId: '7',
    observed: true,
    sellers: [
      { seller: ADDR.brightwater.toLowerCase(), lots: '4', deliveredBps: 9_850, availabilityBps: 9_900, provisional: true },
      { seller: ADDR.kestrel, lots: 2, deliveredBps: '10000', availabilityBps: 10_000, provisional: false },
    ],
  };

  it('parses integers given as strings or numbers and checksums addresses', () => {
    assert.deepEqual(parseDelivery(body), {
      seriesId: 7n,
      observed: true,
      sellers: [
        { seller: ADDR.brightwater, lots: 4n, deliveredBps: 9_850, availabilityBps: 9_900, provisional: true },
        { seller: ADDR.kestrel, lots: 2n, deliveredBps: 10_000, availabilityBps: 10_000, provisional: false },
      ],
    });
  });

  it('treats a missing provisional flag as provisional and a missing observed flag as unobserved', () => {
    const d = parseDelivery({ seriesId: 1, sellers: [{ seller: ADDR.kestrel, lots: 1, deliveredBps: 0, availabilityBps: 0 }] });
    assert.equal(d.observed, false);
    assert.equal(d.sellers[0]?.provisional, true);
  });

  it('rejects malformed bodies, naming the field', () => {
    assert.throws(() => parseDelivery(null), /not a JSON object/);
    assert.throws(() => parseDelivery({ seriesId: 1 }), /sellers is not an array/);
    assert.throws(() => parseDelivery({ seriesId: 'x', sellers: [] }), /seriesId is not an integer/);
    assert.throws(() => parseDelivery({ seriesId: 1, sellers: [{ lots: 1 }] }), /sellers\[0\]\.seller is not an address/);
    assert.throws(() => parseDelivery({ seriesId: 1, sellers: [{ seller: ADDR.kestrel, lots: 1.5, deliveredBps: 0, availabilityBps: 0 }] }), /sellers\[0\]\.lots/);
    assert.throws(
      () => parseDelivery({ seriesId: 1, sellers: [{ seller: ADDR.kestrel, lots: 1, deliveredBps: 10_001, availabilityBps: 0 }] }),
      /deliveredBps is above 10,000 bps/,
    );
    assert.throws(() => parseDelivery({ seriesId: 1, sellers: [{ seller: '0x12', lots: 1, deliveredBps: 0, availabilityBps: 0 }] }));
  });

  it('fetches GET /v1/series/:id/delivery', async () => {
    const f = fakeFetch(200, body);
    const d = await fetchDelivery('http://g', 7n, f.impl);
    assert.equal(f.calls[0]?.url, 'http://g/v1/series/7/delivery');
    assert.equal(d.sellers.length, 2);
    await assert.rejects(fetchDelivery('http://g', 7n, fakeFetch(404, { error: { message: 'unknown series 7' } }).impl), /unknown series 7/);
  });
});
