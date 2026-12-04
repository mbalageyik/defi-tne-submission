/**
 * The Overview's first screen (docs/DESIGN.md §4.1): the headline column over the north-west of the
 * North Atlantic, every registered provider at the city of its metadata, their prints flowing into the
 * Compute Price Index board (a map inset on the graticule). Live only where the data says so: a flow
 * moves when its provider printed in the current index period or delivers now, never on the Demo
 * snapshot or with a stale head. The map's land draws at once; providers and the board follow the reads.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { isLocalChain } from '@tne/sdk';
import { useHead, useLiveness, type Liveness } from '../../lib/chainQueries.js';
import { useChainNow } from '../../lib/clock.js';
import { clockText, countText, priceText, timeText } from '../../lib/format.js';
import { GLOSSARY, type GlossaryKey } from '../../lib/glossary.js';
import { OVERVIEW_KEYS } from '../../lib/market.js';
import { boardRows, deliveringSellers, keyLabels, latestKeyBySeller, loadingRows, mapProviders, providersSignature } from '../../lib/overview.js';
import { useGatewayProviders } from '../../lib/gatewayQueries.js';
import { useProtocol, type DeployedProtocol } from '../../lib/protocol.js';
import { useIndexTiles, useMarket, useNames, useProviders } from '../../lib/queries.js';
import { useGatewayStatus } from '../../lib/services.js';
import { isSnapshotChain } from '../../lib/snapshot.js';
import { cx } from '../atlas/classes.js';
import { HeroMap, type HeroMapProps, type MapProvider } from '../atlas/HeroMap.js';
import { Arrow, Chevron, LinkArrow } from '../atlas/icons.js';
import { IndexBoard } from '../atlas/IndexBoard.js';
import { NBSP } from '../atlas/tokens.js';
import { useReducedMotion } from '../atlas/useReducedMotion.js';
import { ProtocolGate } from '../ProtocolGate.js';
import { ErrorState } from '../States.js';
import { Parts } from './Parts.js';
import { usePeriodPrints, useTrades } from './queries.js';

const HEADLINE = ['Compute from anywhere.', 'Priced in one place.'] as const;

/**
 * The width of the column under the headline: narrow from 1280 px, where it sits on the map beside the
 * board (the board needs the Atlantic between the column and EU West, and a gutter for the flows).
 */
const COLUMN = 'max-w-[34rem] xl:max-w-[22rem] 2xl:max-w-[24rem]';
/** The network note and the terms: under the headline column, and from 1280 px a row under the map. */
const NOTES = 'max-w-[34rem]';
const TERMS: readonly GlossaryKey[] = ['dgt', 'dtok', 'lot', 'imbalance'];
/** The sentence under the ways in: what this network is and how to act on it. */
export function networkNote(chainId: number): string {
  if (isSnapshotChain(chainId)) return 'Demo snapshot: a read-only recording of a local run. View it as a demo account from the header or the table at the end of this page.';
  if (isLocalChain(chainId)) return 'Local devnet: no wallet needed, act as a demo account from the header or the table at the end of this page.';
  return 'Test network: connect a browser wallet; every balance is a test token with no value.';
}

/** The headline reveals word by word once per page load, and only when motion is allowed. */
let revealed = false;

function Headline() {
  const reduced = useReducedMotion();
  const [animate] = useState(() => !revealed);
  // set after the first commit, so a render that React repeats (StrictMode) still sees the first load
  useEffect(() => {
    revealed = true;
  }, []);
  let word = 0;
  const words = (list: readonly string[], last: boolean) =>
    list.map((w, i) => {
      const delay = word++ * 60;
      return (
        <span key={i}>
          <span className={cx('inline-block', animate && !reduced && 'motion-safe:animate-rise')} style={animate && !reduced ? { animationDelay: `${delay}ms` } : undefined}>
            {w}
          </span>
          {i < list.length - 1 || !last ? ' ' : ''}
        </span>
      );
    });
  return (
    <h1 className="type-display mt-5 max-w-[14ch] text-hero text-fg md:max-w-none">
      {HEADLINE.map((line, l) => {
        // the last two words of a line stay together, so a line never ends on one word alone (DESIGN §6.5);
        // below 360 px "from anywhere." is wider than the column and the line breaks where it must
        const all = line.split(' ');
        return (
          <span key={line} className="block">
            {words(all.slice(0, -2), false)}
            <span className="min-[22.5rem]:whitespace-nowrap">{words(all.slice(-2), true)}</span>
            {l === HEADLINE.length - 1 ? '' : ' '}
          </span>
        );
      })}
    </h1>
  );
}

/**
 * The page's words, one closed line that opens to their meanings (the content stays in the DOM). From
 * 1280 px it sits under the map, so opening it never moves the map, the board or the flows.
 */
function Terms() {
  return (
    <details className={cx('group relative mt-5 w-full', NOTES)}>
      <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-0.5 border-y border-rule py-2 text-ui text-fg [&::-webkit-details-marker]:hidden">
        <span className="font-medium">{TERMS.map((k) => GLOSSARY[k].term).join(' · ')}</span>
        <span className="ml-auto inline-flex items-center gap-2 whitespace-nowrap text-caption text-fg-3">
          Terms on this page
          <Chevron className="transition-transform duration-200 ease-atlas group-open:rotate-180" />
        </span>
      </summary>
      <dl aria-label="Terms on this page" className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
        {TERMS.map((k) => (
          <div key={k} className="min-w-0 border-b border-rule py-3">
            <dt className="type-label text-fg">{GLOSSARY[k].term}</dt>
            <dd className="mt-1 max-w-none text-caption text-fg-2">{GLOSSARY[k].text}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

/** What the two ways in say under their names, read from the chain (each part only when it was read). */
export interface WaysIn {
  /** The lowest official value among the DGT keys ($/M dTok, base units). */
  readonly from: bigint | null;
  /** Series that still trade. */
  readonly open: number | null;
}

/** The line under Buy compute: "from $0.619 /M dTok" (the lowest official value), else "20 series open", else what buying is. */
export function buyNote(w: WaysIn | undefined): string {
  if (w?.from != null) return `from ${priceText(w.from)} /M dTok`;
  if (w?.open != null) return `${countText(w.open)} series open`;
  return 'graded hours in escrow';
}

const TILE =
  'group flex min-h-16 min-w-0 flex-col justify-center gap-0.5 rounded-md px-4 py-3 no-underline transition-colors duration-150 ease-atlas hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus';

/** The headline column: kicker, headline, lede, then the two ways in as a pair of tiles and the index link. */
function HeadlineColumn({ ways }: { readonly ways?: WaysIn | undefined }) {
  return (
    <>
      <p className="type-label text-fg-3">Exchange of AI · a market for AI compute on Avalanche</p>
      <Headline />
      <p className={cx('mt-6 text-lede text-pretty text-fg-2', COLUMN)}>
        Data centers and home GPUs in US East, EU West and {'T\u00fcrkiye'} sell graded hours against collateral. Buyers call it like OpenAI.
      </p>
      <div className={cx('mt-6 flex w-full max-w-[30rem] flex-col gap-2.5', COLUMN)}>
        <div role="group" aria-label="Ways in" className="grid min-w-0 grid-cols-2 gap-2">
          <Link to="/markets" aria-describedby="hero-buy-note" className={cx(TILE, 'bg-primary text-on-primary hover:bg-primary-hover')}>
            <span className="flex items-center justify-between gap-2 text-lede font-semibold">
              Buy compute
              <Arrow className="shrink-0 transition-transform duration-150 ease-atlas group-hover:translate-x-0.5" />
            </span>
            <span id="hero-buy-note" className="truncate text-caption opacity-90">
              {buyNote(ways)}
            </span>
          </Link>
          <Link to="/provide" aria-describedby="hero-sell-note" className={cx(TILE, 'border border-edge bg-surface text-fg hover:border-fg')}>
            <span className="flex items-center justify-between gap-2 text-lede font-semibold">
              Sell capacity
              <Arrow className="shrink-0 text-fg-3 transition-transform duration-150 ease-atlas group-hover:translate-x-0.5 group-hover:text-fg" />
            </span>
            <span id="hero-sell-note" className="truncate text-caption text-fg-3">
              GPU or data center
            </span>
          </Link>
        </div>
        <Link
          to="/index"
          className="inline-flex min-h-11 w-fit items-center px-1 text-ui font-medium text-fg underline decoration-rule-2 underline-offset-4 hover:decoration-fg xl:min-h-10 xl:pointer-coarse:min-h-11"
        >
          <LinkArrow>Read the index</LinkArrow>
        </Link>
      </div>
    </>
  );
}

/** The network note, then the terms right after it (one closed line). */
function Notes({ chainId }: { readonly chainId: number }) {
  return (
    <>
      <p className={cx('mt-3 text-caption text-fg-3', NOTES)}>{networkNote(chainId)}</p>
      <Terms />
    </>
  );
}

/** The edition line of the map, in corner brackets: the network and the block, then how places are found. */
function caption(first: string) {
  return (
    <>
      <p className="max-w-none text-fg-2">
        <Parts text={first} />
      </p>
      <p className="max-w-none">
        <Parts text="Cities from the providers' metadata; approx. where only the hub is known · Mercator" />
      </p>
    </>
  );
}

const BOARD_KEYS = OVERVIEW_KEYS.map((k) => ({ label: k.label, kind: k.kind }));
const BOARD_LABELS = OVERVIEW_KEYS.map((k) => k.label);

/** Why the hero has no market to show. */
type Without = { readonly why: 'not-deployed' } | Exclude<Liveness, { readonly state: 'ok' }>;

/** The edition line of a hero without a market: the chain, then why nothing is read from it. */
export function withoutCaption(chainId: number, w: Without): string {
  if ('why' in w) return `Chain ${chainId} · no market contracts deployed on this network`;
  if (w.state === 'down') return `Chain ${chainId} · the RPC is not answering`;
  if (w.state === 'wrong-chain') return `Chain ${chainId} · the RPC answers as chain ${w.rpcChainId}`;
  return `Chain ${chainId} · the deployment record does not match the chain`;
}

const NO_ROWS: readonly string[] = [];
const NO_PROVIDERS: readonly MapProvider[] = [];
const NOTHING_TO_READ: HeroMapProps['providersRead'] = { state: 'none' };

/** A hero with the land only: nothing deployed here, or the chain cannot be read (the notice takes the board's place). */
function HeroWithout({ chainId, without, notice }: { readonly chainId: number; readonly without: Without; readonly notice: ReactNode }) {
  return (
    <HeroMap
      providers={NO_PROVIDERS}
      boardRows={NO_ROWS}
      board={notice}
      variant="stacked"
      caption={caption(withoutCaption(chainId, without))}
      providersRead={NOTHING_TO_READ}
      notes={<Notes chainId={chainId} />}
    >
      <HeadlineColumn />
    </HeroMap>
  );
}

export function Hero() {
  const protocol = useProtocol();
  if (protocol.status !== 'deployed') return <HeroWithout chainId={protocol.chainId} without={{ why: 'not-deployed' }} notice={<ProtocolGate inline>{null}</ProtocolGate>} />;
  return <HeroDeployed protocol={protocol} />;
}

function HeroDeployed({ protocol }: { readonly protocol: DeployedProtocol }) {
  const liveness = useLiveness(protocol);
  if (liveness.data && liveness.data.state !== 'ok') return <HeroWithout chainId={protocol.chainId} without={liveness.data} notice={<ProtocolGate inline>{null}</ProtocolGate>} />;
  return <HeroLive protocol={protocol} />;
}

function HeroLive({ protocol }: { readonly protocol: DeployedProtocol }) {
  const chainId = protocol.chainId;
  const snapshot = isSnapshotChain(chainId);
  const head = useHead(chainId);
  const now = useChainNow(chainId);
  const recorded = snapshot || head.isError;
  const providers = useProviders(protocol);
  const names = useNames(protocol);
  const tiles = useIndexTiles(protocol);
  const market = useMarket(protocol);
  const trades = useTrades(protocol);
  const gateway = useGatewayStatus(chainId);
  const gatewayView = useGatewayProviders(chainId, gateway.state === 'up');
  const labels = useMemo(() => keyLabels(OVERVIEW_KEYS), []);
  const prints = usePeriodPrints(protocol, now, tiles.data?.periodLength, labels, !recorded);

  const ways = useMemo((): WaysIn => {
    const dgt = (tiles.data?.tiles ?? []).filter((t) => t.spec.kind === 'dgt' && t.official).map((t) => t.official!.value);
    const from = dgt.length > 0 ? dgt.reduce((m, v) => (v < m ? v : m)) : null;
    const open = market.data ? market.data.rows.filter((r) => r.phase === 'trading' || r.phase === 'delivering').length : null;
    return { from, open };
  }, [tiles.data, market.data]);
  const seriesById = useMemo(() => new Map((market.data?.rows ?? []).map((r) => [r.id, r.series] as const)), [market.data]);
  const latestKey = useMemo(() => latestKeyBySeller(trades.data ?? [], seriesById), [trades.data, seriesById]);
  const delivering = useMemo(() => deliveringSellers(gatewayView.data, now), [gatewayView.data, now]);
  const printed = prints.data?.sellers;
  const fresh: readonly MapProvider[] = useMemo(
    () => (providers.data ? mapProviders(providers.data, { names, latestKey, printed: printed ?? new Set(), delivering, recorded }) : NO_PROVIDERS),
    [providers.data, names, latestKey, printed, delivering, recorded],
  );
  // the map's geometry is memoized on this list (docs/DESIGN.md §9): every block and clock tick builds a
  // new one, so the list kept is the last one whose providers read differently
  const signature = providersSignature(fresh);
  const mapped = useMemo(() => fresh, [signature]);
  const providersRead: HeroMapProps['providersRead'] = providers.isError
    ? { state: 'error', note: <ErrorState label="Could not read the providers" error={providers.error} onRetry={() => void providers.refetch()} /> }
    : providers.data
      ? undefined
      : { state: 'loading', note: `Reading chain ${chainId}…` };
  const liveKeys = recorded ? new Set<string>() : (prints.data?.keys ?? new Set<string>());
  const rows = tiles.data ? boardRows(tiles.data, liveKeys) : loadingRows(BOARD_KEYS);

  const first = head.data
    ? `${protocol.network.name} · chain ${chainId} · block ${countText(head.data.number)}${snapshot ? ' (recorded)' : ''} · ${timeText(now)} chain time`
    : `Reading chain ${chainId}…`;
  const noGateway = gateway.state === 'none' || gateway.state === 'down';
  // on a recording the legend's own items say "at the recorded time"; a note would only add a line
  const legendNote = !recorded && noGateway ? 'No gateway answers here, so no provider is marked as delivering.' : undefined;

  const board = tiles.isError ? (
    <ErrorState label="Could not read the index" error={tiles.error} onRetry={() => void tiles.refetch()} />
  ) : (
    <IndexBoard
      variant="hero"
      regionLabel="Index · official values"
      rows={rows}
      caption={`Official values${NBSP}·${NBSP}hourly`}
      now={tiles.data ? clockText(now) : undefined}
      loading={!tiles.data}
      recorded={recorded}
    />
  );

  return (
    <HeroMap
      providers={mapped}
      boardRows={tiles.isError ? NO_ROWS : BOARD_LABELS}
      board={board}
      variant={tiles.isError ? 'stacked' : 'auto'}
      caption={caption(first)}
      legendNote={legendNote}
      recorded={recorded}
      providersRead={providersRead}
      notes={<Notes chainId={chainId} />}
    >
      <HeadlineColumn ways={ways} />
    </HeroMap>
  );
}
