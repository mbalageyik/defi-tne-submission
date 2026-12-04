/**
 * The Wallet page (docs/DESIGN.md §4.12): the rules of lib/wallet.ts (estimates, time left, the total,
 * the withdrawal's checks and plan), its tables, the Trade link to the Sell ticket and the page before
 * a wallet is connected.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { WagmiProvider } from 'wagmi';
import { zeroAddress, type Address } from 'viem';
import { mockUsdcAbi, notional, seriesName, seriesTicker } from '@tne/sdk';
import { ToastProvider } from '../src/components/Toast.js';
import { AssetsPanel, breakdownParts, shareStatus, tokenRows, TotalPanel, tradeHref } from '../src/components/wallet/Assets.js';
import { NAV } from '../src/components/AppShell.js';
import { titleFor } from '../src/App.js';
import type { VaultView } from '../src/lib/assurance.js';
import type { SeriesBookData, SeriesRow } from '../src/lib/market.js';
import { createQueryClient } from '../src/lib/queryClient.js';
import type { Holding, HoldingsView } from '../src/lib/use.js';
import { wagmiConfig } from '../src/lib/wagmi.js';
import { basisText, checkSend, contractNames, maxText, planSend, timeLeft, tradable, unitEstimate, walletTotals } from '../src/lib/wallet.js';
import { initialTicketMode } from '../src/pages/Series.js';
import { WALLET_DEMO_ACCOUNTS, WalletPage } from '../src/pages/Wallet.js';
import { ADDR, HOUR, protocol, SERIES, START } from './fixtures.js';

const LOCAL = protocol(31337);
const BOOK: SeriesBookData = { primaryLots: 6n, settledLots: 0n, redeemedLots: 0n, sellerCount: 2, settledSellers: 0, escrow: 0n, buyerPool: 0n, redeemedAmount: 0n, finalized: false };

const holding = (seriesId: bigint, over: Partial<Holding> = {}): Holding => ({
  seriesId,
  ticker: seriesTicker(SERIES),
  series: SERIES,
  book: BOOK,
  phase: 'delivering',
  units: 2n,
  ratePerMinute: 20_000n,
  payout: null,
  ...over,
});

const row = (over: Partial<SeriesRow> = {}): SeriesRow =>
  ({
    id: 7n,
    series: SERIES,
    ticker: seriesTicker(SERIES),
    book: BOOK,
    phase: 'delivering',
    bestBid: null,
    bestAsk: null,
    lastPrint: null,
    volumeLots: 0n,
    volumeNotional: 0n,
    trades: 0,
    ...over,
  }) as SeriesRow;

const render = (node: ReactNode, path = '/'): string =>
  renderToStaticMarkup(
    <WagmiProvider config={wagmiConfig} reconnectOnMount={false}>
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={[path]}>
          <ToastProvider>
            <Routes>
              <Route path="*" element={node} />
            </Routes>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </WagmiProvider>,
  );

const text = (markup: string): string =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/ /g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

describe('wallet: what units are worth', () => {
  it('prices a finalized series by its payout, exactly', () => {
    const e = unitEstimate(holding(7n, { phase: 'finalized', payout: 2_940_000n }), row({ bestBid: 9_000_000n }));
    assert.deepEqual([e.amount, e.basis, basisText(e)], [2_940_000n, 'payout', 'redemption payout']);
  });

  it('prices a series that still trades at its best bid, else at its last print', () => {
    const h = holding(7n);
    const bid = unitEstimate(h, row({ bestBid: 2_450_000n, lastPrint: { price: 3_000_000n, blockNumber: 1n } }));
    assert.deepEqual([bid.amount, bid.basis, basisText(bid)], [notional(2_450_000n, 2n, SERIES.lotDTok), 'best-bid', 'at best bid']);
    const last = unitEstimate(h, row({ lastPrint: { price: 3_000_000n, blockNumber: 1n } }));
    assert.deepEqual([last.amount, last.basis], [notional(3_000_000n, 2n, SERIES.lotDTok), 'last-print']);
    // 2 units of a one-hour lot at $3.00 /M dTok: 2 × 600,000 dTok × $3 / 1M = $3.60
    assert.equal(last.amount, 3_600_000n);
  });

  it('leaves out what nothing prices: no bid and no print, or a payout that waits on settlement', () => {
    const none = unitEstimate(holding(7n), row());
    assert.deepEqual([none.amount, none.basis, none.why], [null, 'none', 'no bid and no print yet']);
    const settling = unitEstimate(holding(7n, { phase: 'settling' }), row({ bestBid: 1n }));
    assert.deepEqual([settling.amount, settling.why], [null, 'known once every seller settles']);
    assert.equal(unitEstimate(holding(7n, { phase: 'closed' }), undefined).amount, 0n);
  });

  it('trades only while resale runs', () => {
    assert.deepEqual(
      (['trading', 'delivering', 'awaiting-reports', 'settling', 'finalized', 'closed'] as const).map(tradable),
      [true, true, false, false, false, false],
    );
  });
});

describe('wallet: time left in the window', () => {
  it('counts down to the start with the whole window to draw', () => {
    const t = timeLeft(holding(7n, { phase: 'trading' }), START - 3n * HOUR);
    assert.deepEqual([t.text, t.dTokLeft, t.elapsed, t.live], ['starts in 3 h', 1_200_000n, 0, false]);
  });

  it('counts down to the end while it runs, with what is left to draw', () => {
    const t = timeLeft(holding(7n), START + 18n * 60n);
    assert.equal(t.text, 'ends in 42 min');
    assert.equal(t.dTokLeft, 20_000n * 42n);
    assert.equal(t.elapsed, 0.3);
    assert.equal(t.live, true);
  });

  it('says when it ended, and that nothing is left', () => {
    const t = timeLeft(holding(7n, { phase: 'settling' }), SERIES.end + 2n * HOUR);
    assert.deepEqual([t.text, t.dTokLeft, t.elapsed], ['ended 2 h ago', 0n, 1]);
    assert.equal(timeLeft(holding(7n, { phase: 'finalized' }), SERIES.end + HOUR).text, 'window over · finalized');
  });
});

describe('wallet: the total', () => {
  it('adds the wallet, the fund, the collateral and the priced units, and counts the unpriced', () => {
    const t = walletTotals({
      wallet: 10_000_000n,
      fund: 5_000_000n,
      collateral: 25_000_000n,
      units: [
        { amount: 3_600_000n, basis: 'best-bid', price: 3_000_000n },
        { amount: null, basis: 'none', price: null },
      ],
    });
    assert.deepEqual(t, { total: 43_600_000n, units: 3_600_000n, unpriced: 1, complete: true });
  });

  it('is not complete while a part is still read', () => {
    assert.equal(walletTotals({ wallet: 1n, fund: undefined, collateral: 0n, units: [] }).complete, false);
  });
});

describe('wallet: withdraw', () => {
  const contracts = contractNames(LOCAL);
  const base = { balance: 10_000_000n, self: ADDR.indie as Address, contracts, symbol: 'tUSDC' };
  const ok = (to: string, amount: string) => checkSend({ ...base, to, amount });

  it('sends a valid amount to another address, checksummed', () => {
    const c = ok(ADDR.fjord.toLowerCase(), '2.5');
    assert.deepEqual(c, { ok: true, to: ADDR.fjord, amount: 2_500_000n });
  });

  it('refuses a bad, zero, own or contract address', () => {
    assert.deepEqual(ok('', '1'), { ok: false, field: null, reason: 'Enter the address to send to' });
    assert.equal(ok('0x1234', '1').ok, false);
    assert.match((ok('0x1234', '1') as { reason: string }).reason, /^Not an address/);
    assert.match((ok(zeroAddress, '1') as { reason: string }).reason, /zero address/);
    assert.match((ok(ADDR.indie, '1') as { reason: string }).reason, /connected wallet itself/);
    assert.match((ok(LOCAL.addresses.exchange, '1') as { reason: string }).reason, /CapacityExchange contract/);
    assert.match((ok(LOCAL.addresses.usdc, '1') as { reason: string }).reason, /settlement token contract/);
  });

  it('refuses no amount, zero, too many decimals and more than the balance', () => {
    assert.deepEqual(ok(ADDR.fjord, ''), { ok: false, field: null, reason: 'Enter an amount' });
    assert.deepEqual(ok(ADDR.fjord, '0'), { ok: false, field: 'amount', reason: 'Enter an amount above zero' });
    assert.deepEqual(ok(ADDR.fjord, '1.0000001'), { ok: false, field: 'amount', reason: 'Use at most 6 decimal places' });
    assert.deepEqual(ok(ADDR.fjord, '10.000001'), { ok: false, field: 'amount', reason: 'More than your balance of $10.00 in tUSDC' });
    assert.deepEqual(checkSend({ ...base, balance: undefined, to: ADDR.fjord, amount: '1' }), { ok: false, field: null, reason: 'Reading your balance' });
  });

  it('plans one transfer of the settlement token', () => {
    const plan = planSend(LOCAL, ADDR.fjord, 2_500_000n, 'tUSDC');
    assert.equal(plan.steps.length, 1);
    const step = plan.steps[0]!;
    assert.equal(step.label, `Send $2.50 in tUSDC to ${ADDR.fjord.slice(0, 6)}…${ADDR.fjord.slice(-4)}`);
    assert.deepEqual(step.request, { address: LOCAL.addresses.usdc, abi: mockUsdcAbi, functionName: 'transfer', args: [ADDR.fjord, 2_500_000n] });
  });

  it('fills Max with the exact balance', () => {
    assert.deepEqual([maxText(10_000_000n), maxText(1_316_060_001n), maxText(0n)], ['10', '1316.060001', '0']);
  });
});

describe('wallet: the total and the assets', () => {
  const VIEW: HoldingsView = {
    head: { number: 420n, timestamp: START },
    now: START + 600n,
    seriesCount: 5,
    holdings: [holding(7n), holding(8n, { phase: 'finalized', payout: 2_940_000n }), holding(12n, { phase: 'settling' }), holding(9n, { phase: 'finalized', payout: 0n })],
  };
  const ROWS = new Map([['7', row({ bestBid: 2_450_000n })]]);
  const vault = {
    symbol: 'tneDAF',
    decimals: 12,
    exitRules: { cooldown: 86_400n, window: 2n * 86_400n },
    account: { address: ADDR.indie, shares: 5_000_000_000_000n, assets: 5_000_000n, maxWithdraw: 0n, maxRedeem: 0n, exit: null, balance: 10_000_000n, allowance: 0n },
  } as unknown as VaultView;
  const tokens = tokenRows({
    chainId: 31337,
    symbol: 'tUSDC',
    wallet: 10_000_000n,
    gas: 2_500_000_000_000_000_000n,
    gasSymbol: 'ETH',
    gasWhy: 'reading the chain',
    vault,
    console: undefined,
    now: START,
    onWithdraw: () => undefined,
  });

  it('opens a series on its Sell ticket', () => {
    assert.equal(tradeHref(7n), '/series/7?side=sell');
    assert.deepEqual([initialTicketMode('sell'), initialTicketMode('buy'), initialTicketMode(null), initialTicketMode('x')], ['sell', 'buy', 'buy', 'buy']);
  });

  it('lists the token rows: the settlement token, gas and the fund, and collateral only for a provider', () => {
    assert.deepEqual(
      tokens.map((r) => r.key),
      ['token', 'gas', 'fund'],
    );
    assert.equal(shareStatus(vault, START).text, 'no exit requested');
  });

  it('shows the tokens and the units in one table, with time left, estimates and Trade', () => {
    const html = render(<AssetsPanel protocol={LOCAL} tokens={tokens} view={VIEW} rows={ROWS} now={START + 18n * 60n} symbol="tUSDC" />);
    const t = text(html);
    assert.match(html, /role="tablist" aria-label="Assets"/);
    assert.match(html, /role="tab"[^>]*aria-selected="true"[^>]*>All/);
    assert.ok(t.includes('All 7 Tokens 3 Capacity units 4'), t);
    assert.ok(t.includes('tUSDC Test USDC · no value 10.00 tUSDC $10.00 in your wallet Withdraw'), t);
    assert.ok(t.includes('tneDAF Assurance Fund shares 5.00 tneDAF $5.00 at the share price no exit requested Manage'), t);
    assert.ok(html.includes('href="/series/7?side=sell"'), 'Trade opens the Sell ticket');
    assert.ok(html.includes(`aria-label="Trade ${seriesName(SERIES).full}"`), 'Trade names its series by its plain name');
    assert.match(html, />Redeem<\/button>/);
    assert.ok(t.includes('ends in 42 min'), t);
    assert.ok(t.includes('840k dTok left'), t);
    assert.ok(t.includes('at best bid'), t);
    assert.ok(t.includes('redemption payout'), t);
    assert.ok(t.includes('redeem after every seller settles'), t);
    assert.ok(t.includes('Show 1 finished series (nothing to redeem)'), t);
  });

  it('opens on the Tokens tab without the units', () => {
    const t = text(render(<AssetsPanel protocol={LOCAL} tokens={tokens} view={VIEW} rows={ROWS} now={START} symbol="tUSDC" initialTab="tokens" />));
    assert.ok(!t.includes('DGT.'), t);
    assert.ok(!t.includes('finished series'), t);
  });

  it('leads with the estimated total and the parts it adds up', () => {
    const totals = walletTotals({ wallet: 10_000_000n, fund: 5_000_000n, collateral: 0n, units: [{ amount: 3_600_000n, basis: 'best-bid', price: 1n }] });
    const t = text(render(<TotalPanel totals={totals} wallet={10_000_000n} fund={5_000_000n} collateral={0n} symbol="tUSDC" at={START} actions={<button type="button">Deposit</button>} />));
    assert.ok(t.startsWith('Estimated total value $18.60 tUSDC Available $10.00 Capacity units $3.60 Assurance Fund $5.00 Estimate: units at best bid, last print or payout'), t);
    assert.ok(!t.includes('Collateral'), 'no collateral line without a deposit');
    assert.deepEqual(breakdownParts({ totals, wallet: undefined, fund: undefined, collateral: 25_000_000n }).map(([l, v]) => `${l} ${v}`), [
      'Available —',
      'Capacity units $3.60',
      'Assurance Fund —',
      'Collateral $25.00',
    ]);
  });
});

describe('wallet: the page and the shell', () => {
  it('is in the main navigation and titles its route', () => {
    assert.ok(NAV.some((n) => n.to === '/wallet' && n.label === 'Wallet'));
    assert.equal(titleFor('/wallet'), 'Wallet · Exchange of AI');
  });

  it('asks for a wallet, offering the seed accounts that fit, before anything is read', () => {
    const t = text(render(<WalletPage />, '/wallet'));
    assert.match(t, /^Wallet Your assets Everything stays in your own wallet/);
    assert.ok(t.includes('Connect a wallet to see your assets, deposit and withdraw'), t);
    assert.deepEqual([...WALLET_DEMO_ACCOUNTS], [13, 11, 9, 5, 16]);
  });
});
