/**
 * The Overview's first screen (docs/DESIGN.md §4.1): the headline column over the north-west of the
 * North Atlantic, every registered provider at the city of its metadata, their prints flowing into the
 * Compute Price Index board (a map inset on the graticule). Live only where the data says so: a flow
 * moves when its provider printed in the current index period or delivers now, never on the Demo
 * snapshot or with a stale head. The map's land draws at once; providers and the board follow the reads.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { isLocalChain } from '@tne/sdk';
import { useHead, useLiveness } from '../../lib/chainQueries.js';
import { useChainNow } from '../../lib/clock.js';
import { clockText, countText, timeText } from '../../lib/format.js';
import { GLOSSARY, type GlossaryKey } from '../../lib/glossary.js';
import { OVERVIEW_KEYS } from '../../lib/market.js';
import { boardRows, deliveringSellers, keyLabels, latestKeyBySeller, loadingRows, mapProviders } from '../../lib/overview.js';
import { useGatewayProviders } from '../../lib/pageQueries.js';
import { useProtocol, type DeployedProtocol } from '../../lib/protocol.js';
import { useIndexTiles, useMarket, useNames, useProviders } from '../../lib/queries.js';
import { useGatewayStatus } from '../../lib/services.js';
import { isSnapshotChain } from '../../lib/snapshot.js';
import { buttonClass, cx } from '../atlas/classes.js';
import { HeroMap, type MapProvider } from '../atlas/HeroMap.js';
import { Chevron, LinkArrow } from '../atlas/icons.js';
import { IndexBoard } from '../atlas/IndexBoard.js';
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
const TERMS: readonly GlossaryKey[] = ['dgt', 'dtok', 'lot', 'imbalance'];

/** The sentence under the buttons: what this network is and how to act on it. */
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
  revealed = true;
  let word = 0;
  return (
    <h1 className="type-display mt-5 max-w-[14ch] text-hero text-fg md:max-w-none">
      {HEADLINE.map((line, l) => (
        <span key={line} className="block">
          {line.split(' ').map((w, i, all) => {
            const delay = word++ * 60;
            return (
              <span key={i}>
                <span className={cx('inline-block', animate && !reduced && 'motion-safe:animate-rise')} style={animate && !reduced ? { animationDelay: `${delay}ms` } : undefined}>
                  {w}
                </span>
                {i < all.length - 1 ? ' ' : l < HEADLINE.length - 1 ? ' ' : ''}
              </span>
            );
          })}
        </span>
      ))}
    </h1>
  );
}

/**
 * The page's words, one closed line that opens to their meanings (the content stays in the DOM). From
 * 1280 px, where the column sits on the map, the meanings open as a panel over the map, so opening
 * them never moves the map, the board or the flows.
 */
function Terms() {
  return (
    <details className={cx('group relative mt-5 w-full', COLUMN)}>
      <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-0.5 border-y border-rule py-2 text-ui text-fg [&::-webkit-details-marker]:hidden">
        <span className="font-medium">{TERMS.map((k) => GLOSSARY[k].term).join(' · ')}</span>
        <span className="ml-auto inline-flex items-center gap-2 whitespace-nowrap text-caption text-fg-3">
          Terms on this page
          <Chevron className="transition-transform duration-200 ease-atlas group-open:rotate-180" />
        </span>
      </summary>
      <dl
        aria-label="Terms on this page"
        className="grid grid-cols-1 gap-x-6 sm:grid-cols-2 xl:absolute xl:inset-x-0 xl:top-full xl:z-20 xl:mt-1 xl:grid-cols-1 xl:rounded-sm xl:border xl:border-rule xl:bg-surface xl:px-4 xl:shadow-pop"
      >
        {TERMS.map((k) => (
          <div key={k} className="min-w-0 border-b border-rule py-3 xl:last:border-b-0">
            <dt className="type-label text-fg">{GLOSSARY[k].term}</dt>
            <dd className="mt-1 max-w-none text-caption text-fg-2">{GLOSSARY[k].text}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

/** The headline column: kicker, headline, lede, the three ways in, the network note, the terms. */
function HeadlineColumn({ chainId }: { readonly chainId: number }) {
  return (
    <>
      <p className="type-label text-fg-3">Exchange of AI · a market for AI compute on Avalanche</p>
      <Headline />
      <p className={cx('mt-6 text-lede text-pretty text-fg-2', COLUMN)}>
        Data centers and home GPUs in US East, EU West and {'T\u00fcrkiye'} sell graded throughput by the hour against collateral. Buyers call it with
        an <span className="whitespace-nowrap">OpenAI-compatible</span> key.
      </p>
      <div className={cx('mt-6 flex w-fit flex-wrap items-center gap-x-3 gap-y-1 max-md:w-full max-md:flex-col max-md:items-stretch', COLUMN)}>
        <Link to="/markets" className={cx(buttonClass('primary', 'lg'), 'no-underline max-md:w-full')}>
          Buy compute
        </Link>
        <Link to="/provide" className={cx(buttonClass('secondary', 'lg'), 'no-underline max-md:w-full')}>
          Sell capacity
        </Link>
        <Link to="/index" className="inline-flex min-h-11 items-center px-1 text-ui font-medium text-fg underline decoration-rule-2 underline-offset-4 hover:decoration-fg max-md:justify-center">
          <LinkArrow>Read the index</LinkArrow>
        </Link>
      </div>
      <p className={cx('mt-3 text-caption text-fg-3', COLUMN)}>{networkNote(chainId)}</p>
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

/** A hero with the land only: nothing deployed here, or the chain cannot be read (the notice takes the board's place). */
function HeroWithout({ chainId, notice }: { readonly chainId: number; readonly notice: ReactNode }) {
  return (
    <HeroMap providers={[]} boardRows={[]} board={notice} variant="tablet" caption={caption(`Chain ${chainId} · no market contracts to read`)}>
      <HeadlineColumn chainId={chainId} />
    </HeroMap>
  );
}

export function Hero() {
  const protocol = useProtocol();
  if (protocol.status !== 'deployed') return <HeroWithout chainId={protocol.chainId} notice={<ProtocolGate inline>{null}</ProtocolGate>} />;
  return <HeroDeployed protocol={protocol} />;
}

function HeroDeployed({ protocol }: { readonly protocol: DeployedProtocol }) {
  const liveness = useLiveness(protocol);
  if (liveness.data && liveness.data.state !== 'ok') return <HeroWithout chainId={protocol.chainId} notice={<ProtocolGate inline>{null}</ProtocolGate>} />;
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

  const seriesById = useMemo(() => new Map((market.data?.rows ?? []).map((r) => [r.id, r.series] as const)), [market.data]);
  const latestKey = useMemo(() => latestKeyBySeller(trades.data ?? [], seriesById), [trades.data, seriesById]);
  const delivering = useMemo(() => deliveringSellers(gatewayView.data, now), [gatewayView.data, now]);
  const printed = prints.data?.sellers;
  const mapped: MapProvider[] = useMemo(
    () => (providers.data ? mapProviders(providers.data, { names, latestKey, printed: printed ?? new Set(), delivering, recorded }) : []),
    [providers.data, names, latestKey, printed, delivering, recorded],
  );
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
      caption="Official values · hourly"
      now={tiles.data ? clockText(now) : undefined}
      loading={!tiles.data}
      recorded={recorded}
    />
  );

  return (
    <HeroMap
      providers={mapped}
      boardRows={tiles.isError ? [] : BOARD_LABELS}
      board={board}
      variant={tiles.isError ? 'tablet' : 'auto'}
      caption={caption(first)}
      legendNote={legendNote}
      recorded={recorded}
    >
      <HeadlineColumn chainId={chainId} />
    </HeroMap>
  );
}
