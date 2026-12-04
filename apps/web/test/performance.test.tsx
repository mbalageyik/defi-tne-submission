/**
 * What a series delivers (lib/performance.ts, components/markets/Performance.tsx): each grade's guarantee
 * from the rulebook, the gateway's measurements per series, and the meters' scales.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { PerfCell, performanceRows } from '../src/components/markets/Performance.js';
import type { GatewayProviders } from '../src/lib/gateway.js';
import { guaranteeOf, measuredBySeries, qualityShare, speedShare } from '../src/lib/performance.js';
import { ADDR } from './fixtures.js';

describe('what a series delivers', () => {
  it('reads each grade guarantee from the rulebook: capable grades are slower, light ones faster', () => {
    assert.deepEqual(guaranteeOf(1), { speed: 40, firstToken: 2, quality: 55, toolCalls: 99, context: 200_000, availability: 99.5 });
    assert.equal(guaranteeOf(4)?.speed, 400);
    assert.ok(guaranteeOf(1)!.quality > guaranteeOf(4)!.quality);
    assert.equal(guaranteeOf(9), undefined);
  });

  it('takes the median probe speed and the mean availability of a series sellers', () => {
    const probe = (tokPerSec: number | null) => ({ at: '', chainTime: null, passed: true, tokPerSec, floorTokPerSec: 60, error: null });
    const seller = (tokPerSec: number | null, availabilityBps: number, probes = 3) => ({ seller: ADDR.brightwater, lots: 1n, connected: true, probes, probesPassed: probes, availabilityBps, lastProbe: probe(tokPerSec) });
    const p = {
      chainTime: 0n,
      probeIntervalSeconds: 10,
      nodes: [],
      series: [
        { seriesId: 7n, ticker: 'T', start: 0n, end: 1n, sellers: [seller(90, 10_000), seller(70, 9_000), seller(null, 8_000)] },
        { seriesId: 8n, ticker: 'U', start: 0n, end: 1n, sellers: [seller(null, 0, 0)] },
      ],
    } as GatewayProviders;
    const m = measuredBySeries(p);
    assert.deepEqual(m.get('7'), { speed: 80, availability: 90, sellers: 3 });
    assert.deepEqual(m.get('8'), { speed: null, availability: null, sellers: 1 });
    assert.equal(measuredBySeries(undefined).size, 0);
  });

  it('puts speeds on a log scale and quality against 60', () => {
    assert.equal(speedShare(20), 0);
    assert.equal(speedShare(500), 1);
    assert.ok(speedShare(40) > 0.15 && speedShare(400) > 0.9);
    assert.equal(qualityShare(30), 0.5);
  });

  it('shows the floor until the gateway measures, then the measured speed', () => {
    const text = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
    assert.equal(text(renderToStaticMarkup(<PerfCell grade={2} />)), 'min 60 tok/s quality 42+');
    assert.equal(text(renderToStaticMarkup(<PerfCell grade={2} measured={{ speed: 84.4, availability: 99, sellers: 2 }} />)), '84 tok/s measured quality 42+');
    const rows = performanceRows(guaranteeOf(3)!, { speed: 210, availability: 99.25, sellers: 1 });
    assert.deepEqual(
      rows.map((r) => [r.label, r.guaranteed, r.measured ?? null]),
      [
        ['Speed', 'at least 150 tok/s', '210 tok/s'],
        ['First token', 'within 0.6 s', null],
        ['Quality', 'capability index 28+', null],
        ['Tool calls', '97% valid JSON', null],
        ['Context', '64k tokens', null],
        ['Availability', '99%', '99.3%'],
      ],
    );
  });
});
