/**
 * The Atlas primitives as markup (docs/DESIGN.md §3.3, §6, §7): status is a dot and a word; a change
 * carries a triangle, a sign (U+2212 when it falls) and words for screen readers; keys decode segment by
 * segment, wrap only at dots and keep the plain ticker as the heading's text; the lots stepper keeps
 * the exact label "Lots" and names its buttons; the board's rows read as whole sentences and a key
 * without a value shows the em dash, never $0.000; charts and the map render on the server without
 * crashing and carry their summaries.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { StatusDot } from '../src/components/atlas/StatusDot.js';
import { Delta } from '../src/components/atlas/Delta.js';
import { LinkArrow, Symbol, Tri } from '../src/components/atlas/icons.js';
import { SheetHeader } from '../src/components/atlas/SheetHeader.js';
import { StatStrip } from '../src/components/atlas/StatStrip.js';
import { decodeKey, KeyDecoder, KeyText, layoutAnnotations, windowWords } from '../src/components/atlas/KeyDecoder.js';
import { LotStepper, parseLots, stepLots, TicketNote, TicketSummary } from '../src/components/atlas/LotTicket.js';
import { DepthBar, SidePrice } from '../src/components/atlas/BookParts.js';
import { Figure } from '../src/components/atlas/Figure.js';
import { boardRowName, IndexBoard, type BoardRow } from '../src/components/atlas/IndexBoard.js';
import { TimeRail } from '../src/components/atlas/TimeRail.js';
import { SettlementFlow } from '../src/components/atlas/SettlementFlow.js';
import { HourBars } from '../src/components/atlas/HourBars.js';
import { CandleChart } from '../src/components/atlas/CandleChart.js';
import { DepthChart } from '../src/components/atlas/DepthChart.js';
import { StepLine } from '../src/components/atlas/StepLine.js';
import { HeroMap, heroSummary } from '../src/components/atlas/HeroMap.js';
import { Locator } from '../src/components/atlas/Locator.js';
import { RollingFigure } from '../src/components/atlas/RollingFigure.js';
import { LabelPlate } from '../src/components/atlas/LabelPlate.js';
import { parsePlace } from '../src/lib/geo.js';
import { MINUS } from '../src/components/atlas/tokens.js';

const html = (node: ReactNode): string => renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);
const text = (markup: string): string =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

describe('status and change', () => {
  it('shows status as a dot and a word, never a dot alone', () => {
    const out = html(<StatusDot tone="caution" label="82.00% delivered" title="short of what was sold" />);
    assert.match(out, /aria-hidden="true"/);
    assert.equal(text(out), '82.00% delivered');
    assert.match(out, /text-caution/);
    assert.match(out, /title="short of what was sold"/);
    assert.match(html(<StatusDot tone="live" pulse label="Live" />), /motion-safe:animate-ping/);
    assert.match(html(<StatusDot tone="ink" hollow label="Carried" />), /bg-transparent/);
    // In running text the word, not the dot's bottom edge, sits on the line's baseline; the dot is centred on it.
    assert.match(html(<StatusDot tone="muted" label="Demo activity" />), /^<span class="inline-flex items-baseline[^"]*"><span aria-hidden="true" class="[^"]*self-center[^"]*">/);
  });

  it('gives a change its triangle, sign and words', () => {
    const up = html(<Delta value={0.31} />);
    assert.match(up, /<svg[^>]*aria-hidden="true"/);
    assert.match(up, /\+0\.31%/);
    assert.match(up, /up 0\.31%/);
    assert.match(up, /text-up/);
    const down = html(<Delta value={-0.16} />);
    assert.ok(down.includes(`${MINUS}0.16%`));
    assert.match(down, /down 0\.16%/);
    assert.ok(!down.includes('-0.16'));
    const flat = html(<Delta value={0.0004} />);
    assert.match(flat, /0\.00%/);
    assert.match(flat, /unchanged/);
    assert.match(flat, /text-fg-3/);
    const missing = html(<Delta value={null} />);
    assert.match(missing, /no earlier value/);
    assert.ok(!/NaN|undefined|null/.test(text(missing)));
  });

  it('draws triangles and symbols as hidden SVG', () => {
    for (const out of [html(<Tri dir="up" />), html(<Symbol kind="dc" />), html(<Symbol kind="local" live />)]) assert.match(out, /^<svg[^>]*aria-hidden="true"/);
  });

  it('keeps an arrow with the last word of its link', () => {
    const out = html(<LinkArrow>Read the index</LinkArrow>);
    assert.match(out, /Read the <span class="whitespace-nowrap">index<svg/);
    const one = html(<LinkArrow>Methodology</LinkArrow>);
    assert.match(one, /<span class="whitespace-nowrap">Methodology<svg/);
  });
});

describe('sheets and strips', () => {
  it('opens a sheet with its number, label and an h2 the section can name', () => {
    const out = html(<SheetHeader sheet={2} label="Market" title="What traded today" id="market" dek="Notional by hour." aside="chain 31337" />);
    assert.match(out, /<h2 id="market"/);
    assert.ok(out.includes('Sheet 2' + String.fromCharCode(0xa0) + '· Market'));
    assert.equal(text(out), 'Sheet 2 · Market What traded today Notional by hour. chain 31337');
    assert.match(out, /border-t border-fg/);
    assert.match(html(<SheetHeader sheet={1} label="X" title="Y" id="y" level={3} />), /<h3 id="y"/);
  });

  it('wraps every stat in a cell and names the group', () => {
    const out = html(
      <StatStrip lead label="Market figures">
        <p>a</p>
        <p>b</p>
        <p>c</p>
      </StatStrip>,
    );
    assert.match(out, /role="group" aria-label="Market figures"/);
    assert.equal((out.match(/<div class="min-w-0 border-l/g) ?? []).length, 3);
    assert.match(out, /2xl:col-span-2/);
  });
});

describe('keys', () => {
  it('decodes a series ticker segment by segment', () => {
    const d = decodeKey('DGT.G1.USE.D2.H.2026-12-05T11');
    assert.equal(d.kind, 'series');
    assert.deepEqual(
      d.segments.map((s) => [s.text, s.meaning]),
      [
        ['DGT', 'Graded throughput'],
        ['G1', 'G1 Frontier'],
        ['USE', 'US East hub'],
        ['D2', 'Zero data retention'],
        ['H', 'One-hour window'],
        ['2026-12-05T11', '5 Dec, 11:00–12:00 UTC'],
      ],
    );
    assert.equal(d.sentence, 'Graded throughput, G1 Frontier, US East hub, zero data retention, one-hour window, 5 Dec, 11:00–12:00 UTC');
  });

  it('decodes index keys, slice keys and every window, and leaves the rest as written', () => {
    assert.equal(decodeKey('DGT.G2.EUW.D2').kind, 'key');
    assert.equal(decodeKey('SLICE.PTU.AZURE-OPENAI').segments.length, 2);
    assert.equal(decodeKey('NOT.A.KEY').kind, 'unknown');
    assert.equal(decodeKey('DGT.G9.USE.D2.H.2026-12-05T11').kind, 'unknown');
    assert.equal(decodeKey('DGT.G3.TRC.D3.W.2026-W49').segments[2]!.meaning, 'Türkiye hub');
    const start = Date.UTC(2026, 11, 1) / 1000;
    assert.equal(windowWords(3, start, Date.UTC(2027, 0, 1) / 1000), 'December 2026');
    assert.equal(windowWords(4, Date.UTC(2027, 0, 1) / 1000, Date.UTC(2027, 3, 1) / 1000), 'Q1 2027, Jan to Mar');
  });

  it('keeps the plain ticker as the heading text, with a decoded sentence beside it', () => {
    const out = html(<KeyDecoder ticker="DGT.G1.USE.D2.H.2026-12-05T11" as="h1" />);
    const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(out)![1]!;
    assert.equal(text(h1).replace(/ /g, ''), 'DGT.G1.USE.D2.H.2026-12-05T11');
    assert.equal((h1.match(/<wbr\/>/g) ?? []).length, 5);
    assert.match(out, /<p class="sr-only">Graded throughput, G1 Frontier/);
    assert.match(out, /<dl aria-hidden="true"/);
  });

  it('sets inline keys whole between dots', () => {
    const out = html(<KeyText text="DGT.G2.EUW.D2" />);
    assert.equal((out.match(/<wbr\/>/g) ?? []).length, 3);
    assert.equal((out.match(/whitespace-nowrap/g) ?? []).length, 4);
    assert.equal(text(out).replace(/ /g, ''), 'DGT.G2.EUW.D2');
  });

  it('lays meanings on two rows under their brackets, or gives up when they would touch', () => {
    const boxes = [0, 100, 200, 300].map((x) => ({ left: x, right: x + 80, top: 0 }));
    const placed = layoutAnnotations(boxes, [90, 70, 80, 90], 400)!;
    assert.ok(placed);
    for (const r of [0, 1] as const) {
      const row = placed.filter((a) => a.row === r).sort((a, b) => a.x - b.x);
      for (let i = 1; i < row.length; i++) assert.ok(row[i]!.x >= row[i - 1]!.x + row[i - 1]!.width + 14);
    }
    for (const a of placed) assert.ok(a.cx >= a.x && a.cx <= a.x + a.width && a.x >= 0 && a.x + a.width <= 400);
    assert.equal(layoutAnnotations([{ left: 0, right: 30, top: 0 }, { left: 0, right: 30, top: 40 }], [50, 50], 400), null);
    assert.equal(layoutAnnotations([0, 20, 40].map((x) => ({ left: x, right: x + 18, top: 0 })), [120, 120, 120], 200), null);
  });
});

describe('the ticket parts', () => {
  it('labels the field exactly "Lots" and names the stepper buttons', () => {
    const out = html(<LotStepper id="lots" value="2" onChange={() => undefined} min={1} max={6} unitText="of 6" hint="1 lot = 600,000 dTok" />);
    assert.match(out, /<label for="lots"[^>]*>Lots<\/label>/);
    assert.match(out, /<input id="lots" type="text" inputMode="numeric"/);
    assert.match(out, /aria-label="One lot fewer"/);
    assert.match(out, /aria-label="One lot more"/);
    assert.match(out, />Max<\/button>/);
    assert.match(out, /aria-describedby="lots-hint"/);
    const bad = html(<LotStepper id="l2" value="x" onChange={() => undefined} min={1} error="Enter a whole number of lots" />);
    assert.match(bad, /aria-invalid="true"/);
    assert.match(bad, /id="l2-error"[^>]*>Enter a whole number of lots/);
    assert.ok(!/>Max</.test(bad));
  });

  it('steps within the bounds and reads only whole numbers', () => {
    assert.equal(stepLots('2', 1, 1, 6), '3');
    assert.equal(stepLots('6', 1, 1, 6), '6');
    assert.equal(stepLots('1', -1, 1, 6), '1');
    assert.equal(stepLots('abc', 1, 1, 6n), '1');
    assert.equal(parseLots(' 12 '), 12n);
    assert.equal(parseLots('1.5'), null);
    assert.equal(parseLots('-1'), null);
  });

  it('lists the figures, the total last and large', () => {
    const out = html(<TicketSummary rows={[{ label: 'Notional', value: '$5.77' }, { label: 'Total (max cost)', value: '$6.12', strong: true }]} />);
    assert.match(out, /<dl/);
    assert.equal((out.match(/<dt/g) ?? []).length, 2);
    assert.match(out, /text-fig-l/);
    assert.equal(text(html(<TicketNote>Balance after $1,835.38</TicketNote>)), 'Balance after $1,835.38');
  });

  it('colours a book price by side and spells the side out', () => {
    assert.match(html(<SidePrice side="bid">$4.790</SidePrice>), /text-up[\s\S]*<span class="sr-only"> bid<\/span>/);
    assert.match(html(<SidePrice side="ask">$4.805</SidePrice>), /text-down[\s\S]*> ask</);
    assert.match(html(<DepthBar side="ask" share={0.5} />), /width:50\.00%/);
    assert.match(html(<DepthBar side="bid" share={7} />), /width:100\.00%/);
  });
});

describe('the index board', () => {
  const rows: BoardRow[] = [
    { label: 'DGT.G1.USE.D2', name: 'G1 Frontier · US East', href: '/index/DGT.G1.USE.D2', value: '$4.805', unit: '/M dTok', delta: 0.31, status: 'sufficient' },
    { label: 'SLICE.PTU.AZURE-OPENAI', name: 'Commitment slices', href: '/index/SLICE.PTU.AZURE-OPENAI', value: null, unit: 'per $1 face', delta: null, status: 'none', note: 'no official value yet' },
  ];

  it('names each row as one sentence', () => {
    assert.equal(boardRowName(rows[0]!), 'DGT.G1.USE.D2, G1 Frontier · US East, $4.805 /M dTok, up 0.31%, sufficient');
    assert.equal(boardRowName(rows[1]!), 'SLICE.PTU.AZURE-OPENAI, Commitment slices, no official value yet, no official value');
    assert.equal(boardRowName(rows[0]!, true), 'DGT.G1.USE.D2, G1 Frontier · US East, reading the chain');
  });

  it('links every row and shows a missing value as the em dash, never $0.000', () => {
    const out = html(<IndexBoard rows={rows} caption="Official values · hourly" now="10:04 UTC" variant="hero" ports={[{ row: 0, side: 'l', live: true }]} />);
    assert.match(out, /<section aria-label="Compute Price Index"/);
    assert.equal((out.match(/<a [^>]*href="\/index\//g) ?? []).length, 2);
    assert.match(out, /aria-label="DGT.G1.USE.D2, G1 Frontier · US East, \$4.805 \/M dTok, up 0.31%, sufficient"/);
    assert.ok(!out.includes('$0.000'));
    assert.match(out, /—/);
    assert.match(out, /Methodology/);
    assert.match(out, /border-live-mark/);
    // a port is magenta only where a live flow ends, and never on a recording
    const still = html(<IndexBoard rows={rows} caption="Official values · hourly" variant="hero" ports={[{ row: 0, side: 'l' }]} />);
    assert.ok(!still.includes('border-live-mark') && still.includes('border-ink-3'));
    assert.ok(!html(<IndexBoard rows={rows} caption="Official values · hourly" variant="hero" recorded ports={[{ row: 0, side: 'l', live: true }]} />).includes('border-live-mark'));
    const loading = html(<IndexBoard rows={rows} caption="Reading chain 31337…" loading />);
    assert.ok(!loading.includes('$4.805'));
    assert.match(loading, /Reading chain 31337…/);
  });
});

describe('figures and charts', () => {
  it('frames a chart with its title and caption', () => {
    const out = html(
      <Figure label="Prints by hour" title="Notional per hour" caption="One bar is one hour of chain time." provenance="chain 31337">
        <span>chart</span>
      </Figure>,
    );
    assert.match(out, /<figure aria-labelledby="[^"]+-title"/);
    assert.match(out, /<h3 id="[^"]+-title"/);
    assert.match(out, /<figcaption[^>]*>One bar is one hour of chain time.<\/figcaption>/);
  });

  it('renders every chart on the server with its summary and no stray words', () => {
    const t0 = Date.UTC(2026, 11, 5, 0) / 1000;
    const outs = [
      html(<HourBars bars={[{ t: t0, value: 10 }, { t: t0 + 3600, value: 30 }]} now={t0 + 4000} valueText={(v) => `$${v.toFixed(2)}`} unit="tUSDC" label="Notional per hour" />),
      html(<CandleChart candles={[{ t: t0, o: 1, h: 2, l: 0.5, c: 1.5, v: 3 }]} unit="$/M dTok" timeText={() => '5 Dec 00:00 UTC'} valueText={(v) => v.toFixed(3)} />),
      html(<CandleChart candles={[]} unit="$/M dTok" timeText={() => ''} valueText={(v) => v.toFixed(3)} />),
      html(<DepthChart bids={[{ price: 4.79, lots: 4 }]} asks={[]} unit="$/M dTok" priceText={(v) => `$${v.toFixed(3)}`} />),
      html(<StepLine points={[{ t: t0, value: 4.8 }, { t: t0 + 3600, value: null }]} unit="$/M dTok" valueText={(v) => v.toFixed(3)} timeText={() => '5 Dec'} />),
      html(<StepLine spark points={[{ t: t0, value: 4.8 }, { t: t0 + 3600, value: 4.81 }]} unit="" valueText={(v) => v.toFixed(3)} timeText={() => ''} />),
    ];
    for (const out of outs) assert.ok(!/NaN|undefined|\[object Object\]|Infinity/.test(out), out.slice(0, 200));
    assert.match(outs[0]!, /role="img" aria-label="Notional per hour: 2 hours, \$40.00 in all, highest \$30.00/);
    assert.match(outs[0]!, /<table class="sr-only">/);
    assert.match(outs[0]!, /\(in progress\)/);
    assert.match(outs[1]!, /aria-label="Price chart: 1 hourly candle from/);
    assert.match(outs[1]!, /tabindex="0"/);
    assert.match(outs[2]!, /No prints in this range/);
    assert.match(outs[3]!, /no resting asks/);
    assert.match(outs[5]!, /role="img"/);
  });

  it('tells the settlement as words below the Sankey width', () => {
    const out = html(
      <SettlementFlow
        title="DGT.G4.EUW.D0.D.2026-12-02"
        buyers={[{ id: 'b', name: 'Meridian Bank AI team', notional: 178.56, lots: 20 }]}
        sellers={[{ id: 's', name: 'Kestrel Labs', notional: 178.56, deliveredBps: 8_200, payout: 142.03, sellerFee: 4.39, refund: 32.14, imbalance: 12.96, slashed: 12.96, cover: 0 }]}
        links={[{ buyer: 'b', seller: 's', notional: 178.56 }]}
        moneyText={(v) => `$${v.toFixed(2)}`}
      />,
    );
    assert.match(out, /82.00% delivered · 18% short/);
    assert.match(out, /text-caution/);
    assert.match(out, /<p class="sr-only">Settlement of DGT.G4.EUW.D0.D.2026-12-02: buyers paid \$178.56 into escrow/);
    assert.ok(!/magenta|text-live|bg-primary/.test(out));
  });

  it('lists a rail’s stations in order with the current one marked', () => {
    const t = Date.UTC(2026, 11, 5, 11) / 1000;
    const out = html(
      <TimeRail
        stations={[
          { key: 'a', label: 'Trading', at: t - 7200 },
          { key: 'b', label: 'Delivery', at: t, until: t + 3600 },
          { key: 'c', label: 'Settlement', at: t + 7200 },
        ]}
        now={t + 600}
        timeText={(x) => new Date(x * 1000).toISOString().slice(11, 16)}
        label="Phases of series #34"
      />,
    );
    assert.match(out, /<ol aria-label="Phases of series #34"/);
    assert.equal((out.match(/aria-current="step"/g) ?? []).length, 1);
    assert.match(out, /Delivery, 11:00–12:00, current/);
    const vertical = html(<TimeRail variant="vertical" stations={[{ key: 'a', label: 'Requested', at: t - 10 }, { key: 'b', label: 'Window opens', at: t + 10, caution: true }]} now={t} timeText={() => '5 Dec 11:00'} label="Your exit" />);
    assert.match(vertical, /Now · 5 Dec 11:00/);
    assert.match(vertical, /text-caution/);
  });
});

describe('the map', () => {
  it('renders the hero on the server with its headline, legend and a provider list', () => {
    const lisbon = { id: 'lisbon', name: 'Lisbon Homelab (RTX 4090)', kind: 'local' as const, grade: 4, key: 'DGT.G4.EUW.D0', place: parsePlace('RTX 4090, Lisbon', 'Lisbon Homelab', 1)!, status: 'active' as const, delivering: true, hardware: 'RTX 4090, Lisbon' };
    const out = html(
      <HeroMap providers={[lisbon]} board={<p>board</p>} boardRows={['DGT.G4.EUW.D0']} caption="Chain 31337 · Mercator">
        <h1>Compute from anywhere.</h1>
      </HeroMap>,
    );
    assert.match(out, /<h1>Compute from anywhere.<\/h1>/);
    assert.match(out, /GPU or Mac at home/);
    assert.match(out, /aria-label="Providers on the map"/);
    assert.match(out, /Lisbon Homelab/);
    assert.equal(heroSummary([lisbon], 1), 'Map of the providers: 1 in EU West; their prints flow into the Compute Price Index.');
    assert.equal(heroSummary([], 0), 'Map of the providers: none yet.');
  });

  it('renders a locator and a plate on the server', () => {
    assert.ok(html(<Locator place={parsePlace('H200 cluster, US East', 'Halden', 0)} label="Halden Compute" />).length > 0);
    assert.match(renderToStaticMarkup(<svg><LabelPlate x={10} y={20} text="index $4.820" /></svg>), /<rect[^>]*rx="2"[\s\S]*index \$4.820/);
    assert.equal(text(html(<RollingFigure value="$4.805" />)), '$4.805');
  });
});
