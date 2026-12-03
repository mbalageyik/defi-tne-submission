/**
 * Development gallery of the Atlas primitives (#/__atlas, registered only in development builds and
 * linked from nowhere): every primitive with realistic data and its edge cases (empty, one item, long
 * names, extreme numbers), on the day page and in night panels, for screenshots at 1440, 1024 and 390.
 * Every figure here is demo data written into this file.
 */
import { useEffect, useId, useState, type ReactNode } from 'react';
import { parsePlace } from '../../lib/geo.js';
import { Stat } from '../Stat.js';
import { DepthBar, SidePrice } from './BookParts.js';
import { CandleChart, type Candle } from './CandleChart.js';
import { buttonClass, cx, FIELD_LABEL, FIELD_NUMBER, INSET, NIGHT_PANEL, PANEL, SEGMENT, SEGMENT_ITEM, TAB_ITEM, TAB_LIST } from './classes.js';
import { Delta } from './Delta.js';
import { DepthChart } from './DepthChart.js';
import { DotMap } from './DotMap.js';
import { Figure, Provenance } from './Figure.js';
import { HeroMap, type MapProvider } from './HeroMap.js';
import { HourBars } from './HourBars.js';
import { Arrow, ExternalMark, LinkArrow, Mark, Symbol, Tri, type SymbolKind } from './icons.js';
import { IndexBoard, type BoardRow } from './IndexBoard.js';
import { KeyDecoder, KeyText } from './KeyDecoder.js';
import { LabelPlate } from './LabelPlate.js';
import { Locator } from './Locator.js';
import { LotStepper, TicketNote, TicketSummary } from './LotTicket.js';
import { RollingFigure } from './RollingFigure.js';
import { SettlementFlow, type FlowBuyer, type FlowLink, type FlowSeller } from './SettlementFlow.js';
import { SheetHeader } from './SheetHeader.js';
import { ShellSpecimens } from './ShellSpecimens.js';
import { StatStrip } from './StatStrip.js';
import { StatusDot } from './StatusDot.js';
import { StepLine, type StepPoint } from './StepLine.js';
import { TimeRail, type RailStation } from './TimeRail.js';
import { MINUS } from './tokens.js';
import { fitBox } from '../../lib/geo.js';

// ── Demo data ─────────────────────────────────────────────────────────────────────────────────────

/** 5 Dec 2026 10:04 UTC, chain time of the demo. */
const NOW = Date.UTC(2026, 11, 5, 10, 4) / 1000;
const HOUR = 3_600;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n: number): string => String(n).padStart(2, '0');
const hm = (t: number): string => {
  const d = new Date(t * 1000);
  return `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
};
const dayHm = (t: number): string => {
  const d = new Date(t * 1000);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${hm(t)}`;
};
const utc = (t: number): string => `${dayHm(t)} UTC`;
const usd = (v: number, dp = 2): string => `${v < 0 ? MINUS : ''}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
const price = (v: number): string => `$${v.toFixed(3)}`;

/** A small seeded random generator, so the demo series look the same on every load. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SEED: readonly { id: string; name: string; kind: 'dc' | 'local'; region: number; grade: number; hardware: string; key: string; delivering: boolean; status?: 'active' | 'at-risk' | 'idle' }[] = [
  { id: 'halden', name: 'Halden Compute', kind: 'dc', region: 0, grade: 1, hardware: 'H200 cluster, US East', key: 'DGT.G1.USE.D2', delivering: true },
  { id: 'brightwater', name: 'Brightwater DC', kind: 'dc', region: 1, grade: 2, hardware: 'H100 cluster, Frankfurt', key: 'DGT.G2.EUW.D2', delivering: true },
  { id: 'kestrel', name: 'Kestrel Labs', kind: 'dc', region: 1, grade: 2, hardware: 'L40S cluster, Amsterdam', key: 'DGT.G2.EUW.D2', delivering: true, status: 'at-risk' },
  { id: 'nordlys', name: 'Nordlys AI', kind: 'dc', region: 1, grade: 1, hardware: 'H200 cluster, Stockholm', key: 'DGT.G2.EUW.D2', delivering: false },
  { id: 'calder', name: 'Calder Cloud', kind: 'dc', region: 1, grade: 2, hardware: 'A100 cluster, Dublin', key: 'DGT.G2.EUW.D2', delivering: true },
  { id: 'lisbon', name: 'Lisbon Homelab (RTX 4090)', kind: 'local', region: 1, grade: 4, hardware: 'RTX 4090, Lisbon', key: 'DGT.G4.EUW.D0', delivering: true },
  { id: 'ostrava', name: 'Ostrava GPU Co-op (2× Mac Studio)', kind: 'local', region: 1, grade: 3, hardware: '2× Mac Studio, Ostrava', key: 'DGT.G3.EUW.D1', delivering: true },
  { id: 'ashgrove', name: 'Ashgrove Compute', kind: 'dc', region: 0, grade: 1, hardware: 'H200 cluster, Ashburn', key: 'DGT.G1.USE.D2', delivering: true },
  { id: 'tidewater', name: 'Tidewater GPU Cloud', kind: 'dc', region: 0, grade: 1, hardware: 'H100 cluster, Richmond', key: 'DGT.G1.USE.D2', delivering: false },
  { id: 'cobalt', name: 'Cobalt Ridge AI', kind: 'dc', region: 0, grade: 1, hardware: 'B200 cluster, Columbus', key: 'DGT.G1.USE.D2', delivering: true },
  { id: 'harborline', name: 'Harborline Inference', kind: 'dc', region: 0, grade: 1, hardware: 'H200 cluster, Newark', key: 'DGT.G1.USE.D2', delivering: false },
];

function providersOf(seed: typeof SEED): MapProvider[] {
  return seed.flatMap((s) => {
    const place = parsePlace(s.hardware, s.name, s.region);
    return place ? [{ id: s.id, name: s.name, kind: s.kind, grade: s.grade, key: s.key, place, status: s.status ?? 'active', delivering: s.delivering, hardware: s.hardware }] : [];
  });
}

const PROVIDERS = providersOf(SEED);
const LONG_PROVIDERS = providersOf([
  ...SEED,
  { id: 'frankfurt2', name: 'Mainhattan Sovereign Inference Cooperative', kind: 'dc', region: 1, grade: 2, hardware: 'H100 cluster, Frankfurt', key: 'DGT.G2.EUW.D2', delivering: true },
  { id: 'istanbul', name: 'Bosphorus Compute', kind: 'dc', region: 2, grade: 2, hardware: 'H100 cluster, Istanbul', key: 'DGT.G2.EUW.D2', delivering: false },
  { id: 'nyc', name: 'Hudson Yards GPU Exchange Partners of New York City', kind: 'dc', region: 0, grade: 1, hardware: 'H200 cluster, New York City', key: 'DGT.G1.USE.D2', delivering: true },
]);

const BOARD_ROWS: readonly BoardRow[] = [
  { label: 'DGT.G1.USE.D2', name: 'G1 Frontier · US East', href: '/index/DGT.G1.USE.D2', value: '$4.805', unit: '/M dTok', delta: 0.31, status: 'sufficient', note: 'n 7 · 4 pairs', spark: [4.79, 4.8, 4.79, 4.81, 4.8, 4.805], live: true, period: '5 Dec 09:00 UTC · 1 h ago', n: 7, pairs: 4, volume: '$1,316.06' },
  { label: 'DGT.G2.EUW.D2', name: 'G2 Workhorse · EU West', href: '/index/DGT.G2.EUW.D2', value: '$2.460', unit: '/M dTok', delta: 0.41, status: 'sufficient', spark: [2.44, 2.45, 2.45, 2.46, 2.455, 2.46], live: true, period: '5 Dec 09:00 UTC · 1 h ago', n: 6, pairs: 3, volume: '$842.20' },
  { label: 'DGT.G3.EUW.D1', name: 'G3 Efficient · EU West', href: '/index/DGT.G3.EUW.D1', value: '$1.151', unit: '/M dTok', delta: 0.0004, status: 'carried', note: 'since 22:00 · n 2', spark: [1.15, 1.151, null, 1.151, 1.151], period: '4 Dec 22:00 UTC · 12 h ago', n: 2, pairs: 1, volume: '$62.10' },
  { label: 'DGT.G4.EUW.D0', name: 'G4 Utility · EU West', href: '/index/DGT.G4.EUW.D0', value: '$0.621', unit: '/M dTok', delta: -0.16, status: 'sufficient', spark: [0.62, 0.622, 0.621, 0.623, 0.621], live: true, period: '5 Dec 09:00 UTC · 1 h ago', n: 9, pairs: 4, volume: '$311.40' },
  { label: 'SLICE.PTU.AZURE-OPENAI', name: 'Commitment slices · Desk', href: '/index/SLICE.PTU.AZURE-OPENAI', value: null, unit: 'per $1 face', delta: null, status: 'none', note: 'no official value yet' },
];

const candles = (n: number, start: number, seed: number, base = 4.8): Candle[] => {
  const r = rng(seed);
  let last = base;
  return Array.from({ length: n }, (_, i) => {
    const o = last;
    const c = Math.round((o + (r() - 0.5) * 0.03) * 1000) / 1000;
    const h = Math.max(o, c) + Math.round(r() * 8) / 1000;
    const l = Math.min(o, c) - Math.round(r() * 8) / 1000;
    last = c;
    return { t: start + i * HOUR, o, h, l, c, v: 1 + Math.round(r() * 16) };
  });
};

const HOURS = Array.from({ length: 24 }, (_, i) => {
  const t = Math.floor(NOW / HOUR) * HOUR - (23 - i) * HOUR;
  const r = rng(7 + i)();
  const eu = Math.exp(-(((new Date(t * 1000).getUTCHours() - 11.5) ** 2) / 18));
  return { t, value: Math.round((40 + 520 * eu * (0.7 + r * 0.6)) * 100) / 100 };
});

const history = (n: number): StepPoint[] =>
  Array.from({ length: n }, (_, i) => {
    const t = Math.floor(NOW / HOUR) * HOUR - (n - i) * HOUR;
    if (i % 11 === 5) return { t, value: null };
    const carried = i % 7 === 3 || i % 7 === 4;
    return { t, value: 4.78 + Math.round(Math.sin(i / 4) * 20) / 1000, carried };
  });

const SELLERS: FlowSeller[] = (() => {
  const lot = 14.4;
  const rows = [
    { id: 'ostrava', name: 'Ostrava GPU Co-op', lots: 15, price: 0.621, bps: 10_000 },
    { id: 'kestrel', name: 'Kestrel Labs', lots: 20, price: 0.62, bps: 8_200 },
    { id: 'lisbon', name: 'Lisbon Homelab', lots: 33, price: 0.619, bps: 4_000 },
  ];
  return rows.map((s) => {
    const notional = Math.round(s.lots * lot * s.price * 100) / 100;
    const delivered = (notional * s.bps) / 10_000;
    const sellerFee = Math.round(delivered * 0.03 * 100) / 100;
    const imbalance = Math.round(s.lots * lot * (1 - s.bps / 10_000) * 0.25 * 100) / 100;
    return { id: s.id, name: s.name, notional, deliveredBps: s.bps, payout: Math.round((delivered - sellerFee) * 100) / 100, sellerFee, refund: Math.round((notional - delivered) * 100) / 100, imbalance, slashed: imbalance, cover: 0 };
  });
})();
const BUYERS: FlowBuyer[] = [
  { id: 'atlas', name: 'Atlas Robotics', notional: SELLERS[0]!.notional, lots: 15 },
  { id: 'meridian', name: 'Meridian Bank AI team', notional: SELLERS[1]!.notional, lots: 20 },
  { id: 'kuzey', name: 'Kuzey Research Lab', notional: SELLERS[2]!.notional, lots: 33 },
];
const LINKS: FlowLink[] = [
  { buyer: 'atlas', seller: 'ostrava', notional: SELLERS[0]!.notional },
  { buyer: 'meridian', seller: 'kestrel', notional: SELLERS[1]!.notional },
  { buyer: 'kuzey', seller: 'lisbon', notional: SELLERS[2]!.notional },
];
const COVER_SELLERS: FlowSeller[] = SELLERS.map((s) => (s.id === 'lisbon' ? { ...s, slashed: Math.round(s.imbalance * 0.6 * 100) / 100, cover: Math.round(s.imbalance * 0.4 * 100) / 100 } : s));

const START = Date.UTC(2026, 11, 5, 11) / 1000;
const SERIES_RAIL: RailStation[] = [
  { key: 'register', label: 'Register', at: Date.UTC(2026, 11, 3, 13, 29) / 1000, detail: <RailText title="Register" body="Halden Compute registers its node; probes grade it G1." detail="Halden Compute · G1 · US East" /> },
  { key: 'trade', label: 'Trade', at: Date.UTC(2026, 11, 4, 18) / 1000, when: 'until 11:00', detail: <RailText title="Trade" body="A buyer takes an ask; notional and the 6% fee move into escrow." detail="prints 08:03 and 09:30 · $4.805" /> },
  { key: 'deliver', label: 'Deliver', at: START, until: START + HOUR, when: '11:00–12:00', detail: <RailText title="Deliver" body="The gateway routes the holder's calls and meters every dTok." detail="600,000 dTok per lot" /> },
  { key: 'report', label: 'Report', at: START + HOUR, until: START + 2 * HOUR, when: '12:00–13:00', detail: <RailText title="Report" body="Attestors sign the delivery report within the grace hour." detail="grace 60 min" /> },
  { key: 'settle', label: 'Settle', at: START + 2 * HOUR, when: 'from 13:00', detail: <RailText title="Settle" body="Anyone can settle: sellers are paid for what arrived." detail="permissionless" /> },
];
const COMPACT_RAIL: RailStation[] = [
  { key: 'trading', label: 'Trading', at: Date.UTC(2026, 11, 4, 18) / 1000, when: 'until 11:00' },
  { key: 'delivery', label: 'Delivery', at: START, until: START + HOUR },
  { key: 'reports', label: 'Reports', at: START + HOUR, until: START + 2 * HOUR, when: 'by 13:00' },
  { key: 'settlement', label: 'Settlement', at: START + 2 * HOUR, when: 'from 13:00' },
];
const EXIT_RAIL: RailStation[] = [
  { key: 'requested', label: 'Exit requested', at: Date.UTC(2026, 11, 3, 8) / 1000 },
  { key: 'opens', label: 'Window opens', at: Date.UTC(2026, 11, 5, 8) / 1000 },
  { key: 'closes', label: 'Window closes', at: Date.UTC(2026, 11, 5, 12) / 1000, caution: true },
];

function RailText({ title, body, detail }: { title: string; body: string; detail: string }) {
  return (
    <div>
      <p className="type-display text-h3 text-fg">{title}</p>
      <p className="mt-1.5 text-ui">{body}</p>
      <p className="mt-1.5 font-mono text-label text-fg-3">{detail}</p>
    </div>
  );
}

// ── Layout helpers ────────────────────────────────────────────────────────────────────────────────

function Section({ n, label, title, children, dek }: { n: number; label: string; title: string; dek?: ReactNode; children: ReactNode }) {
  const id = `atlas-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  return (
    <section aria-labelledby={id} className="mt-24 first:mt-12">
      <SheetHeader sheet={n} label={label} title={title} id={id} dek={dek} aside="Demo data written into the gallery" />
      <div className="mt-8 space-y-8">{children}</div>
    </section>
  );
}

function Specimen({ title, children, night = false, className }: { title: string; children: ReactNode; night?: boolean; className?: string }) {
  return (
    <div className={cx('min-w-0', night ? cx(NIGHT_PANEL, 'p-5') : cx(PANEL, 'p-5'), className)}>
      <p className="type-label mb-4 text-fg-3">{title}</p>
      {children}
    </div>
  );
}

/** The control recipes on one ground: buttons, a labelled field, a toggle group, a tablist, underlined tabs. */
function Controls() {
  const [win, setWin] = useState('H');
  const [tab, setTab] = useState('Buy');
  const [lang, setLang] = useState('curl');
  const fieldId = useId();
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap gap-2">
        <button type="button" className={buttonClass('primary')}>
          Buy
        </button>
        <button type="button" className={buttonClass('ink')}>
          Sell
        </button>
        <button type="button" className={buttonClass('secondary')}>
          Place ask
        </button>
        <button type="button" className={buttonClass('danger', 'sm')}>
          Cancel
        </button>
        <button type="button" className={buttonClass('primary')} disabled>
          Approve and buy
        </button>
      </div>
      <div className="max-w-xs">
        <label htmlFor={fieldId} className={FIELD_LABEL}>
          Price
        </label>
        <input id={fieldId} className={FIELD_NUMBER} defaultValue="4.805" inputMode="decimal" />
      </div>
      <div>
        <div role="group" aria-label="Window" className={SEGMENT}>
          {['All', 'H', 'D', 'W', 'M', 'Q'].map((w) => (
            <button key={w} type="button" aria-pressed={win === w} className={SEGMENT_ITEM} onClick={() => setWin(w)}>
              {w}
            </button>
          ))}
        </div>
      </div>
      <div className="max-w-md">
        <div role="tablist" aria-label="Ticket" className={cx(SEGMENT, 'w-full')}>
          {['Buy', 'Sell', 'Place ask', 'Place bid'].map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} tabIndex={tab === t ? 0 : -1} className={cx(SEGMENT_ITEM, 'flex-1')} onClick={() => setTab(t)}>
              {t}
            </button>
          ))}
        </div>
      </div>
      <div role="tablist" aria-label="Language" className={TAB_LIST}>
        {['curl', 'OpenAI SDK · JS', 'OpenAI SDK · Python'].map((l) => (
          <button key={l} type="button" role="tab" aria-selected={lang === l} tabIndex={lang === l ? 0 : -1} className={TAB_ITEM} onClick={() => setLang(l)}>
            {l}
          </button>
        ))}
      </div>
    </div>
  );
}

// ── The gallery ───────────────────────────────────────────────────────────────────────────────────

export function AtlasGallery() {
  const [lots, setLots] = useState('2');
  const [rolling, setRolling] = useState(4.805);
  const [range, setRange] = useState('24H');
  useEffect(() => {
    document.title = 'Atlas primitives · development gallery';
  }, []);
  const locView = fitBox({ west: -40, east: 20, north: 62, south: 34 }, 320, 180);
  return (
    <div className="pb-24">
      <div className="mt-6">
        <HeroMap
          providers={PROVIDERS}
          boardRows={BOARD_ROWS.map((r) => r.label)}
          board={<IndexBoard variant="hero" rows={BOARD_ROWS} caption="Official values · hourly" now="10:04 UTC" />}
          caption={
            <>
              <p className="text-fg-2">Chain 31337 · block 969 · 5 Dec 2026 10:04 UTC</p>
              <p>Demo data · providers at the cities in their metadata; approx. where only the hub is known · Mercator</p>
            </>
          }
        >
          <p className="type-label text-fg-3">Exchange of AI · a market for AI compute on Avalanche</p>
          <h1 className="type-display mt-5 text-hero text-fg">Compute from anywhere. Priced in one place.</h1>
          <p className="mt-6 max-w-[27rem] text-lede text-fg-2">GPUs at home and in data centers sell hours of graded throughput against collateral. Buyers pay into escrow and call it with an OpenAI-compatible key.</p>
          <div className="mt-6 flex flex-wrap gap-3">
            <a href="#/markets" className="inline-flex h-13 items-center rounded-md bg-primary px-6 font-semibold text-on-primary">
              Buy compute
            </a>
            <a href="#/provide" className="inline-flex h-13 items-center rounded-md border border-edge bg-surface px-6 font-semibold text-fg">
              Sell capacity
            </a>
          </div>
          <p className="mt-4 text-caption text-fg-3">Local devnet · tUSDC is a test token with no value.</p>
        </HeroMap>
      </div>

      <div className="px-5 md:px-8 lg:px-10 2xl:px-16">
        <div className="mx-auto max-w-page">
        <Section n={1} label="Map" title="Hero map at other widths, the locator and the plain map">
          <div className="grid gap-8 xl:grid-cols-2">
            <Specimen title="Tablet layout, forced (more providers, long names, a Turkiye hub)">
              <HeroMap
                variant="tablet"
                providers={LONG_PROVIDERS}
                boardRows={BOARD_ROWS.map((r) => r.label)}
                board={<IndexBoard variant="compact" rows={BOARD_ROWS.slice(0, 2)} caption="Official values · hourly" />}
                caption="Demo data · Mercator"
              >
                <p className="type-display text-h2 text-fg">Tablet headline</p>
              </HeroMap>
            </Specimen>
            <Specimen title="Phone layout, forced">
              <div className="max-w-[390px] border border-rule">
                <HeroMap
                  variant="phone"
                  providers={PROVIDERS}
                  boardRows={BOARD_ROWS.map((r) => r.label)}
                  board={<IndexBoard variant="compact" rows={BOARD_ROWS} caption="Official values · hourly" now="10:04 UTC" />}
                  caption="Chain 31337 · demo data · Mercator"
                >
                  <p className="type-display text-h1 text-fg">Compute from anywhere.</p>
                </HeroMap>
              </div>
            </Specimen>
          </div>
          <div className="grid gap-8 md:grid-cols-3">
            <Specimen title="Locator: a city">
              <Locator place={parsePlace('RTX 4090, Lisbon', 'Lisbon Homelab', 1)} label="Lisbon Homelab" kind="local" />
            </Specimen>
            <Specimen title="Locator: only the hub, approximate">
              <Locator place={parsePlace('H200 cluster, US East', 'Halden Compute', 0)} label="Halden Compute" />
            </Specimen>
            <Specimen title="Locator: long name, east edge">
              <Locator place={parsePlace('H100 cluster, Ankara', 'Anatolian Sovereign Compute Cooperative', 2)} label="Anatolian Sovereign Compute Cooperative" />
            </Specimen>
            <Specimen title="Locator: no place (illustration)">
              <Locator place={null} label="" />
            </Specimen>
            <Specimen title="DotMap with a plate (LabelPlate)">
              <DotMap width={320} height={180} view={locView} pitch={6} graticule="lines">
                <LabelPlate x={150} y={92} text="Text sits on a plate" style={{ face: 'sans', size: 13, weight: 600 }} plate="var(--color-paper)" />
              </DotMap>
            </Specimen>
          </div>
        </Section>

        <Section n={2} label="Status" title="Status dots, deltas, marks and links">
          <div className="grid gap-8 md:grid-cols-2">
            {[false, true].map((night) => (
              <Specimen key={String(night)} title={night ? 'Night panel' : 'Day page'} night={night}>
                <div className="flex flex-wrap gap-x-6 gap-y-3 text-ui">
                  <StatusDot tone="live" pulse label="Live · block 969" />
                  <StatusDot tone="ink" label="Recorded" />
                  <StatusDot tone="muted" hollow label="Idle" />
                  <StatusDot tone="up" label="Settled" size="md" />
                  <StatusDot tone="down" label="Not answering" />
                  <StatusDot tone="caution" label="82.00% delivered · 18% short" />
                  <StatusDot tone="ink" hollow label="Carried forward" />
                </div>
                <div className="mt-5 flex flex-wrap items-baseline gap-x-6 gap-y-3">
                  <Delta value={0.31} />
                  <Delta value={-0.16} size="md" />
                  <Delta value={0.0004} size="sm" />
                  <Delta value={null} />
                  <Delta value={-1234.5678} digits={1} />
                </div>
                <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3 text-fg">
                  <Arrow />
                  <ExternalMark />
                  <Tri dir="up" className="text-up" />
                  <Tri dir="down" className="text-down" />
                  <Tri dir="flat" className="text-fg-3" />
                  <Mark size={20} />
                  {(['dc', 'local', 'buyer', 'desk', 'lp', 'feed'] as SymbolKind[]).map((k) => (
                    <span key={k} className="inline-flex items-center gap-1.5 text-caption">
                      <Symbol kind={k} live={k === 'dc'} /> {k}
                    </span>
                  ))}
                </div>
                <div className="mt-5 max-w-[11rem] text-ui">
                  <a href="#/index" className="text-fg underline decoration-rule-2 underline-offset-4">
                    <LinkArrow>Read the Compute Price Index methodology</LinkArrow>
                  </a>
                  <p className="mt-2">
                    <a href="#/network" className="text-fg-2">
                      <LinkArrow external>Explorer</LinkArrow>
                    </a>
                  </p>
                </div>
                <p className="mt-5 text-fig-m">
                  <RollingFigure value={price(rolling)} />{' '}
                  <button type="button" className="ml-3 rounded-sm border border-edge px-2 text-caption" onClick={() => setRolling((v) => Math.round((v + 0.013) * 1000) / 1000)}>
                    New print
                  </button>
                </p>
              </Specimen>
            ))}
          </div>
        </Section>

        <Section n={3} label="Figures" title="Stat strips: a lead figure and compact neighbours" dek="One lead cell spans two columns; phones put the lead on its own row, then two per row.">
          <StatStrip lead label="Market figures">
            <Stat label="Notional traded" value="$2,199.06" unit="tUSDC" note="405 lots · 114 trades" />
            <Stat label="Open interest" value="49" unit="lots" note="$1,316.06 in escrow" />
            <Stat label="Series listed" value="33" note="16 open" />
            <Stat label="Providers" value="11" note="9 qualified · 9 data centers · 2 at home" />
            <Stat label="Assurance Fund" value="$49,999.64" unit="tUSDC" />
            <Stat label="Best bid" value={null} missing="no resting bid" />
          </StatStrip>
          <StatStrip lead label="Three cells">
            <Stat label="Official value" value="$4.805" unit="/M dTok" />
            <Stat label="Latest period" value="5 Dec 09:00" />
            <Stat label="This period so far" value="$4.810" />
          </StatStrip>
          <StatStrip label="Four equal cells">
            <Stat label="Deposited" value="$8,000.00" />
            <Stat label="Required" value="$1,204.50" />
            <Stat label="Open notional" value="$12,045.00" />
            <Stat label="Free" value="$6,795.50" />
          </StatStrip>
        </Section>

        <Section n={4} label="Keys" title="Keys decoded like route codes">
          <Specimen title="Series ticker, xl">
            <KeyDecoder ticker="DGT.G1.USE.D2.H.2026-12-05T11" aside={<StatusDot tone="live" label="Trading · primary closes in 55 min" />} />
          </Specimen>
          <div className="grid gap-8 md:grid-cols-2">
            <Specimen title="Index key, md">
              <KeyDecoder ticker="DGT.G2.EUW.D2" size="md" />
            </Specimen>
            <Specimen title="Day series and a slice key">
              <KeyDecoder ticker="DGT.G4.EUW.D0.D.2026-12-02" size="md" />
              <div className="mt-6">
                <KeyDecoder ticker="SLICE.PTU.AZURE-OPENAI" size="md" />
              </div>
            </Specimen>
            <Specimen title="Week, month and quarter windows">
              <div className="space-y-6">
                <KeyDecoder ticker="DGT.G3.TRC.D3.W.2026-W49" size="md" />
                <KeyDecoder ticker="DGT.G1.EUW.D1.M.2026-12" size="md" />
                <KeyDecoder ticker="DGT.G2.USE.D0.Q.2027Q1" size="md" />
              </div>
            </Specimen>
            <Specimen title="KeyText in a narrow cell (wraps only at dots)">
              <div className="w-36 border border-dashed border-rule-2 p-2 text-ui">
                <KeyText text="DGT.G1.USE.D2.H.2026-12-05T11" />
              </div>
              <p className="mt-3 text-ui">
                Inline: the series <KeyText text="DGT.G2.EUW.D2.D.2026-12-06" dots="muted" /> settles tomorrow.
              </p>
            </Specimen>
          </div>
        </Section>

        <Section n={5} label="Time" title="Time rails at real chain times">
          <Specimen title="Full (How it works)" night>
            <TimeRail stations={SERIES_RAIL} now={NOW} timeText={utc} label="Life of one hourly series" />
          </Specimen>
          <div className="grid gap-8 md:grid-cols-2">
            <Specimen title="Compact (series header)">
              <TimeRail variant="compact" stations={COMPACT_RAIL} now={NOW} timeText={hm} label="Phases of series #34" />
            </Specimen>
            <Specimen title="Compact, now near the end">
              <TimeRail variant="compact" stations={COMPACT_RAIL} now={START + 2 * HOUR + 1_500} timeText={hm} label="Phases, settling" />
            </Specimen>
            <Specimen title="Exit, window about to close">
              <TimeRail variant="compact" stations={EXIT_RAIL} now={NOW} timeText={dayHm} label="Your exit" />
            </Specimen>
            <Specimen title="Vertical (phones)">
              <TimeRail variant="vertical" stations={SERIES_RAIL} now={NOW} timeText={utc} label="Life of one hourly series" />
            </Specimen>
          </div>
        </Section>

        <Section n={6} label="Ticket" title="Lots, the summary and the book's parts">
          <div className="grid gap-8 md:grid-cols-2">
            <Specimen title="Lot stepper, summary and notes">
              <LotStepper value={lots} onChange={setLots} min={1} max={6} unitText="of 6" hint="1 lot = 600,000 dTok for 11:00–12:00 UTC" />
              <TicketSummary
                className="mt-5"
                rows={[
                  { label: 'Notional', value: '$5.77', note: '2 × 0.6M dTok × $4.805' },
                  { label: 'Buyer fee 6.00%', value: '$0.35' },
                  { label: 'Total (max cost)', value: '$6.12', strong: true },
                ]}
              />
              <TicketNote className="mt-3">
                <p>Balance $1,841.50 tUSDC · after $1,835.38</p>
                <p>You hold 1 lot of this series</p>
              </TicketNote>
              <div className="mt-6">
                <LotStepper value="abc" onChange={() => undefined} min={1} max={6} unitText="of 6" error="Enter a whole number of lots" />
              </div>
            </Specimen>
            <Specimen title="Book rows with depth bars" night>
              <table className="w-full text-ui">
                <caption className="sr-only">Asks and bids</caption>
                <tbody>
                  {[
                    { side: 'ask' as const, p: 4.83, lots: 3, share: 0.5 },
                    { side: 'ask' as const, p: 4.81, lots: 6, share: 1 },
                    { side: 'ask' as const, p: 4.805, lots: 5, share: 0.83 },
                    { side: 'bid' as const, p: 4.79, lots: 4, share: 0.67 },
                    { side: 'bid' as const, p: 4.77, lots: 6, share: 1 },
                  ].map((r) => (
                    <tr key={`${r.side}${r.p}`} className="border-b border-rule">
                      <td className="relative py-2 pl-2">
                        <DepthBar side={r.side} share={r.share} />
                        <SidePrice side={r.side}>{price(r.p)}</SidePrice>
                      </td>
                      <td className="py-2 text-right text-fg-2">{r.lots} lots</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Specimen>
          </div>
        </Section>

        <Section n={7} label="Charts" title="Charts that answer one question each">
          <div className="grid gap-8 lg:grid-cols-2">
            <Specimen title="HourBars">
              <Figure label="Prints by hour" title="Notional traded per hour" caption="One bar is the tUSDC notional of the prints in one hour of chain time; the outlined bar is the hour in progress." provenance="chain 31337 · block 969 · demo data">
                <HourBars bars={HOURS} now={NOW} valueText={(v) => usd(v)} unit="tUSDC" label="Notional traded per hour" timeText={utc} />
              </Figure>
            </Specimen>
            <Specimen title="DepthChart" night>
              <Figure label="Busiest book now" title="Series #34 depth" caption="Cumulative lots resting at each price: bids from the best bid down, asks from the best ask up." aside={<a href="#/series/34" className="text-caption text-fg-2"><LinkArrow>Open series #34</LinkArrow></a>}>
                <DepthChart bids={[{ price: 4.79, lots: 4 }, { price: 4.785, lots: 2 }, { price: 4.77, lots: 6 }]} asks={[{ price: 4.805, lots: 5 }, { price: 4.81, lots: 6 }, { price: 4.83, lots: 3 }]} unit="$/M dTok" priceText={price} label="Depth of series #34" />
              </Figure>
            </Specimen>
            <Specimen title="DepthChart: one side empty, and nothing resting">
              <DepthChart bids={[]} asks={[{ price: 2.46, lots: 2 }, { price: 2.48, lots: 9 }]} unit="$/M dTok" priceText={price} height={160} />
              <div className="mt-4">
                <DepthChart bids={[]} asks={[]} unit="$/M dTok" priceText={price} height={120} />
              </div>
            </Specimen>
            <Specimen title="StepLine with carried values and gaps">
              <StepLine points={history(48)} unit="$/M dTok" valueText={price} timeText={utc} live label="DGT.G1.USE.D2 official values" />
              <p className="mt-3 text-caption text-fg-2">
                Spark: <StepLine spark points={history(24)} unit="$/M dTok" valueText={price} timeText={utc} />
              </p>
            </Specimen>
          </div>
          <Specimen title="CandleChart" night>
            <CandleChart candles={candles(24, Math.floor(NOW / HOUR) * HOUR - 23 * HOUR, 11)} unit="$/M dTok" reference={{ value: 4.82, label: 'index $4.820' }} ranges={['24H', '3D', '1W']} range={range} onRange={setRange} now={NOW} timeText={utc} valueText={(v) => v.toFixed(3)} label="Hourly prints of DGT.G1.USE.D2" />
          </Specimen>
          <div className="grid gap-8 lg:grid-cols-2">
            <Specimen title="CandleChart: extreme numbers, one candle" night>
              <CandleChart candles={[{ t: Math.floor(NOW / HOUR) * HOUR, o: 1234.5, h: 1300.25, l: 1200, c: 1201.75, v: 1200 }]} unit="$/M dTok" timeText={utc} valueText={(v) => v.toFixed(2)} now={NOW} height={220} />
            </Specimen>
            <Specimen title="CandleChart: no prints" night>
              <CandleChart candles={[]} unit="$/M dTok" timeText={utc} valueText={(v) => v.toFixed(3)} height={220} ranges={['24H', '3D', '1W']} range="3D" />
            </Specimen>
          </div>
        </Section>

        <Section n={8} label="Settlement" title="What one settled series paid">
          <Specimen title="SettlementFlow (Sankey from 880 px of width)">
            <SettlementFlow title="DGT.G4.EUW.D0.D.2026-12-02" buyers={BUYERS} sellers={SELLERS} links={LINKS} moneyText={(v) => usd(v)} />
          </Specimen>
          <div className="grid gap-8 lg:grid-cols-2">
            <Specimen title="With Assurance Fund cover">
              <SettlementFlow title="DGT.G4.EUW.D0.D.2026-12-02" buyers={BUYERS} sellers={COVER_SELLERS} links={LINKS} moneyText={(v) => usd(v)} />
            </Specimen>
            <Specimen title="One seller, all delivered">
              <SettlementFlow title="DGT.G1.USE.D2.H.2026-12-05T09" buyers={[BUYERS[0]!]} sellers={[{ ...SELLERS[0]!, id: 'one' }]} links={[{ buyer: 'atlas', seller: 'one', notional: SELLERS[0]!.notional }]} moneyText={(v) => usd(v)} />
            </Specimen>
          </div>
        </Section>

        <Section n={9} label="Index" title="The index board in its three variants">
          <div className="grid items-start gap-8 lg:grid-cols-[384px_1fr]">
            <IndexBoard variant="hero" rows={BOARD_ROWS} caption="Official values · hourly" now="10:04 UTC" ports={[{ row: 0, side: 'l' }, { row: 1, side: 'r' }]} />
            <div className="space-y-8">
              <IndexBoard variant="compact" rows={BOARD_ROWS.slice(0, 2)} caption="Official values · hourly" now="10:04 UTC" />
              <IndexBoard variant="compact" rows={BOARD_ROWS.slice(0, 3)} caption="Reading chain 31337…" loading />
            </div>
          </div>
          <IndexBoard variant="wide" rows={BOARD_ROWS} caption="Official values with their period, sample and volume" now="10:04 UTC" />
          <div className={cx(INSET, 'p-5 text-caption text-fg-2')}>
            <Provenance>chain 31337 · block 969 · 5 Dec 2026 10:04 UTC · demo data in this gallery</Provenance>
          </div>
        </Section>

        <Section n={10} label="Controls" title="Buttons, fields, segmented controls and tabs" dek="The class recipes of components/atlas/classes.ts; the selected look follows the ARIA state.">
          <div className="grid gap-8 md:grid-cols-2">
            {[false, true].map((night) => (
              <Specimen key={String(night)} title={night ? 'Night panel' : 'Day page'} night={night}>
                <Controls />
              </Specimen>
            ))}
          </div>
        </Section>

        <Section n={11} label="Shell" title="The shared components every page uses" dek="Figures, statuses, form fields, the states of an empty, failed or missing part, code, terms and toasts.">
          <ShellSpecimens />
        </Section>
        </div>
      </div>
    </div>
  );
}
