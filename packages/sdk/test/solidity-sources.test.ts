/**
 * Reads the normative Solidity sources (interfaces and libraries) and checks that every enum, role,
 * flag, rulebook constant and EIP-712 type string the SDK mirrors still matches them, so a change in
 * contracts/contracts/{interfaces,libraries} that the SDK does not follow fails here.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { keccak256, stringToBytes } from 'viem';
import {
  CONSENT_TYPE,
  COMMITMENT_DESK_DOMAIN_NAME,
  DELIVERY_ORACLE_DOMAIN_NAME,
  DELIVERY_REPORT_TYPE,
  DESK_DEFAULTS,
  DESK_FEES,
  DataClass,
  DeliveryWindow,
  EXECUTION_TYPE,
  Grade,
  INDEX_THRESHOLDS,
  IndexFlag,
  LOT_DTPM,
  PRICE_SCALE,
  ProviderKind,
  ProviderStatus,
  REGION_COUNT,
  ROLE_NAMES,
  Region,
  Roles,
  STOLEN_INVENTORY_FLOOR_BPS,
  SaleMode,
  Side,
  SliceState,
  Source,
  BPS,
  VerificationTrack,
  roleName,
} from '../src/index.js';

const CONTRACTS = fileURLToPath(new URL('../../../contracts/contracts/', import.meta.url));
const source = (path: string): string => readFileSync(CONTRACTS + path, 'utf8');
const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

function solidityEnum(path: string, name: string): string[] {
  const m = new RegExp(`enum\\s+${name}\\s*\\{([^}]*)\\}`).exec(stripComments(source(path)));
  assert.ok(m, `enum ${name} not found in ${path}`);
  return m[1]!
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Names of an SDK const-object enum, ordered by value. */
const sdkEnum = (obj: Readonly<Record<string, number>>): string[] =>
  Object.entries(obj)
    .sort(([, a], [, b]) => a - b)
    .map(([k]) => k);

/** `uintN internal constant NAME = <literal | 1 << n>;` declarations of one library. */
function uintConstants(path: string, library: string): Map<string, bigint> {
  const lib = new RegExp(`library\\s+${library}\\s*\\{([^}]*)\\}`).exec(stripComments(source(path)));
  assert.ok(lib, `library ${library} not found in ${path}`);
  const out = new Map<string, bigint>();
  const re = /uint\d+\s+internal\s+constant\s+(\w+)\s*=\s*([\d_]+|1\s*<<\s*\d+)\s*;/g;
  for (const m of lib[1]!.matchAll(re)) {
    const expr = m[2]!.replace(/_/g, '');
    const shift = /^1\s*<<\s*(\d+)$/.exec(expr);
    out.set(m[1]!, shift ? 1n << BigInt(shift[1]!) : BigInt(expr));
  }
  return out;
}

describe('enums match the Solidity interfaces', () => {
  const cases: readonly [string, string, Readonly<Record<string, number>>][] = [
    ['interfaces/ICapacityExchange.sol', 'Side', Side],
    ['interfaces/ICapacityExchange.sol', 'Source', Source],
    ['interfaces/ICommitmentDesk.sol', 'SliceState', SliceState],
    ['interfaces/ICommitmentDesk.sol', 'SaleMode', SaleMode],
    ['interfaces/IProviderRegistry.sol', 'ProviderKind', ProviderKind],
    ['interfaces/IProviderRegistry.sol', 'VerificationTrack', VerificationTrack],
    ['interfaces/IProviderRegistry.sol', 'ProviderStatus', ProviderStatus],
  ];
  for (const [path, name, obj] of cases) {
    it(name, () => {
      const names = sdkEnum(obj);
      assert.deepEqual(names, solidityEnum(path, name));
      assert.deepEqual(Object.values(obj).sort((a, b) => a - b), names.map((_, i) => i), 'values are 0..n-1');
    });
  }
});

describe('library constants', () => {
  it('DGT.sol coordinates and units', () => {
    const c = uintConstants('libraries/DGT.sol', 'DGT');
    for (const [k, v] of Object.entries(Grade)) assert.equal(c.get(k), BigInt(v), k);
    for (const [k, v] of Object.entries(Region)) assert.equal(c.get(k), BigInt(v), k);
    for (const [k, v] of Object.entries(DataClass)) assert.equal(c.get(k), BigInt(v), k);
    for (const [k, v] of Object.entries(DeliveryWindow)) assert.equal(c.get(`W_${k}`), BigInt(v), `W_${k}`);
    assert.equal(c.get('REGION_COUNT'), BigInt(REGION_COUNT));
    assert.equal(c.get('LOT_DTPM'), BigInt(LOT_DTPM));
    assert.equal(c.get('BPS'), BPS);
    assert.equal(c.get('PRICE_SCALE'), PRICE_SCALE);
  });

  it('IndexFlags bits', () => {
    const c = uintConstants('interfaces/IComputePriceIndex.sol', 'IndexFlags');
    assert.deepEqual(Object.fromEntries([...c].map(([k, v]) => [k, Number(v)])), { ...IndexFlag });
  });

  it('Roles.sol', () => {
    const re = /bytes32\s+internal\s+constant\s+(\w+)\s*=\s*keccak256\("(\w+)"\)\s*;/g;
    const found = [...stripComments(source('libraries/Roles.sol')).matchAll(re)];
    assert.deepEqual(
      found.map((m) => m[1]),
      [...ROLE_NAMES],
    );
    for (const m of found) {
      assert.equal(m[1], m[2], 'role id is keccak256 of its own name');
      assert.equal(Roles[m[1] as (typeof ROLE_NAMES)[number]], keccak256(stringToBytes(m[2]!)));
    }
  });
});

describe('EIP-712 definitions', () => {
  it('type strings and domain names are the ones the interfaces declare', () => {
    const oracle = source('interfaces/IDeliveryOracle.sol');
    const desk = source('interfaces/ICommitmentDesk.sol');
    assert.ok(oracle.includes(DELIVERY_REPORT_TYPE));
    assert.ok(oracle.includes(`name "${DELIVERY_ORACLE_DOMAIN_NAME}", version "1"`));
    assert.ok(desk.includes(CONSENT_TYPE));
    assert.ok(desk.includes(EXECUTION_TYPE));
    assert.ok(desk.includes(`domain name "${COMMITMENT_DESK_DOMAIN_NAME}", version "1"`));
  });

  it('the implementations hash the same type strings under the same domains', () => {
    /** `NAME = keccak256("…")` constants of a contract, whitespace between tokens ignored. */
    const typeHashes = (path: string): Map<string, string> =>
      new Map(
        [...stripComments(source(path)).matchAll(/bytes32\s+public\s+constant\s+(\w+)\s*=\s*keccak256\(\s*"([^"]+)"\s*\)\s*;/g)].map(
          (m) => [m[1]!, m[2]!],
        ),
      );
    const oracle = typeHashes('oracle/DeliveryOracle.sol');
    const desk = typeHashes('desk/CommitmentDesk.sol');
    assert.equal(oracle.get('DELIVERY_REPORT_TYPEHASH'), DELIVERY_REPORT_TYPE);
    assert.equal(desk.get('CONSENT_TYPEHASH'), CONSENT_TYPE);
    assert.equal(desk.get('EXECUTION_TYPEHASH'), EXECUTION_TYPE);
    assert.match(source('oracle/DeliveryOracle.sol'), new RegExp(`EIP712\\("${DELIVERY_ORACLE_DOMAIN_NAME}", "1"\\)`));
    assert.match(source('desk/CommitmentDesk.sol'), new RegExp(`EIP712\\("${COMMITMENT_DESK_DOMAIN_NAME}", "1"\\)`));
  });
});

describe('implementation constants the SDK mirrors', () => {
  /** `uintN public constant NAME = <literal>[ days | hours][e6];` declarations of a contract. */
  function publicConstants(path: string): Map<string, bigint> {
    const unit: Record<string, bigint> = { '': 1n, hours: 3_600n, days: 86_400n };
    const out = new Map<string, bigint>();
    const re = /uint\d+\s+public\s+constant\s+(\w+)\s*=\s*([\d_]+)(e\d+)?\s*(hours|days)?\s*;/g;
    for (const m of stripComments(source(path)).matchAll(re)) {
      const base = BigInt(m[2]!.replace(/_/g, '')) * 10n ** BigInt(m[3] ? m[3].slice(1) : '0');
      out.set(m[1]!, base * unit[m[4] ?? '']!);
    }
    return out;
  }

  it('ComputePriceIndex sufficiency thresholds', () => {
    const c = publicConstants('index/ComputePriceIndex.sol');
    assert.equal(c.get('MIN_TRANSACTIONS'), BigInt(INDEX_THRESHOLDS.minTransactions));
    assert.equal(c.get('MIN_PAIRS'), BigInt(INDEX_THRESHOLDS.minPairs));
    assert.equal(c.get('MAX_PAIR_SHARE_BPS'), BigInt(INDEX_THRESHOLDS.maxPairShareBps));
    assert.equal(c.get('MAX_SELLER_SHARE_BPS'), BigInt(INDEX_THRESHOLDS.maxSellerShareBps));
    assert.equal(c.get('MAX_BUYER_SHARE_BPS'), BigInt(INDEX_THRESHOLDS.maxBuyerShareBps));
    assert.equal(c.get('OUTLIER_BAND_BPS'), BigInt(INDEX_THRESHOLDS.outlierBandBps));
  });

  it('CommitmentDesk rulebook defaults and fee schedule', () => {
    const c = publicConstants('desk/CommitmentDesk.sol');
    assert.equal(c.get('DEFAULT_LISTING_BOND'), DESK_DEFAULTS.listingBond);
    assert.equal(c.get('DEFAULT_EXECUTION_WINDOW'), DESK_DEFAULTS.executionWindow);
    assert.equal(c.get('STOLEN_INVENTORY_FLOOR_BPS'), BigInt(STOLEN_INVENTORY_FLOOR_BPS));
    const feesFor = /function\s+feesFor\s*\([^)]*\)[^{]*\{([\s\S]*?)\n\s{4}\}/.exec(stripComments(source('desk/CommitmentDesk.sol')));
    assert.ok(feesFor, 'feesFor not found');
    const body = feesFor[1]!;
    const pick = (re: RegExp): [number, number] => {
      const m = re.exec(body);
      assert.ok(m, `${re.source} not found in feesFor`);
      return [Number(m[1]!.replace(/_/g, '')), Number(m[2]!.replace(/_/g, ''))];
    };
    const desk = pick(/SaleMode\.Desk\)\s*return\s*\(([\d_]+),\s*([\d_]+)\)/);
    const rfq = pick(/SaleMode\.RFQ\)\s*return\s*\(([\d_]+),\s*([\d_]+)\)/);
    const posted = pick(/return\s*\(([\d_]+),\s*([\d_]+)\);\s*$/);
    assert.deepEqual(desk, [DESK_FEES[SaleMode.Desk].sellerFeeBps, DESK_FEES[SaleMode.Desk].buyerFeeBps]);
    assert.deepEqual(rfq, [DESK_FEES[SaleMode.RFQ].sellerFeeBps, DESK_FEES[SaleMode.RFQ].buyerFeeBps]);
    assert.deepEqual(posted, [DESK_FEES[SaleMode.Posted].sellerFeeBps, DESK_FEES[SaleMode.Posted].buyerFeeBps]);
  });
});

describe('roleName', () => {
  it('names role ids', () => {
    assert.equal(roleName(Roles.ATTESTOR_ROLE), 'ATTESTOR_ROLE');
    assert.equal(roleName(Roles.MINTER_ROLE.toUpperCase().replace('0X', '0x') as `0x${string}`), 'MINTER_ROLE');
    assert.equal(roleName(`0x${'00'.repeat(32)}`), 'DEFAULT_ADMIN_ROLE');
    assert.equal(roleName(`0x${'11'.repeat(32)}`), undefined);
    assert.equal(ROLE_NAMES.length, 11);
  });
});
