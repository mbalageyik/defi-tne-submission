/**
 * Overview (docs/DESIGN.md §4.1): the hero map of the providers and the Compute Price Index board, then
 * three sheets: the market now, one real series from listing to settlement, and where to start. Every
 * figure is a read of the chain (or of the gateway) with its provenance; the demo activity is labelled.
 */
import { useProtocol, type DeployedProtocol } from '../lib/protocol.js';
import { useLiveness } from '../lib/chainQueries.js';
import { cx } from '../components/atlas/classes.js';
import { Hero } from '../components/overview/Hero.js';
import { MarketSheet } from '../components/overview/MarketSheet.js';
import { SeriesStory } from '../components/overview/SeriesStory.js';
import { StartHere } from '../components/overview/StartHere.js';
import { PAGE_COLUMN, SHEET_GAP } from '../components/Page.js';
import { shortDemoName } from '../lib/demoAccounts.js';

export { shortDemoName };

/** The market sheets, when the selected network has a live deployment (the hero says why otherwise). */
function MarketSheets() {
  const protocol = useProtocol();
  if (protocol.status !== 'deployed') return null;
  return <LiveSheets protocol={protocol} />;
}

function LiveSheets({ protocol }: { readonly protocol: DeployedProtocol }) {
  const live = useLiveness(protocol);
  if (live.data && live.data.state !== 'ok') return null;
  return (
    <>
      <MarketSheet protocol={protocol} />
      <SeriesStory protocol={protocol} />
    </>
  );
}

export function OverviewPage() {
  return (
    <div className="min-w-0 pb-24">
      <Hero />
      <div className={cx(PAGE_COLUMN, 'mt-16 flex min-w-0 flex-col md:mt-20', SHEET_GAP)}>
        <MarketSheets />
        <StartHere />
      </div>
    </div>
  );
}
