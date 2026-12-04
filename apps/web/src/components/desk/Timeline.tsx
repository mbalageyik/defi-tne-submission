/**
 * The lifecycle of a slice as a route line (docs/DESIGN.md §4.8): the eleven states of the main path as
 * stations, left to right from 1024 px and stacked below it, the part travelled in ink and the part ahead
 * dashed in the control-edge colour (the part an exit skipped dotted, also in the control edge: 3:1, and
 * told apart from the part ahead by its pattern and its words). Each station says when
 * the slice entered it (block time, linked to the explorer where the network has one), who moved it and
 * its note (a reason code). The current station is marked; while the slice is still in flight it is the
 * live "now" of the route (never on the Demo snapshot). The exits taken follow as a list, then the exits
 * still open from here. One element tree for every width: the layout is CSS only.
 */
import { explorerUrl, SLICE_STATE_LABELS } from '@tne/sdk';
import { noteText, type SliceTimeline, type TimelineStep } from '../../lib/desk.js';
import { timeCell } from '../../lib/format.js';
import { cx } from '../atlas/classes.js';
import { ExternalMark } from '../atlas/icons.js';
import { StatusDot } from '../atlas/StatusDot.js';
import { Who } from './SliceTable.js';
import { sliceStatus } from './status.js';

const STATUS_WORDS: Readonly<Record<TimelineStep['status'], string>> = {
  done: 'done',
  current: 'current state',
  upcoming: 'not yet',
  skipped: 'not reached',
};

const stateLabel = (state: number): string => SLICE_STATE_LABELS[state as keyof typeof SLICE_STATE_LABELS] ?? `State ${state}`;

/** The segment from a station to the next: vertical below 1024 px, horizontal from it. */
const SEGMENT = {
  travelled: 'left-[6px] top-[17px] bottom-0 w-[3px] bg-fg lg:left-[15px] lg:right-0 lg:top-[6px] lg:bottom-auto lg:h-[3px] lg:w-auto',
  ahead: 'left-[6.5px] top-[17px] bottom-0 border-l-2 border-dashed border-edge lg:left-[15px] lg:right-0 lg:top-[6.5px] lg:bottom-auto lg:border-l-0 lg:border-t-2',
  skipped: 'left-[6.5px] top-[17px] bottom-0 border-l-2 border-dotted border-edge lg:left-[15px] lg:right-0 lg:top-[6.5px] lg:bottom-auto lg:border-l-0 lg:border-t-2',
} as const;

/** When the step was entered: its block time, a link to the transaction where there is an explorer. */
function When({ step, chainId, explorer }: { readonly step: TimelineStep; readonly chainId: number; readonly explorer: string | null | undefined }) {
  if (step.at === undefined) return <p className="text-caption text-fg-3">{STATUS_WORDS[step.status]}</p>;
  const time = timeCell(step.at);
  const href = step.transactionHash ? explorerUrl(chainId, 'tx', step.transactionHash, explorer ?? undefined) : null;
  return (
    <p className="font-mono text-label tracking-normal text-fg-3">
      {href ? (
        <a href={href} target="_blank" rel="noreferrer" className="text-fg-2 underline decoration-rule-2 underline-offset-4 hover:text-fg hover:decoration-fg" title={step.transactionHash}>
          <span className="whitespace-nowrap">
            {time}
            <ExternalMark className="ml-0.5 align-[-0.125em]" />
          </span>
        </a>
      ) : (
        <span title={step.transactionHash}>{time}</span>
      )}
    </p>
  );
}

function StepDetail({ step, chainId, names }: { readonly step: TimelineStep; readonly chainId: number; readonly names: ReadonlyMap<string, string> }) {
  const note = step.note ? noteText(step.note) : null;
  return (
    <>
      {step.actor ? (
        <p className="mt-0.5 text-balance text-caption text-fg-2">
          <Who address={step.actor} names={names} chainId={chainId} />
        </p>
      ) : null}
      {note ? <p className="mt-0.5 break-code font-mono text-label tracking-normal text-fg-2">{note}</p> : null}
    </>
  );
}

function Station({
  step,
  next,
  chainId,
  names,
  explorer,
  live,
}: {
  readonly step: TimelineStep;
  readonly next: TimelineStep | undefined;
  readonly chainId: number;
  readonly names: ReadonlyMap<string, string>;
  readonly explorer: string | null | undefined;
  readonly live: boolean;
}) {
  const segment = next === undefined ? null : next.status === 'done' || next.status === 'current' ? 'travelled' : next.status === 'skipped' ? 'skipped' : 'ahead';
  const current = step.status === 'current';
  const ring =
    step.status === 'done'
      ? 'border-[3px] border-fg bg-fg'
      : current
        ? cx('border-[3px] bg-surface', live ? 'border-live-mark' : 'border-fg')
        : step.status === 'upcoming'
          ? 'border-2 border-edge bg-ground'
          : 'border-2 border-dotted border-edge bg-ground';
  // from 1024 px each station is an eleventh of the sheet: a 6 px gap leaves room for a name's last two words
  return (
    <li aria-current={current ? 'step' : undefined} className="relative min-w-0 pb-5 pl-9 last:pb-0 lg:pb-0 lg:pl-0 lg:pr-1.5 lg:pt-8">
      {segment ? <span aria-hidden="true" className={cx('absolute', SEGMENT[segment])} /> : null}
      <span aria-hidden="true" className={cx('absolute left-0 top-0.5 inline-flex size-[15px] items-center justify-center rounded-full lg:top-0', ring)}>
        {current ? <span className={cx('size-[5px] rounded-full', live ? 'bg-live-mark' : 'bg-fg')} /> : null}
      </span>
      <p className={cx('text-ui', step.status === 'done' || current ? 'font-semibold text-fg' : step.status === 'upcoming' ? 'font-medium text-fg-2' : 'font-medium text-fg-3')}>
        {step.label}
        {current ? <span className="sr-only"> (current state)</span> : null}
      </p>
      <When step={step} chainId={chainId} explorer={explorer} />
      <StepDetail step={step} chainId={chainId} names={names} />
    </li>
  );
}

export function SliceTimelineView({
  timeline,
  chainId,
  names,
  explorer,
  live = false,
}: {
  readonly timeline: SliceTimeline;
  readonly chainId: number;
  readonly names: ReadonlyMap<string, string>;
  /** The network's explorer, for links to each transition's transaction. */
  readonly explorer?: string | null | undefined;
  /** Mark the current station as the live now of the route (a slice in flight on a live network). */
  readonly live?: boolean | undefined;
}) {
  const { main, exits, possibleExits } = timeline;
  return (
    <div className="min-w-0">
      <ol aria-label="Lifecycle" className="grid min-w-0 grid-cols-1 lg:grid-cols-11">
        {main.map((step, i) => (
          <Station key={step.state} step={step} next={main[i + 1]} chainId={chainId} names={names} explorer={explorer} live={live} />
        ))}
      </ol>
      {exits.length > 0 ? (
        <div className="mt-8 border-t border-rule pt-4">
          <p className="type-label text-fg-3" aria-hidden="true">
            Exits taken
          </p>
          <ol aria-label="Exits taken" className="mt-3 flex flex-col gap-3">
            {exits.map((step) => {
              const s = sliceStatus(step.state);
              return (
                <li key={step.state} aria-current={step.status === 'current' ? 'step' : undefined} className="grid min-w-0 gap-x-4 gap-y-0.5 sm:grid-cols-[minmax(10rem,auto)_1fr]">
                  <span className="text-ui font-semibold">
                    <StatusDot tone={s.tone} hollow={s.hollow} label={step.label} title={s.title} size="md" />
                    {step.status === 'current' ? <span className="sr-only"> (current state)</span> : null}
                  </span>
                  <div className="min-w-0">
                    {step.from !== undefined ? <p className="text-caption text-fg-2">from {stateLabel(step.from)}</p> : null}
                    <When step={step} chainId={chainId} explorer={explorer} />
                    <StepDetail step={step} chainId={chainId} names={names} />
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      ) : null}
      {possibleExits.length > 0 ? (
        <p className="mt-6 text-caption text-fg-2">
          <span className="text-fg-3">Exits from here: </span>
          {possibleExits.map(stateLabel).join(' · ')}
        </p>
      ) : null}
    </div>
  );
}
