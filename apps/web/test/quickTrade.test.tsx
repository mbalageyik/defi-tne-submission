/**
 * Quick trade on an index key's page (docs/DESIGN.md §4.4): which series it trades, and the transactions a
 * quick buy or sell sends (the same rules as the series ticket, lib/ticket.ts).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { capacityExchangeAbi, mockUsdcAbi, Side, Source } from '@tne/sdk';
import { defaultSeries, takeTxPlan, tradableSeriesOf } from '../src/components/cpi/QuickTrade.js';
import type { SeriesRow } from '../src/lib/market.js';
import type { TicketDecision } from '../src/lib/ticket.js';
import { ADDR, HOUR, order, protocol, SERIES, START } from './fixtures.js';

const P = protocol(31337);
const row = (id: bigint, over: Partial<SeriesRow> & { readonly startH?: bigint } = {}): SeriesRow =>
  ({
    id,
    series: { ...SERIES, start: START + (over.startH ?? 0n) * HOUR, end: START + ((over.startH ?? 0n) + 1n) * HOUR },
    ticker: `T${id}`,
    phase: 'trading',
    bestBid: null,
    bestAsk: null,
    lastPrint: null,
    volumeLots: 0n,
    volumeNotional: 0n,
    trades: 0,
    ...over,
  }) as SeriesRow;

describe('quick trade', () => {
  it('trades the open series of the key, soonest first', () => {
    const rows = [row(3n, { startH: 2n }), row(1n, { startH: 1n }), row(2n, { startH: 0n, phase: 'finalized' }), { ...row(4n), series: { ...SERIES, grade: 3 } } as SeriesRow];
    assert.deepEqual(tradableSeriesOf(rows, 'DGT.G2.EUW.D2').map((r) => r.id), [1n, 3n]);
  });

  it('starts on the soonest series with an order to take on its side', () => {
    const rows = [row(1n), row(2n, { startH: 1n, bestAsk: 2_455_000n }), row(3n, { startH: 2n, bestBid: 2_400_000n })];
    assert.equal(defaultSeries(rows, 'buy')?.id, 2n);
    assert.equal(defaultSeries(rows, 'sell')?.id, 3n);
    assert.equal(defaultSeries([row(9n)], 'buy')?.id, 9n);
    assert.equal(defaultSeries([], 'buy'), undefined);
  });

  it('approves the exact total, then buys with it as the cap', () => {
    const ask = order({ side: Side.Ask, price: 2_455_000n, id: 41n, maker: ADDR.brightwater });
    const decision: TicketDecision = { ok: true, reason: undefined, steps: ['approve-token', 'act'], approveAmount: 3_070_000n, figures: { total: 3_070_000n } };
    const plan = takeTxPlan(P, decision, { side: 'buy', ask, lots: 2n, source: Source.Primary, symbol: 'tUSDC' });
    assert.deepEqual(
      plan?.steps.map((s) => [s.request.functionName, s.request.args, s.request.abi === mockUsdcAbi || s.request.abi === capacityExchangeAbi]),
      [
        ['approve', [P.addresses.exchange, 3_070_000n], true],
        ['buy', [41n, 2n, 3_070_000n], true],
      ],
    );
  });

  it('sells into the bid as the source it holds, and sends nothing for a refused order', () => {
    const bid = order({ side: Side.Bid, price: 2_400_000n, id: 7n, maker: ADDR.fjord });
    const ok: TicketDecision = { ok: true, reason: undefined, steps: ['act'], approveAmount: undefined, figures: {} };
    assert.deepEqual(takeTxPlan(P, ok, { side: 'sell', bid, lots: 1n, source: Source.Resale, symbol: 'tUSDC' })?.steps.map((s) => [s.request.functionName, s.request.args]), [['sell', [7n, 1n, Source.Resale]]]);
    assert.equal(takeTxPlan(P, { ...ok, ok: false, reason: 'no' }, { side: 'sell', bid, lots: 1n, source: Source.Resale, symbol: 'tUSDC' }), null);
  });
});
