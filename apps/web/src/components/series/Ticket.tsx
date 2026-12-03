/**
 * Trade ticket (docs/DESIGN.md §9.3): buy an ask, sell into a bid, place an ask, place a bid. The
 * rules live in lib/ticket.ts; this component collects the inputs, shows the figures (every amount with
 * its token) and turns the decision into a transaction plan: approve first when needed, then act, with
 * the exact quoted total as buy()'s maxCost.
 */
import { useEffect, useMemo, useState } from 'react';
import { useAccount } from 'wagmi';
import { capacityExchangeAbi, capacityTokenAbi, isLocalChain, mockUsdcAbi, PRICE_UNIT, Source } from '@tne/sdk';
import type { BookOrder } from '../../lib/book.js';
import { useChainNow } from '../../lib/clock.js';
import { networkInfo } from '../../lib/chains.js';
import { allowanceText, bpsText, countText, lotsText, moneyText, priceText } from '../../lib/format.js';
import { parseDecimalInput, parseIntegerInput } from '../../lib/input.js';
import { nameOf, type SeriesDetail } from '../../lib/market.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { isDemoChain, isSnapshotChain } from '../../lib/snapshot.js';
import { planBuy, planPlaceAsk, planPlaceBid, planSell, primaryBandText, type TicketDecision, type TicketEnv } from '../../lib/ticket.js';
import type { TxPlan, TxStep } from '../../lib/tx.js';
import { useActAs } from '../../lib/useActAs.js';
import { AmountInput } from '../AmountInput.js';
import { TxButton } from '../TxButton.js';

export type TicketMode = 'buy' | 'sell' | 'ask' | 'bid';

const MODES: readonly { readonly mode: TicketMode; readonly label: string }[] = [
  { mode: 'buy', label: 'Buy' },
  { mode: 'sell', label: 'Sell' },
  { mode: 'ask', label: 'Place ask' },
  { mode: 'bid', label: 'Place bid' },
];

export interface TicketProps {
  readonly protocol: DeployedProtocol;
  readonly detail: SeriesDetail;
  readonly names: ReadonlyMap<string, string>;
  readonly symbol: string;
  readonly mode: TicketMode;
  readonly onMode: (mode: TicketMode) => void;
  /** The order picked in the book (an ask in buy mode, a bid in sell mode). */
  readonly selectedId: bigint | undefined;
  readonly onSelect: (id: bigint | undefined) => void;
}

const orderLabel = (o: BookOrder, kind: string, maker: string): string =>
  `${kind} #${o.id} · ${priceText(o.price)} · ${lotsText(o.remaining)}${kind === 'Ask' ? ` · ${o.source === Source.Resale ? 'resale' : 'primary'}` : ''} · ${maker}`;

export function Ticket({ protocol, detail, names, symbol, mode, onMode, selectedId, onSelect }: TicketProps) {
  const { address, chainId: walletChainId } = useAccount();
  const now = useChainNow(protocol.chainId, 5_000);
  const [lotsInput, setLotsInput] = useState('1');
  const [priceInput, setPriceInput] = useState('');
  const [sellSource, setSellSource] = useState<number>(Source.Resale);
  const [askSource, setAskSource] = useState<number>(Source.Primary);
  const actAs = useActAs();

  const account = detail.account;
  const env: TicketEnv = {
    now: now > detail.now ? now : detail.now,
    series: detail.series,
    params: detail.params,
    paused: detail.paused,
    account,
    tokenSymbol: symbol,
    reference: detail.reference,
    makers: detail.makers,
  };
  const mine = (o: BookOrder): boolean => address !== undefined && o.maker.toLowerCase() === address.toLowerCase();
  const asks = detail.orders.asks;
  const bids = detail.orders.bids;
  const maker = (o: BookOrder): string => nameOf(names, protocol.chainId, o.maker) ?? `${o.maker.slice(0, 6)}…${o.maker.slice(-4)}`;

  // The order the ticket acts on: the one picked in the book, else the best one that is not the account's own.
  const ask = mode === 'buy' ? (asks.find((o) => o.id === selectedId) ?? asks.find((o) => !mine(o)) ?? asks[0]) : undefined;
  const bid = mode === 'sell' ? (bids.find((o) => o.id === selectedId) ?? bids.find((o) => !mine(o)) ?? bids[0]) : undefined;

  // Sensible defaults when the account changes: providers who may sell primary start there.
  useEffect(() => {
    if (account?.eligible && env.now < detail.series.start) {
      setSellSource(Source.Primary);
      setAskSource(Source.Primary);
    } else if (account && account.units > 0n) {
      setSellSource(Source.Resale);
      setAskSource(Source.Resale);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account?.address, account?.eligible]);

  const lots = parseIntegerInput(lotsInput);
  const price = parseDecimalInput(priceInput, 6);
  const decision: TicketDecision = useMemo(() => {
    switch (mode) {
      case 'buy':
        return planBuy(env, ask, lots.value);
      case 'sell':
        return planSell(env, bid, lots.value, sellSource);
      case 'ask':
        return planPlaceAsk(env, price.value, lots.value, askSource);
      case 'bid':
        return planPlaceBid(env, price.value, lots.value);
    }
    // env is rebuilt every render from props that drive it; the listed inputs are what change it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, ask, bid, lots.value, price.value, sellSource, askSource, detail, now, symbol]);

  const plan = useMemo((): TxPlan | null => {
    if (!decision.ok) return null;
    const { exchange, usdc, token } = protocol.addresses;
    const steps: TxStep[] = [];
    for (const step of decision.steps) {
      if (step === 'approve-token') {
        steps.push({
          label: `Approve ${moneyText(decision.approveAmount!)} ${symbol}`,
          request: { address: usdc, abi: mockUsdcAbi, functionName: 'approve', args: [exchange, decision.approveAmount!] },
        });
      } else if (step === 'approve-units') {
        steps.push({
          label: 'Approve the market contract to move your units',
          request: { address: token, abi: capacityTokenAbi, functionName: 'setApprovalForAll', args: [exchange, true] },
        });
      } else if (mode === 'buy' && ask) {
        steps.push({
          label: `Buy ${lotsText(lots.value!)} from ask #${ask.id}`,
          request: { address: exchange, abi: capacityExchangeAbi, functionName: 'buy', args: [ask.id, lots.value!, decision.figures.total!] },
        });
      } else if (mode === 'sell' && bid) {
        steps.push({
          label: `Sell ${lotsText(lots.value!)} into bid #${bid.id}`,
          request: { address: exchange, abi: capacityExchangeAbi, functionName: 'sell', args: [bid.id, lots.value!, sellSource] },
        });
      } else if (mode === 'ask') {
        steps.push({
          label: `Place ask ${lotsText(lots.value!)} at ${priceText(price.value!)}`,
          request: { address: exchange, abi: capacityExchangeAbi, functionName: 'placeAsk', args: [detail.id, price.value!, lots.value!, askSource] },
        });
      } else if (mode === 'bid') {
        steps.push({
          label: `Place bid ${lotsText(lots.value!)} at ${priceText(price.value!)}`,
          request: { address: exchange, abi: capacityExchangeAbi, functionName: 'placeBid', args: [detail.id, price.value!, lots.value!] },
        });
      }
    }
    return steps.length > 0 ? { steps } : null;
  }, [decision, mode, ask, bid, lots.value, price.value, sellSource, askSource, protocol.addresses, symbol, detail.id]);

  const actLabel = (): string => {
    const approve = decision.steps.length > 1;
    switch (mode) {
      case 'buy':
        return approve ? 'Approve and buy' : 'Buy';
      case 'sell':
        return approve ? 'Approve and sell' : 'Sell';
      case 'ask':
        return approve ? 'Approve and place ask' : 'Place ask';
      case 'bid':
        return approve ? 'Approve and place bid' : 'Place bid';
    }
  };

  const f = decision.figures;
  // the primary price floor matters to a primary ask or sale, to a primary ask being bought, and to bids (who can fill them)
  const band = primaryBandText(detail.reference, detail.series.tick);
  const primaryInPlay =
    (mode === 'ask' && askSource === Source.Primary) || (mode === 'sell' && sellSource === Source.Primary) || (mode === 'buy' && ask?.source === Source.Primary) || mode === 'bid';
  const fee = (label: string) =>
    f.fee !== undefined ? (
      <>
        <dt>
          {label} {f.feeBps !== undefined ? bpsText(f.feeBps) : ''}
        </dt>
        <dd>{moneyText(f.fee)}</dd>
      </>
    ) : null;

  return (
    <section className="ticket" aria-label="Trade ticket">
      <div className="seg" role="tablist" aria-label="Ticket">
        {MODES.map((m) => (
          <button
            key={m.mode}
            type="button"
            role="tab"
            aria-selected={mode === m.mode}
            onClick={() => {
              onMode(m.mode);
              onSelect(undefined);
            }}
          >
            {m.label}
          </button>
        ))}
      </div>

      <div className="ticket__body">
        {!address ? (
          <div className="stack">
            <div className="reason">
              {isSnapshotChain(protocol.chainId)
                ? 'A read-only recording: view it as a seed account to see their side of the ticket.'
                : `Connect a wallet to trade${isLocalChain(protocol.chainId) ? ', or act as a seed account:' : '.'}`}
            </div>
            {isDemoChain(protocol.chainId) ? (
              <div className="row">
                <button type="button" className="btn btn--small" onClick={() => void actAs(13)}>
                  {isSnapshotChain(protocol.chainId) ? 'View as ' : ''}Indie developer · buyer
                </button>
                <button type="button" className="btn btn--small" onClick={() => void actAs(5)}>
                  {isSnapshotChain(protocol.chainId) ? 'View as ' : ''}Brightwater DC · provider
                </button>
              </div>
            ) : null}
          </div>
        ) : walletChainId !== protocol.chainId ? (
          <div className="reason">
            Wallet on chain {walletChainId ?? 'unknown'}; sending asks it to switch to {networkInfo(protocol.chainId).name}.
          </div>
        ) : null}

        {mode === 'buy' ? (
          <div className="field">
            <label className="field__label" htmlFor="ticket-ask">
              Ask
            </label>
            {asks.length === 0 ? (
              <span className="reason">No resting asks</span>
            ) : (
              <select id="ticket-ask" className="select" value={ask ? String(ask.id) : ''} onChange={(e) => onSelect(BigInt(e.target.value))}>
                {asks.map((o) => (
                  <option key={String(o.id)} value={String(o.id)}>
                    {orderLabel(o, 'Ask', maker(o))}
                    {mine(o) ? ' · yours' : ''}
                  </option>
                ))}
              </select>
            )}
          </div>
        ) : null}

        {mode === 'sell' ? (
          <>
            <div className="field">
              <label className="field__label" htmlFor="ticket-bid">
                Bid
              </label>
              {bids.length === 0 ? (
                <span className="reason">No resting bids</span>
              ) : (
                <select id="ticket-bid" className="select" value={bid ? String(bid.id) : ''} onChange={(e) => onSelect(BigInt(e.target.value))}>
                  {bids.map((o) => (
                    <option key={String(o.id)} value={String(o.id)}>
                      {orderLabel(o, 'Bid', maker(o))}
                      {mine(o) ? ' · yours' : ''}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <SourcePicker
              name="sell-source"
              value={sellSource}
              onChange={setSellSource}
              primaryNote="sell new capacity as an eligible provider"
              resaleNote="deliver units you hold"
            />
          </>
        ) : null}

        {mode === 'ask' ? (
          <SourcePicker
            name="ask-source"
            value={askSource}
            onChange={setAskSource}
            primaryNote="new capacity, collateralized"
            resaleNote="units you hold, escrowed"
          />
        ) : null}

        <div className="ticket__grid">
          {mode === 'ask' || mode === 'bid' ? (
            <AmountInput
              label="Price"
              value={priceInput}
              onChange={setPriceInput}
              unit={PRICE_UNIT}
              placeholder={priceText(detail.series.tick).replace('$', '')}
              error={price.error}
              hint={`tick ${priceText(detail.series.tick)}`}
            />
          ) : null}
          <AmountInput
            label="Lots"
            mode="integer"
            value={lotsInput}
            onChange={setLotsInput}
            unit={mode === 'buy' && ask ? `of ${countText(ask.remaining)}` : mode === 'sell' && bid ? `of ${countText(bid.remaining)}` : 'lots'}
            error={lots.error}
            hint={`min ${lotsText(mode === 'ask' || mode === 'bid' ? detail.series.minLots : 1)}`}
            onMax={
              mode === 'buy' && ask
                ? () => setLotsInput(String(ask.remaining))
                : mode === 'sell' && bid
                  ? () => setLotsInput(String(bid.remaining < (account?.units ?? bid.remaining) || sellSource === Source.Primary ? bid.remaining : (account?.units ?? 0n)))
                  : undefined
            }
          />
        </div>

        {band && primaryInPlay ? (
          <p className="caption">
            Primary prices: {band}. Primary fills below it are refused, also on asks resting from before the reference rose.
          </p>
        ) : null}

        <dl className="kv">
          {f.notional !== undefined ? (
            <>
              <dt>Notional</dt>
              <dd>{moneyText(f.notional)}</dd>
            </>
          ) : null}
          {f.fillable !== undefined && mode === 'buy' && ask ? (
            <>
              <dt>Fillable now</dt>
              <dd title="the most lots whose default exposure the seller's collateral covers">
                {f.fillable === ask.remaining ? `all ${lotsText(ask.remaining)}` : `${lotsText(f.fillable)} of ${lotsText(ask.remaining)}`}
              </dd>
            </>
          ) : null}
          {mode === 'buy' ? fee('Buyer fee') : null}
          {mode === 'bid' ? fee('Buyer fee, locked') : null}
          {mode === 'sell' && sellSource === Source.Resale ? fee('Resale fee') : null}
          {mode === 'sell' && sellSource === Source.Primary && f.feeBps !== undefined ? (
            <>
              <dt>Seller fee at settlement</dt>
              <dd>{bpsText(f.feeBps)}</dd>
            </>
          ) : null}
          {f.total !== undefined ? (
            <>
              <dt className="kv__total">{mode === 'bid' ? 'Locked total' : 'Total (max cost)'}</dt>
              <dd className="kv__total">
                {moneyText(f.total)} {symbol}
              </dd>
            </>
          ) : null}
          {f.proceeds !== undefined ? (
            <>
              <dt className="kv__total">{mode === 'sell' && sellSource === Source.Primary ? 'Paid at settlement, if delivered in full' : 'You receive'}</dt>
              <dd className="kv__total">
                {moneyText(f.proceeds)} {symbol}
              </dd>
            </>
          ) : null}
          {f.exposure !== undefined ? (
            <>
              <dt title="what a total default would owe buyers at the reference price; held in collateral until the position settles">
                {mode === 'ask' ? 'Default exposure when filled' : 'Default exposure this sale adds'}
              </dt>
              <dd>{moneyText(f.exposure)}</dd>
            </>
          ) : null}
          {f.collateralAfter !== undefined ? (
            <>
              <dt>Collateral required after</dt>
              <dd>{moneyText(f.collateralAfter)}</dd>
            </>
          ) : null}
          {f.collateralToFill !== undefined ? (
            <>
              <dt>Collateral to fill it all</dt>
              <dd>{moneyText(f.collateralToFill)}</dd>
            </>
          ) : null}
        </dl>
        {decision.ok && decision.warning ? <div className="reason">{decision.warning}</div> : null}

        {account ? (
          <div className="caption">
            Balance {moneyText(account.balance)} {symbol} · allowance {allowanceText(account.allowance)} · you hold {lotsText(account.units)}
            {account.provider
              ? ` · collateral ${moneyText(account.collateral.deposited)}, required ${moneyText(account.collateral.required)}${account.collateral.exposure > 0n ? ` (default exposure ${moneyText(account.collateral.exposure)})` : ''}`
              : ''}
          </div>
        ) : null}

        <div className="ticket__actions">
          <TxButton
            protocol={protocol}
            plan={plan}
            label={actLabel()}
            reason={decision.reason}
            block
            note={decision.ok && decision.steps.length > 1 ? `${decision.steps.length} steps` : undefined}
            onDone={(ok) => {
              if (ok && (mode === 'ask' || mode === 'bid')) setPriceInput('');
            }}
          />
        </div>
      </div>
    </section>
  );
}

function SourcePicker({
  name,
  value,
  onChange,
  primaryNote,
  resaleNote,
}: {
  readonly name: string;
  readonly value: number;
  readonly onChange: (source: number) => void;
  readonly primaryNote: string;
  readonly resaleNote: string;
}) {
  return (
    <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
      <legend className="field__label">Source</legend>
      <div className="radio-row">
        <label title={primaryNote}>
          <input type="radio" name={name} checked={value === Source.Primary} onChange={() => onChange(Source.Primary)} />
          Primary <span className="faint">· {primaryNote}</span>
        </label>
        <label title={resaleNote}>
          <input type="radio" name={name} checked={value === Source.Resale} onChange={() => onChange(Source.Resale)} />
          Resale <span className="faint">· {resaleNote}</span>
        </label>
      </div>
    </fieldset>
  );
}
