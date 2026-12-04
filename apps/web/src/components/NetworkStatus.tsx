/**
 * The network's status on one line (docs/DESIGN.md §3.2), for the chain strip, the phone menu and the
 * footer: a StatusDot with its word, then the words. Live (the signal colour, fading in and out) while the
 * chain's head is read; "Recorded" in ink on the Demo snapshot, where nothing moves; "RPC not answering"
 * in the down colour when the RPC fails; "Reading chain {id}…" until the first head arrives (exact words:
 * the snapshot recorder and the e2e helpers wait for them to go). Time is the chain's (`useHead().data.now`),
 * never the browser's.
 *
 * `strip` leaves out the network's name (the selector beside it shows it) and below 1280 px shows the short
 * form ("block 969 · 10:04 UTC") with the full sentence as its title; `menu` and `footer` always show the
 * full sentence.
 */
import { useHead } from '../lib/chainQueries.js';
import { networkInfo, rpcUrlOf } from '../lib/chains.js';
import { clockText, countText, timeText } from '../lib/format.js';
import { useProtocol } from '../lib/protocol.js';
import { useGatewayStatus, useKeeperService, type ServiceState } from '../lib/services.js';
import { isSnapshotChain } from '../lib/snapshot.js';
import { cx } from './atlas/classes.js';
import { StatusDot, type StatusTone } from './atlas/StatusDot.js';
import { NBSP } from './atlas/basics.js';

export type NetworkStatusVariant = 'strip' | 'footer' | 'menu';

export type NetworkState = 'reading' | 'live' | 'recorded' | 'down';

export interface NetworkStatusInput {
  readonly chainId: number;
  /** The network's name ("Local devnet", "Avalanche Fuji", "Demo snapshot"). */
  readonly name: string;
  readonly snapshot: boolean;
  /** The latest head: its number and the chain time it gives (unix seconds). */
  readonly head?: { readonly number: bigint; readonly now: bigint } | undefined;
  /** The last read of the head failed. */
  readonly headError: boolean;
  readonly rpcUrl?: string | undefined;
  readonly gateway: ServiceState;
  readonly keeper: ServiceState;
  /** False when the network has no market deployment. */
  readonly deployed: boolean;
}

export interface NetworkStatusText {
  readonly state: NetworkState;
  /** The StatusDot's word ("Live", "Recorded", "RPC not answering"), or the whole sentence while reading. */
  readonly word: string;
  /** The words after the dot, with the network's name: the menu's and the footer's line. */
  readonly full: string;
  /** The same words as parts (`full` is them joined by " · "), so a line can break only between them. */
  readonly parts: readonly string[];
  /** The words after the dot without the name (the strip from 1280 px, where the selector names the network). */
  readonly strip: string;
  /** The strip's short form below 1280 px: "block 969 · 10:04 UTC". */
  readonly short: string;
  /** The whole sentence, dot word included (the strip's title). */
  readonly sentence: string;
}

const SEP = ' · ';

const serviceWord = (name: string, state: ServiceState): string | null =>
  state === 'up' ? `${name} up` : state === 'down' ? `${name} not answering` : null;

/** What NetworkStatus says, from what it read (exported for tests). */
export function networkStatusText(input: NetworkStatusInput): NetworkStatusText {
  const { chainId, name } = input;
  if (input.headError && !input.snapshot) {
    const word = 'RPC not answering';
    const tail = [`chain ${chainId}`, ...(input.rpcUrl ? [input.rpcUrl] : [])];
    return {
      state: 'down',
      word,
      full: [name, ...tail].join(SEP),
      parts: [name, ...tail],
      strip: tail.join(SEP),
      short: `chain ${chainId}`,
      sentence: [word, name, ...tail].join(SEP),
    };
  }
  if (input.headError && !input.head) {
    // The Demo snapshot replays recorded reads: a head it lacks is missing from the recording, not a dead RPC.
    const word = 'Head not recorded';
    return { state: 'down', word, full: `${name} · the chain head is not in the recording`, parts: [name, 'the chain head is not in the recording'], strip: 'the chain head is not in the recording', short: 'not in the recording', sentence: `${word} · ${name}` };
  }
  if (!input.head) {
    const reading = `Reading chain ${chainId}…`;
    return { state: 'reading', word: reading, full: '', parts: [], strip: '', short: '', sentence: reading };
  }
  const block = `block ${countText(input.head.number)}`;
  const time = `chain time ${timeText(input.head.now)}`;
  if (input.snapshot) {
    // The snapshot's own chain id is internal; its block is the recorded one.
    const tail = [block, time];
    return {
      state: 'recorded',
      word: 'Recorded',
      full: [name, ...tail].join(SEP),
      parts: [name, ...tail],
      strip: tail.join(SEP),
      short: `${block}${SEP}${clockText(input.head.now)}`,
      sentence: ['Recorded', name, ...tail].join(SEP),
    };
  }
  const extra = [input.deployed ? null : 'no market deployed', serviceWord('gateway', input.gateway), serviceWord('keeper', input.keeper)].filter(
    (x): x is string => x !== null,
  );
  const tail = [`chain ${chainId}`, block, time, ...extra];
  return {
    state: 'live',
    word: 'Live',
    full: [name, ...tail].join(SEP),
    parts: [name, ...tail],
    strip: tail.join(SEP),
    short: `${block}${SEP}${clockText(input.head.now)}`,
    sentence: ['Live', name, ...tail].join(SEP),
  };
}

const TONE: Readonly<Record<NetworkState, StatusTone>> = { reading: 'muted', live: 'live', recorded: 'ink', down: 'down' };

export interface NetworkStatusProps {
  readonly chainId: number;
  readonly variant?: NetworkStatusVariant | undefined;
  readonly className?: string | undefined;
}

export function NetworkStatus({ chainId, variant = 'strip', className }: NetworkStatusProps) {
  const head = useHead(chainId);
  const protocol = useProtocol();
  const gateway = useGatewayStatus(chainId);
  const keeper = useKeeperService(chainId);
  const snapshot = isSnapshotChain(chainId);
  const t = networkStatusText({
    chainId,
    name: networkInfo(chainId).name,
    snapshot,
    head: head.data ? { number: head.data.number, now: head.data.now } : undefined,
    headError: head.isError,
    rpcUrl: rpcUrlOf(chainId),
    gateway: gateway.state,
    keeper: keeper.state,
    deployed: protocol.chainId !== chainId || protocol.status === 'deployed',
  });
  const dot = <StatusDot tone={TONE[t.state]} hollow={t.state === 'reading'} blink={t.state === 'live'} label={t.word} />;
  if (t.state === 'reading') {
    return <span className={cx('inline-flex min-w-0 items-center text-caption text-fg-2', className)}>{dot}</span>;
  }
  if (variant === 'strip') {
    return (
      <span className={cx('inline-flex min-w-0 items-center gap-1.5 text-caption text-fg-2', className)} title={t.sentence}>
        {dot}
        <span aria-hidden="true" className="text-fg-3">
          ·
        </span>
        <span className="min-w-0 xl:hidden">{t.short}</span>
        <span className="hidden min-w-0 xl:inline">{t.strip}</span>
      </span>
    );
  }
  return (
    <span className={cx('inline min-w-0 text-caption text-fg-2', className)}>
      {dot}
      <span aria-hidden="true" className="px-1.5 text-fg-3">
        ·
      </span>
      <span className="break-words">{gluedLine(t.parts)}</span>
    </span>
  );
}

/**
 * The parts joined for running text (docs/DESIGN.md §6.5): each " · " is glued to the part before it
 * with a no-break space, so a line never starts with the dot, and a short part ("chain time 5 Dec 2026
 * 10:04 UTC", "gateway up") never breaks inside; a long one (an RPC address) still wraps (exported for
 * tests).
 */
export function gluedLine(parts: readonly string[]): string {
  return parts.map((p, i) => `${p.length <= 32 && !p.includes('/') ? p.replace(/ /g, NBSP) : p}${i < parts.length - 1 ? `${NBSP}·` : ''}`).join(' ');
}
