/**
 * "Your node on the map" (docs/DESIGN.md §4.6): where the registry record's metadata, or the register
 * form as it is filled in, places the node. The city comes from the hardware text ("H100 cluster,
 * Frankfurt"), then the name; without one the node sits at its hub's centre, drawn approximate. The
 * caption says the place in words, so the map is never the only carrier.
 */
import { ProviderKind } from '@tne/sdk';
import { hubOfRegion, parsePlace, placeText, type Place } from '../../lib/geo.js';
import { LABEL } from '../atlas/classes.js';
import { Locator } from '../atlas/Locator.js';
import { useMinWidth } from '../atlas/useMediaQuery.js';

export interface NodeMapProps {
  /** The name on the plate (the record's name, or the form's). */
  readonly name: string;
  readonly hardware: string | null | undefined;
  readonly region: number;
  readonly kind: number;
  /** Where the place comes from: the registry record, or the form being filled in. */
  readonly source: 'record' | 'form';
}

/** The place of the node in words: "Frankfurt · EU West hub", or why it is approximate and how to fix it. */
export function nodePlaceText(place: Place | null, region: number, source: NodeMapProps['source']): string {
  const hub = hubOfRegion(region)?.name;
  if (!place) return 'No hub to place the node in.';
  if (!place.approximate) return `${place.label}${hub && hub !== place.label ? ` · ${hub} hub` : ''}`;
  return source === 'form'
    ? `${placeText(place)}: no city in the name or the hardware yet. End the hardware with the city ("RTX 4090, Lisbon") to place the node.`
    : `${placeText(place)}: the metadata names no city, so the node sits at its hub's centre.`;
}

export function NodeMap({ name, hardware, region, kind, source }: NodeMapProps) {
  const place = parsePlace(hardware, name, region);
  const label = name.trim() || 'Your node';
  // Beside the record from 1024 px the map takes its natural height; stacked under it, a strip (200 px on phones).
  const wide = useMinWidth('lg', true);
  const tablet = useMinWidth('md', true);
  const height = wide ? undefined : tablet ? 260 : 200;
  return (
    <figure className="m-0 min-w-0">
      <p className={LABEL}>Your node on the map</p>
      <div className="mt-3 border border-fg">
        <Locator place={place} label={label} kind={kind === ProviderKind.DataCenter ? 'dc' : 'local'} height={height} />
      </div>
      <figcaption className="mt-3 text-caption text-fg-2">{nodePlaceText(place, region, source)}</figcaption>
      <p className="mt-1 font-mono text-label text-fg-3">{source === 'form' ? 'from the form, as you type · Mercator' : 'from your registry metadata · Mercator'}</p>
    </figure>
  );
}
