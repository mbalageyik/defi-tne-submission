/** The trade ticket's rules (lib/ticket.ts), mirroring CapacityExchange's checks. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ProviderKind, ProviderStatus, quoteBuy, Source } from '@tne/sdk';
import { fillExposure, primaryPriceFloor } from '../src/lib/collateral.js';
import { askFill, eligibilityReason, NO_REFERENCE, planBuy, planPlaceAsk, planPlaceBid, planSell, primaryBandText, sellSources } from '../src/lib/ticket.js';
import { ADDR, ask, bid, buyer, END, env, HOUR, PARAMS, provider, SERIES, START } from './fixtures.js';

const PRICE = 2_455_000n; // $2.455 /M dTok
const LOT = 600_000n; // dTok per lot (1 h at 10,000 dTPM)
const notional = (price: bigint, lots: bigint): bigint => (price * lots * LOT) / 1_000_000n;

describe('planBuy', () => {
  it('quotes notional, the primary buyer fee and the total, and approves exactly the total first', () => {
    const d = planBuy(env(), ask(PRICE), 2n);
    const q = quoteBuy(PRICE, 2n, LOT, Source.Primary);
    assert.equal(d.ok, true);
    assert.deepEqual(d.steps, ['approve-token', 'act']);
    assert.equal(d.approveAmount, q.total);
    assert.equal(d.figures.notional, notional(PRICE, 2n));
    assert.equal(d.figures.notional, 2_946_000n);
    assert.equal(d.figures.fee, 176_760n);
    assert.equal(d.figures.feeBps, 600);
    assert.equal(d.figures.total, 3_122_760n);
  });

  it('skips the approval when the allowance covers the total', () => {
    const d = planBuy(env({ account: buyer({ allowance: 10_000_000n }) }), ask(PRICE), 2n);
    assert.deepEqual(d.steps, ['act']);
    assert.equal(d.approveAmount, undefined);
  });

  it('charges the resale fee on a resale ask, which stays open after delivery starts', () => {
    const resale = ask(PRICE, { source: Source.Resale, maker: ADDR.fjord });
    const d = planBuy(env({ now: START + 60n }), resale, 1n);
    assert.equal(d.ok, true);
    assert.equal(d.figures.feeBps, 50);
    assert.equal(d.figures.fee, (notional(PRICE, 1n) * 50n) / 10_000n);
  });

  it('gives the first reason the contract would reject, in order', () => {
    assert.equal(planBuy(env(), undefined, 1n).reason, 'Pick an ask from the book');
    assert.equal(planBuy(env(), ask(PRICE), undefined).reason, 'Enter a whole number of lots');
    assert.equal(planBuy(env(), ask(PRICE, { id: 77n, remaining: 3n }), 4n).reason, 'Ask #77 has 3 lots left');
    assert.equal(planBuy(env({ paused: true }), ask(PRICE), 1n).reason, 'Trading is paused by governance');
    assert.match(planBuy(env({ now: START }), ask(PRICE), 1n).reason ?? '', /^Primary trading closed at delivery start \(4 Dec 2026 11:00 UTC\)$/);
    assert.match(planBuy(env({ now: END }), ask(PRICE, { source: Source.Resale }), 1n).reason ?? '', /^Trading closed at delivery end/);
    assert.equal(planBuy(env({ account: undefined }), ask(PRICE), 1n).reason, 'Connect a wallet to buy');
    assert.equal(planBuy(env({ account: buyer({ address: ADDR.brightwater }) }), ask(PRICE), 1n).reason, 'This is your own ask; cancel it instead');
    assert.equal(
      planBuy(env({ account: buyer({ balance: 1_000_000n }) }), ask(PRICE), 2n).reason,
      'Balance $1.00 tUSDC is below the total $3.12',
    );
  });

  it('keeps the figures when blocked, so the ticket still shows the cost', () => {
    const d = planBuy(env({ account: undefined }), ask(PRICE), 2n);
    assert.equal(d.ok, false);
    assert.deepEqual(d.steps, []);
    assert.equal(d.figures.total, 3_122_760n);
  });
});

describe('planSell', () => {
  it('lets a holder resell into a bid, approving the market contract for units first', () => {
    const d = planSell(env({ now: START + 60n, account: buyer({ units: 5n }) }), bid(PRICE), 2n, Source.Resale);
    assert.equal(d.ok, true);
    assert.deepEqual(d.steps, ['approve-units', 'act']);
    const gross = notional(PRICE, 2n);
    assert.equal(d.figures.fee, (gross * 50n) / 10_000n);
    assert.equal(d.figures.proceeds, gross - (gross * 50n) / 10_000n);
  });

  it('needs no unit approval once approved for all', () => {
    const d = planSell(env({ account: buyer({ units: 5n, approvedForAll: true }) }), bid(PRICE), 2n, Source.Resale);
    assert.deepEqual(d.steps, ['act']);
  });

  it('refuses a resale beyond the units held', () => {
    assert.equal(planSell(env({ account: buyer({ units: 1n }) }), bid(PRICE), 2n, Source.Resale).reason, 'You hold 1 lot of this series');
  });

  it('lets an eligible provider sell primary capacity before start, with the collateral after the fill', () => {
    const d = planSell(env({ account: provider() }), bid(PRICE), 2n, Source.Primary);
    assert.equal(d.ok, true);
    assert.deepEqual(d.steps, ['act']);
    assert.equal(d.figures.proceeds, notional(PRICE, 2n));
    assert.equal(d.figures.feeBps, 300);
    assert.equal(d.figures.collateralAfter, 5_000_000_000n);
  });

  it('refuses primary selling to non-providers, the ineligible and the undercollateralised', () => {
    assert.equal(planSell(env(), bid(PRICE), 1n, Source.Primary).reason, 'Only registered providers sell new capacity; holders can resell units');
    const wrongGrade = provider({ eligible: false, provider: { kind: ProviderKind.Local, status: ProviderStatus.Qualified, grade: 3, region: 1, dataClass: 1 } });
    assert.equal(planSell(env({ account: wrongGrade }), bid(PRICE), 1n, Source.Primary).reason, 'Qualified for G3 · EUW · D1; this series needs G2 · EUW · D2');
    const thin = provider({ collateral: { deposited: 1_000_000_000n, required: 0n, openNotional: 0n } });
    assert.match(planSell(env({ account: thin }), bid(PRICE), 1n, Source.Primary).reason ?? '', /^Collateral \$1,000\.00 is below the \$5,000\.00 required after this order/);
    assert.equal(planSell(env({ now: START, account: provider() }), bid(PRICE), 1n, Source.Primary).ok, false);
  });

  it("refuses hitting the account's own bid", () => {
    assert.equal(planSell(env({ account: buyer({ address: ADDR.atlas, units: 3n }) }), bid(PRICE), 1n, Source.Resale).reason, 'This is your own bid; cancel it instead');
  });
});

describe('eligibilityReason', () => {
  it('explains provisional and suspended providers', () => {
    const p = (status: number) => provider({ eligible: false, provider: { kind: ProviderKind.Local, status, grade: 2, region: 1, dataClass: 2 } });
    assert.match(eligibilityReason(p(ProviderStatus.Provisional), SERIES) ?? '', /provisional/);
    assert.match(eligibilityReason(p(ProviderStatus.Suspended), SERIES) ?? '', /suspended/);
    assert.equal(eligibilityReason(provider(), SERIES), undefined);
  });
});

describe('planPlaceAsk', () => {
  it('rests a primary ask for an eligible provider with enough collateral', () => {
    const d = planPlaceAsk(env({ account: provider() }), PRICE, 3n, Source.Primary);
    assert.equal(d.ok, true);
    assert.deepEqual(d.steps, ['act']);
    assert.equal(d.figures.notional, notional(PRICE, 3n));
  });

  it('checks price against the tick and lots against the series minimum', () => {
    assert.equal(planPlaceAsk(env({ account: provider() }), undefined, 3n, Source.Primary).reason, 'Enter a price above zero');
    assert.equal(planPlaceAsk(env({ account: provider() }), 2_456_000n, 3n, Source.Primary).reason, 'The price must be a multiple of $0.005');
    const daily = { ...SERIES, minLots: 10 };
    assert.equal(planPlaceAsk(env({ series: daily, account: provider() }), PRICE, 3n, Source.Primary).reason, 'The minimum order in this series is 10 lots');
  });

  it('rests a resale ask from units held, approving units first', () => {
    const d = planPlaceAsk(env({ now: START + 10n, account: buyer({ units: 4n }) }), PRICE, 4n, Source.Resale);
    assert.deepEqual(d.steps, ['approve-units', 'act']);
    assert.equal(planPlaceAsk(env({ account: buyer({ units: 1n }) }), PRICE, 4n, Source.Resale).reason, 'You hold 1 lot of this series');
  });

  it('closes primary asks at delivery start and every ask at the end', () => {
    assert.match(planPlaceAsk(env({ now: START, account: provider() }), PRICE, 1n, Source.Primary).reason ?? '', /^Primary trading closed/);
    assert.match(planPlaceAsk(env({ now: END, account: buyer({ units: 2n }) }), PRICE, 1n, Source.Resale).reason ?? '', /^Trading closed at delivery end/);
  });
});

describe('planPlaceBid', () => {
  it('locks notional plus the primary buyer fee and approves that amount', () => {
    const d = planPlaceBid(env(), PRICE, 2n);
    const gross = notional(PRICE, 2n);
    const lock = gross + (gross * 600n) / 10_000n;
    assert.equal(d.ok, true);
    assert.deepEqual(d.steps, ['approve-token', 'act']);
    assert.equal(d.approveAmount, lock);
    assert.equal(d.figures.total, lock);
    assert.equal(d.figures.fee, lock - gross);
  });

  it('is allowed during delivery (until the end) and refused without funds', () => {
    assert.equal(planPlaceBid(env({ now: START + HOUR / 2n }), PRICE, 1n).ok, true);
    assert.match(planPlaceBid(env({ account: buyer({ balance: 0n }) }), PRICE, 1n).reason ?? '', /^Balance \$0\.00 tUSDC is below the \$\d/);
    assert.equal(planPlaceBid(env({ account: undefined }), PRICE, 1n).reason, 'Connect a wallet to place a bid');
  });
});

describe('sellSources', () => {
  it('offers primary to eligible providers before start and resale to holders before end', () => {
    assert.deepEqual(sellSources(env({ account: provider() })), [Source.Primary]);
    assert.deepEqual(sellSources(env({ account: provider({ units: 2n }) })), [Source.Primary, Source.Resale]);
    assert.deepEqual(sellSources(env({ now: START, account: provider({ units: 2n }) })), [Source.Resale]);
    assert.deepEqual(sellSources(env({ now: END, account: provider({ units: 2n }) })), []);
    assert.deepEqual(sellSources(env({ account: undefined })), [Source.Primary, Source.Resale]);
  });
});

describe('primary price floor and default exposure (security review C1, C2, C5)', () => {
  // the key's reference price is $2.500: primary prices must be at least $1.750 (70%), on the $0.005 tick
  const REFERENCE = { price: 2_500_000n, source: 'index' as const, floorBps: 7_000n };
  const withRef = (extra: Parameters<typeof env>[0] = {}) => env({ reference: REFERENCE, ...extra });
  // a lot at $2.455 adds ceil(600,000 × (($2.500 - $2.455) + max(15% × $2.500, $0.25) + $0.000001)) = $0.252001
  const LOT_EXPOSURE = 252_001n;

  it('states the allowed range: 70% of the reference price, up to the tick, and its source', () => {
    assert.equal(primaryPriceFloor(REFERENCE, SERIES.tick), 1_750_000n);
    assert.equal(primaryPriceFloor({ price: 2_501_000n, floorBps: 7_000n }, 5_000n), 1_755_000n, 'rounded up to the tick');
    assert.equal(primaryPriceFloor({ price: 0n, floorBps: 7_000n }, 5_000n), null);
    assert.equal(primaryBandText(REFERENCE, SERIES.tick), "at least $1.750: 70% of the reference price $2.500 (the key's official index value)");
    assert.match(primaryBandText({ ...REFERENCE, source: 'governance' }, SERIES.tick) ?? '', /set by governance until the key has an index value/);
    assert.equal(primaryBandText(undefined, SERIES.tick), undefined, 'no floor on a deployment without one');
    assert.equal(fillExposure(1n, LOT, PRICE, REFERENCE.price, PARAMS), LOT_EXPOSURE);
  });

  it('refuses a primary ask below the floor, or on a key without a reference, before the wallet opens', () => {
    const low = planPlaceAsk(withRef({ account: provider() }), 1_745_000n, 1n, Source.Primary);
    assert.equal(low.reason, "Primary asks in this series must be at least $1.750: 70% of the reference price $2.500 (the key's official index value)");
    assert.equal(planPlaceAsk(withRef({ account: provider() }), 1_750_000n, 1n, Source.Primary).ok, true, 'at the floor');
    assert.equal(planPlaceAsk(env({ reference: { ...REFERENCE, price: 0n, source: null }, account: provider() }), PRICE, 1n, Source.Primary).reason, NO_REFERENCE);
    assert.equal(planPlaceAsk(withRef({ account: provider({ units: 3n }) }), 1_000_000n, 1n, Source.Resale).ok, true, 'resale asks have no floor');
  });

  it('shows what a resting primary ask needs to fill in full, and warns when the collateral covers only part', () => {
    const covered = planPlaceAsk(withRef({ account: provider() }), PRICE, 2n, Source.Primary);
    assert.equal(covered.ok, true);
    assert.equal(covered.figures.exposure, 504_002n, 'rounded up once, on the whole fill');
    assert.equal(covered.figures.collateralToFill, 5_000_000_000n, 'the data center minimum dominates');
    assert.equal(covered.warning, undefined);
    // a local provider at its $25 minimum, $24.99 already exposed: one more lot does not fit
    const tight = provider({ provider: { kind: ProviderKind.Local, status: ProviderStatus.Qualified, grade: 2, region: 1, dataClass: 2 }, collateral: { deposited: 25_200_000n, required: 25_000_000n, openNotional: 1_000_000n, exposure: 24_990_000n } });
    const part = planPlaceAsk(withRef({ account: tight }), PRICE, 3n, Source.Primary);
    assert.equal(part.ok, true, 'placing reserves notional only');
    assert.equal(part.figures.collateralToFill, 24_990_000n + 756_002n);
    assert.equal(part.warning, 'Buyers can fill none of it until you deposit $0.55 more: each fill adds its default exposure to your requirement');
  });

  it('counts the open default exposure at placement, as placeAsk does', () => {
    // a local provider slashed on another series: $30 deposited, $40 still exposed on unsettled fills
    const slashed = provider({
      provider: { kind: ProviderKind.Local, status: ProviderStatus.Qualified, grade: 2, region: 1, dataClass: 2 },
      collateral: { deposited: 30_000_000n, required: 40_000_000n, openNotional: 10_000_000n, exposure: 40_000_000n },
    });
    for (const d of [planPlaceAsk(withRef({ account: slashed }), PRICE, 1n, Source.Primary), planPlaceAsk(env({ account: slashed }), PRICE, 1n, Source.Primary)]) {
      assert.equal(d.ok, false);
      assert.equal(d.figures.collateralAfter, 40_000_000n);
      assert.equal(d.reason, 'Collateral $30.00 is below the $40.00 required after this order; deposit more on Provide');
    }
  });

  it('refuses to buy an ask now below the floor, or more lots than its maker can cover', () => {
    const maker = { deposited: 10_000_000_000n, required: 5_000_000_000n, openNotional: 0n, exposure: 0n };
    const makers = new Map([[ADDR.brightwater.toLowerCase(), maker]]);
    assert.match(planBuy(withRef(), ask(1_700_000n), 1n).reason ?? '', /^This ask is below 70% of the reference price \$2\.500 now: it cannot be filled until the seller reprices$/);
    assert.equal(planBuy(withRef({ makers }), ask(PRICE), 2n).ok, true);
    assert.equal(planBuy(withRef({ makers }), ask(PRICE), 2n).figures.fillable, ask(PRICE).remaining, 'all of it');
    const short = new Map([[ADDR.brightwater.toLowerCase(), { ...maker, deposited: 5_000_000_000n, exposure: 4_999_500_000n }]]);
    const one = planBuy(withRef({ makers: short }), ask(PRICE), 2n);
    assert.equal(one.figures.fillable, 1n);
    assert.equal(one.reason, "The seller's collateral covers 1 lot of this ask now: buy at most that");
    assert.equal(planBuy(withRef({ makers: short }), ask(PRICE), 1n).ok, true);
    const under = new Map([[ADDR.brightwater.toLowerCase(), { ...maker, deposited: 4_000_000_000n }]]);
    assert.equal(planBuy(withRef({ makers: under }), ask(PRICE), 1n).reason, "The seller's collateral does not cover the default exposure of a fill: this ask cannot be filled now");
    assert.equal(planBuy(withRef({ makers: under }), ask(PRICE, { source: Source.Resale, maker: ADDR.fjord }), 1n).ok, true, 'resale asks need no collateral');
    assert.equal(askFill(withRef({ makers: under }), ask(PRICE, { source: Source.Resale })), undefined);
  });

  it('adds the default exposure of a primary sale to the seller requirement, and keeps bids below the floor to resale', () => {
    const sale = planSell(withRef({ account: provider() }), bid(PRICE), 2n, Source.Primary);
    assert.equal(sale.ok, true);
    assert.equal(sale.figures.exposure, 504_002n);
    const exposed = provider({ collateral: { deposited: 5_000_300_000n, required: 5_000_000_000n, openNotional: 0n, exposure: 5_000_000_000n } });
    const short = planSell(withRef({ account: exposed }), bid(PRICE), 2n, Source.Primary);
    assert.equal(short.figures.collateralAfter, 5_000_504_002n);
    assert.equal(short.reason, 'Collateral $5,000.30 is below the $5,000.50 required after this order (this sale adds $0.50 of default exposure); deposit more on Provide');
    assert.match(planSell(withRef({ account: provider() }), bid(1_700_000n), 1n, Source.Primary).reason ?? '', /^This bid is below 70% of the reference price \$2\.500: new capacity cannot fill it, only units resold$/);
    const lowBid = planPlaceBid(withRef({ account: buyer({ balance: 10_000_000n }) }), 1_700_000n, 1n);
    assert.equal(lowBid.ok, true);
    assert.match(lowBid.warning ?? '', /^Below 70% of the reference price \$2\.500: only holders reselling units can fill this bid/);
    assert.equal(planPlaceBid(withRef({ account: buyer({ balance: 10_000_000n }) }), PRICE, 1n).warning, undefined);
  });
});
