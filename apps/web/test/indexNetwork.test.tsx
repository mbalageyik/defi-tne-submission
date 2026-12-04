/**
 * The Atlas Index and Network pages' own logic: a key's history as step-line steps (gaps, carried
 * steps), the change of its official value, its name in words, the thresholds as figures, the recent
 * points of every key read like a key page reads its history, the flags as dots (caution for every
 * shortfall and hold), the Network lede that follows the deployment mode, the Avalanche IDs of an L1
 * record with their P-Chain links, the deployment map (one chain, or the L1 and C-Chain over ICM), and
 * the chart labels kept inside their plot.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { WagmiProvider } from 'wagmi';
import type { Address, Hex } from 'viem';
import { indexKey, IndexFlag, parseDeployment, TNE_L1_CHAIN_ID, type Deployment } from '@tne/sdk';
import { clampedCentre, StepLine } from '../src/components/atlas/StepLine.js';
import { KeyLink } from '../src/components/cpi/KeyLink.js';
import { ToastProvider } from '../src/components/Toast.js';
import { IndexKeyPage, keyLede, publishedText } from '../src/pages/IndexPage.js';
import { getSelectedChainId, setSelectedChainId } from '../src/lib/network.js';
import { createQueryClient } from '../src/lib/queryClient.js';
import { wagmiConfig } from '../src/lib/wagmi.js';
import { flagDots, FlagDots, flagSummary, FlagSummary, FLAG_LOOK } from '../src/components/cpi/Flags.js';
import { endedText, keyStatus } from '../src/components/cpi/KeysTable.js';
import { DeploymentMap, deploymentMapSummary } from '../src/components/network/DeploymentMap.js';
import { L1Panel } from '../src/components/network/Panels.js';
import { CHAINS } from '../src/lib/chains.js';
import { AddressValue, EditionText, glued, provenanceParts, Prose } from '../src/components/network/Kv.js';
import { indexHeadline } from '../src/lib/headline.js';
import { BOARD_HISTORY, historySteps, indexVolumeShort, isMalformedKeyLabel, keyName, loadKeyHistories, officialChange, SDK_THRESHOLDS, thresholdRows } from '../src/lib/indexData.js';
import type { IndexPointData } from '../src/lib/market.js';
import { avalancheIds, deploymentMap, mapGroups, networkLede } from '../src/lib/networkInfo.js';
import { resolveProtocol, type DeployedProtocol } from '../src/lib/protocol.js';
import { ADDR, CONTRACTS, deployment, START } from './fixtures.js';
import { scriptedClient } from './scriptedChain.js';

const HOUR = 3_600n;
const PERIOD = START / HOUR;
const point = (period: bigint, value: bigint, flags: number = IndexFlag.SUFFICIENT): IndexPointData => ({
  period,
  value,
  vwap: value,
  publishedAt: (period + 1n) * HOUR + 5n,
  n: 6,
  pairs: 3,
  flags,
  volume: 1_800_000n,
});

const text = (markup: string): string =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

describe('a key history as steps', () => {
  it('holds each value until the next period, dashes carried ones and leaves gaps open', () => {
    const steps = historySteps(
      [point(PERIOD - 1n, 2_460_000n), point(PERIOD - 5n, 0n, IndexFlag.NO_TRADES), point(PERIOD - 4n, 2_400_000n), point(PERIOD - 3n, 2_400_000n, IndexFlag.CARRIED | IndexFlag.NO_TRADES)],
      HOUR,
    );
    assert.deepEqual(
      steps.map((s) => [s.t, s.value, s.carried]),
      [
        [Number((PERIOD - 5n) * HOUR), null, false],
        [Number((PERIOD - 4n) * HOUR), 2_400_000, false],
        [Number((PERIOD - 3n) * HOUR), 2_400_000, true],
        // a period that published nothing is a gap too
        [Number((PERIOD - 2n) * HOUR), null, false],
        [Number((PERIOD - 1n) * HOUR), 2_460_000, false],
      ],
    );
    assert.deepEqual(historySteps([], HOUR), []);
  });

  it('leaves the gaps out rather than draw thousands of empty periods', () => {
    const steps = historySteps([point(1n, 1_000_000n), point(5_000n, 1_100_000n)], HOUR);
    assert.deepEqual(
      steps.map((s) => s.value),
      [1_000_000, 1_100_000],
    );
  });
});

describe('the change of an official value', () => {
  it('compares the official value with the value that held before its period', () => {
    const official = { value: 2_460_000n, period: PERIOD - 1n, point: point(PERIOD - 1n, 2_460_000n) };
    const recent = [point(PERIOD - 4n, 2_000_000n), point(PERIOD - 3n, 2_400_000n), point(PERIOD - 2n, 2_400_000n, IndexFlag.CARRIED | IndexFlag.NO_TRADES), official.point];
    assert.equal(officialChange(official, recent)?.toFixed(4), '2.5000');
    // A fall, and no earlier value at all.
    assert.equal(officialChange({ ...official, value: 2_160_000n }, recent)?.toFixed(4), '-10.0000');
    assert.equal(officialChange(official, [official.point]), null);
    assert.equal(officialChange(null, recent), null);
  });
});

describe('keys in words and thresholds as figures', () => {
  it('names a key by grade, hub and data class', () => {
    assert.equal(keyName('DGT.G2.EUW.D2'), 'G2 Workhorse · EU West · D2 ZDR');
    assert.equal(keyName('DGT.G1.USE.D0'), 'G1 Frontier · US East · D0 Open');
    assert.equal(keyName('SLICE.PTU.AZURE-OPENAI'), 'Commitment slices · Desk');
    assert.equal(keyName('GPU.H100'), 'Index key');
    assert.equal(keyName('DGT.G9.XXX.D9'), 'Graded throughput');
  });

  it('lists the thresholds the contract enforces with their figures', () => {
    const rows = thresholdRows(SDK_THRESHOLDS, HOUR);
    assert.deepEqual(
      rows.map((r) => [r.label, r.value]),
      [
        ["Arm's-length transactions, at least", '5'],
        ['Distinct unrelated pairs, at least', '3'],
        ['One pair, at most', '40%'],
        ['One seller entity, at most', '30%'],
        ['One buyer entity, at most', '20%'],
        ['Outlier band', '30%'],
        ['Drift band', '50%'],
        ['Period length', '1 h'],
      ],
    );
    assert.equal(rows[6]?.note, 'from the value 24 periods back');
    // An index without the drift hold has no drift row.
    assert.ok(!thresholdRows({ ...SDK_THRESHOLDS, driftBandBps: undefined, driftLookbackPeriods: undefined }, HOUR).some((r) => r.label === 'Drift band'));
  });
});

describe('the recent points of every key', () => {
  it("reads the latest published periods of each key, as a key page reads its history", async () => {
    const G2 = indexKey(2, 1, 2);
    const G1 = indexKey(1, 0, 2);
    const P = resolveProtocol(31337, [deployment(31337)]) as DeployedProtocol;
    const periods = Array.from({ length: 30 }, (_, i) => PERIOD - 30n + BigInt(i));
    const { client, calls } = scriptedClient({
      head: { number: 10n, timestamp: START },
      reads: {
        ComputePriceIndex: {
          publishedPeriods: ([key]: readonly unknown[]) => (key === G2 ? periods : []),
          pointAt: ([, period]: readonly unknown[]) => point(period as bigint, 2_000_000n + (period as bigint) % 7n),
        },
      },
    });
    const m = await loadKeyHistories(client, P, [G2, G1]);
    assert.equal(m.get(G2)?.length, BOARD_HISTORY);
    assert.equal(m.get(G2)?.[0]?.period, PERIOD - BigInt(BOARD_HISTORY));
    assert.equal(m.get(G2)?.at(-1)?.period, PERIOD - 1n);
    assert.deepEqual(m.get(G1), []);
    assert.equal(calls.filter((c) => c === 'ComputePriceIndex.pointAt').length, BOARD_HISTORY);
  });
});

describe('flags as dots', () => {
  it('draws every shortfall and hold in caution, carried hollow, no trades muted, sufficient and released in ink', () => {
    const shortfalls = ['LOW_N', 'LOW_PAIRS', 'PAIR_CONCENTRATION', 'CONTRIBUTOR_CONCENTRATION', 'BUYER_CONCENTRATION', 'OUTLIER_HOLD'] as const;
    for (const f of shortfalls) assert.equal(FLAG_LOOK[f].tone, 'caution', f);
    assert.deepEqual(
      flagDots(IndexFlag.CARRIED | IndexFlag.NO_TRADES | IndexFlag.LOW_N).map((d) => [d.label, d.tone, d.hollow]),
      [
        ['Low n', 'caution', false],
        ['Carried', 'ink', true],
        ['No trades', 'muted', true],
      ],
    );
    assert.deepEqual(
      flagDots(IndexFlag.SUFFICIENT | IndexFlag.RELEASED).map((d) => [d.label, d.tone]),
      [
        ['Sufficient', 'ink'],
        ['Released', 'ink'],
      ],
    );
    // A hold the drift test raised reads Drift hold, with its own description and plain apostrophes.
    const drift = flagDots(IndexFlag.OUTLIER_HOLD, { value: 1_000_000n, vwap: 1_100_000n });
    assert.equal(drift[0]?.label, 'Drift hold');
    assert.equal(drift[0]?.tone, 'caution');
    assert.ok(flagDots(IndexFlag.LOW_N).every((d) => !d.title?.includes('’')));
  });

  it('folds two or more failed sufficiency tests into one caution dot for a single line, each named for screen readers', () => {
    const thin = IndexFlag.LOW_N | IndexFlag.LOW_PAIRS | IndexFlag.PAIR_CONCENTRATION | IndexFlag.CONTRIBUTOR_CONCENTRATION | IndexFlag.BUYER_CONCENTRATION | IndexFlag.CARRIED;
    const items = flagSummary(thin);
    assert.equal(items.length, 2, 'the fold and Carried');
    const fold = items[0]!;
    assert.ok('kind' in fold);
    assert.equal(fold.label, '5 tests failed');
    assert.equal(fold.names, 'Low n, Few pairs, Pair concentration, Contributor concentration, Buyer concentration');
    assert.match(fold.title, /^Sufficiency tests failed: Low n \(fewer than 5 arm's-length transactions\); Few pairs \(/);
    assert.equal('kind' in items[1]! ? '' : items[1]!.label, 'Carried');
    // one failed test, a hold, or a sufficient point stay as they are
    assert.deepEqual(flagSummary(IndexFlag.LOW_N | IndexFlag.CARRIED).map((d) => d.label), ['Low n', 'Carried']);
    assert.deepEqual(flagSummary(IndexFlag.OUTLIER_HOLD).map((d) => d.label), ['Outlier hold']);
    assert.deepEqual(flagSummary(IndexFlag.SUFFICIENT).map((d) => d.label), ['Sufficient']);
    const out = renderToStaticMarkup(<FlagSummary flags={thin} />);
    assert.equal(text(out), '5 tests failed : Low n, Few pairs, Pair concentration, Contributor concentration, Buyer concentration Carried');
    assert.match(out, /<span class="sr-only">: Low n, Few pairs/);
    assert.match(out, /title="Sufficiency tests failed: Low n/);
  });

  it("lets a flag's words wrap in a narrow cell, the dot kept with the first word", () => {
    const out = renderToStaticMarkup(<FlagDots flags={IndexFlag.CONTRIBUTOR_CONCENTRATION} wrap />);
    // one StatusDot holds the dot and "Contributor"; "concentration" follows as text in the caution colour
    assert.match(out, /^<span class="[^"]*flex-wrap[^"]*"><span class="min-w-0 pl-3 -indent-3 text-caution" title="One seller entity above 30% of volume"><span class="inline-flex [^"]*whitespace-nowrap[^"]*"[^>]*>.*?<span>Contributor<\/span><\/span> concentration<\/span><\/span>$/);
    assert.ok(!renderToStaticMarkup(<FlagDots flags={IndexFlag.CONTRIBUTOR_CONCENTRATION} />).includes('indent'), 'whole words by default');
  });

  it("marks a key by its latest point: the official period's own value, a carried one, or none", () => {
    const official = { value: 2_460_000n, period: PERIOD - 1n, point: point(PERIOD - 1n, 2_460_000n) };
    const h = (latest: IndexPointData | null, o = official as typeof official | null) => indexHeadline({ official: o, latest, publishedCount: 3, periodLength: HOUR, now: START });
    assert.equal(keyStatus(h(official.point)), 'sufficient');
    assert.equal(keyStatus(h(point(PERIOD, 2_460_000n, IndexFlag.CARRIED))), 'carried');
    assert.equal(keyStatus(h(point(PERIOD, 0n, IndexFlag.NO_TRADES), null)), 'none');
  });
});

/** A deployment record of `chainId` in `mode`, with an ICM peer when given. */
function record(chainId: number, mode: Deployment['mode'], contracts: Readonly<Record<string, Address>>, extra: Record<string, unknown> = {}): Deployment {
  return parseDeployment({
    chainId,
    network: `chain-${chainId}`,
    mode,
    deployedAt: '2026-12-03T11:38:34.830Z',
    blockNumber: 1,
    deployer: ADDR.ops,
    explorer: null,
    contracts,
    feeds: {},
    icm: null,
    accounts: {},
    params: {},
    ...extra,
  });
}

const L1_ID = 20_261_205;
const SUBNET = '2Ck4D4vL7mbzqsbKMpjUdqPUc2Qv4fuuN6oavGp5DH3wFKxWCr';
const BLOCKCHAIN = 'Eh6QqUzxXEHjgeu1PZkEamrBuWwHt5hNyEHdWsFvTcKXfdWok';

describe('the Network page follows the deployment', () => {
  it('writes a lede that never claims an L1 on a single chain', () => {
    const single = networkLede(deployment(31337), 'Local devnet');
    assert.match(single, /^Where the market runs: one chain holds every contract of this deployment\./);
    assert.match(single, /the T&E Compute L1 we are building/);
    const ourL1 = record(L1_ID, 'single', CONTRACTS, {
      chain: { name: 'T&E Compute L1 (Fuji)', nativeCurrency: { name: 'TNEG', symbol: 'TNEG', decimals: 18 }, rpcUrls: ['https://rpc.example/ext/bc/x/rpc'], testnet: true, avalanche: { network: 'fuji', subnetId: SUBNET, blockchainId: BLOCKCHAIN } },
    });
    assert.match(networkLede(ourL1, 'T&E Compute L1 (Fuji)'), /^Where the market runs: T&E Compute L1 \(Fuji\), an Avalanche L1 on Avalanche Fuji, holds every contract/);
    assert.match(networkLede(record(202_612, 'l1', { CapacityExchange: CONTRACTS.CapacityExchange }), 'T&E Compute L1'), /the T&E Compute L1 holds the order book, escrow and settlement; C-Chain holds USDC and the index feeds/);
    assert.match(networkLede(record(31337, 'multichain-local', { USDC: CONTRACTS.USDC }), 'Local devnet'), /two local chains stand in for C-Chain and the T&E Compute L1/);
    assert.match(networkLede(undefined, 'Avalanche Fuji'), /^This build carries no deployment of the market on Avalanche Fuji\./);
  });

  it("gives an L1 record's subnet and blockchain IDs with their P-Chain records, and nothing without them", () => {
    const chain = (avalanche: Record<string, unknown>, testnet = true) => ({
      chain: { name: 'T&E Compute L1 (Fuji)', nativeCurrency: { name: 'TNEG', symbol: 'TNEG', decimals: 18 }, rpcUrls: ['https://rpc.example/ext/bc/x/rpc'], testnet, avalanche },
    });
    const fuji = avalancheIds(record(L1_ID, 'single', CONTRACTS, chain({ network: 'fuji', subnetId: SUBNET, blockchainId: BLOCKCHAIN })));
    assert.deepEqual(fuji, [
      { label: 'Subnet ID', id: SUBNET, href: `https://explorer-test.avax.network/subnets/${SUBNET}` },
      { label: 'Blockchain ID', id: BLOCKCHAIN, href: `https://build.avax.network/explorer/fuji/p-chain/chain/${BLOCKCHAIN}` },
    ]);
    const main = avalancheIds(record(L1_ID, 'single', CONTRACTS, chain({ blockchainId: BLOCKCHAIN }, false)));
    assert.deepEqual(main, [{ label: 'Blockchain ID', id: BLOCKCHAIN, href: `https://build.avax.network/explorer/mainnet/p-chain/chain/${BLOCKCHAIN}` }]);
    assert.deepEqual(avalancheIds(deployment(31337)), []);
    assert.deepEqual(avalancheIds(undefined), []);
    // On the page: the ID whole, a copy button that names it, and the link to its P-Chain record.
    const out = renderToStaticMarkup(<AddressValue value={SUBNET} what="T&E Compute L1 (Fuji) Subnet ID" href={fuji[0]!.href} hrefLabel="P-Chain" />);
    assert.ok(out.includes(`>${SUBNET}</span>`));
    assert.ok(out.includes('aria-label="Copy T&amp;E Compute L1 (Fuji) Subnet ID"'));
    assert.match(out, new RegExp(`href="https://explorer-test\\.avax\\.network/subnets/${SUBNET}"[^>]*>P-Chain`));
  });

  it('maps one chain with its contracts grouped by what they do', () => {
    const d = { ...deployment(31337), feeds: { 'DGT.G2.EUW.D2': CONTRACTS.SettlementKeeper, 'DGT.G1.USE.D2': CONTRACTS.USDC } };
    const map = deploymentMap(d, [d], () => 'Local devnet');
    assert.equal(map.link, null);
    assert.equal(map.chains.length, 1);
    assert.deepEqual(
      map.chains[0]!.groups.map((g) => [g.label, g.items]),
      [
        ['Market', ['CapacityExchange', 'CapacityToken', 'ProviderRegistry', 'DeliveryOracle', 'SettlementKeeper', 'CommitmentDesk']],
        ['Index', ['ComputePriceIndex', 'IndexFeed × 2']],
        ['Money', ['USDC', 'AssuranceVault']],
      ],
    );
    assert.deepEqual(mapGroups(['Custom', 'USDC'], 0), [
      { label: 'Money', items: ['USDC'] },
      { label: 'Other', items: ['Custom'] },
    ]);
    const out = renderToStaticMarkup(<DeploymentMap model={map} />);
    assert.match(text(out), /Local devnet \(chain 31337\) holds CapacityExchange, .*IndexFeed × 2, USDC, AssuranceVault\./);
    assert.ok(!out.includes('ICM'));
  });

  it('maps l1 mode as the L1 and C-Chain joined by ICM, the far side from its record or as SPEC places it', () => {
    const icm = (peer: number) => ({ icm: { messenger: CONTRACTS.SettlementKeeper, blockchainID: `0x${'12'.repeat(32)}` as Hex, peer: { chainId: peer } } });
    const l1 = record(202_612, 'l1', { CapacityExchange: CONTRACTS.CapacityExchange, ComputePriceIndex: CONTRACTS.ComputePriceIndex, IndexBroadcaster: CONTRACTS.CapacityToken }, icm(43_113));
    const names = (id: number) => (id === 202_612 ? 'T&E Compute L1 (local)' : 'Avalanche Fuji');
    const alone = deploymentMap(l1, [l1], names);
    assert.deepEqual(
      alone.chains.map((c) => [c.name, c.current, c.fromRecord]),
      [
        ['T&E Compute L1 (local)', true, true],
        ['Avalanche Fuji', false, false],
      ],
    );
    assert.deepEqual(alone.chains[1]!.groups.flatMap((g) => g.items), ['IndexMirror', 'USDC', 'SettlementTokenHome']);
    assert.equal(alone.link?.name, 'ICM · Teleporter');
    // With the C-Chain record in the build, its side comes from it; selected on C-Chain, the L1 still comes first.
    const cchain = record(43_113, 'l1', { USDC: CONTRACTS.USDC, SettlementTokenHome: CONTRACTS.DeliveryOracle, IndexMirror: CONTRACTS.AssuranceVault }, { ...icm(202_612), feeds: { 'DGT.G2.EUW.D2': CONTRACTS.ProviderRegistry } });
    const fromC = deploymentMap(cchain, [l1, cchain], names);
    assert.deepEqual(
      fromC.chains.map((c) => [c.name, c.current, c.fromRecord]),
      [
        ['T&E Compute L1 (local)', false, true],
        ['Avalanche Fuji', true, true],
      ],
    );
    assert.ok(fromC.chains[1]!.groups.some((g) => g.items.includes('IndexFeed × 1')));
    const local = deploymentMap(record(31_337, 'multichain-local', { USDC: CONTRACTS.USDC }, icm(202_612)), [], names);
    assert.equal(local.link?.name, 'Mock ICM messenger');
    const out = renderToStaticMarkup(<DeploymentMap model={alone} />);
    const t = text(out);
    assert.match(t, /ICM · Teleporter links them: Published index points: IndexBroadcaster to IndexMirror; USDC: locked on C-Chain, minted on the L1, and back\./);
    assert.match(t, /as SPEC places them; this build has no record of this chain/);
    // The arrows are SVG, never glyphs.
    assert.ok(out.includes('<svg') && !/[←-⇿]/.test(out));
    assert.equal(deploymentMapSummary(alone), text(out.slice(out.indexOf('<p class="sr-only">'), out.indexOf('</p>') + 4)));
  });
});

describe('words that never break badly', () => {
  it('keeps each part of an edition line whole, the separator with the part before it', () => {
    const out = renderToStaticMarkup(<EditionText parts={['chain 31337', 'block 1,002', null, 'chain time 5 Dec 2026 13:04 UTC']} />);
    assert.equal(
      out,
      '<span class="whitespace-nowrap">chain 31337 ·</span> <span class="whitespace-nowrap">block 1,002 ·</span> <span class="whitespace-nowrap">chain time 5 Dec 2026 13:04 UTC</span>',
    );
  });

  it('keeps provenance parts, numbers with their units and identifiers whole', () => {
    assert.deepEqual(provenanceParts({ chainId: 31_337, block: 1_002n, at: 1_764_939_840n, n: [5, 'keys'], extra: ['values $/M dTok'] }), [
      'chain 31337',
      'block 1,002',
      '5 Dec 2025 13:04 UTC',
      'n = 5 keys',
      'values $/M dTok',
    ]);
    assert.equal(glued('the value 24 periods back, 6 decimals, roundId = period at 14:00 UTC'), 'the value 24\u00a0periods back, 6\u00a0decimals, roundId\u00a0=\u00a0period at 14:00\u00a0UTC');
    assert.equal(glued('3 distinct pairs in 5 Dec'), '3 distinct pairs in 5 Dec', 'only units are glued');
    assert.equal(
      renderToStaticMarkup(<Prose>Delivery Assurance Fund (ERC-4626): levies in, cover out</Prose>),
      '<span class="block text-pretty">Delivery Assurance Fund (<span class="whitespace-nowrap">ERC-4626</span>): levies in, cover out</span>',
    );
  });

  it('says when a point was published and how long ago a period ended, in words', () => {
    const end = 1_764_939_600n; // 5 Dec 2025 13:00 UTC, a period's end
    assert.equal(publishedText(end + 61n * 60n, end), 'published 14:01 UTC', 'the same day: the clock time');
    assert.equal(publishedText(end + 86_400n, end), 'published 6 Dec 13:00 UTC', 'a later day: with the date');
    assert.equal(endedText('2 h 3 min ago'), 'ended 2 h 3 min ago');
    assert.equal(endedText('now'), 'just ended');
    assert.equal(indexVolumeShort('slice', 120_000_000_000n), '$120k face');
    assert.equal(indexVolumeShort('dgt', 12_000_000n), '12M dTok');
  });

  it('keeps a chart label inside its plot', () => {
    assert.equal(clampedCentre(2, 40, 0, 300), 20);
    assert.equal(clampedCentre(295, 40, 0, 300), 280);
    assert.equal(clampedCentre(150, 40, 0, 300), 150);
    assert.equal(clampedCentre(10, 400, 0, 300), 150);
  });
});

describe('the L1 read from a public network', () => {
  it('says how to run the local L1 instead of showing its 127.0.0.1 RPC or offering it to a wallet', () => {
    const chain = CHAINS.find((c) => c.id === TNE_L1_CHAIN_ID);
    assert.ok(chain);
    const out = renderToStaticMarkup(<L1Panel chain={chain} readerLocal={false} />);
    const t = text(out);
    assert.ok(!out.includes('127.0.0.1'), 'no local address on Fuji or the Demo snapshot');
    assert.match(t, /RPC on your machine: pnpm dev:multichain runs it/);
    assert.match(t, /Start the local stack with pnpm dev:multichain and open this page there to add it to a wallet\./);
    assert.ok(!t.includes('to wallet'), 'no add-to-wallet button for a chain the visitor cannot reach');
    // The genesis facts stay, with the precompiles as a ruled list named for screen readers.
    assert.match(t, /Chain id 202612/);
    assert.ok(out.includes('aria-label="Precompiles"'));
  });
});

/** A route rendered with the app's providers, no data seeded (the gate's notices and loading states). */
function routed(path: string, pattern: string, element: ReactNode): string {
  return renderToStaticMarkup(
    <WagmiProvider config={wagmiConfig} reconnectOnMount={false}>
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={[path]}>
          <ToastProvider>
            <Routes>
              <Route path={pattern} element={element} />
            </Routes>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </WagmiProvider>,
  );
}

describe('the key page under its title', () => {
  it('says what a key is from its label and the deployment period alone', () => {
    const nb = (s: string) => s.replace(/_/g, '\u00a0');
    assert.equal(keyLede('DGT.G2.EUW.D2', 3_600), nb('G2 Workhorse · EU West · D2 ZDR: one value per 1_h period, in $/M_dTok, from the primary trades of every series under this key.'));
    assert.equal(keyLede('SLICE.PTU.AZURE-OPENAI', undefined), nb('Commitment slices: one value per period, per $1_face, from the settled desk slices of its instrument.'));
    assert.equal(keyLede('NOT-A-KEY', 3_600), undefined);
    // a DGT label that does not decode names no key: no lede that describes one
    assert.ok(isMalformedKeyLabel('DGT.G1.USE.D9') && !isMalformedKeyLabel('DGT.G1.USE.D2') && !isMalformedKeyLabel('SLICE.PTU.AZURE-OPENAI'));
    assert.equal(keyLede('DGT.G1.USE.D9', 3_600), undefined);
  });

  it('keeps the key as the one h1, with the way back, when the network has no deployment', () => {
    const before = getSelectedChainId();
    // the planned T&E L1: offered in the network list, but this build has no deployment on it (Fuji has one)
    setSelectedChainId(202612);
    try {
      const out = routed('/index/DGT.G1.USE.D2', '/index/:label', <IndexKeyPage />);
      assert.match(out, /<nav aria-label="Breadcrumb">.*?href="\/index"/s);
      assert.equal(out.match(/<h1[\s>]/g)?.length, 1, 'one h1');
      assert.match(text(out), /DGT\.G1\.USE\.D2 .*Not deployed on T&E Compute L1 \(local\) · chain 202612/);
      // the notice under the title is a level-2 heading, and no sheet renders without a deployment
      assert.match(out, /<h2[^>]*>Not deployed on T&amp;E Compute L1/);
      assert.ok(!out.includes('aria-labelledby="hist-head"'));
    } finally {
      setSelectedChainId(before);
    }
  });

  it('links a key by its name, 44 px tall on phones and touch screens, and whole in a table from 640 px', () => {
    const link = (whole?: boolean) => renderToStaticMarkup(<MemoryRouter><KeyLink label="SLICE.PTU.AZURE-OPENAI" whole={whole} /></MemoryRouter>);
    const out = link(true);
    assert.match(out, /^<a class="[^"]*max-md:min-h-11[^"]*pointer-coarse:min-h-11[^"]*sm:min-w-max" href="\/index\/SLICE\.PTU\.AZURE-OPENAI"/);
    assert.equal(text(out).replace(/ \. /g, '.').replace(/ /g, ''), 'SLICE.PTU.AZURE-OPENAI');
    assert.ok(!link().includes('min-w-max'), 'outside tables the key may wrap at its dots');
  });
});

describe('the board step line and the running period', () => {
  const points = [
    { t: 0, value: 2.4 },
    { t: 3_600, value: 2.46 },
  ];
  const draw = (extra: Partial<Parameters<typeof StepLine>[0]>) =>
    renderToStaticMarkup(<StepLine spark points={points} unit="/M dTok" valueText={(v) => v.toFixed(3)} timeText={(t) => String(t)} label="K" {...extra} />);

  it('draws the period in progress as a live mark of its own after the line, the latest published point in ink', () => {
    const out = draw({ running: { value: 2.455 } });
    assert.match(out, /aria-label="K: 2 periods from 0, latest 2\.460 \/M dTok at 3600; this period so far 2\.455 \/M dTok\."/);
    const ink = /<circle cx="([\d.]+)" cy="[\d.]+" r="2\.25" fill="var\(--a-fg\)"><\/circle>/.exec(out);
    const live = /<circle data-running="" cx="([\d.]+)" cy="[\d.]+" r="2\.25" fill="var\(--a-live-mark\)"/.exec(out);
    assert.ok(ink && live, out);
    // apart from the line's last dot: two radii and a gap between their centres
    assert.ok(Number(live[1]) - Number(ink[1]) >= 2 * 2.25 + 2, `${ink[1]} ${live[1]}`);
    assert.ok(Number(live[1]) + 2.25 <= 96, 'inside the spark');
  });

  it('draws no live mark when nothing is running, and keeps the latest-point mark for callers that say it is live', () => {
    const still = draw({});
    assert.ok(!still.includes('data-running') && !still.includes('live-mark'));
    assert.match(draw({ live: true }), /fill="var\(--a-live-mark\)"/);
  });
});
