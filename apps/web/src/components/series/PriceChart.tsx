/**
 * The price chart of a series page (docs/DESIGN.md §4.3), a night instrument panel: hourly candles of
 * the prints of the series' index key (every series of the key, lib/candles.ts), the key's official
 * index value as the dashed reference line, a range only when it adds candles, and a caption that says
 * what one candle is. Nothing is invented: a key without prints says so.
 */
import { useId, useMemo, useState } from 'react';
import { formatDTok, keyLabel } from '@tne/sdk';
import { candlesInRange, hourlyCandles, offeredRanges, rangeHours, rangeWords, useKeyPrints, type CandleRange } from '../../lib/candles.js';
import { countText, priceText, provenanceText, timeCell } from '../../lib/format.js';
import type { SeriesDetail } from '../../lib/market.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { CandleChart } from '../atlas/CandleChart.js';
import { cx, NIGHT_PANEL } from '../atlas/classes.js';
import { Provenance } from '../atlas/Figure.js';
import { Chevron } from '../atlas/icons.js';
import { ErrorState, Loading } from '../States.js';
import { captionText } from './caption.js';

const HEIGHT = 300;

const value = (v: number): string => v.toFixed(3);
const time = (t: number): string => `${timeCell(BigInt(t))} UTC`;
const volume = (v: number): string => formatDTok(BigInt(Math.round(v)), { compact: true });

export interface PriceChartProps {
  readonly protocol: DeployedProtocol;
  readonly detail: SeriesDetail;
  /** Chain time now (unix seconds). */
  readonly now: bigint;
  readonly className?: string | undefined;
}

export function PriceChart({ protocol, detail, now, className }: PriceChartProps) {
  const titleId = useId();
  const key = keyLabel(detail.series.grade, detail.series.region, detail.series.dataClass);
  const prints = useKeyPrints(protocol, detail.series.indexKey);
  const [picked, setPicked] = useState<CandleRange | undefined>(undefined);
  const nowN = Number(now);
  const all = useMemo(() => (prints.data ? hourlyCandles(prints.data.prints, prints.data.periodLength) : []), [prints.data]);
  const ranges = useMemo(() => offeredRanges(all, nowN), [all, nowN]);
  const range = picked !== undefined && ranges.includes(picked) ? picked : ranges[0];
  const candles = useMemo(() => (range ? candlesInRange(all, nowN, rangeHours(range)) : []), [all, nowN, range]);
  const ref = detail.reference && detail.reference.price > 0n ? detail.reference : undefined;
  const reference = ref ? { value: Number(ref.price) / 1_000_000, label: `${ref.source === 'index' ? 'index' : 'reference'} ${priceText(ref.price)}` } : undefined;
  const shownPrints = useMemo(() => {
    if (!prints.data || !range) return 0;
    const from = BigInt(Math.floor(nowN / 3_600) * 3_600 - (rangeHours(range) - 1) * 3_600);
    return prints.data.prints.filter((p) => p.period * prints.data!.periodLength >= from).length;
  }, [prints.data, range, nowN]);

  let body;
  if (prints.isError) body = <ErrorState label="Could not read the prints" error={prints.error} onRetry={() => void prints.refetch()} />;
  else if (!prints.data) body = <Loading chainId={protocol.chainId} />;
  else {
    body = (
      <CandleChart
        candles={candles}
        unit="$/M dTok"
        reference={reference}
        ranges={ranges}
        range={range}
        onRange={(r) => setPicked(r as CandleRange)}
        height={HEIGHT}
        now={nowN}
        timeText={time}
        valueText={value}
        volumeText={volume}
        emptyText={all.length === 0 ? 'No prints of this key yet' : 'No prints in the last week'}
        label={`Hourly prints of ${key}`}
      />
    );
  }

  return (
    <section aria-labelledby={titleId} className={cx(NIGHT_PANEL, 'min-w-0 p-4 sm:p-5', className)}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h2 id={titleId} className="text-ui font-semibold text-fg">
            Price chart
          </h2>
          <p className="mt-0.5 text-caption text-fg-3">hourly prints of every series of this grade and hub</p>
        </div>
        {range ? <p className="text-caption text-fg-3">{rangeWords(range)}, chain time</p> : null}
      </div>
      <div className="mt-4 min-w-0" style={prints.data || prints.isError ? undefined : { minHeight: HEIGHT }}>
        {body}
      </div>
      <details className="group mt-3 max-w-prose text-caption text-fg-2">
        <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 text-fg-3 hover:text-fg [&::-webkit-details-marker]:hidden">
          How to read this chart
          <Chevron className="shrink-0 transition-transform duration-200 ease-atlas group-open:rotate-180" />
        </summary>
        <p className="mt-2">
        One candle per hour: the first, highest, lowest and last price the index recorded for {key} in that hour, across every series of the key; hollow when it
        closed at or above its open, filled when below. Bars: dTok printed.
        {ref ? (ref.source === 'index' ? " Dashed line: the key's official index value." : ' Dashed line: the reference price governance set until the key has an index value.') : ''}
        </p>
      </details>
      {prints.data ? (
        <Provenance className="mt-3">
          {captionText(
            provenanceText({
              chainId: protocol.chainId,
              block: prints.data.head.number,
              n: [shownPrints, shownPrints === 1 ? 'print' : 'prints'],
              extra: [`${countText(candles.length)} ${candles.length === 1 ? 'hour' : 'hours'}`, 'prices $/M dTok'],
            }),
          )}
        </Provenance>
      ) : null}
    </section>
  );
}
