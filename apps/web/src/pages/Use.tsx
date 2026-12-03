/**
 * Use (docs/DESIGN.md §9.5): the units the connected wallet holds per series with redemption, the API
 * key it signs for the gateway, quickstart snippets, usage metered by the gateway, and a try-it box.
 */
import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { ApiKeyPanel } from '../components/use/ApiKeyPanel.js';
import { HoldingsTable } from '../components/use/Holdings.js';
import { TryIt } from '../components/use/TryIt.js';
import { Quickstart, UsagePanel } from '../components/use/Usage.js';
import { ConnectPrompt } from '../components/ConnectPrompt.js';
import { Glossary } from '../components/Glossary.js';
import { ProtocolGate } from '../components/ProtocolGate.js';
import { ErrorState } from '../components/States.js';
import { useDeployed } from '../lib/deployedContext.js';
import { useHoldings } from '../lib/pageQueries.js';
import { useNames, useTokenSymbol } from '../lib/queries.js';
import { DEFAULT_GATEWAY_URL } from '../lib/env.js';
import { liveGatewayBase } from '../lib/snapshot.js';
import { checkApiKey, keyBinding, useHeldKey } from '../lib/use.js';

export function UsePage() {
  return (
    <div className="wrap page">
      <div className="page-kicker">Use</div>
      <h1 className="page-title">Your capacity</h1>
      <p className="lede">
        Units of a series entitle the wallet to throughput during its delivery window. Sign an API key with that wallet and call
        the gateway's OpenAI-compatible endpoint; after settlement, redeem each unit for its share of the buyer pool. Buy units on{' '}
        <Link to="/markets">Markets</Link>.
      </p>
      <Glossary terms={['unit', 'dtok', 'pool']} />
      <ProtocolGate inline>
        <UseView />
      </ProtocolGate>
    </div>
  );
}

/** Seed buyers offered on the local devnet. */
export const USE_DEMO_ACCOUNTS = [13, 11] as const;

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
  // The key is only used for the wallet that signed it, at the gateway and chain it names.
  const binding = keyBinding(protocol.chainId, liveGatewayBase(protocol.chainId) ?? DEFAULT_GATEWAY_URL);
  const usable = held && address && checkApiKey(held.key, address, Math.floor(Date.now() / 1000), binding).ok ? held.key : undefined;
  const pin = holdings.find((h) => h.phase === 'delivering')?.seriesId;

  const head = (id: string, title: string, note?: string) => (
    <div className="section__head">
      <h2 className="label" id={id}>
        {title}
      </h2>
      {note ? <span className="section__note">{note}</span> : null}
    </div>
  );

  if (!address) {
    return (
      <>
        <section className="section" aria-labelledby="holdings-head">
          {head('holdings-head', 'Holdings')}
          <ConnectPrompt chainId={protocol.chainId} purpose="see your units, sign an API key and draw throughput" accounts={USE_DEMO_ACCOUNTS} />
        </section>
        <section className="section" aria-labelledby="quickstart-head">
          {head('quickstart-head', 'Quickstart', 'OpenAI-compatible: change the base URL and the key')}
          <Quickstart chainId={protocol.chainId} seriesId={undefined} />
        </section>
      </>
    );
  }

  return (
    <>
      <section className="section" aria-labelledby="holdings-head">
        {head('holdings-head', 'Holdings', 'units are ERC-1155 balances of CapacityToken; they transfer and resell freely')}
        {query.isError ? (
          <ErrorState label="Could not read your holdings" error={query.error} onRetry={() => void query.refetch()} />
        ) : view ? (
          <HoldingsTable protocol={protocol} view={view} symbol={symbol} />
        ) : (
          <p className="caption">Reading chain {protocol.chainId}…</p>
        )}
      </section>

      <div className="split section">
        <section aria-labelledby="key-head">
          {head('key-head', 'API key', 'signed by your wallet for this gateway and chain, not stored')}
          <ApiKeyPanel account={address} protocol={protocol} />
        </section>
        <section aria-labelledby="quickstart-head">
          {head('quickstart-head', 'Quickstart', 'OpenAI-compatible: change the base URL and the key')}
          <Quickstart chainId={protocol.chainId} seriesId={pin} />
        </section>
      </div>

      <section className="section" aria-labelledby="try-head">
        {head('try-head', 'Try it', 'one streamed request, metered against your units')}
        <TryIt protocol={protocol} apiKey={usable} holdings={holdings} names={names} />
      </section>

      <section className="section" aria-labelledby="usage-head">
        {head('usage-head', 'Usage', 'from the gateway, for the key in use')}
        <UsagePanel protocol={protocol} apiKey={usable} names={names} tickers={tickers} />
      </section>
    </>
  );
}
