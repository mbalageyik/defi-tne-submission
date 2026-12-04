/**
 * Pure helpers of the Markets and Series pages: the timetable's groups (delivering now, then by delivery
 * start with a countdown in chain time, then settling, finalized, closed) and its sheet head, the series'
 * phases as rail stations, the ticket's window text, the spread as a share of the mid, a delivery
 * shortfall in words, the phase dots, and the rail's "now" drawn in ink on a recording.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_EXCHANGE_PARAMS, seriesTicker } from '@tne/sdk';
import { TimeRail } from '../src/components/atlas/TimeRail.js';
import { startText, timetableGroups, timetableHead } from '../src/components/markets/timetable.js';
import { seriesStations } from '../src/components/series/SeriesHeader.js';
import { windowShort } from '../src/components/series/Ticket.js';
import { spreadShare } from '../src/components/series/SeriesFigures.js';
import { settlementLead, shortText } from '../src/components/series/Settlement.js';
import { spreadText } from '../src/components/series/OrderBook.js';
import type { SeriesRow } from '../src/lib/market.js';
import { PHASE_INFO } from '../src/lib/seriesState.js';
import { END, SERIES, START } from './fixtures.js';

const HOUR = 3_600n;
const BOOK = { primaryLots: 0n, settledLots: 0n, redeemedLots: 0n, sellerCount: 0, settledSellers: 0, escrow: 0n, buyerPool: 0n, redeemedAmount: 0n, finalized: false };

function row(id: bigint, phase: SeriesRow['phase'], startOffsetHours: bigint): SeriesRow {
  const series = { ...SERIES, start: START + startOffsetHours * HOUR, end: START + (startOffsetHours + 1n) * HOUR };
  return { id, series, ticker: seriesTicker(series), book: BOOK, phase, bestBid: null, bestAsk: null, lastPrint: null, volumeLots: 0n, volumeNotional: 0n, trades: 0 };
}

describe('the Markets timetable', () => {
  it('lists delivering first, then each upcoming start with its countdown, then settling, finalized and closed', () => {
    const now = START - 55n * 60n; // 10:05, 55 min before the 11:00 start
    const groups = timetableGroups(
      [row(1n, 'trading', 0n), row(2n, 'trading', 1n), row(3n, 'trading', 0n), row(4n, 'delivering', -1n), row(5n, 'settling', -2n), row(6n, 'awaiting-reports', -2n), row(7n, 'finalized', -5n), row(8n, 'closed', -6n)],
      now,
    );
    assert.deepEqual(
      groups.map((g) => [g.label, g.note ?? '', g.rows.map((r) => r.id)]),
      [
        ['Delivering now', '', [4n]],
        ['Starts 11:00 UTC', 'in 55 min', [1n, 3n]],
        ['Starts 12:00 UTC', 'in 1 h 55 min', [2n]],
        ['Settling', 'delivery over: reports and settlement', [5n, 6n]],
        ['Finalized', 'holders redeem', [7n]],
        ['Closed', 'ended without a primary trade', [8n]],
      ],
    );
    assert.deepEqual(timetableGroups([], now), []);
  });

  it('dates a start on another day', () => {
    assert.equal(startText(START, START - HOUR), '11:00 UTC');
    assert.equal(startText(START + 24n * HOUR, START), '5 Dec 11:00 UTC');
  });

  it('heads the sheet with what is open now and when the next delivery starts, over every listed series', () => {
    const now = START - 55n * 60n;
    assert.deepEqual(timetableHead(undefined, now).title, 'Series by delivery start');
    assert.equal(timetableHead([], now).title, 'Nothing listed yet');
    const open = timetableHead([row(1n, 'trading', 0n), row(2n, 'trading', 1n), row(3n, 'finalized', -3n)], now);
    assert.equal(open.title, '2 series open');
    assert.match(open.dek, /^The next delivery starts at 11:00 UTC, in 55 min\. Grouped by delivery start/);
    // open as the Open filter counts it: settling series too
    const delivering = timetableHead([row(4n, 'delivering', -1n), row(5n, 'trading', 1n), row(8n, 'awaiting-reports', -2n)], START + 600n);
    assert.equal(delivering.title, '3 series open');
    assert.match(delivering.dek, /^1 is delivering now and 1 settling\. The next delivery starts at 12:00 UTC, in 50 min\./);
    const none = timetableHead([row(6n, 'finalized', -3n), row(7n, 'closed', -2n)], now);
    assert.deepEqual([none.title, none.dek.startsWith('2 listed, every one finalized or closed.')], ['No series open', true]);
  });
});

describe('the series page', () => {
  const detail = { series: SERIES, params: DEFAULT_EXCHANGE_PARAMS, book: BOOK };

  it('puts the phases on the rail at their chain times, trading always behind now', () => {
    const now = Number(START) - 1_800;
    const st = seriesStations(detail, now);
    assert.deepEqual(
      st.map((s) => [s.label, s.when]),
      [
        ['Trading', 'until 11:00'],
        ['Delivery', '11:00–12:00'],
        ['Reports', 'by 13:00'],
        ['Settlement', 'from 13:00'],
      ],
    );
    assert.ok(st[0]!.at <= now, 'trading has begun whenever the series is listed');
    assert.deepEqual([st[1]!.at, st[1]!.until, st[2]!.at, st[3]!.at], [Number(START), Number(END), Number(END), Number(END) + 3_600]);
    const settled = seriesStations({ ...detail, book: { ...BOOK, finalized: true } }, Number(END) + 600);
    assert.deepEqual([settled[3]!.label, settled[3]!.when, settled[3]!.at <= Number(END) + 600], ['Settled', 'finalized', true]);
  });

  it('dates the stations of a series that delivers on another day, and ends a day window on the next day', () => {
    const day = { ...SERIES, window: 1, start: START + 13n * HOUR, end: START + 37n * HOUR }; // 5 Dec 00:00 to 6 Dec 00:00
    const st = seriesStations({ series: day, params: DEFAULT_EXCHANGE_PARAMS, book: BOOK }, Number(START));
    assert.deepEqual(
      st.map((s) => s.when),
      ['until 5 Dec 00:00', '5 Dec 00:00–6 Dec 00:00', 'by 6 Dec 01:00', 'from 6 Dec 01:00'],
    );
    assert.equal(windowShort(day.start, day.end), '5 Dec 00:00 – 6 Dec 00:00 UTC', 'a day window never reads 00:00–00:00');
    assert.equal(windowShort(START, END), '4 Dec 11:00–12:00 UTC');
    assert.equal(windowShort(START + 12n * HOUR, START + 13n * HOUR), '4 Dec 23:00 – 5 Dec 00:00 UTC');
  });

  it('draws "now" on the rail in the live colour, and in ink on a recording', () => {
    const stations = seriesStations(detail, Number(START) - 1_800);
    const live = renderToStaticMarkup(<TimeRail stations={stations} now={Number(START) - 1_800} timeText={String} variant="vertical" label="Phases" />);
    const recorded = renderToStaticMarkup(<TimeRail stations={stations} now={Number(START) - 1_800} timeText={String} variant="vertical" label="Phases" recorded />);
    assert.match(live, /bg-live-mark/);
    assert.match(live, /text-live/);
    assert.doesNotMatch(recorded, /live-mark|text-live/);
    assert.match(recorded, /text-caption font-semibold text-fg/);
  });

  it('gives the spread as a share of the mid, and the book spread in words', () => {
    assert.equal(spreadShare(4_810_000n, 4_825_000n), '0.31% of mid');
    assert.equal(spreadShare(4_825_000n, 4_810_000n), undefined, 'a crossed book has no share');
    assert.equal(spreadText({ spread: 15_000n }), 'spread $0.015');
    assert.equal(spreadText({ spread: -10_000n }), 'crossed by $0.010');
    assert.equal(spreadText({ spread: undefined }), 'spread —');
  });

  it('leads the settlement strip with the escrow, then with what the settled sellers were paid', () => {
    const seller = (settled: boolean, sellerPayout: bigint) =>
      ({ settled, sellerPayout }) as unknown as Parameters<typeof settlementLead>[0]['sellers'][number];
    const open = settlementLead({ book: { ...BOOK, escrow: 5_790_000n }, sellers: [seller(false, 0n)], params: DEFAULT_EXCHANGE_PARAMS }, 'tUSDC');
    assert.deepEqual(open, { label: 'Escrow · tUSDC', value: '$5.79', note: 'held until each seller is settled' });
    const part = settlementLead({ book: { ...BOOK, escrow: 2_000_000n }, sellers: [seller(true, 3_500_000n), seller(false, 0n)], params: DEFAULT_EXCHANGE_PARAMS }, 'tUSDC');
    assert.deepEqual(part, { label: 'Paid to sellers · tUSDC', value: '$3.50', note: 'after the 3.00% seller fee · $2.00 still in escrow' });
    const done = settlementLead({ book: { ...BOOK, escrow: 0n }, sellers: [seller(true, 16_830_000n), seller(true, 14_040_000n)], params: DEFAULT_EXCHANGE_PARAMS }, 'tUSDC');
    assert.deepEqual([done.value, done.note], ['$30.87', 'after the 3.00% seller fee · escrow paid out']);
  });

  it('says a shortfall in whole percents, and nothing for full delivery', () => {
    assert.equal(shortText(8_200), '18% short');
    assert.equal(shortText(9_550), '4.50% short');
    assert.equal(shortText(10_000), undefined);
  });

  it('draws delivering as live, waiting on attestors in caution, and never a phase in magenta otherwise', () => {
    assert.equal(PHASE_INFO.delivering.dot.tone, 'live');
    assert.equal(PHASE_INFO['awaiting-reports'].dot.tone, 'caution');
    for (const p of ['trading', 'settling', 'finalized', 'closed'] as const) assert.notEqual(PHASE_INFO[p].dot.tone, 'live', p);
  });
});
