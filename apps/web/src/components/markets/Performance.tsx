/**
 * What a series delivers, shown where people choose one (docs/DESIGN.md §4.2, §4.3, revision; rules in
 * lib/performance.ts). `PerfCell` is the Markets column: two small meters, speed (the grade's floor, or the
 * gateway's measured speed while the series delivers) and quality (the grade's capability floor).
 * `PerformancePanel` is the series page's "What you get": every guarantee of the grade with what the gateway
 * measured beside it. Meters are drawn for the eye; their words carry the figures (aria-hidden bars).
 */
import { cx, PANEL } from '../atlas/classes.js';
import { NBSP } from '../atlas/tokens.js';
import { StatusDot } from '../atlas/StatusDot.js';
import { contextText, guaranteeOf, qualityShare, speedShare, type Guarantee, type Measured } from '../../lib/performance.js';

function Meter({ share, tone = 'ink' }: { readonly share: number; readonly tone?: 'ink' | 'live' }) {
  return (
    <span aria-hidden="true" className="block h-1 w-16 shrink-0 overflow-hidden rounded-full bg-inset">
      <span className={cx('block h-full rounded-full', tone === 'live' ? 'bg-live-mark' : 'bg-fg')} style={{ width: `${(share * 100).toFixed(1)}%` }} />
    </span>
  );
}

/** The Markets cell: speed and quality, each a meter and its words. */
export function PerfCell({ grade, measured }: { readonly grade: number; readonly measured?: Measured | undefined }) {
  const g = guaranteeOf(grade);
  if (!g) return null;
  const live = measured?.speed != null;
  const speed = live ? measured!.speed! : g.speed;
  return (
    <span className="flex min-w-0 flex-col gap-1.5" title={`Guaranteed: at least ${g.speed} tok/s, first token within ${g.firstToken} s, capability index at least ${g.quality}${live ? `. Measured now: ${Math.round(speed)} tok/s` : ''}`}>
      <span className="flex items-center gap-2 whitespace-nowrap text-caption">
        <Meter share={speedShare(speed)} tone={live ? 'live' : 'ink'} />
        <span className="text-fg">{live ? `${Math.round(speed)} tok/s` : `min${NBSP}${g.speed} tok/s`}</span>
        {live ? <span className="text-fg-3">measured</span> : null}
      </span>
      <span className="flex items-center gap-2 whitespace-nowrap text-caption">
        <Meter share={qualityShare(g.quality)} />
        <span className="text-fg-2">{`quality${NBSP}${g.quality}+`}</span>
      </span>
    </span>
  );
}

interface Row {
  readonly label: string;
  readonly guaranteed: string;
  readonly measured?: string | undefined;
  readonly share?: number;
  readonly what: string;
}

export function performanceRows(g: Guarantee, m: Measured | undefined): Row[] {
  return [
    {
      label: 'Speed',
      guaranteed: `at least ${g.speed} tok/s`,
      measured: m?.speed != null ? `${Math.round(m.speed)} tok/s` : undefined,
      share: speedShare(m?.speed ?? g.speed),
      what: 'output tokens a second, median of each hour',
    },
    { label: 'First token', guaranteed: `within ${g.firstToken} s`, what: 'time to the first token, 95th percentile' },
    { label: 'Quality', guaranteed: `capability index ${g.quality}+`, share: qualityShare(g.quality), what: 'the model behind the endpoint scores at least this on the grade suite' },
    { label: 'Tool calls', guaranteed: `${g.toolCalls}% valid JSON`, what: 'function calls that parse' },
    { label: 'Context', guaranteed: `${contextText(g.context)} tokens`, what: 'prompt length served at the same price' },
    {
      label: 'Availability',
      guaranteed: `${g.availability}%`,
      measured: m?.availability != null ? `${m.availability.toFixed(1)}%` : undefined,
      what: 'probes answered over 30 days',
    },
  ];
}

/** "What you get" on the series page: every guarantee of the grade, with the gateway's measurement while it delivers. */
export function PerformancePanel({ grade, gradeName, measured, delivering }: { readonly grade: number; readonly gradeName: string; readonly measured?: Measured | undefined; readonly delivering: boolean }) {
  const g = guaranteeOf(grade);
  if (!g) return null;
  const rows = performanceRows(g, measured);
  return (
    <section aria-label="What you get" className={cx(PANEL, 'min-w-0 p-5 sm:p-6')}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 className="type-display text-h3 text-fg">What you get</h2>
        <p className="text-caption text-fg-3">
          {`${gradeName} guarantees: every seller is qualified against them, and a shortfall is paid back with an imbalance payment`}
        </p>
      </div>
      <dl className="mt-4 grid min-w-0 gap-x-8 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
        {rows.map((r) => (
          <div key={r.label} className="min-w-0 border-t border-rule pt-3">
            <dt className="text-caption text-fg-3">{r.label}</dt>
            <dd className="mt-1">
              <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                {r.share !== undefined ? <Meter share={r.share} tone={r.measured ? 'live' : 'ink'} /> : null}
                <span className="text-ui font-semibold text-fg">{r.guaranteed}</span>
              </span>
              {r.measured ? (
                <span className="mt-1 flex items-center gap-1.5 text-caption">
                  <StatusDot tone="live" label={<span className="text-fg">{`measured now ${r.measured}`}</span>} />
                </span>
              ) : null}
              <span className="mt-1 block text-caption text-fg-3">{r.what}</span>
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 text-caption text-fg-3">
        {measured
          ? `Measured: the metering gateway's latest probes of ${measured.sellers === 1 ? 'the 1 seller' : `the ${measured.sellers} sellers`} of this series.`
          : delivering
            ? 'No gateway measurement here: the gateway runs with the local stack.'
            : 'The gateway measures the sellers once delivery starts.'}
      </p>
    </section>
  );
}
