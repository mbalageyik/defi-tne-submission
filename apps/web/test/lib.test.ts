/**
 * Pure library modules: environment, networks, protocol resolution, formatting, input parsing, chips,
 * error explanations, the order book and series phases.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ContractFunctionRevertedError, encodeErrorResult, HttpRequestError, UserRejectedRequestError } from 'viem';
import { capacityExchangeAbi, IndexFlag, ProviderStatus, Side, SliceState, Source } from '@tne/sdk';
import { asksForDisplay, buildBook, toBookOrder } from '../src/lib/book.js';
import { appChains, networkInfo } from '../src/lib/chains.js';
import { ALL_INDEX_FLAG_CHIPS, DRIFT_HOLD_CHIP, holdKind, indexFlagChips, providerStatusChip, sliceStateChip, sourceChip, txChip } from '../src/lib/chips.js';
import { DEFAULT_GATEWAY_URL, DEFAULT_KEEPER_URL, gatewayUrlFor, readEnv } from '../src/lib/env.js';
import { explainError } from '../src/lib/errors.js';
import {
  allowanceText,
  bpsText,
  clockText,
  countText,
  dataClassText,
  gradeText,
  lotsText,
  moneyText,
  plural,
  priceText,
  provenanceText,
  regionText,
  relativeText,
  sliceValueText,
  timeCell,
  timeText,
  windowLengthText,
  windowText,
} from '../src/lib/format.js';
import { parseDecimalInput, parseIntegerInput } from '../src/lib/input.js';
import { chainFromUrl, getSelectedChainId, setSelectedChainId } from '../src/lib/network.js';
import { MARKET_CONTRACTS, resolveProtocol } from '../src/lib/protocol.js';
import { compareSeries, graceEndsAt, isOpenPhase, PHASE_INFO, seriesPhase, settleAvailability, type SeriesPhase } from '../src/lib/seriesState.js';
import { ADDR, ask, bid, CONTRACTS, deployment, END, HOUR, START } from './fixtures.js';

describe('env', () => {
  it('defaults to the local devnet, the default keeper and no gateway', () => {
    const env = readEnv({});
    assert.equal(env.defaultChainId, 31337);
    assert.deepEqual(env.rpcUrls, {});
    assert.equal(env.gatewayUrl, null);
    assert.equal(env.keeperUrl, DEFAULT_KEEPER_URL);
  });

  it('reads chain, RPC, gateway and keeper settings, trimming trailing slashes', () => {
    const env = readEnv({
      VITE_DEFAULT_CHAIN_ID: '43113',
      VITE_LOCAL_RPC_URL: 'http://127.0.0.1:9545/',
      VITE_FUJI_RPC_URL: 'https://fuji.example/rpc',
      VITE_L1_RPC_URL: 'http://127.0.0.1:9650/ext/bc/x/rpc',
      VITE_GATEWAY_URL: 'https://gw.example/',
      VITE_KEEPER_URL: 'http://127.0.0.1:9000',
    });
    assert.equal(env.defaultChainId, 43113);
    assert.deepEqual(env.rpcUrls, {
      31337: 'http://127.0.0.1:9545',
      43113: 'https://fuji.example/rpc',
      202612: 'http://127.0.0.1:9650/ext/bc/x/rpc',
    });
    assert.equal(env.gatewayUrl, 'https://gw.example');
    assert.equal(env.keeperUrl, 'http://127.0.0.1:9000');
  });

  it('rejects an unsupported default chain and malformed URLs, naming the variable', () => {
    assert.throws(() => readEnv({ VITE_DEFAULT_CHAIN_ID: '1' }), /VITE_DEFAULT_CHAIN_ID/);
    assert.throws(() => readEnv({ VITE_DEFAULT_CHAIN_ID: 'fuji' }), /VITE_DEFAULT_CHAIN_ID/);
    assert.throws(() => readEnv({ VITE_FUJI_RPC_URL: 'fuji.example' }), /VITE_FUJI_RPC_URL/);
  });

  it('asks the default gateway only on local chains unless one is configured', () => {
    const none = readEnv({});
    assert.equal(gatewayUrlFor(none, true), DEFAULT_GATEWAY_URL);
    assert.equal(gatewayUrlFor(none, false), null);
    const set = readEnv({ VITE_GATEWAY_URL: 'https://gw.example' });
    assert.equal(gatewayUrlFor(set, false), 'https://gw.example');
  });
});

describe('chains', () => {
  it('offers Local devnet, Fuji and the T&E L1 with RPC overrides', () => {
    // no deployment records: chains a record describes (our Avalanche L1) follow these, see l1Network.test.ts
    const chains = appChains(readEnv({ VITE_LOCAL_RPC_URL: 'http://127.0.0.1:9545' }), []);
    assert.deepEqual(
      chains.map((c) => c.id),
      [31337, 43113, 202612],
    );
    assert.equal(chains[0].rpcUrls.default.http[0], 'http://127.0.0.1:9545');
  });

  it('describes networks with a short label and the token symbol', () => {
    assert.equal(networkInfo(31337).short, 'LOCAL 31337');
    assert.equal(networkInfo(31337).tokenSymbol, 'tUSDC');
    assert.equal(networkInfo(31337).local, true);
    assert.equal(networkInfo(43113).short, 'FUJI 43113');
    assert.equal(networkInfo(43113).local, false);
    assert.equal(networkInfo(202612).short, 'T&E L1 202612');
    assert.equal(networkInfo(1).name, 'Chain 1');
  });
});

describe('network selection', () => {
  it('reads ?chain= from a hash route or the query string, for known chains only', () => {
    assert.equal(chainFromUrl('http://x/#/series/3?chain=43113'), 43113);
    assert.equal(chainFromUrl('http://x/?chain=202612#/'), 202612);
    assert.equal(chainFromUrl('http://x/#/?chain=1'), undefined);
    assert.equal(chainFromUrl('http://x/#/markets'), undefined);
  });

  it('switches the selected network and refuses unknown chains', () => {
    const before = getSelectedChainId();
    setSelectedChainId(43113);
    assert.equal(getSelectedChainId(), 43113);
    assert.throws(() => setSelectedChainId(1), RangeError);
    setSelectedChainId(before);
    assert.equal(getSelectedChainId(), before);
  });
});

describe('resolveProtocol', () => {
  it('maps a complete deployment to contract addresses and the scan start block', () => {
    const p = resolveProtocol(31337, [deployment(31337, CONTRACTS, 7)]);
    assert.equal(p.status, 'deployed');
    if (p.status !== 'deployed') return;
    assert.equal(p.addresses.exchange, CONTRACTS.CapacityExchange);
    assert.equal(p.addresses.usdc, CONTRACTS.USDC);
    assert.equal(p.addresses.desk, CONTRACTS.CommitmentDesk);
    assert.equal(p.fromBlock, 7n);
    assert.equal(p.explorer, null);
  });

  it('says "not deployed" and lists the networks that do carry the market', () => {
    const p = resolveProtocol(43113, [deployment(31337)]);
    assert.equal(p.status, 'not-deployed');
    if (p.status !== 'not-deployed') return;
    assert.equal(p.deployment, undefined);
    assert.deepEqual(p.missing, [...MARKET_CONTRACTS]);
    assert.deepEqual(
      p.elsewhere.map((n) => n.id),
      [31337],
    );
  });

  it('treats a chain whose deployment lacks market contracts as not deployed (the C-Chain side of l1 mode)', () => {
    const partial = deployment(31337, { USDC: CONTRACTS.USDC });
    const p = resolveProtocol(31337, [partial, deployment(202612)]);
    assert.equal(p.status, 'not-deployed');
    if (p.status !== 'not-deployed') return;
    assert.equal(p.deployment?.chainId, 31337);
    assert.ok(p.missing.includes('CapacityExchange'));
    assert.deepEqual(
      p.elsewhere.map((n) => n.id),
      [202612],
    );
  });

  it('takes the explorer from the deployment', () => {
    const p = resolveProtocol(43113, [deployment(43113)]);
    assert.equal(p.status === 'deployed' ? p.explorer : undefined, 'https://testnet.snowtrace.io');
  });
});

describe('format', () => {
  it('formats prices, money, counts, lots and bps exactly', () => {
    assert.equal(priceText(2_455_000n), '$2.455');
    assert.equal(moneyText(1_296_000_000n), '$1,296.00');
    assert.equal(allowanceText(3_122_760n), '$3.12');
    assert.equal(allowanceText(2n ** 256n - 1n), 'unlimited');
    assert.equal(allowanceText(2n ** 256n - 1n - 3_122_760n), 'unlimited', 'an infinite approval stays unlimited once spent from');
    assert.equal(sliceValueText(912_345n), '0.9123');
    assert.equal(countText(1_204n), '1,204');
    assert.equal(lotsText(1n), '1 lot');
    assert.equal(lotsText(12n), '12 lots');
    assert.equal(bpsText(600), '6.00%');
    assert.equal(plural(1, 'trade'), '1 trade');
    assert.equal(plural(3, 'series', 'series'), '3 series');
  });

  it('formats UTC times for captions, cells, clocks and windows', () => {
    assert.equal(timeText(START), '4 Dec 2026 11:00 UTC');
    assert.equal(timeCell(START), '4 Dec 11:00');
    assert.equal(clockText(START), '11:00 UTC');
    assert.equal(windowText(START, END), '4 Dec 2026 11:00–12:00 UTC');
    assert.equal(windowText(START, START + 86_400n), '4 Dec 2026 11:00 – 5 Dec 2026 11:00 UTC');
  });

  it('gives coarse relative times', () => {
    assert.equal(relativeText(START, START + 30n), 'now');
    assert.equal(relativeText(START + 42n * 60n, START), 'in 42 min');
    assert.equal(relativeText(START, START + 3n * HOUR), '3 h ago');
    assert.equal(relativeText(START + 2n * HOUR + 5n * 60n, START), 'in 2 h 5 min');
    assert.equal(relativeText(START + 2n * 86_400n + 4n * HOUR, START), 'in 2 d 4 h');
  });

  it('names grades, regions, data classes and windows', () => {
    assert.equal(gradeText(2), 'G2 Workhorse');
    assert.equal(regionText(1), 'EU West (EUW)');
    assert.equal(dataClassText(2), 'D2 ZDR');
    assert.equal(windowLengthText(0), '1 h');
    assert.equal(windowLengthText(99), '—');
  });

  it('builds provenance captions: chain, block, time, n and extras', () => {
    assert.equal(
      provenanceText({ chainId: 31337, block: 1_204n, at: START, n: [42, 'series'], extra: ['prices $/M dTok'] }),
      'chain 31337 · block 1,204 · 4 Dec 2026 11:00 UTC · n = 42 series · prices $/M dTok',
    );
    assert.equal(provenanceText({ chainId: 43113 }), 'chain 43113');
  });
});

describe('input parsing', () => {
  it('parses decimals exactly, with a leading $ allowed', () => {
    assert.deepEqual(parseDecimalInput('2.455', 6), { value: 2_455_000n, error: undefined });
    assert.deepEqual(parseDecimalInput(' $0.005 ', 6), { value: 5_000n, error: undefined });
    assert.deepEqual(parseDecimalInput('', 6), { value: undefined, error: undefined });
  });

  it('says what to change for invalid decimals', () => {
    assert.match(parseDecimalInput('2.4555555', 6).error ?? '', /at most 6 decimal places/);
    assert.match(parseDecimalInput('abc', 6).error ?? '', /number like/);
  });

  it('parses whole lots, refusing zero, fractions and overflow', () => {
    assert.deepEqual(parseIntegerInput('1,200'), { value: 1_200n, error: undefined });
    assert.equal(parseIntegerInput('0').error, 'Enter at least 1');
    assert.equal(parseIntegerInput('1.5').error, 'Enter a whole number');
    assert.equal(parseIntegerInput('18446744073709551616').error, 'That number is too large');
    assert.deepEqual(parseIntegerInput('  '), { value: undefined, error: undefined });
  });
});

describe('chips', () => {
  it('maps provider status to tone and variant', () => {
    assert.deepEqual(providerStatusChip(ProviderStatus.Qualified), { tone: 'ok', variant: 'outline', label: 'Qualified' });
    assert.equal(providerStatusChip(ProviderStatus.Provisional).variant, 'dashed');
    assert.deepEqual(
      [providerStatusChip(ProviderStatus.Suspended).tone, providerStatusChip(ProviderStatus.Suspended).variant],
      ['critical', 'solid'],
    );
    assert.equal(providerStatusChip(99).label, 'Status 99');
  });

  it('maps slice states, with the printed state solid', () => {
    const printed = sliceStateChip(SliceState.Printed);
    assert.equal(printed.tone, 'ok');
    assert.equal(printed.variant, 'solid');
    assert.equal(sliceStateChip(99).label, 'State 99');
  });

  it('decodes index flags into chips in bit order with descriptions', () => {
    const chips = indexFlagChips(IndexFlag.CARRIED | IndexFlag.NO_TRADES);
    assert.deepEqual(
      chips.map((c) => c.label),
      ['Carried', 'No trades'],
    );
    assert.ok(chips.every((c) => typeof c.title === 'string' && c.title.length > 0));
    assert.equal(ALL_INDEX_FLAG_CHIPS.length, 11, 'the ten flags and the drift hold beside the outlier hold');
    assert.equal(ALL_INDEX_FLAG_CHIPS[7]?.label, 'Drift hold');
    assert.deepEqual(indexFlagChips(0), []);
  });

  it('tells a drift hold from an outlier hold by the distance of the VWAP to the value the point carries', () => {
    const held = IndexFlag.OUTLIER_HOLD | IndexFlag.CARRIED;
    // carries $2.000; a VWAP of $2.500 is 25% away (inside the 30% band): the drift test held it
    assert.equal(holdKind(held, { value: 2_000_000n, vwap: 2_500_000n }), 'drift');
    assert.deepEqual(indexFlagChips(held, { value: 2_000_000n, vwap: 2_500_000n }).map((c) => c.label), ['Drift hold', 'Carried']);
    // a VWAP of $2.700 is 35% away: the outlier band held it
    assert.equal(holdKind(held, { value: 2_000_000n, vwap: 2_700_000n }), 'outlier');
    assert.deepEqual(indexFlagChips(held, { value: 2_000_000n, vwap: 2_700_000n }).map((c) => c.label), ['Outlier hold', 'Carried']);
    assert.equal(holdKind(IndexFlag.SUFFICIENT, { value: 2_000_000n, vwap: 2_500_000n }), null, 'not held');
    assert.deepEqual(indexFlagChips(held).map((c) => c.label), ['Outlier hold', 'Carried'], 'without the values');
    assert.match(DRIFT_HOLD_CHIP.title ?? '', /more than 50% from the value 24 periods back/);
  });

  it('maps sources and transaction states', () => {
    assert.equal(sourceChip(Source.Primary).label, 'Primary');
    assert.equal(sourceChip(Source.Resale).label, 'Resale');
    assert.equal(txChip('pending').variant, 'dashed');
    assert.equal(txChip('failed').tone, 'critical');
    assert.equal(txChip('confirmed').tone, 'ok');
  });
});

describe('explainError', () => {
  const revert = (errorName: 'TradingClosed' | 'SlippageExceeded', args: readonly bigint[]) =>
    new ContractFunctionRevertedError({
      abi: capacityExchangeAbi,
      functionName: 'buy',
      data: encodeErrorResult({ abi: capacityExchangeAbi, errorName, args } as never),
    });

  it('turns a decoded custom error into a sentence with its name', () => {
    const e = explainError(revert('TradingClosed', [3n]));
    assert.equal(e.title, 'Trading in this series has closed (TradingClosed)');
    assert.equal(e.errorName, 'TradingClosed');
    assert.equal(e.rejected, false);
    assert.equal(explainError(revert('SlippageExceeded', [2n, 1n])).title, 'The cost is above the maximum you accepted (SlippageExceeded)');
  });

  it('recognises a rejection in the wallet', () => {
    const e = explainError(new UserRejectedRequestError(new Error('User rejected the request.')));
    assert.equal(e.title, 'Request rejected in the wallet');
    assert.equal(e.rejected, true);
    assert.equal(explainError({ code: 4001, message: 'denied' }).rejected, true);
  });

  it('says when the RPC cannot be reached', () => {
    const e = explainError(new HttpRequestError({ url: 'http://127.0.0.1:8545', details: 'fetch failed' }));
    assert.equal(e.title, 'Could not reach the network RPC');
  });

  it('falls back to the first line of the message', () => {
    assert.equal(explainError(new Error('boom\nstack')).title, 'boom');
  });
});

describe('order book', () => {
  it('sorts asks ascending and bids descending, earlier orders first at equal prices', () => {
    const a1 = ask(2_455_000n, { id: 10n, createdAt: 2n });
    const a2 = ask(2_455_000n, { id: 9n, createdAt: 1n });
    const a3 = ask(2_470_000n, { id: 11n });
    const b1 = bid(2_430_000n, { id: 12n });
    const b2 = bid(2_400_000n, { id: 13n });
    const book = buildBook([a3, b2, a1, b1, a2]);
    assert.deepEqual(
      book.asks.map((o) => o.id),
      [9n, 10n, 11n],
    );
    assert.deepEqual(
      book.bids.map((o) => o.id),
      [12n, 13n],
    );
    assert.equal(book.bestAsk?.id, 9n);
    assert.equal(book.bestBid?.id, 12n);
    assert.equal(book.spread, 25_000n);
    assert.equal(book.askLots, 18n);
    assert.equal(book.bidLots, 12n);
    assert.deepEqual(
      asksForDisplay(book).map((o) => o.id),
      [11n, 10n, 9n],
    );
  });

  it('leaves out inactive and empty orders and keeps a crossed book visible', () => {
    const book = buildBook([ask(2_400_000n, { id: 1n }), ask(2_000_000n, { id: 2n, active: false }), ask(2_100_000n, { id: 3n, remaining: 0n }), bid(2_450_000n, { id: 4n })]);
    assert.deepEqual(
      book.asks.map((o) => o.id),
      [1n],
    );
    assert.equal(book.spread, -50_000n);
  });

  it('has no spread with one side empty', () => {
    const book = buildBook([bid(2_400_000n)]);
    assert.equal(book.spread, undefined);
    assert.equal(book.bestAsk, undefined);
    assert.equal(book.askLots, 0n);
  });

  it('normalizes getOrder results', () => {
    const o = toBookOrder(5n, {
      seriesId: 2n,
      maker: ADDR.kestrel,
      side: Side.Bid,
      source: Source.Resale,
      price: 1_000n,
      lots: 4n,
      remaining: 3n,
      createdAt: 9n,
      active: true,
    });
    assert.deepEqual(o, { id: 5n, seriesId: 2n, maker: ADDR.kestrel, side: 1, source: 1, price: 1_000n, lots: 4n, remaining: 3n, createdAt: 9n, active: true });
  });
});

describe('series phases', () => {
  const base = { start: START, end: END, finalized: false, sellerCount: 2, reportGrace: HOUR };

  it('follows the clock through trading, delivery, reports and settlement', () => {
    assert.equal(seriesPhase({ ...base, now: START - 1n }), 'trading');
    assert.equal(seriesPhase({ ...base, now: START }), 'delivering');
    assert.equal(seriesPhase({ ...base, now: END }), 'awaiting-reports');
    assert.equal(seriesPhase({ ...base, now: END + HOUR }), 'settling');
    assert.equal(seriesPhase({ ...base, now: END + 10n, finalized: true }), 'finalized');
    assert.equal(seriesPhase({ ...base, now: START - 1n, finalized: true }), 'finalized');
  });

  it('is closed when the window ended without a primary trade', () => {
    assert.equal(seriesPhase({ ...base, sellerCount: 0, now: END + 1n }), 'closed');
    assert.equal(seriesPhase({ ...base, sellerCount: 0, now: START - 1n }), 'trading');
  });

  it('settles before the grace ends once every unsettled seller has a report', () => {
    const now = END + 60n;
    assert.equal(seriesPhase({ ...base, now, sellers: [{ settled: false, hasReport: true }, { settled: true, hasReport: false }] }), 'settling');
    assert.equal(seriesPhase({ ...base, now, sellers: [{ settled: false, hasReport: true }, { settled: false, hasReport: false }] }), 'awaiting-reports');
  });

  it('counts finalized and closed as not open', () => {
    const open: SeriesPhase[] = ['trading', 'delivering', 'awaiting-reports', 'settling'];
    assert.ok(open.every(isOpenPhase));
    assert.equal(isOpenPhase('finalized'), false);
    assert.equal(isOpenPhase('closed'), false);
    for (const phase of Object.keys(PHASE_INFO) as SeriesPhase[]) assert.ok(PHASE_INFO[phase].description.length > 0);
  });

  it('orders series: trading by start, then by end, finished series newest first, ties by id', () => {
    const s = (id: bigint, phase: SeriesPhase, start: bigint, end: bigint) => ({ id, phase, start, end });
    const rows = [
      s(1n, 'finalized', START - 3n * HOUR, START - 2n * HOUR),
      s(2n, 'trading', START + 2n * HOUR, START + 3n * HOUR),
      s(3n, 'delivering', START, END),
      s(4n, 'trading', START + HOUR, START + 2n * HOUR),
      s(5n, 'finalized', START - 2n * HOUR, START - HOUR),
      s(6n, 'settling', START - HOUR, START),
      s(7n, 'trading', START + HOUR, START + 2n * HOUR),
    ];
    assert.deepEqual(
      [...rows].sort(compareSeries).map((r) => r.id),
      [4n, 7n, 2n, 3n, 6n, 5n, 1n],
    );
  });

  it('says when a seller can be settled', () => {
    const at = (now: bigint, extra: Partial<Parameters<typeof settleAvailability>[0]> = {}) =>
      settleAvailability({ now, end: END, reportGrace: HOUR, lots: 4n, settled: false, hasReport: false, ...extra });
    assert.deepEqual(at(END - 1n), { can: false, reason: 'The delivery window has not ended', until: END });
    assert.deepEqual(at(END + 1n), { can: false, reason: 'Waiting for the delivery report', until: END + HOUR });
    assert.deepEqual(at(END + 1n, { hasReport: true }), { can: true, basis: 'report' });
    assert.deepEqual(at(END + HOUR), { can: true, basis: 'grace' });
    assert.deepEqual(at(END + HOUR, { settled: true }), { can: false, reason: 'Already settled' });
    assert.deepEqual(at(END + HOUR, { lots: 0n }), { can: false, reason: 'No primary position' });
    assert.equal(graceEndsAt(END, HOUR), END + HOUR);
  });
});
