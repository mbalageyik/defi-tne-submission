/**
 * The deployment as a map (docs/DESIGN.md §4.5): each chain an inset with a neatline and corner ticks, its
 * name and what it holds, its contracts grouped by what they do; in l1 and multichain-local modes the L1
 * and C-Chain side by side (stacked on phones), joined by the ICM route with what crosses it. Drawn from
 * the selected network's deployment record; the other side of the link comes from its own record when the
 * build has it, else as SPEC places it, and says so. The arrows are SVG.
 */
import type { DeploymentMapModel, MapChain, MapLink } from '../../lib/networkInfo.js';
import { cx } from '../atlas/classes.js';

/** An arrowhead drawn in SVG (the fonts carry no arrows). */
function Head({ dir }: { readonly dir: 'left' | 'right' | 'up' | 'down' }) {
  const d = { right: 'M0 0L8 4L0 8Z', left: 'M8 0L0 4L8 8Z', down: 'M0 0L8 0L4 8Z', up: 'M0 8L8 8L4 0Z' }[dir];
  return (
    <svg viewBox="0 0 8 8" width={8} height={8} aria-hidden="true" focusable="false" className="block shrink-0 fill-fg">
      <path d={d} />
    </svg>
  );
}

/** Four 8 px corner ticks just outside a box (a map inset's neatline). */
function Ticks() {
  return (
    <>
      <span aria-hidden="true" className="absolute -top-1.5 -left-1.5 size-2 border-t border-l border-fg" />
      <span aria-hidden="true" className="absolute -top-1.5 -right-1.5 size-2 border-t border-r border-fg" />
      <span aria-hidden="true" className="absolute -bottom-1.5 -left-1.5 size-2 border-b border-l border-fg" />
      <span aria-hidden="true" className="absolute -right-1.5 -bottom-1.5 size-2 border-r border-b border-fg" />
    </>
  );
}

function ChainInset({ chain, single }: { readonly chain: MapChain; readonly single: boolean }) {
  return (
    <div className="relative min-w-0 border border-fg bg-surface p-5">
      <Ticks />
      <p className="type-label text-fg-3">
        {chain.chainId > 0 ? `Chain ${chain.chainId}` : 'Chain'}
        {chain.current ? ' · this network' : ''}
      </p>
      <h3 className="mt-1 type-display text-h3 text-fg">{chain.name}</h3>
      <p className="mt-1 text-caption text-fg-2">
        Holds {chain.holds}
        {chain.fromRecord ? '.' : ': as SPEC places them; this build has no record of this chain.'}
      </p>
      <div className={cx('mt-4 grid min-w-0 grid-cols-1 gap-x-6 gap-y-4 border-t border-rule pt-4 sm:grid-cols-2', single && 'md:grid-cols-3')}>
        {chain.groups.map((g) => (
          <div key={g.label} className="min-w-0">
            <p className="type-label text-fg-3">{g.label}</p>
            <ul className="mt-1.5">
              {g.items.map((item) => (
                <li key={item} className="type-key break-code text-caption leading-6 text-fg">
                  {item}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}

function Route({ link }: { readonly link: MapLink }) {
  return (
    <div className="flex min-w-0 flex-col justify-center gap-4 py-2 lg:px-2">
      <p className="type-label text-fg-3 lg:text-center">{link.name}</p>
      {link.carries.map((c) => (
        <div key={c.what} className="min-w-0">
          {/* across from 1024 px, down below */}
          <div aria-hidden="true" className="hidden items-center lg:flex">
            {c.both ? <Head dir="left" /> : null}
            <span className="h-0 flex-1 border-t-2 border-fg" />
            <Head dir="right" />
          </div>
          <div className="flex items-stretch gap-3 lg:block">
            <div aria-hidden="true" className="flex flex-col items-center lg:hidden">
              {c.both ? <Head dir="up" /> : null}
              <span className="w-0 flex-1 border-l-2 border-fg" />
              <Head dir="down" />
            </div>
            <p className="min-w-0 py-1 text-caption text-fg-2 lg:mt-1.5 lg:py-0 lg:text-center">{c.what}</p>
          </div>
        </div>
      ))}
    </div>
  );
}

/** A one-sentence summary of the map for screen readers. */
export function deploymentMapSummary(model: DeploymentMapModel): string {
  const chains = model.chains.map((c) => `${c.name}${c.chainId > 0 ? ` (chain ${c.chainId})` : ''} holds ${c.groups.flatMap((g) => g.items).join(', ')}`);
  return model.link ? `${chains.join('; ')}. ${model.link.name} links them: ${model.link.carries.map((c) => c.what).join('; ')}.` : `${chains[0] ?? ''}.`;
}

export function DeploymentMap({ model, className }: { readonly model: DeploymentMapModel; readonly className?: string | undefined }) {
  const [first, second] = model.chains;
  if (!first) return null;
  if (!second || !model.link) {
    // one chain: the inset beside its legend
    return (
      <figure aria-label="Deployment map" className={cx('m-0 grid min-w-0 grid-cols-1 gap-x-6 gap-y-6 lg:grid-cols-12', className)}>
        <p className="sr-only">{deploymentMapSummary(model)}</p>
        <div aria-hidden="true" className="min-w-0 lg:col-span-8">
          <ChainInset chain={first} single />
        </div>
        <figcaption className="min-w-0 self-end text-caption text-fg-2 lg:col-span-4">
          <span className="block type-label text-fg-3">How to read this map</span>
          <span className="mt-1.5 block">
            The box is the chain and its contracts, grouped by what they do. When the market runs on the T&amp;E Compute L1, a second box joins it: the L1 holds the market,
            C-Chain keeps USDC and the index feeds, and Interchain Messaging links the two.
          </span>
        </figcaption>
      </figure>
    );
  }
  return (
    <figure aria-label="Deployment map" className={cx('m-0 min-w-0', className)}>
      <p className="sr-only">{deploymentMapSummary(model)}</p>
      <div aria-hidden="true" className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(12rem,16rem)_minmax(0,1fr)] lg:gap-6">
        <ChainInset chain={first} single={false} />
        <Route link={model.link} />
        <ChainInset chain={second} single={false} />
      </div>
    </figure>
  );
}
