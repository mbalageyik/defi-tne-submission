import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DATA_CLASSES,
  DEFAULT_EXCHANGE_PARAMS,
  DELIVERY_WINDOWS,
  DESK_DEFAULTS,
  DESK_FEES,
  DataClass,
  DeliveryWindow,
  DgtError,
  GRADES,
  GRADE_INFO,
  INDEX_FLAG_INFO,
  INDEX_THRESHOLDS,
  IndexFlag,
  PROVIDER_KIND_LABELS,
  PROVIDER_STATUS_LABELS,
  ProviderKind,
  ProviderStatus,
  REGIONS,
  REGION_INFO,
  Region,
  SALE_MODE_LABELS,
  SIDE_LABELS,
  SLICE_EXITS,
  SLICE_MAIN_PATH,
  SLICE_STATE_LABELS,
  SLICE_TERMINAL_STATES,
  SOURCE_LABELS,
  STOLEN_INVENTORY_FLOOR_BPS,
  SaleMode,
  SliceState,
  Source,
  VERIFICATION_TRACK_DESCRIPTIONS,
  VERIFICATION_TRACK_LABELS,
  WINDOW_INFO,
  bidLockAmount,
  collateralRequired,
  coverCap,
  dTokPerMinute,
  dataClassCode,
  decodeIndexFlags,
  deliveredBpsFor,
  deskCorridor,
  deskFees,
  deskSettlement,
  dgtIndexKeys,
  fillExposure,
  gradeCode,
  hasIndexFlag,
  indexKey,
  indexPeriod,
  instrumentId,
  isBelowStolenInventoryFloor,
  isDataClass,
  isDeliveryWindow,
  isGrade,
  isRegion,
  isTerminalSliceState,
  isValidPrice,
  isValidWindowLength,
  isoWeek,
  isoWeekStart,
  isoWeeksInYear,
  keyLabel,
  labelForIndexKey,
  lotDTok,
  minLots,
  nextWindow,
  notional,
  parseDataClassCode,
  parseGradeCode,
  parseKeyLabel,
  parseRegionCode,
  parseTicker,
  parseWindowCode,
  parseWindowLabel,
  periodBounds,
  previewSettlement,
  quoteBuy,
  redeemPayout,
  regionCode,
  resaleFill,
  roundToTick,
  seriesFromTerms,
  seriesTicker,
  sliceIndexKey,
  sliceKeyLabel,
  slicePricePerFace,
  splitFee,
  vwap,
  windowBounds,
  windowCode,
  windowLabel,
  type DgtErrorName,
} from '../src/dgt.js';

const dgtError = (name: DgtErrorName) => (e: unknown) => e instanceof DgtError && e.errorName === name;

// 2026-12-04T10:00:00Z (Friday) and friends.
const H_START = 1_796_378_400;
const MID_HOUR = 1_796_380_635; // 10:37:15
const DAY_START = 1_796_342_400; // 2026-12-04
const WEEK_START = 1_795_996_800; // Monday 2026-11-30 (ISO 2026-W49)
const MONTH_START = 1_796_083_200; // 2026-12-01
const QUARTER_START = 1_790_812_800; // 2026-10-01
const NEXT_YEAR = 1_798_761_600; // 2027-01-01

describe('codes, guards and info tables', () => {
  it('codes round-trip for every value', () => {
    for (const g of GRADES) assert.equal(parseGradeCode(gradeCode(g)), g);
    for (const r of REGIONS) assert.equal(parseRegionCode(regionCode(r)), r);
    for (const d of DATA_CLASSES) assert.equal(parseDataClassCode(dataClassCode(d)), d);
    for (const w of DELIVERY_WINDOWS) assert.equal(parseWindowCode(windowCode(w)), w);
    assert.deepEqual(GRADES.map(gradeCode), ['G1', 'G2', 'G3', 'G4']);
    assert.deepEqual(REGIONS.map(regionCode), ['USE', 'EUW', 'TRC']);
    assert.deepEqual(DELIVERY_WINDOWS.map(windowCode), ['H', 'D', 'W', 'M', 'Q']);
  });

  it('rejects unknown values with the Solidity error names', () => {
    assert.throws(() => gradeCode(0), dgtError('InvalidGrade'));
    assert.throws(() => gradeCode(1.5), dgtError('InvalidGrade'));
    assert.throws(() => regionCode(3), dgtError('InvalidRegion'));
    assert.throws(() => dataClassCode(4), dgtError('InvalidDataClass'));
    assert.throws(() => windowCode(5), dgtError('InvalidWindow'));
    assert.throws(() => parseGradeCode('G5'), dgtError('InvalidGrade'));
    assert.throws(() => parseRegionCode('use'), dgtError('InvalidRegion'));
    assert.throws(() => parseDataClassCode('D4'), dgtError('InvalidDataClass'));
    assert.throws(() => parseWindowCode('Y'), dgtError('InvalidWindow'));
  });

  it('guards accept integers in range only', () => {
    assert.equal(isGrade(1), true);
    assert.equal(isGrade(0), false);
    assert.equal(isGrade('1'), false);
    assert.equal(isRegion(2), true);
    assert.equal(isRegion(3), false);
    assert.equal(isDataClass(3), true);
    assert.equal(isDataClass(-1), false);
    assert.equal(isDeliveryWindow(4), true);
    assert.equal(isDeliveryWindow(4.5), false);
  });

  it('info tables agree with the rulebook functions', () => {
    for (const w of DELIVERY_WINDOWS) assert.equal(WINDOW_INFO[w].minLots, minLots(w));
    assert.deepEqual(GRADES.map((g) => GRADE_INFO[g].name), ['Frontier', 'Workhorse', 'Efficient', 'Utility']);
    assert.equal(REGION_INFO[Region.TRC].name, 'Türkiye');
    assert.deepEqual(DELIVERY_WINDOWS.map((w) => WINDOW_INFO[w].labelFormat), [
      'YYYY-MM-DDTHH',
      'YYYY-MM-DD',
      'YYYY-Www',
      'YYYY-MM',
      'YYYYQn',
    ]);
  });

  it('enum labels', () => {
    assert.equal(PROVIDER_KIND_LABELS[ProviderKind.Local], 'Local');
    assert.equal(PROVIDER_KIND_LABELS[ProviderKind.DataCenter], 'Data center');
    assert.deepEqual(Object.values(PROVIDER_STATUS_LABELS), ['Not registered', 'Provisional', 'Qualified', 'Deranked', 'Suspended']);
    assert.equal(ProviderStatus.Suspended, 4);
    assert.deepEqual(Object.values(VERIFICATION_TRACK_LABELS), ['Attested', 'Surveilled']);
    assert.equal(Object.keys(VERIFICATION_TRACK_DESCRIPTIONS).length, 2);
    assert.deepEqual(Object.values(SIDE_LABELS), ['Ask', 'Bid']);
    assert.deepEqual(Object.values(SOURCE_LABELS), ['Primary', 'Resale']);
    assert.deepEqual(Object.values(SALE_MODE_LABELS), ['Desk', 'RFQ', 'Posted']);
  });
});

describe('math helpers validate their inputs', () => {
  it('rejects negative, fractional and reversed inputs', () => {
    assert.throws(() => lotDTok(10, 5), RangeError);
    assert.throws(() => notional(-1n, 1n, 1n), RangeError);
    assert.throws(() => notional(1.5, 1, 1), TypeError);
    assert.throws(() => notional(Number.MAX_SAFE_INTEGER + 1, 1, 1), TypeError);
    assert.throws(() => vwap(1n, 1n, 0n), RangeError);
  });

  it('accepts numbers and bigints alike', () => {
    assert.equal(notional(3_000_000, 1, 600_000), notional(3_000_000n, 1n, 600_000n));
    assert.equal(lotDTok(BigInt(H_START), BigInt(H_START + 3_600)), 600_000n);
  });
});

describe('prices and ticks', () => {
  it('isValidPrice: positive multiple of the grade tick', () => {
    assert.equal(isValidPrice(2_450_000n, 2), true);
    assert.equal(isValidPrice(2_451_000n, 2), false);
    assert.equal(isValidPrice(2_451_000n, 3), true);
    assert.equal(isValidPrice(0n, 3), false);
  });

  it('roundToTick in each mode', () => {
    assert.equal(roundToTick(2_452_000n, 2), 2_450_000n);
    assert.equal(roundToTick(2_452_500n, 2), 2_455_000n);
    assert.equal(roundToTick(2_452_000n, 2, 'up'), 2_455_000n);
    assert.equal(roundToTick(2_454_999n, 2, 'down'), 2_450_000n);
    assert.equal(roundToTick(2_450_000n, 2, 'up'), 2_450_000n);
    assert.equal(roundToTick(2_450_400n, 4), 2_450_000n);
    assert.equal(roundToTick(2_450_500n, 4), 2_451_000n);
    assert.equal(roundToTick(1n, 1, 'down'), 5_000n, 'a positive price never rounds to 0');
    assert.equal(roundToTick(0n, 1), 0n);
  });
});

describe('index keys and labels', () => {
  it('48 distinct DGT keys with round-tripping labels', () => {
    const rows = dgtIndexKeys();
    assert.equal(rows.length, 48);
    assert.equal(new Set(rows.map((r) => r.key)).size, 48);
    for (const r of rows) {
      assert.equal(r.key, indexKey(r.grade, r.region, r.dataClass));
      assert.equal(r.label, keyLabel(r.grade, r.region, r.dataClass));
      assert.deepEqual(parseKeyLabel(r.label), { grade: r.grade, region: r.region, dataClass: r.dataClass });
      assert.equal(labelForIndexKey(r.key), r.label);
    }
    assert.equal(dgtIndexKeys(), rows, 'computed once');
  });

  it('labels slice keys of known instruments', () => {
    const key = sliceIndexKey(instrumentId('PTU.AZURE-OPENAI'));
    assert.equal(sliceKeyLabel('PTU.AZURE-OPENAI'), 'SLICE.PTU.AZURE-OPENAI');
    assert.equal(labelForIndexKey(key, ['PTU.OTHER', 'PTU.AZURE-OPENAI']), 'SLICE.PTU.AZURE-OPENAI');
    assert.equal(labelForIndexKey(key), undefined);
    assert.equal(labelForIndexKey(indexKey(2, 1, 2).toUpperCase().replace('0X', '0x') as `0x${string}`), 'DGT.G2.EUW.D2');
  });

  it('rejects malformed labels and out-of-range coordinates', () => {
    assert.throws(() => parseKeyLabel('DGT.G5.USE.D0'), dgtError('InvalidLabel'));
    assert.throws(() => parseKeyLabel('dgt.g2.euw.d2'), dgtError('InvalidLabel'));
    assert.throws(() => keyLabel(2, 3, 2), dgtError('InvalidRegion'));
    assert.throws(() => indexKey(256, 0, 0), RangeError);
    assert.throws(() => instrumentId(''), RangeError);
  });
});

describe('calendar windows and tickers', () => {
  const terms = { grade: 2, region: Region.EUW, dataClass: DataClass.D2 };

  it('ticker labels for every window', () => {
    const t = (window: number, start: number) => seriesTicker({ ...terms, window, start });
    assert.equal(t(DeliveryWindow.H, H_START), 'DGT.G2.EUW.D2.H.2026-12-04T10');
    assert.equal(t(DeliveryWindow.D, DAY_START), 'DGT.G2.EUW.D2.D.2026-12-04');
    assert.equal(t(DeliveryWindow.W, WEEK_START), 'DGT.G2.EUW.D2.W.2026-W49');
    assert.equal(t(DeliveryWindow.M, MONTH_START), 'DGT.G2.EUW.D2.M.2026-12');
    assert.equal(t(DeliveryWindow.Q, QUARTER_START), 'DGT.G2.EUW.D2.Q.2026Q4');
    assert.equal(seriesTicker({ grade: 1, region: 0, dataClass: 0, window: 0, start: 0 }), 'DGT.G1.USE.D0.H.1970-01-01T00');
    assert.equal(seriesTicker({ grade: 4, region: 2, dataClass: 3, window: 3, start: 1_706_745_600n }), 'DGT.G4.TRC.D3.M.2024-02');
  });

  it('ISO weeks across year boundaries', () => {
    assert.deepEqual(isoWeek(1_798_416_000), { year: 2026, week: 53 }); // Mon 2026-12-28
    assert.deepEqual(isoWeek(1_799_020_799), { year: 2026, week: 53 }); // Sun 2027-01-03 23:59:59
    assert.deepEqual(isoWeek(1_799_020_800), { year: 2027, week: 1 }); // Mon 2027-01-04
    assert.deepEqual(isoWeek(1_766_966_400), { year: 2026, week: 1 }); // Mon 2025-12-29
    assert.deepEqual(isoWeek(1_609_632_000), { year: 2020, week: 53 }); // Sun 2021-01-03
    assert.deepEqual([2020, 2021, 2026, 2027].map(isoWeeksInYear), [53, 52, 53, 52]);
    assert.equal(isoWeekStart(2026, 1), 1_766_966_400);
    assert.equal(isoWeekStart(2026, 53), 1_798_416_000);
    assert.equal(isoWeekStart(2027, 1), 1_799_020_800);
    assert.equal(windowLabel(DeliveryWindow.W, 1_798_416_000), '2026-W53');
    assert.equal(windowLabel(DeliveryWindow.W, 1_766_966_400), '2026-W01');
  });

  it('windowBounds gives the calendar window containing a timestamp', () => {
    assert.deepEqual(windowBounds(DeliveryWindow.H, MID_HOUR), { start: 1_796_378_400n, end: 1_796_382_000n });
    assert.deepEqual(windowBounds(DeliveryWindow.D, MID_HOUR), { start: 1_796_342_400n, end: 1_796_428_800n });
    assert.deepEqual(windowBounds(DeliveryWindow.W, MID_HOUR), { start: 1_795_996_800n, end: 1_796_601_600n });
    assert.deepEqual(windowBounds(DeliveryWindow.M, MID_HOUR), { start: 1_796_083_200n, end: 1_798_761_600n });
    assert.deepEqual(windowBounds(DeliveryWindow.Q, MID_HOUR), { start: 1_790_812_800n, end: 1_798_761_600n });
    assert.deepEqual(windowBounds(DeliveryWindow.H, 1_796_382_000n), { start: 1_796_382_000n, end: 1_796_385_600n });
    assert.deepEqual(nextWindow(DeliveryWindow.M, MID_HOUR), { start: 1_798_761_600n, end: 1_801_440_000n });
    assert.deepEqual(nextWindow(DeliveryWindow.Q, MID_HOUR), { start: 1_798_761_600n, end: 1_806_537_600n });
    assert.throws(() => windowBounds(5, MID_HOUR), dgtError('InvalidWindow'));
  });

  it('calendar windows always have a valid DGT length and a round-tripping label', () => {
    for (let ts = 1_767_225_600; ts < 1_767_225_600 + 3 * 366 * 86_400; ts += 13 * 86_400 + 3_607) {
      for (const w of DELIVERY_WINDOWS) {
        const { start, end } = windowBounds(w, ts);
        assert.ok(start <= BigInt(ts) && BigInt(ts) < end);
        assert.ok(isValidWindowLength(w, start, end), `window ${w} at ${ts}`);
        assert.equal(parseWindowLabel(w, windowLabel(w, start)), start);
      }
    }
  });

  it('parseWindowLabel rejects malformed and out-of-range labels', () => {
    const bad: readonly [number, string][] = [
      [DeliveryWindow.H, '2026-12-04T24'],
      [DeliveryWindow.H, '2026-12-04T7'],
      [DeliveryWindow.D, '2026-02-29'],
      [DeliveryWindow.D, '1969-12-31'],
      [DeliveryWindow.W, '2027-W53'],
      [DeliveryWindow.W, '2026-W00'],
      [DeliveryWindow.M, '2026-13'],
      [DeliveryWindow.Q, '2026Q5'],
      [DeliveryWindow.Q, '2026-Q4'],
    ];
    for (const [w, label] of bad) assert.throws(() => parseWindowLabel(w, label), dgtError('InvalidLabel'), label);
    assert.equal(parseWindowLabel(DeliveryWindow.D, '2024-02-29'), 1_709_164_800n);
    assert.equal(parseWindowLabel(DeliveryWindow.W, '2026-W53'), 1_798_416_000n);
    assert.throws(() => parseWindowLabel(7, '2026'), dgtError('InvalidWindow'));
  });

  it('parseTicker inverts seriesTicker', () => {
    const p = parseTicker('DGT.G2.EUW.D2.H.2026-12-04T10');
    assert.deepEqual(p, {
      grade: 2,
      region: 1,
      dataClass: 2,
      window: 0,
      label: '2026-12-04T10',
      start: 1_796_378_400n,
      end: 1_796_382_000n,
      keyLabel: 'DGT.G2.EUW.D2',
      indexKey: '0x26000765decec06dd8511d6613c210abb83475378c1a772852710db9acf122bf',
    });
    for (const ticker of [
      'DGT.G2.EUW.D2.D.2026-12-04',
      'DGT.G3.USE.D1.W.2026-W53',
      'DGT.G1.TRC.D3.M.2026-12',
      'DGT.G4.EUW.D0.Q.2026Q4',
    ]) {
      const q = parseTicker(ticker);
      assert.equal(seriesTicker(q), ticker);
      assert.ok(isValidWindowLength(q.window, q.start, q.end));
    }
    assert.deepEqual(
      (({ start, end }) => ({ start, end }))(parseTicker('DGT.G3.USE.D1.W.2026-W53')),
      { start: 1_798_416_000n, end: 1_799_020_800n },
    );
    assert.throws(() => parseTicker('DGT.G2.EUW.D2.X.2026'), dgtError('InvalidLabel'));
    assert.throws(() => parseTicker('DGT.G2.EUW.D2.H.2026-12-04T25'), dgtError('InvalidLabel'));
    assert.throws(() => parseTicker('DGT.G2.EUW.D2'), dgtError('InvalidLabel'));
  });

  it('seriesFromTerms builds the CapacityToken Series struct', () => {
    assert.deepEqual(seriesFromTerms(2, 1, 2, DeliveryWindow.H, H_START, H_START + 3_600), {
      grade: 2,
      region: 1,
      dataClass: 2,
      window: 0,
      start: 1_796_378_400n,
      end: 1_796_382_000n,
      lotDTPM: 10_000,
      minLots: 1,
      tick: 5_000n,
      lotDTok: 600_000n,
      indexKey: '0x26000765decec06dd8511d6613c210abb83475378c1a772852710db9acf122bf',
    });
    const month = seriesFromTerms(3, 0, 1, DeliveryWindow.M, MONTH_START, NEXT_YEAR);
    assert.equal(month.lotDTok, 446_400_000n); // 31 days × 1,440 min × 10,000
    assert.equal(month.tick, 1_000n);
    assert.equal(seriesFromTerms(4, 2, 0, DeliveryWindow.D, DAY_START, DAY_START + 86_400).minLots, 10);
    assert.throws(() => seriesFromTerms(0, 1, 2, 0, H_START, H_START + 3_600), dgtError('InvalidGrade'));
    assert.throws(() => seriesFromTerms(2, 1, 2, 0, H_START, H_START + 1_800), dgtError('InvalidWindowLength'));
  });
});

describe('fees and trade cash legs', () => {
  it('splitFee carves the levy out of the fee', () => {
    assert.deepEqual(splitFee(1_800_000n, 600, 40), { fee: 108_000n, levy: 7_200n, treasury: 100_800n });
    assert.throws(() => splitFee(1_800_000n, 40, 600), RangeError);
  });

  it('quoteBuy: primary 600 bps, resale 50 bps', () => {
    assert.deepEqual(quoteBuy(3_000_000n, 1n, 600_000n, Source.Primary), {
      notional: 1_800_000n,
      fee: 108_000n,
      levy: 7_200n,
      treasury: 100_800n,
      total: 1_908_000n,
    });
    assert.deepEqual(quoteBuy(3_000_000n, 1n, 600_000n, Source.Resale), {
      notional: 1_800_000n,
      fee: 9_000n,
      levy: 7_200n,
      treasury: 1_800n,
      total: 1_809_000n,
    });
  });

  it('bidLockAmount locks notional + the primary buyer fee', () => {
    assert.equal(bidLockAmount(3_000_000n, 10n, 14_400_000n), 457_920_000n);
  });

  it('resaleFill charges each side', () => {
    assert.deepEqual(resaleFill(1_800_000n), {
      notional: 1_800_000n,
      feeEachSide: 9_000n,
      levyEachSide: 7_200n,
      treasuryEachSide: 1_800n,
      buyerPays: 1_809_000n,
      sellerReceives: 1_791_000n,
    });
  });

  it('collateralRequired: percentage of open notional with a per-kind minimum', () => {
    assert.equal(collateralRequired(0n, 0n, ProviderKind.Local), 0n);
    assert.equal(collateralRequired(1_800_000n, 0n, ProviderKind.Local), 25_000_000n);
    assert.equal(collateralRequired(1_296_000_000n, 0n, ProviderKind.Local), 259_200_000n);
    assert.equal(collateralRequired(1_296_000_000n, 0n, ProviderKind.DataCenter), 5_000_000_000n);
    assert.equal(collateralRequired(100_000_000_000n, 0n, ProviderKind.DataCenter), 10_000_000_000n);
  });

  it('collateralRequired: the open default exposure is the third term', () => {
    // 500 H lots of G4 at the $0.62 reference: exposure $75.0003 beats 20% of $186 and the $25 minimum
    assert.equal(collateralRequired(186_000_000n, 75_000_300n, ProviderKind.Local), 75_000_300n);
    // below the other two terms it changes nothing
    assert.equal(collateralRequired(186_000_000n, 30_000_000n, ProviderKind.Local), 37_200_000n);
    assert.equal(collateralRequired(1_800_000n, 150_001n, ProviderKind.Local), 25_000_000n);
    assert.equal(collateralRequired(15_000_000n, 2_205_006n, ProviderKind.DataCenter), 5_000_000_000n);
    assert.equal(collateralRequired(15_000_000n, 6_000_000_000n, ProviderKind.DataCenter), 6_000_000_000n);
    // without open notional nothing is required (the exchange never holds exposure without it)
    assert.equal(collateralRequired(0n, 75_000_300n, ProviderKind.Local), 0n);
    // the rate term is floored like DGT.bps
    const p = { ...DEFAULT_EXCHANGE_PARAMS, collateralBpsLocal: 2_001 };
    assert.equal(collateralRequired(125_161_800n, 0n, ProviderKind.Local, p), 25_044_876n);
  });

  it('collateralRequired refuses a kind the registry does not have', () => {
    assert.throws(() => collateralRequired(1n, 0n, 2), RangeError);
    // the pre-exposure argument order fails loudly instead of reading the params as the kind
    const stale = collateralRequired as unknown as (o: bigint, k: number, p: unknown) => bigint;
    assert.throws(() => stale(1_800_000n, ProviderKind.Local, DEFAULT_EXCHANGE_PARAMS), RangeError);
  });

  it('fillExposure: ⌈lots × lotDTok × (max(0, R − P) + max(α·R, A_floor) + 1) / 1e6⌉ at the fill’s reference', () => {
    // A_floor binds (15% × $0.62 < $0.25); one H lot = 600,000 dTok → 150,000.6 rounds up
    assert.equal(fillExposure(1n, 600_000n, 620_000n, 620_000n), 150_001n);
    assert.equal(fillExposure(500n, 600_000n, 620_000n, 620_000n), 75_000_300n);
    // a price under the reference adds R − P: ($0.186 + $0.25) × 4.2M dTok = 1,831,204.2 → 1,831,205
    assert.equal(fillExposure(7n, 600_000n, 434_000n, 620_000n), 1_831_205n);
    // alpha binds above $1.667: 15% × $2.45 = $0.3675; a price above R adds nothing
    assert.equal(fillExposure(10n, 600_000n, 2_500_000n, 2_450_000n), 2_205_006n);
    assert.equal(fillExposure(1n, 14_400_000n, 2_450_000n, 2_450_000n), 5_292_015n);
    assert.equal(fillExposure(0n, 600_000n, 620_000n, 620_000n), 0n);
    // each fill rounds up on its own: 1 + 2 lots expose one unit more than 3 lots in one fill
    const split = fillExposure(1n, 600_000n, 620_000n, 620_000n) + fillExposure(2n, 600_000n, 620_000n, 620_000n);
    assert.equal(split, 450_003n);
    assert.equal(fillExposure(3n, 600_000n, 620_000n, 620_000n), 450_002n);
    // the parameters in force
    assert.equal(fillExposure(1n, 600_000n, 620_000n, 620_000n, { adderAlphaBps: 5_000, adderFloor: 0n }), 186_001n);
  });

  it('fillExposure refuses a key without a reference price (NoReferencePrice)', () => {
    assert.throws(() => fillExposure(1n, 600_000n, 620_000n, 0n), /NoReferencePrice/);
  });

  it('default parameters are the SPEC §3 rulebook and frozen', () => {
    assert.equal(DEFAULT_EXCHANGE_PARAMS.primaryBuyerFeeBps, 600);
    assert.equal(DEFAULT_EXCHANGE_PARAMS.primarySellerFeeBps, 300);
    assert.equal(DEFAULT_EXCHANGE_PARAMS.resaleFeeBps, 50);
    assert.equal(DEFAULT_EXCHANGE_PARAMS.levyBps, 40);
    assert.equal(DEFAULT_EXCHANGE_PARAMS.adderFloor, 250_000n);
    assert.ok(Object.isFrozen(DEFAULT_EXCHANGE_PARAMS));
  });
});

describe('settlement', () => {
  it('partial delivery covered by collateral', () => {
    // 10 H lots at $3.00, 82% delivered, spot $3.00.
    assert.deepEqual(
      previewSettlement({
        notional: 18_000_000n,
        lots: 10n,
        lotDTok: 600_000n,
        deliveredBps: 8_200,
        spotPrice: 3_000_000n,
        collateralDeposited: 25_000_000n,
        vaultCoverAvailable: 250_000_000_000n,
      }),
      {
        delivered: 14_760_000n,
        refund: 3_240_000n,
        sellerFee: 442_800n,
        levy: 59_040n,
        treasuryFee: 383_760n,
        sellerPayout: 14_317_200n,
        shortfallDTok: 1_080_000n,
        contractPrice: 3_000_000n,
        imbalance: 486_000n,
        adder: 450_000n,
        imbalancePrice: 450_000n,
        collateralSlashed: 486_000n,
        vaultCovered: 0n,
        uncovered: 0n,
        buyerPoolIncrease: 3_726_000n,
      },
    );
  });

  it('total failure: collateral first, then the fund, then uncovered', () => {
    const p = previewSettlement({
      notional: 1_296_000_000n,
      lots: 1n,
      lotDTok: 432_000_000n,
      deliveredBps: 0,
      spotPrice: 4_000_000n,
      collateralDeposited: 25_000_000n,
      vaultCoverAvailable: 100_000_000n,
    });
    assert.equal(p.delivered, 0n);
    assert.equal(p.sellerPayout, 0n);
    assert.equal(p.refund, 1_296_000_000n);
    assert.equal(p.shortfallDTok, 432_000_000n);
    assert.equal(p.imbalancePrice, 1_600_000n);
    assert.equal(p.imbalance, 691_200_000n);
    assert.equal(p.collateralSlashed, 25_000_000n);
    assert.equal(p.vaultCovered, 100_000_000n);
    assert.equal(p.uncovered, 566_200_000n);
    assert.equal(p.buyerPoolIncrease, 1_421_000_000n);
  });

  it('settlement by grace expiry: full delivery at the position VWAP', () => {
    const p = previewSettlement({
      notional: 18_000_000n,
      lots: 10n,
      lotDTok: 600_000n,
      deliveredBps: 10_000,
      spotPrice: 3_000_000n,
      collateralDeposited: 0n,
      vaultCoverAvailable: 0n,
    });
    assert.equal(p.refund, 0n);
    assert.equal(p.sellerFee, 540_000n);
    assert.equal(p.levy, 72_000n);
    assert.equal(p.treasuryFee, 468_000n);
    assert.equal(p.sellerPayout, 17_460_000n);
    assert.equal(p.imbalance, 0n);
    assert.equal(p.buyerPoolIncrease, 0n);
    assert.ok(p.sellerPayout <= 18_000_000n, 'a settled seller never receives more than its notional');
  });

  it('rejects an out-of-range deliveredBps', () => {
    const base = {
      notional: 1n,
      lots: 1n,
      lotDTok: 600_000n,
      spotPrice: 1n,
      collateralDeposited: 0n,
      vaultCoverAvailable: 0n,
    };
    assert.throws(() => previewSettlement({ ...base, deliveredBps: 10_001 }), RangeError);
    assert.throws(() => previewSettlement({ ...base, deliveredBps: 0.5 }), RangeError);
  });

  it('deliveredBpsFor: floor(1e4 × (1 − S / contracted))', () => {
    assert.equal(deliveredBpsFor(0n, 6_000_000n), 10_000);
    assert.equal(deliveredBpsFor(1_080_000n, 6_000_000n), 8_200);
    assert.equal(deliveredBpsFor(1n, 3n), 6_666);
    assert.equal(deliveredBpsFor(6_000_000n, 6_000_000n), 0);
    assert.equal(deliveredBpsFor(7_000_000n, 6_000_000n), 0);
    assert.equal(deliveredBpsFor(5n, 0n), 10_000);
  });

  it('redeemPayout and cover cap', () => {
    assert.equal(redeemPayout(3_726_000n, 3n, 10n), 1_117_800n);
    assert.throws(() => redeemPayout(1n, 1n, 0n), RangeError);
    assert.equal(coverCap(1_000_000_000_000n), 150_000_000_000n);
    assert.equal(coverCap(10_000_000_000_000n), 250_000_000_000n);
    assert.equal(coverCap(1_000_000n, 100n, 10_000n), 100n);
  });

  it('gateway bucket rate: lots × 10,000 dTok per minute', () => {
    assert.equal(dTokPerMinute(3), 30_000n);
  });
});

describe('commitment desk', () => {
  const slice = { faceValue: 1_000_000_000_000n, providerBilling: 600_000_000_000n, bestAlternative: 50_000_000_000n };

  it('fees per sale mode', () => {
    assert.deepEqual(deskFees(SaleMode.Desk), { sellerFeeBps: 1_000, buyerFeeBps: 0 });
    assert.deepEqual(deskFees(SaleMode.RFQ), { sellerFeeBps: 800, buyerFeeBps: 0 });
    assert.deepEqual(deskFees(SaleMode.Posted), { sellerFeeBps: 800, buyerFeeBps: 200 });
    assert.equal(DESK_FEES[SaleMode.Posted].buyerFeeBps, 200);
    assert.throws(() => deskFees(3), RangeError);
    assert.deepEqual(DESK_DEFAULTS, { listingBond: 250_000_000n, executionWindow: 1_209_600n });
  });

  it('corridor closed form', () => {
    assert.deepEqual(deskCorridor(slice, SaleMode.Desk), { floor: 55_555_555_555n, ceiling: 400_000_000_000n, empty: false });
    assert.deepEqual(deskCorridor(slice, SaleMode.Posted), { floor: 54_347_826_086n, ceiling: 392_156_862_745n, empty: false });
    assert.deepEqual(deskCorridor({ ...slice, providerBilling: 1_000_000_000_000n }, SaleMode.RFQ), {
      floor: 54_347_826_086n,
      ceiling: 0n,
      empty: true,
    });
    // The desk stores the floor as uint128: a larger quotient is capped, so it can equal the ceiling.
    const max = (1n << 128n) - 1n;
    assert.deepEqual(deskCorridor({ faceValue: max, providerBilling: 0n, bestAlternative: max }, SaleMode.RFQ), {
      floor: max,
      ceiling: max,
      empty: false,
    });
  });

  it('price per face and the stolen-inventory floor (40% of the official value)', () => {
    assert.equal(STOLEN_INVENTORY_FLOOR_BPS, 4_000);
    const ppf = slicePricePerFace(300_000_000_000n, 1_000_000_000_000n);
    assert.equal(ppf, 300_000n);
    assert.equal(isBelowStolenInventoryFloor(ppf, 800_000n), true);
    assert.equal(isBelowStolenInventoryFloor(ppf, 750_000n), false, 'exactly 40% is allowed');
    assert.equal(isBelowStolenInventoryFloor(ppf, 0n), false, 'no official value, no floor');
    assert.throws(() => slicePricePerFace(1n, 0n), RangeError);
  });

  it('settlement cash legs', () => {
    assert.deepEqual(deskSettlement(300_000_000_000n, SaleMode.Posted), {
      askPrice: 300_000_000_000n,
      sellerFee: 24_000_000_000n,
      buyerFee: 6_000_000_000n,
      escrowed: 306_000_000_000n,
      sellerProceeds: 276_000_000_000n,
    });
    assert.deepEqual(deskSettlement(300_000_000_000n, SaleMode.Desk), {
      askPrice: 300_000_000_000n,
      sellerFee: 30_000_000_000n,
      buyerFee: 0n,
      escrowed: 300_000_000_000n,
      sellerProceeds: 270_000_000_000n,
    });
  });

  it('slice lifecycle mirrors ICommitmentDesk', () => {
    assert.equal(Object.keys(SliceState).length, 18);
    assert.equal(Object.keys(SLICE_STATE_LABELS).length, 18);
    assert.deepEqual(SLICE_MAIN_PATH, [
      SliceState.Intake,
      SliceState.Attested,
      SliceState.KybCleared,
      SliceState.ConsentPrecheck,
      SliceState.Listed,
      SliceState.Matched,
      SliceState.ConsentRequested,
      SliceState.Consented,
      SliceState.Executed,
      SliceState.Settled,
      SliceState.Printed,
    ]);
    assert.deepEqual(SLICE_EXITS[SliceState.Refused], [SliceState.ConsentRequested]);
    assert.deepEqual(SLICE_EXITS[SliceState.Refunded], [SliceState.FailedExecution]);
    assert.equal(SLICE_STATE_LABELS[SliceState.KybCleared], 'KYB cleared');
    for (const s of SLICE_TERMINAL_STATES) assert.equal(isTerminalSliceState(s), true);
    assert.equal(isTerminalSliceState(SliceState.Settled), false);
    assert.equal(isTerminalSliceState(SliceState.FailedExecution), false);
  });
});

describe('index flags and periods', () => {
  it('decodes flags in bit order and ignores unknown bits', () => {
    assert.deepEqual(
      decodeIndexFlags(IndexFlag.CARRIED | IndexFlag.SUFFICIENT | (1 << 12)).map((f) => f.name),
      ['SUFFICIENT', 'CARRIED'],
    );
    assert.deepEqual(decodeIndexFlags(0), []);
    assert.equal(hasIndexFlag(IndexFlag.LOW_N | IndexFlag.LOW_PAIRS, IndexFlag.LOW_N), true);
    assert.equal(hasIndexFlag(IndexFlag.LOW_N, IndexFlag.LOW_N | IndexFlag.LOW_PAIRS), false);
    assert.equal(INDEX_FLAG_INFO.length, Object.keys(IndexFlag).length);
    for (const f of INDEX_FLAG_INFO) assert.equal(f.bit, IndexFlag[f.name]);
  });

  it('sufficiency thresholds', () => {
    assert.deepEqual(
      { ...INDEX_THRESHOLDS },
      { minTransactions: 5, minPairs: 3, maxPairShareBps: 4_000, maxSellerShareBps: 3_000, maxBuyerShareBps: 2_000, outlierBandBps: 3_000 },
    );
  });

  it('period number and bounds', () => {
    assert.equal(indexPeriod(MID_HOUR, 3_600), 498_994n);
    assert.deepEqual(periodBounds(498_994n, 3_600n), { start: 1_796_378_400n, end: 1_796_382_000n });
    assert.throws(() => indexPeriod(MID_HOUR, 0), RangeError);
    assert.throws(() => periodBounds(1, 0), RangeError);
  });
});
