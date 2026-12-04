/**
 * Trade ticket (docs/DESIGN.md §4.3): buy an ask, sell into a bid, place an ask, place a bid. The rules
 * live in lib/ticket.ts; this component collects the inputs, shows the figures (every amount with its
 * token) and turns the decision into a transaction plan: approve first when needed, then act, with the
 * exact quoted total as buy()'s maxCost.
 *
 * Order, so the button sits above the fold at 1440 × 900: the tabs, the order, the lots (with the dTok
 * they mean), the total, the button and what stops it; then the rest of the figures, the primary price
 * band and the account's balance, allowance and units.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAccount } from 'wagmi';
import { capacityExchangeAbi, capacityTokenAbi, formatDTok, isLocalChain, mockUsdcAbi, PRICE_UNIT, Source } from '@tne/sdk';
import type { BookOrder } from '../../lib/book.js';
import { useChainNow } from '../../lib/clock.js';
import { networkInfo } from '../../lib/chains.js';
import { bpsText, clockText, countText, lotsText, moneyText, priceText, timeCell, timeText } from '../../lib/format.js';
import { parseDecimalInput, parseIntegerInput } from '../../lib/input.js';
import { nameOf, type SeriesDetail } from '../../lib/market.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { isDemoChain, isSnapshotChain } from '../../lib/snapshot.js';
import { planBuy, planPlaceAsk, planPlaceBid, planSell, primaryBandText, type TicketDecision, type TicketEnv } from '../../lib/ticket.js';
import type { TxPlan, TxStep } from '../../lib/tx.js';
import { useActAs } from '../../lib/useActAs.js';
import { AmountInput } from '../AmountInput.js';
import { buttonClass, cx, FIELD, FIELD_LABEL, PANEL, SEGMENT, SEGMENT_ITEM } from '../atlas/classes.js';
import { LinkArrow } from '../atlas/icons.js';
import { LotStepper, TicketNote, TicketSummary, type SummaryRow } from '../atlas/LotTicket.js';
import { TxButton } from '../TxButton.js';
import { captionText } from './caption.js';

export type TicketMode = 'buy' | 'sell' | 'ask' | 'bid';

const MODES: readonly { readonly mode: TicketMode; readonly label: string }[] = [
  { mode: 'buy', label: 'Buy' },
  { mode: 'sell', label: 'Sell' },
  { mode: 'ask', label: 'Place ask' },
  { mode: 'bid', label: 'Place bid' },
];

/** Allowances at or above 2^255 are a wallet's "unlimited" approval. */
const UNLIMITED = 1n << 255n;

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
  /** After delivery ends the ticket closes and points here: the page's Settlement sheet. */
  readonly onSettlement?: (() => void) | undefined;
  readonly className?: string | undefined;
}

/** Tabs and radios reach 44 px on phones and touch screens (DESIGN §6.9). */
const TAP = 'max-md:min-h-11 pointer-coarse:min-h-11';

/**
 * An order as its option reads in the field ("Ask"), short enough for the narrowest ticket: "#132 ·
 * $4.825 · 7 lots"; a resale ask says so ("· resale"), primary is the rule, and a primary ask after
 * delivery start says it is closed. A native select cannot wrap or end in an ellipsis, so the maker is
 * named beside the field's label instead ("from Ashgrove Compute"), never cut by the field's edge.
 */
const orderLabel = (o: BookOrder, kind: string, primaryClosed: boolean): string =>
  `#${o.id} · ${priceText(o.price)} · ${lotsText(o.remaining)}${kind === 'Ask' ? (o.source === Source.Resale ? ' · resale' : primaryClosed ? ' · closed' : '') : ''}`;

/**
 * "5 Dec 14:00–15:00 UTC" when the window ends on the day it starts, else both ends dated: "6 Dec 00:00 –
 * 7 Dec 00:00 UTC" (a day window), "5 Dec 23:00 – 6 Dec 00:00 UTC" (the last hour of a day).
 */
export function windowShort(start: bigint, end: bigint): string {
  const sameDay = start / 86_400n === end / 86_400n;
  return sameDay ? `${timeCell(start)}–${clockText(end)}` : `${timeCell(start)} – ${timeCell(end)} UTC`;
}

export function Ticket({ protocol, detail, names, symbol, mode, onMode, selectedId, onSelect, onSettlement, className }: TicketProps) {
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

  // Primary trading closes at delivery start; resale asks and bids trade until the window ends.
  const primaryClosed = env.now >= detail.series.start;
  const open = (o: BookOrder): boolean => !primaryClosed || o.source === Source.Resale;
  // The order the ticket acts on: the one picked in the book, else the best one that can be taken and is
  // not the account's own (during delivery the best resale ask), else the best one.
  const ask =
    mode === 'buy' ? (asks.find((o) => o.id === selectedId) ?? asks.find((o) => !mine(o) && open(o)) ?? asks.find((o) => !mine(o)) ?? asks[0]) : undefined;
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

  // the place tabs start at the series' minimum order; back on Buy or Sell, an untouched minimum is undone
  const beforeMin = useRef<string | null>(null);
  useEffect(() => {
    const place = mode === 'ask' || mode === 'bid';
    const min = detail.series.minLots;
    if (place) {
      const v = parseIntegerInput(lotsInput).value;
      if (v === undefined || v < min) {
        beforeMin.current = lotsInput;
        setLotsInput(String(min));
      }
    } else if (beforeMin.current !== null) {
      if (lotsInput === String(min)) setLotsInput(beforeMin.current);
      beforeMin.current = null;
    }
    // only a change of tab (or of the series' minimum) moves the lots
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, detail.series.minLots]);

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

  const approve = decision.steps.length > 1;
  const actLabel = (): string => {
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
    !primaryClosed &&
    ((mode === 'ask' && askSource === Source.Primary) || (mode === 'sell' && sellSource === Source.Primary) || (mode === 'buy' && ask?.source === Source.Primary) || mode === 'bid');

  // the total: what the taker pays (buy), what a bid locks, or what the seller receives
  const total: { label: string; value: bigint } | undefined =
    f.total !== undefined
      ? { label: mode === 'bid' ? 'Locked total' : 'Total (max cost)', value: f.total }
      : f.proceeds !== undefined
        ? { label: mode === 'sell' && sellSource === Source.Primary ? 'Paid at settlement, if delivered in full' : 'You receive', value: f.proceeds }
        : undefined;

  const rows: SummaryRow[] = [];
  const unitPrice = mode === 'buy' ? ask?.price : mode === 'sell' ? bid?.price : price.value;
  if (f.notional !== undefined) {
    rows.push({
      label: 'Notional',
      value: moneyText(f.notional),
      note: lots.value !== undefined && unitPrice !== undefined ? `${countText(lots.value)} × ${formatDTok(detail.series.lotDTok, { compact: true })} × ${priceText(unitPrice)}` : undefined,
    });
  }
  if (f.fillable !== undefined && mode === 'buy' && ask && open(ask)) {
    rows.push({
      label: <span title="the most lots whose default exposure the seller's collateral covers">Fillable now</span>,
      value: f.fillable === ask.remaining ? `all ${lotsText(ask.remaining)}` : `${lotsText(f.fillable)} of ${lotsText(ask.remaining)}`,
    });
  }
  const feeRow = (label: string): void => {
    if (f.fee !== undefined) rows.push({ label: `${label} ${f.feeBps !== undefined ? bpsText(f.feeBps) : ''}`.trim(), value: moneyText(f.fee) });
  };
  if (mode === 'buy') feeRow('Buyer fee');
  if (mode === 'bid') feeRow('Buyer fee, locked');
  if (mode === 'sell' && sellSource === Source.Resale) feeRow('Resale fee');
  if (mode === 'sell' && sellSource === Source.Primary && f.feeBps !== undefined) rows.push({ label: 'Seller fee at settlement', value: bpsText(f.feeBps) });
  if (f.exposure !== undefined) {
    rows.push({
      label: (
        <span title="what a total default would owe buyers at the reference price; held in collateral until the position settles">
          {mode === 'ask' ? 'Default exposure when filled' : 'Default exposure this sale adds'}
        </span>
      ),
      value: moneyText(f.exposure),
    });
  }
  if (f.collateralAfter !== undefined) rows.push({ label: 'Collateral required after', value: moneyText(f.collateralAfter) });
  if (f.collateralToFill !== undefined) rows.push({ label: 'Collateral to fill it all', value: moneyText(f.collateralToFill) });

  // what the order the ticket acts on allows: Max fills the most that can be taken
  const maxLots =
    mode === 'buy' && ask
      ? f.fillable !== undefined && f.fillable < ask.remaining && f.fillable > 0n
        ? f.fillable
        : ask.remaining
      : mode === 'sell' && bid
        ? sellSource === Source.Resale && account && account.units > 0n && account.units < bid.remaining
          ? account.units
          : bid.remaining
        : undefined;
  const ofText = mode === 'buy' && ask ? `of ${countText(ask.remaining)}` : mode === 'sell' && bid ? `of ${countText(bid.remaining)}` : lots.value === 1n ? 'lot' : 'lots';
  // after the window nothing trades: say so rather than what the order would need
  const closed = env.now >= detail.series.end ? `Trading closed at delivery end (${timeText(detail.series.end)})` : undefined;
  const dTok = lots.value !== undefined ? `= ${formatDTok(lots.value * detail.series.lotDTok)} for ${windowShort(detail.series.start, detail.series.end)}` : `1 lot = ${formatDTok(detail.series.lotDTok)}`;

  // balance after the order goes through (what it costs now, or what a resale pays now)
  const balanceAfter =
    account && decision.ok
      ? f.total !== undefined
        ? account.balance - f.total
        : mode === 'sell' && sellSource === Source.Resale && f.proceeds !== undefined
          ? account.balance + f.proceeds
          : undefined
      : undefined;

  const readOnly = isSnapshotChain(protocol.chainId);

  // after delivery ends nothing trades: the ticket says so and points to where holders go next
  if (closed) {
    return (
      <section className={cx(PANEL, 'p-4 sm:p-5', className)} aria-label="Trade ticket">
        <p className="text-ui">
          <span className="font-semibold text-fg">Trading closed</span> <span className="text-fg-2">at delivery end, {timeText(detail.series.end)}</span>
        </p>
        <p className="mt-2 text-caption text-fg-2">
          {detail.book.finalized
            ? 'Every seller is settled: holders redeem their share of the buyer pool in Settlement.'
            : 'Each seller settles once its delivery report is in or the report grace is over; holders redeem in Settlement after that.'}
          {account && account.units > 0n ? ` You hold ${lotsText(account.units)} of this series.` : ''}
        </p>
        {onSettlement ? (
          <button type="button" className={cx(buttonClass('secondary', 'md'), 'mt-4')} onClick={onSettlement}>
            <LinkArrow>Go to Settlement</LinkArrow>
          </button>
        ) : null}
      </section>
    );
  }

  let walletLine: ReactNode = null;
  if (!address) {
    walletLine = isDemoChain(protocol.chainId) ? (
      <div className="mt-3">
        <p className="text-caption text-fg-2">
          {readOnly ? 'View it as a seed account to see their side of the ticket:' : `Or act as a seed account${isLocalChain(protocol.chainId) ? ':' : '.'}`}
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" className={buttonClass('secondary', 'sm')} onClick={() => void actAs(13)}>
            {readOnly ? 'View as ' : ''}Indie developer · buyer
          </button>
          <button type="button" className={buttonClass('secondary', 'sm')} onClick={() => void actAs(5)}>
            {readOnly ? 'View as ' : ''}Brightwater DC · provider
          </button>
        </div>
      </div>
    ) : null;
  } else if (walletChainId !== protocol.chainId) {
    walletLine = (
      <p className="mt-3 text-caption text-fg-2">
        Wallet on chain {walletChainId ?? 'unknown'}; sending asks it to switch to {networkInfo(protocol.chainId).name}.
      </p>
    );
  }

  return (
    <section className={cx(PANEL, 'p-4 sm:p-5', className)} aria-label="Trade ticket">
      <div role="tablist" aria-label="Ticket" className={cx(SEGMENT, 'flex w-full')}>
        {MODES.map((m) => (
          <button
            key={m.mode}
            type="button"
            role="tab"
            aria-selected={mode === m.mode}
            className={cx(SEGMENT_ITEM, 'flex-1 px-2', TAP)}
            onClick={() => {
              onMode(m.mode);
              onSelect(undefined);
            }}
            onKeyDown={(e) => {
              const i = MODES.findIndex((x) => x.mode === mode);
              const next = e.key === 'ArrowRight' ? (i + 1) % MODES.length : e.key === 'ArrowLeft' ? (i + MODES.length - 1) % MODES.length : -1;
              if (next < 0) return;
              e.preventDefault();
              onMode(MODES[next]!.mode);
              onSelect(undefined);
              const tabs = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
              tabs?.[next]?.focus();
            }}
            tabIndex={mode === m.mode ? 0 : -1}
          >
            {m.label}
          </button>
        ))}
      </div>

      <div className="mt-4 flex flex-col gap-4">
        {mode === 'buy' ? (
          <div className="min-w-0">
            <FieldHead id="ticket-ask" label="Ask" maker={ask ? maker(ask) : undefined} mine={ask ? mine(ask) : false} />
            {asks.length === 0 ? (
              <p className="text-ui text-fg-3">No resting asks</p>
            ) : (
              <select id="ticket-ask" className={cx(FIELD, 'pr-8')} value={ask ? String(ask.id) : ''} onChange={(e) => onSelect(BigInt(e.target.value))}>
                {asks.map((o) => (
                  <option key={String(o.id)} value={String(o.id)}>
                    {orderLabel(o, 'Ask', primaryClosed)}
                    {mine(o) ? ' · yours' : ''}
                  </option>
                ))}
              </select>
            )}
          </div>
        ) : null}

        {mode === 'sell' ? (
          <>
            <div className="min-w-0">
              <FieldHead id="ticket-bid" label="Bid" maker={bid ? maker(bid) : undefined} mine={bid ? mine(bid) : false} />
              {bids.length === 0 ? (
                <p className="text-ui text-fg-3">No resting bids</p>
              ) : (
                <select id="ticket-bid" className={cx(FIELD, 'pr-8')} value={bid ? String(bid.id) : ''} onChange={(e) => onSelect(BigInt(e.target.value))}>
                  {bids.map((o) => (
                    <option key={String(o.id)} value={String(o.id)}>
                      {orderLabel(o, 'Bid', primaryClosed)}
                      {mine(o) ? ' · yours' : ''}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <SourcePicker name="sell-source" value={sellSource} onChange={setSellSource} primaryNote="sell new capacity as an eligible provider" resaleNote="deliver units you hold" />
          </>
        ) : null}

        {mode === 'ask' ? <SourcePicker name="ask-source" value={askSource} onChange={setAskSource} primaryNote="new capacity, collateralized" resaleNote="units you hold, escrowed" /> : null}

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

        <LotStepper
          id="ticket-lots"
          value={lotsInput}
          onChange={setLotsInput}
          min={mode === 'ask' || mode === 'bid' ? detail.series.minLots : 1}
          max={maxLots}
          unitText={ofText}
          error={lots.error}
          hint={dTok}
          onMax={maxLots !== undefined ? () => setLotsInput(String(maxLots)) : undefined}
        />
      </div>

      {total ? (
        <div className="mt-4 flex items-baseline justify-between gap-4 border-t border-rule pt-3">
          <span className="text-ui font-semibold text-fg">{total.label}</span>
          <span className="whitespace-nowrap text-right">
            <span className="type-figure text-fig-l text-fg">{moneyText(total.value)}</span> <span className="text-ui text-fg-3">{symbol}</span>
          </span>
        </div>
      ) : null}

      <div className="mt-3">
        <TxButton
          protocol={protocol}
          plan={plan}
          label={actLabel()}
          reason={reasonText(lots.error ?? ((mode === 'ask' || mode === 'bid') && price.error ? price.error : undefined) ?? decision.reason)}
          variant={mode === 'buy' ? 'primary' : mode === 'sell' ? 'ink' : 'secondary'}
          size="lg"
          block
          note={decision.ok && approve ? `${decision.steps.length} steps` : undefined}
          onDone={(ok) => {
            if (ok && (mode === 'ask' || mode === 'bid')) setPriceInput('');
          }}
        />
        {walletLine}
      </div>

      {decision.ok && decision.warning ? <p className="mt-3 border-l-2 border-caution-mark pl-3 text-caption text-caution">{decision.warning}</p> : null}

      {rows.length > 0 ? <TicketSummary rows={rows} className="mt-4 border-t border-rule pt-2" /> : null}

      {band && primaryInPlay ? (
        <p className="mt-3 text-caption text-fg-3">{captionText(`Primary prices: ${band}.`)}</p>
      ) : null}

      {account ? (
        <TicketNote className="mt-3 border-t border-rule pt-3">
          <p>
            <span className="whitespace-nowrap">
              Balance {moneyText(account.balance)} {symbol} ·
            </span>{' '}
            {balanceAfter !== undefined ? <span className="whitespace-nowrap">after this order {moneyText(balanceAfter)} ·</span> : null}
            {balanceAfter !== undefined ? ' ' : null}
            <span className="whitespace-nowrap">you hold {lotsText(account.units)}</span>
          </p>
          {decision.ok && decision.approveAmount !== undefined ? (
            <p>
              Approve {moneyText(decision.approveAmount)} first: CapacityExchange may move {allowanceWords(account.allowance)} of your {symbol} now.
            </p>
          ) : null}
          {account.allowance >= UNLIMITED ? <p className="text-caution">Unlimited approval to CapacityExchange · you can revoke it in your wallet</p> : null}
          {account.provider ? (
            <p>
              Collateral {moneyText(account.collateral.deposited)}, required {moneyText(account.collateral.required)}
              {account.collateral.exposure > 0n ? ` (default exposure ${moneyText(account.collateral.exposure)})` : ''}
            </p>
          ) : null}
        </TicketNote>
      ) : null}
    </section>
  );
}

const allowanceWords = (allowance: bigint): string => (allowance === 0n ? 'none' : `only ${moneyText(allowance)}`);

/** What stops the button, set to wrap cleanly: a date and time stay whole, no word alone on the last line. */
const reasonText = (reason: string | undefined): string | undefined => (reason === undefined ? undefined : captionText(reason));

/**
 * A select's label ("Ask", exactly: the field's accessible name) with the picked order's maker on the
 * same line, right-aligned, ending in an ellipsis with the whole name in its title when the ticket is narrow.
 */
function FieldHead({ id, label, maker, mine }: { readonly id: string; readonly label: string; readonly maker: string | undefined; readonly mine: boolean }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3">
      <label className={FIELD_LABEL} htmlFor={id}>
        {label}
      </label>
      {maker !== undefined ? (
        <span className="min-w-0 truncate text-caption text-fg-3" title={`from ${maker}${mine ? ' (yours)' : ''}`}>
          from <span className="text-fg-2">{maker}</span>
          {mine ? ' · yours' : ''}
        </span>
      ) : null}
    </div>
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
  const option = (source: number, label: string, note: string) => (
    <label className={cx('flex min-w-0 cursor-pointer items-baseline gap-2 text-ui text-fg max-md:items-center', TAP)}>
      <input type="radio" name={name} checked={value === source} onChange={() => onChange(source)} className="size-4 shrink-0 translate-y-0.5 accent-fg" />
      <span className="min-w-0">
        {label} <span className="text-caption text-fg-3">· {note}</span>
      </span>
    </label>
  );
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0">
      <legend className={FIELD_LABEL}>Source</legend>
      <div className="flex flex-col gap-2">
        {option(Source.Primary, 'Primary', primaryNote)}
        {option(Source.Resale, 'Resale', resaleNote)}
      </div>
    </fieldset>
  );
}
