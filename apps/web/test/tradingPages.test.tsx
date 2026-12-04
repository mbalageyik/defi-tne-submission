/**
 * Pure helpers of the Markets and Series pages: the timetable's groups (delivering now, then by delivery
 * start with a countdown in chain time, then settling, finalized, closed) and its sheet head, the series'
 * phases as rail stations, the ticket's window text, the spread as a share of the mid, a delivery
 * shortfall in words, the phase dots, and the rail's "now" drawn in ink on a recording.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { WagmiProvider } from 'wagmi';
import { DEFAULT_EXCHANGE_PARAMS, listDeployments, seriesTicker } from '@tne/sdk';
import { ToastProvider } from '../src/components/Toast.js';
import { buildBook } from '../src/lib/book.js';
import type { SellerRecord, SeriesDetail } from '../src/lib/market.js';
import { resolveProtocol } from '../src/lib/protocol.js';
import { createQueryClient } from '../src/lib/queryClient.js';
import { wagmiConfig } from '../src/lib/wagmi.js';
import { SeriesPage } from '../src/pages/Series.js';
import { Scenarios } from '../src/components/series/Scenarios.js';
import { TimeRail } from '../src/components/atlas/TimeRail.js';
import { startText, timetableGroups, timetableHead } from '../src/components/markets/timetableModel.js';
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
    // one line of numbers, so the table starts on the first screen; the group rows say the order
    assert.equal(open.dek, 'Next delivery at 11:00 UTC, in 55 min.');
    // open as the Open filter counts it: settling series too
    const delivering = timetableHead([row(4n, 'delivering', -1n), row(5n, 'trading', 1n), row(8n, 'awaiting-reports', -2n)], START + 600n);
    assert.equal(delivering.title, '3 series open');
    assert.equal(delivering.dek, '1 delivering now\u00a0· 1 settling\u00a0· next delivery at 12:00 UTC, in 50 min.');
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
    // the token is the figure's unit, never part of the caps label (DESIGN §6.8)
    assert.deepEqual(open, { label: 'Escrow', value: '$5.79', unit: 'tUSDC', note: 'held until each seller is settled' });
    const part = settlementLead({ book: { ...BOOK, escrow: 2_000_000n }, sellers: [seller(true, 3_500_000n), seller(false, 0n)], params: DEFAULT_EXCHANGE_PARAMS }, 'tUSDC');
    assert.deepEqual(part, { label: 'Paid to sellers', value: '$3.50', unit: 'tUSDC', note: 'after the 3.00% seller fee · $2.00 still in escrow' });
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

// ── The outcomes sheet and the closed ticket, rendered ─────────────────────────────────────────

const BUNDLED = resolveProtocol(31337, listDeployments());
if (BUNDLED.status !== 'deployed') throw new Error('the bundled local deployment is missing');
const EXCHANGE = BUNDLED.addresses.exchange;

const text = (markup: string): string =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const seller = (address: string, over: Partial<SellerRecord>): SellerRecord => ({
  seller: address as SellerRecord['seller'],
  lots: 20n,
  settled: false,
  defaulted: false,
  deliveredBps: 0,
  notional: 178_560_000n,
  sellerPayout: 0n,
  refund: 0n,
  imbalance: 0n,
  collateralSlashed: 0n,
  vaultCovered: 0n,
  report: undefined,
  ...over,
});

const KESTREL = '0x976EA74026E726554dB657fA54763abd0C3a0aa9';
const LISBON = '0xa0Ee7A142d267C1f36714E4a8F75612F20a79720';

function detailOf(over: Partial<SeriesDetail>): SeriesDetail {
  return {
    reference: undefined,
    makers: new Map(),
    head: { number: 420n, timestamp: START - 600n },
    now: START - 600n,
    id: 7n,
    series: SERIES,
    ticker: seriesTicker(SERIES),
    book: BOOK,
    params: DEFAULT_EXCHANGE_PARAMS,
    paused: false,
    phase: 'trading',
    orders: buildBook([]),
    sellers: [],
    trades: [],
    tradeCount: 0,
    volumeLots: 0n,
    volumeNotional: 0n,
    reportTimes: new Map(),
    account: undefined,
    ...over,
  };
}

const SETTLED = [
  seller(KESTREL, { settled: true, deliveredBps: 8_200, sellerPayout: 142_026_624n, refund: 32_140_800n, imbalance: 12_960_000n, collateralSlashed: 12_960_000n }),
  seller(LISBON, { lots: 33n, notional: 294_150_000n, settled: true, deliveredBps: 4_000, sellerPayout: 114_130_200n, refund: 176_490_000n, imbalance: 71_280_000n, collateralSlashed: 60_000_000n, vaultCovered: 11_280_000n }),
];

function seriesPage(detail: SeriesDetail): string {
  const qc: QueryClient = createQueryClient();
  qc.setQueryData([31337, 'series', EXCHANGE, 7n, undefined], detail);
  const node: ReactNode = (
    <WagmiProvider config={wagmiConfig} reconnectOnMount={false}>
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/series/7']}>
          <ToastProvider>
            <Routes>
              <Route path="/series/:id" element={<SeriesPage />} />
            </Routes>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </WagmiProvider>
  );
  return renderToStaticMarkup(node);
}

describe('what settlement paid, on the page', () => {
  it('projects the outcomes only while nothing is settled, and calls the escrow paid in', () => {
    const open = text(renderToStaticMarkup(<Scenarios detail={detailOf({ sellers: [seller(KESTREL, {})] })} symbol="tUSDC" />));
    assert.match(open, /^The 20 lots sold in this series \(\$178\.56 paid into escrow\), settled at three delivery outcomes:/);
    assert.match(open, /100% delivered .* 80% delivered .* 0% delivered/);
    assert.doesNotMatch(open, /per million|if the sellers deliver/);
  });

  it('shows what each settled seller was paid and what went back, never a projection beside it', () => {
    const paid = text(renderToStaticMarkup(<Scenarios detail={detailOf({ sellers: SETTLED, phase: 'finalized', book: { ...BOOK, finalized: true } })} symbol="tUSDC" names={new Map()} chainId={31337} />));
    assert.match(paid, /^53 lots sold for \$472\.71, paid into escrow\. Settlement paid the sellers \$256\.16 after the 3\.00% seller fee and put \$292\.87 back for the holders/);
    assert.match(paid, /Kestrel Labs 82\.00% delivered · 18% short paid \$142\.03 · back to holders \$45\.10/);
    assert.match(paid, /refund \$176\.49 \+ imbalance \$71\.28 \(paid by collateral \$60\.00, Assurance Fund \$11\.28\)/);
    assert.doesNotMatch(paid, /in escrow, if|would pay|0% delivered to sellers/);
    const part = text(renderToStaticMarkup(<Scenarios detail={detailOf({ sellers: [SETTLED[0]!, seller(LISBON, { lots: 33n })] })} symbol="tUSDC" names={new Map()} chainId={31337} />));
    assert.match(part, /^1 of 2 sellers settled so far: its 20 lots sold for \$178\.56, paid into escrow\./);
    assert.match(part, /not settled yet: its outcome follows its delivery report/);
  });

  it('titles the sheet by what it shows, and closes the ticket after delivery', () => {
    const after = END + 7_200n;
    const out = seriesPage(detailOf({ sellers: SETTLED, phase: 'finalized', book: { ...BOOK, finalized: true, settledSellers: 2, sellerCount: 2 }, now: after, head: { number: 500n, timestamp: after } }));
    const t = text(out);
    assert.match(out, /<h2[^>]*id="outcomes-head"[^>]*>What settlement paid<\/h2>/);
    assert.ok(t.includes('Trading closed at delivery end'), 'the ticket says trading closed');
    assert.ok(t.includes('Go to Settlement'));
    assert.doesNotMatch(t, /Or act as a seed account|Place ask/, 'no trading controls after delivery');
    assert.match(out, /aria-label="Trade ticket"/, 'the region keeps its name');
    const trading = seriesPage(detailOf({}));
    assert.match(trading, /<h2[^>]*id="outcomes-head"[^>]*>What settlement would pay<\/h2>/);
    assert.match(trading, /role="tab"[^>]*>Buy<\/button>/);
  });
});
