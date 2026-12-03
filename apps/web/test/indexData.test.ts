/**
 * The Index page's reads and rules (src/lib/indexData.ts): key kinds, labels and units, the methodology
 * as the contract enforces it, the feed snippet, and the keys, key-detail and IndexFeed loaders over a
 * scripted chain (thresholds read from the contract, related-entity exclusions, a feed with no
 * official value yet).
 */
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ContractFunctionExecutionError, ContractFunctionRevertedError, encodeErrorResult, stringToHex, type Address, type Hex } from 'viem';
import { indexFeedAbi, indexKey, IndexFlag, instrumentId, sliceIndexKey } from '@tne/sdk';
import {
  aggregatorSnippet,
  IndexKeyNotFoundError,
  indexValueText,
  indexVolumeText,
  keyKindOf,
  keyOfLabel,
  labelOfKey,
  loadIndexKeys,
  loadKeyDetail,
  methodologyRules,
  readFeed,
  SDK_THRESHOLDS,
  snippetRow,
  valueSuffixOf,
  valueUnitOf,
  type IndexKeyRow,
} from '../src/lib/indexData.js';
import { resetLogCache } from '../src/lib/logs.js';
import { resolveProtocol, type DeployedProtocol } from '../src/lib/protocol.js';
import { ADDR, CONTRACTS, deployment, START } from './fixtures.js';
import { eventLog, reverts, scriptedClient } from './scriptedChain.js';

const FEED = '0x8A791620dd6260079BF849Dc5567aDC3F2FdC318' as Address;
const P = resolveProtocol(31337, [{ ...deployment(31337), feeds: { 'DGT.G2.EUW.D2': FEED } }]) as DeployedProtocol;

const G2 = indexKey(2, 1, 2);
const G1 = indexKey(1, 0, 2);
const PTU = sliceIndexKey(instrumentId('PTU.AZURE-OPENAI'));
const CUSTOM = `0x${'c0'.repeat(32)}` as Hex;
const PERIOD = START / 3_600n;

describe('keys, labels and units', () => {
  it('tells DGT keys from slice keys and names their units', () => {
    assert.deepEqual(['DGT.G2.EUW.D2', 'SLICE.PTU.AZURE-OPENAI', 'GPU.H100'].map(keyKindOf), ['dgt', 'slice', 'other']);
    assert.deepEqual([valueUnitOf('dgt'), valueUnitOf('slice'), valueUnitOf('other')], ['$/M dTok', 'per $1 of face', '$/M dTok']);
    assert.deepEqual([valueSuffixOf('dgt'), valueSuffixOf('slice')], ['/M dTok', 'per $1 of face']);
    assert.equal(indexValueText('dgt', 2_460_000n), '$2.460');
    assert.equal(indexValueText('slice', 650_000n), '0.6500');
    assert.equal(indexVolumeText('dgt', 600_000n), '600k dTok');
    assert.equal(indexVolumeText('slice', 60_000_000_000n), '$60,000.00 face');
  });

  it('computes the key of a DGT or slice label, and of nothing else', () => {
    assert.equal(keyOfLabel('DGT.G2.EUW.D2'), G2);
    assert.equal(keyOfLabel('SLICE.PTU.AZURE-OPENAI'), PTU);
    for (const label of ['DGT.G9.EUW.D2', 'DGT.', 'SLICE.', 'GPU.H100', '']) assert.equal(keyOfLabel(label), undefined, label);
  });

  it("labels a key by the contract's label, else a known family, else its short hex", () => {
    assert.equal(labelOfKey(G2, 'DGT.G2.EUW.D2'), 'DGT.G2.EUW.D2');
    assert.equal(labelOfKey(CUSTOM, 'GPU.H100'), 'GPU.H100');
    assert.equal(labelOfKey(G2, ' '), 'DGT.G2.EUW.D2');
    assert.equal(labelOfKey(PTU, ''), 'SLICE.PTU.AZURE-OPENAI');
    assert.equal(labelOfKey(CUSTOM, ''), '0xc0c0c0c0…');
  });
});

describe('methodology', () => {
  it('states the thresholds and the period length the contract enforces', () => {
    const rules = methodologyRules({ ...SDK_THRESHOLDS, minTransactions: 7 }, 86_400n);
    assert.deepEqual(
      rules.map((r) => r.title),
      ['Prints', 'Related entities', 'Sufficiency', 'Carry-forward', 'Outlier hold', 'Drift hold', 'Release', 'Publication', 'Disclosure'],
    );
    assert.equal(rules.find((r) => r.title === 'Release')?.text.includes('ReleaseTooSoon'), true);
    // an index without the drift hold (before the security review) states no drift rule
    assert.ok(!methodologyRules({ ...SDK_THRESHOLDS, driftBandBps: undefined, driftLookbackPeriods: undefined }, 86_400n).some((r) => r.title === 'Drift hold'));
    const text = (title: string): string => rules.find((r) => r.title === title)?.text ?? '';
    assert.match(text('Sufficiency'), /at least 7 arm's-length transactions and 3 distinct unrelated buyer–seller pairs, no pair above 40% of volume, no seller entity above 30% and no buyer entity above 20%/);
    assert.match(text('Outlier hold'), /more than 30% away from the last official value is held/);
    assert.match(text('Related entities'), /PrintExcluded/);
    assert.match(text('Carry-forward'), /last official value, flagged Carried/);
    assert.match(text('Publication'), /Periods are 1 d long/);
    assert.match(text('Drift hold'), /more than 50% away from the value published 24 periods earlier \(or from the last release, if later\)/);
  });
});

describe('feed snippet', () => {
  const row = (label: string, feed: Address | undefined, value: bigint | null): IndexKeyRow => ({
    key: keyOfLabel(label) ?? CUSTOM,
    label,
    kind: keyKindOf(label),
    latest: value === null ? null : { period: PERIOD, value, vwap: value, publishedAt: START, n: 5, pairs: 3, flags: IndexFlag.SUFFICIENT, volume: 1n },
    periodEnd: null,
    official: null,
    publishedCount: value === null ? 0 : 1,
    provisional: { period: PERIOD + 1n, n: 0, pairs: 0, volume: 0n, vwap: 0n, flags: 0 },
    lastPrint: null,
    feed,
  });

  it('shows the first key with a feed and an official value, else the first with a feed', () => {
    const empty = row('DGT.G1.USE.D2', ADDR.atlas, 0n);
    const valued = row('DGT.G2.EUW.D2', FEED, 2_460_000n);
    assert.equal(snippetRow([row('DGT.G1.EUW.D2', undefined, 1n), empty, valued])?.label, 'DGT.G2.EUW.D2');
    assert.equal(snippetRow([empty, row('DGT.G3.EUW.D1', ADDR.fjord, null)])?.label, 'DGT.G1.USE.D2');
    assert.equal(snippetRow([row('DGT.G1.EUW.D2', undefined, 1n)]), undefined);
    // An official value counts even when the latest period published none.
    const carried = { ...row('DGT.G4.EUW.D0', ADDR.kestrel, 0n), official: { value: 620_000n, period: PERIOD - 9n, point: { period: PERIOD - 9n, value: 620_000n, vwap: 620_000n, publishedAt: START, n: 6, pairs: 3, flags: IndexFlag.SUFFICIENT, volume: 1n } } };
    assert.equal(snippetRow([empty, carried, valued])?.label, 'DGT.G4.EUW.D0');
  });

  it('writes a consumer that refuses stale or empty answers, in the unit of the key', () => {
    const s = aggregatorSnippet(FEED, 'DGT.G2.EUW.D2', 'dgt', 7_200n);
    assert.match(s, /^\/\/ SPDX-License-Identifier: MIT\npragma solidity \^0\.8\.24;/);
    assert.match(s, /import \{AggregatorV3Interface\} from "@chainlink\/contracts\/src\/v0\.8\/shared\/interfaces\/AggregatorV3Interface\.sol";/);
    assert.ok(s.includes(`AggregatorV3Interface(${FEED});`));
    assert.match(s, /uint256 public constant MAX_AGE = 7200; \/\/ seconds/);
    assert.match(s, /settlement-token units \(6 decimals\) per 1,000,000 dTok/);
    assert.match(s, /require\(answer > 0, "no official value"\);/);
    assert.match(s, /require\(block\.timestamp - at <= MAX_AGE, "stale index value"\);/);
    assert.equal(s.split('{').length, s.split('}').length, 'balanced braces');
    assert.match(aggregatorSnippet(FEED, 'SLICE.PTU.AZURE-OPENAI', 'slice', 1n), /per 1\.000000 of face value/);
  });
});

/** An IndexPoint as the contract returns it. */
const point = (period: bigint, value: bigint, flags: number = IndexFlag.SUFFICIENT) => ({ period, value, vwap: value, publishedAt: (period + 1n) * 3_600n + 5n, n: 6, pairs: 3, flags, volume: 1_800_000n });

describe('loadIndexKeys', () => {
  beforeEach(() => resetLogCache());

  it('reads every key with its latest point, the running period, the last print and its feed, grouped by kind', async () => {
    const asked: string[] = [];
    const pointReads: string[] = [];
    const info = new Map<Hex, number>([
      [G2, 3],
      [G1, 0],
      [PTU, 1],
      [CUSTOM, 0],
    ]);
    const { client } = scriptedClient({
      head: { number: 90n, timestamp: START + 1_800n },
      reads: {
        ComputePriceIndex: {
          keys: [PTU, G2, CUSTOM, G1],
          periodLength: 3_600n,
          currentPeriod: PERIOD,
          MIN_TRANSACTIONS: 7,
          MIN_PAIRS: 3,
          MAX_PAIR_SHARE_BPS: 4_000,
          MAX_SELLER_SHARE_BPS: 3_000,
          MAX_BUYER_SHARE_BPS: 2_000,
          OUTLIER_BAND_BPS: 2_500,
          DRIFT_BAND_BPS: 5_000,
          DRIFT_LOOKBACK_PERIODS: 24,
          label: ([key]: readonly unknown[]) => (key === G2 ? 'DGT.G2.EUW.D2' : key === CUSTOM ? 'GPU.H100' : ''),
          keyInfo: ([key]: readonly unknown[]) => ({
            known: true,
            firstPeriod: 1n,
            nextPeriod: PERIOD,
            publishedCount: BigInt(info.get(key as Hex) ?? 0),
            // G2's official value is its latest point; PTU's comes from an older period.
            officialValue: key === G2 ? 2_460_000n : key === PTU ? 640_000n : 0n,
            officialPeriod: key === G2 ? PERIOD - 1n : key === PTU ? PERIOD - 5n : 0n,
          }),
          pointAt: ([key, period]: readonly unknown[]) => {
            pointReads.push(`${String(key).slice(0, 6)}@${String(period)}`);
            return key === PTU && period === PERIOD - 5n ? point(PERIOD - 5n, 640_000n) : reverts(`pointAt read for ${String(key)}@${String(period)}`)();
          },
          periodStats: ([key, period]: readonly unknown[]) => {
            asked.push(`${String(key).slice(0, 6)}@${String(period)}`);
            return key === G2 ? [2, 2, 1_200_000n, 2_450_000n, IndexFlag.LOW_N | IndexFlag.LOW_PAIRS] : [0, 0, 0n, 0n, IndexFlag.NO_TRADES];
          },
          lastPrint: ([key]: readonly unknown[]) => (key === G2 ? [2_450_000n, START + 600n] : [0n, 0n]),
          latest: ([key]: readonly unknown[]) => (key === G2 ? point(PERIOD - 1n, 2_460_000n) : key === PTU ? point(PERIOD - 3n, 650_000n) : reverts(`latest read for ${String(key)}`)()),
        },
      },
    });
    const v = await loadIndexKeys(client, P);
    assert.deepEqual([v.periodLength, v.currentPeriod, v.index], [3_600n, PERIOD, CONTRACTS.ComputePriceIndex]);
    assert.deepEqual(v.thresholds, {
      minTransactions: 7,
      minPairs: 3,
      maxPairShareBps: 4_000,
      maxSellerShareBps: 3_000,
      maxBuyerShareBps: 2_000,
      outlierBandBps: 2_500,
      driftBandBps: 5_000,
      driftLookbackPeriods: 24,
    });
    assert.deepEqual(
      v.rows.map((r) => [r.label, r.kind, r.publishedCount, r.latest?.value ?? null, r.periodEnd]),
      [
        ['DGT.G1.USE.D2', 'dgt', 0, null, null],
        ['DGT.G2.EUW.D2', 'dgt', 3, 2_460_000n, PERIOD * 3_600n],
        ['SLICE.PTU.AZURE-OPENAI', 'slice', 1, 650_000n, (PERIOD - 2n) * 3_600n],
        ['GPU.H100', 'other', 0, null, null],
      ],
    );
    const g2 = v.rows[1]!;
    assert.deepEqual(g2.provisional, { period: PERIOD, n: 2, pairs: 2, volume: 1_200_000n, vwap: 2_450_000n, flags: IndexFlag.LOW_N | IndexFlag.LOW_PAIRS });
    assert.deepEqual(g2.lastPrint, { price: 2_450_000n, timestamp: START + 600n });
    assert.equal(g2.feed, FEED);
    assert.equal(v.rows[0]?.lastPrint, null);
    assert.equal(v.rows[0]?.feed, undefined);
    // The running period is the contract's current period for every key.
    assert.ok(asked.every((a) => a.endsWith(`@${PERIOD}`)));
    // The official value comes with the point of its own period: the latest one for G2 (not read again),
    // an older one for the slice key, none for keys without an official value.
    assert.deepEqual(
      v.rows.map((r) => (r.official ? [r.official.value, r.official.period, r.official.point.period] : null)),
      [null, [2_460_000n, PERIOD - 1n, PERIOD - 1n], [640_000n, PERIOD - 5n, PERIOD - 5n], null],
    );
    assert.deepEqual(pointReads, [`${PTU.slice(0, 6)}@${PERIOD - 5n}`]);
  });
});

describe('readFeed', () => {
  const feedScript = (latestRoundData: unknown) =>
    scriptedClient({
      head: { number: 1n, timestamp: START },
      names: { Feed: FEED },
      reads: { Feed: { description: 'DGT.G2.EUW.D2 / USD per 1M dTok', decimals: 6, latestRoundData } },
    }).client;

  it('reads the newest round', async () => {
    const f = await readFeed(feedScript([PERIOD, 2_460_000n, START, START + 5n, PERIOD]), FEED);
    assert.deepEqual(f, { address: FEED, description: 'DGT.G2.EUW.D2 / USD per 1M dTok', decimals: 6, latest: { roundId: PERIOD, answer: 2_460_000n, updatedAt: START + 5n } });
  });

  it('treats NoData as no official value yet and passes other failures on', async () => {
    const noData = new ContractFunctionExecutionError(
      new ContractFunctionRevertedError({ abi: indexFeedAbi, data: encodeErrorResult({ abi: indexFeedAbi, errorName: 'NoData' }), functionName: 'latestRoundData' }),
      { abi: indexFeedAbi, functionName: 'latestRoundData', contractAddress: FEED },
    );
    assert.equal((await readFeed(feedScript(() => Promise.reject(noData)), FEED)).latest, null);
    assert.equal((await readFeed(feedScript(() => Promise.reject(Object.assign(new Error('reverted'), { errorName: 'NoData' }))), FEED)).latest, null);
    await assert.rejects(readFeed(feedScript(reverts('connection refused')), FEED), /connection refused/);
  });
});

describe('loadKeyDetail', () => {
  beforeEach(() => resetLogCache());

  const periods = [PERIOD - 4n, PERIOD - 3n, PERIOD - 2n, PERIOD - 1n];
  const excluded = (block: bigint, key: Hex, period: bigint) =>
    eventLog(CONTRACTS.ComputePriceIndex, 'PrintExcluded', block, { key, period, price: 1_000_000n, buyer: ADDR.atlas, seller: ADDR.brightwater, reason: stringToHex('RELATED', { size: 32 }) });
  const script = (officialPeriod = PERIOD - 1n) =>
    scriptedClient({
      head: { number: 30n, timestamp: START + 1_800n },
      names: { Feed: FEED },
      reads: {
        ComputePriceIndex: {
          keys: [G2, CUSTOM],
          periodLength: 3_600n,
          currentPeriod: PERIOD,
          label: ([key]: readonly unknown[]) => (key === CUSTOM ? 'GPU.H100' : ''),
          keyInfo: { known: true, firstPeriod: PERIOD - 4n, nextPeriod: PERIOD, publishedCount: 4n, officialValue: 2_460_000n, officialPeriod },
          publishedPeriods: periods,
          periodStats: [1, 1, 600_000n, 2_500_000n, IndexFlag.LOW_N],
          pointAt: ([, period]: readonly unknown[]) => point(period as bigint, period === PERIOD - 2n ? 0n : 2_460_000n, period === PERIOD - 2n ? IndexFlag.NO_TRADES : IndexFlag.SUFFICIENT),
        },
        Feed: { description: 'DGT.G2.EUW.D2', decimals: 6, latestRoundData: [PERIOD - 1n, 2_460_000n, START, START, PERIOD - 1n] },
      },
      logs: [excluded(10n, G2, PERIOD - 3n), excluded(11n, CUSTOM, PERIOD - 3n), excluded(12n, G2, PERIOD - 1n)],
    });

  it('reads the history, the running period, the related-entity exclusions and the feed of a DGT key', async () => {
    const { client, calls } = script();
    const d = await loadKeyDetail(client, P, 'DGT.G2.EUW.D2', 3);
    assert.deepEqual([d.key, d.label, d.kind, d.publishedCount, d.officialValue, d.officialPeriod], [G2, 'DGT.G2.EUW.D2', 'dgt', 4, 2_460_000n, PERIOD - 1n]);
    // The last three published periods, oldest first, gaps (No trades) included.
    assert.deepEqual(
      d.history.map((p) => [p.period, p.value]),
      [
        [PERIOD - 3n, 2_460_000n],
        [PERIOD - 2n, 0n],
        [PERIOD - 1n, 2_460_000n],
      ],
    );
    assert.equal(calls.filter((c) => c === 'ComputePriceIndex.pointAt').length, 3);
    assert.deepEqual(d.provisional, { period: PERIOD, n: 1, pairs: 1, volume: 600_000n, vwap: 2_500_000n, flags: IndexFlag.LOW_N });
    // This key's exclusions only, newest first, with the reason as text.
    assert.deepEqual(
      d.excluded.map((e) => [e.period, e.reason, e.blockNumber, e.timestamp]),
      [
        [PERIOD - 1n, 'RELATED', 12n, START + 1_800n - 36n],
        [PERIOD - 3n, 'RELATED', 10n, START + 1_800n - 40n],
      ],
    );
    assert.deepEqual(d.feed?.latest, { roundId: PERIOD - 1n, answer: 2_460_000n, updatedAt: START });
    // The official value with its own period's point, taken from the history already read.
    assert.deepEqual([d.official?.value, d.official?.period, d.official?.point.period, d.official?.point.n], [2_460_000n, PERIOD - 1n, PERIOD - 1n, 6]);
  });

  it('reads the official period on its own when it is older than the history window', async () => {
    const { client, calls } = script(PERIOD - 4n);
    const d = await loadKeyDetail(client, P, 'DGT.G2.EUW.D2', 2);
    assert.deepEqual(
      d.history.map((p) => p.period),
      [PERIOD - 2n, PERIOD - 1n],
    );
    assert.deepEqual([d.official?.period, d.official?.point.period], [PERIOD - 4n, PERIOD - 4n]);
    assert.equal(calls.filter((c) => c === 'ComputePriceIndex.pointAt').length, 3);
  });

  it("finds a key outside the DGT and slice families by the contract's label", async () => {
    const { client } = script();
    const d = await loadKeyDetail(client, P, 'GPU.H100');
    assert.deepEqual([d.key, d.label, d.kind, d.feed], [CUSTOM, 'GPU.H100', 'other', null]);
    assert.equal(d.history.length, 4);
    assert.deepEqual(
      d.excluded.map((e) => e.blockNumber),
      [11n],
    );
  });

  it('says when the index has no such key', async () => {
    const { client } = script();
    for (const label of ['DGT.G1.USE.D2', 'SLICE.PTU.AZURE-OPENAI', 'GPU.B200']) {
      await assert.rejects(loadKeyDetail(client, P, label), (e: unknown) => e instanceof IndexKeyNotFoundError && e.label === label);
    }
  });
});
