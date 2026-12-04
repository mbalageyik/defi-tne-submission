/**
 * Use (docs/DESIGN.md §4.7): the units the connected wallet holds per series with redemption, the API
 * key it signs for the gateway beside the quickstart, a night console to try one request, and the usage
 * the gateway metered. Four sheets, each opened by an ink rule.
 */
import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { Provenance } from '../components/atlas/Figure.js';
import { buttonClass, cx, PANEL } from '../components/atlas/classes.js';
import { SectionHead as Head } from '../components/SectionHead.js';
import { UseSummary } from '../components/use/UseSummary.js';
import { ConnectPrompt } from '../components/ConnectPrompt.js';
import { Page, PageHeader } from '../components/Page.js';
import { ProtocolGate } from '../components/ProtocolGate.js';
import { ErrorState, Loading } from '../components/States.js';
import { ApiKeyPanel } from '../components/use/ApiKeyPanel.js';
import { HoldingsTable } from '../components/use/Holdings.js';
import { GatewaySourceLine, glueDek, glueLast, LINK, SourceLine } from '../components/use/parts.js';
import { TryIt } from '../components/use/TryIt.js';
import { Quickstart, UsagePanel } from '../components/use/Usage.js';
import { useDeployed } from '../lib/deployedContext.js';
import { countText, moneyText, plural } from '../lib/format.js';
import { gatewayBase, useHoldings } from '../lib/pageQueries.js';
import { useNames, useTokenSymbol } from '../lib/queries.js';
import { liveGatewayBase } from '../lib/snapshot.js';
import { checkApiKey, holdingsSummary, keyBinding, useHeldKey, type HoldingsView } from '../lib/use.js';

export function UsePage() {
  return (
    <Page>
      <PageHeader
        kicker="Use"
        title="Your capacity"
        lede={
          <>
            Units of a series entitle the wallet to throughput during its delivery window. Sign an API key with that wallet and call
            the gateway's <span className="whitespace-nowrap">OpenAI-compatible</span> endpoint; after settlement, redeem each unit for its
            share of the buyer pool. Buy units on{' '}
            <Link to="/markets" className={LINK}>
              Markets
            </Link>
            .
          </>
        }
        glossary={['unit', 'dtok', 'pool']}
        aside={<Provenance>{glueLast('Read from CapacityToken and the metering gateway')}</Provenance>}
      />
      <ProtocolGate inline>
        <UseView />
      </ProtocolGate>
    </Page>
  );
}

/** Seed buyers offered on the local devnet. */
export const USE_DEMO_ACCOUNTS = [13, 11] as const;

/** The Holdings sheet's dek: what the wallet can draw and redeem now, in a sentence. */
export function holdingsDek(view: HoldingsView | undefined, symbol: string): string {
  if (!view) return 'Units are ERC-1155 balances of CapacityToken: they transfer and resell freely.';
  if (view.holdings.length === 0) return 'No units held yet. Units are ERC-1155 balances of CapacityToken: they transfer and resell freely.';
  const s = holdingsSummary(view.holdings);
  const draw = s.drawing.series > 0 ? `Drawing ${countText(s.drawing.rate)} dTok a minute from ${plural(s.drawing.series, 'series', 'series')} now` : 'Nothing to draw this minute';
  // Money in prose reads "$4.22 in tUSDC" (docs/DESIGN.md §6.8).
  const redeem = s.redeem.series > 0 ? `${moneyText(s.redeem.amount)} in ${symbol} to redeem from ${plural(s.redeem.series, 'series', 'series')}` : 'nothing to redeem';
  return glueDek(`${draw}; ${redeem}.`);
}

function UseView() {
  const protocol = useDeployed();
  const { address } = useAccount();
  const symbol = useTokenSymbol(protocol);
  const names = useNames(protocol);
  const query = useHoldings(protocol, address);
  const held = useHeldKey();
  const view = query.data;
  const holdings = view?.holdings ?? [];
  const tickers = useMemo(() => new Map(holdings.map((h) => [h.seriesId, h.ticker] as const)), [holdings]);
  // The key is only used for the wallet that signed it, at the gateway and chain it names: a gateway people can call here.
  const live = liveGatewayBase(protocol.chainId);
  const binding = live === null ? null : keyBinding(protocol.chainId, live);
  const usable = held && address && binding && checkApiKey(held.key, address, Math.floor(Date.now() / 1000), binding).ok ? held.key : undefined;
  const pin = holdings.find((h) => h.phase === 'delivering')?.seriesId;

  if (!address) {
    return (
      <>
        <section aria-labelledby="holdings-head" className="min-w-0">
          <Head id="holdings-head" title="Holdings" dek={holdingsDek(undefined, symbol)} />
          <div className="mt-6 min-w-0">
            <ConnectPrompt chainId={protocol.chainId} purpose="see your units, sign an API key and draw throughput" accounts={USE_DEMO_ACCOUNTS} />
          </div>
        </section>
        <section aria-labelledby="key-head" className="min-w-0">
          <Head id="key-head" title="API key" dek="Connect a wallet to sign a key: the gateway speaks the OpenAI API, so any OpenAI SDK calls it with that key." />
          <div className="mt-6 grid min-w-0 lg:grid-cols-12">
            <div className="min-w-0 lg:col-span-8">
              <Quickstart chainId={protocol.chainId} seriesId={undefined} />
            </div>
          </div>
        </section>
      </>
    );
  }

  const go = (id: string): void => document.getElementById(id)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  const ACTION = cx(buttonClass('secondary', 'md'), 'no-underline hover:no-underline');

  return (
    <>
      {view ? (
        <div className="lg:-mt-10">
          <UseSummary
            protocol={protocol}
            view={view}
            symbol={symbol}
            apiKey={held}
            nowSeconds={Math.floor(Date.now() / 1000)}
            actions={
              <>
                <button type="button" className={ACTION} onClick={() => go('key-head')}>
                  API key
                </button>
                <button type="button" className={ACTION} onClick={() => go('try-head')}>
                  Try it
                </button>
                <Link to="/markets" className={ACTION}>
                  Buy more
                </Link>
              </>
            }
          />
        </div>
      ) : null}

      <section aria-labelledby="holdings-head" className="min-w-0">
        <Head id="holdings-head" title="Holdings" dek={holdingsDek(view, symbol)} aside={view ? <SourceLine source="CapacityToken" chainId={protocol.chainId} block={view.head.number} at={view.now} /> : undefined} />
        <div className="mt-6 min-w-0">
          {query.isError && !view ? (
            <ErrorState label="Could not read your holdings" error={query.error} onRetry={() => void query.refetch()} />
          ) : view ? (
            <div className={cx(PANEL, 'min-w-0 p-5 sm:p-6')}>
              <HoldingsTable protocol={protocol} view={view} symbol={symbol} />
            </div>
          ) : (
            <Loading chainId={protocol.chainId} />
          )}
        </div>
      </section>

      <section aria-labelledby="key-head" className="min-w-0">
        <Head id="key-head" title="API key" dek="Signed by your wallet for this gateway and chain, and never stored: no transaction, no fee." />
        <div className="mt-6 grid min-w-0 gap-6 lg:grid-cols-12">
          <div className="min-w-0 lg:col-span-5">
            <ApiKeyPanel account={address} protocol={protocol} />
          </div>
          {/* The key panel runs taller than the code card: the card stays in view beside it (under the sticky header). */}
          <div className="min-w-0 lg:sticky lg:top-[calc(var(--a-header)+16px)] lg:col-span-7 lg:self-start">
            <Quickstart chainId={protocol.chainId} seriesId={pin} />
          </div>
        </div>
      </section>

      <section aria-labelledby="try-head" className="min-w-0">
        <Head id="try-head" title="Try it" dek="One streamed request through the gateway, metered against your units." />
        <div className="mt-6 min-w-0">
          <TryIt protocol={protocol} apiKey={usable} holdings={holdings} names={names} />
        </div>
      </section>

      <section aria-labelledby="usage-head" className="min-w-0">
        <Head
          id="usage-head"
          title="Usage"
          dek="What the gateway metered for the key in use: what you may draw now, what you drew, request by request."
          aside={gatewayBase(protocol.chainId) !== null ? <GatewaySourceLine address={live} /> : undefined}
        />
        <div className="mt-6 min-w-0">
          <UsagePanel protocol={protocol} apiKey={usable} names={names} tickers={tickers} />
        </div>
      </section>
    </>
  );
}
