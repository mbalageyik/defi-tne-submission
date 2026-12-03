/**
 * Slice lifecycle (docs/DESIGN.md §9.6): the eleven states of the main path left to right (a column
 * on phones), the current one highlighted, each with when it was entered, by whom and its note from
 * the SliceTransition log; exits taken below, then the exits still open from the current state.
 */
import { SLICE_STATE_LABELS } from '@tne/sdk';
import { noteText, type SliceTimeline, type TimelineStep } from '../../lib/desk.js';
import { timeCell } from '../../lib/format.js';
import { nameOf } from '../../lib/market.js';
import { StatusChip } from '../StatusChip.js';

const STATUS_WORDS: Readonly<Record<TimelineStep['status'], string>> = {
  done: 'done',
  current: 'current state',
  upcoming: 'not yet',
  skipped: 'not reached',
};

function StepBody({ step, chainId, names }: { readonly step: TimelineStep; readonly chainId: number; readonly names: ReadonlyMap<string, string> }) {
  const note = step.note ? noteText(step.note) : null;
  return (
    <>
      <span className="timeline__label">{step.label}</span>
      {step.at !== undefined ? (
        <span className="timeline__time mono" title={step.transactionHash}>
          {timeCell(step.at)}
        </span>
      ) : (
        <span className="timeline__time faint">{STATUS_WORDS[step.status]}</span>
      )}
      {step.actor ? (
        <span className="timeline__actor faint" title={step.actor}>
          {nameOf(names, chainId, step.actor) ?? `${step.actor.slice(0, 6)}…${step.actor.slice(-4)}`}
        </span>
      ) : null}
      {note ? <span className="timeline__note mono">{note}</span> : null}
    </>
  );
}

export function SliceTimelineView({ timeline, chainId, names }: { readonly timeline: SliceTimeline; readonly chainId: number; readonly names: ReadonlyMap<string, string> }) {
  return (
    <div className="stack">
      <ol className="timeline" aria-label="Lifecycle">
        {timeline.main.map((step, i) => (
          <li key={step.state} className={`timeline__step is-${step.status}`} aria-current={step.status === 'current' ? 'step' : undefined}>
            <span className="timeline__index mono">{String(i + 1).padStart(2, '0')}</span>
            <StepBody step={step} chainId={chainId} names={names} />
          </li>
        ))}
      </ol>
      {timeline.exits.length > 0 ? (
        <ol className="timeline timeline--exits" aria-label="Exits taken">
          {timeline.exits.map((step) => (
            <li key={step.state} className={`timeline__step is-exit is-${step.status}`} aria-current={step.status === 'current' ? 'step' : undefined}>
              <span className="timeline__index mono">exit</span>
              <StepBody step={step} chainId={chainId} names={names} />
            </li>
          ))}
        </ol>
      ) : null}
      {timeline.possibleExits.length > 0 ? (
        <p className="caption row">
          <span>Exits from here:</span>
          {timeline.possibleExits.map((s) => (
            <StatusChip key={s} tone="ghost" variant="dashed" label={SLICE_STATE_LABELS[s as keyof typeof SLICE_STATE_LABELS] ?? `State ${s}`} />
          ))}
        </p>
      ) : null}
    </div>
  );
}
