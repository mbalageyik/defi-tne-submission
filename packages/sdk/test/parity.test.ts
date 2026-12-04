/**
 * Parity with Solidity. contracts/test/SdkParity.t.sol asserts the same literals against DGT.sol,
 * Roles.sol, IndexFlags, first-principles EIP-712 digests and the deployed CapacityExchange's collateral
 * rule (collateralOf, exposureOf in SdkParityCollateralTest), so a change on either side that the other
 * does not follow fails one of the two suites. Keys come from the public Hardhat test mnemonic.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { keccak256, stringToBytes, type Address, type Hex } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import {
  BPS,
  CONSENT_TYPEHASH,
  DEFAULT_EXCHANGE_PARAMS,
  DELIVERY_REPORT_TYPEHASH,
  DataClass,
  DeliveryWindow,
  DgtError,
  EXECUTION_TYPEHASH,
  Grade,
  IndexFlag,
  LOT_DTPM,
  PRICE_SCALE,
  ProviderKind,
  REGION_COUNT,
  Region,
  Roles,
  bps,
  checkWindowLength,
  collateralRequired,
  commitmentDeskDomain,
  consentDigest,
  deliveryOracleDomain,
  deliveryReportDigest,
  executionDigest,
  fillExposure,
  imbalance,
  indexKey,
  instrumentId,
  isValidWindowLength,
  lotDTok,
  minLots,
  notional,
  recoverConsentSigner,
  recoverDeliveryReportSigner,
  recoverExecutionSigner,
  signConsent,
  signDeliveryReport,
  signExecution,
  sliceIndexKey,
  tick,
  validateTerms,
  vwap,
  type ConsentMessage,
  type DeliveryReport,
  type ExecutionMessage,
} from '../src/index.js';

// Hardhat's public development mnemonic (no value on any network), not a secret.
const PUBLIC_HARDHAT_MNEMONIC = 'test test test test test test test test test test test junk';
const attestor = mnemonicToAccount(PUBLIC_HARDHAT_MNEMONIC, { addressIndex: 1 });
const authority = mnemonicToAccount(PUBLIC_HARDHAT_MNEMONIC, { addressIndex: 2 });

const ORACLE: Address = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
const DESK: Address = '0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512';

describe('parity: units', () => {
  it('matches the DGT.sol constants', () => {
    assert.equal(LOT_DTPM, 10_000);
    assert.equal(BPS, 10_000n);
    assert.equal(PRICE_SCALE, 1_000_000n);
    assert.equal(REGION_COUNT, 3);
    assert.deepEqual([Grade.G1, Grade.G2, Grade.G3, Grade.G4], [1, 2, 3, 4]);
    assert.deepEqual([Region.USE, Region.EUW, Region.TRC], [0, 1, 2]);
    assert.deepEqual([DataClass.D0, DataClass.D1, DataClass.D2, DataClass.D3], [0, 1, 2, 3]);
    assert.deepEqual(
      [DeliveryWindow.H, DeliveryWindow.D, DeliveryWindow.W, DeliveryWindow.M, DeliveryWindow.Q],
      [0, 1, 2, 3, 4],
    );
  });
});

describe('parity: lot math', () => {
  it('lotDTok counts whole minutes × 10,000', () => {
    assert.equal(lotDTok(0, 3_600), 600_000n);
    assert.equal(lotDTok(0, 86_400), 14_400_000n);
    assert.equal(lotDTok(0, 7 * 86_400), 100_800_000n);
    assert.equal(lotDTok(0, 30 * 86_400), 432_000_000n);
    assert.equal(lotDTok(0, 59), 0n);
    assert.equal(lotDTok(0, 119), 10_000n);
  });

  it('notional: H lot at $3.00 = $1.80, D lot = $43.20, M lot = $1,296', () => {
    assert.equal(notional(3_000_000n, 1n, 600_000n), 1_800_000n);
    assert.equal(notional(3_000_000n, 1n, 14_400_000n), 43_200_000n);
    assert.equal(notional(3_000_000n, 1n, 432_000_000n), 1_296_000_000n);
    assert.equal(notional(2_450_000n, 7n, 600_000n), 10_290_000n);
    assert.equal(notional(1_234_567n, 3n, 600_000n), 2_222_220n);
  });

  it('vwap and bps truncate like Solidity', () => {
    assert.equal(vwap(1_800_000n, 1n, 600_000n), 3_000_000n);
    assert.equal(vwap(10_290_000n, 7n, 600_000n), 2_450_000n);
    assert.equal(vwap(2_222_220n, 3n, 600_000n), 1_234_566n);
    assert.equal(vwap(0n, 0n, 600_000n), 0n);
    assert.equal(bps(1_800_000n, 600n), 108_000n);
    assert.equal(bps(1_800_000n, 40n), 7_200n);
    assert.equal(bps(999n, 1n), 0n);
  });

  it('imbalance: total failure of one H lot at $3.00 pays 0.27 USDC', () => {
    assert.deepEqual(imbalance(600_000n, 3_000_000n, 3_000_000n, 1_500n, 250_000n), {
      pay: 270_000n,
      adder: 450_000n,
      imbalancePrice: 450_000n,
    });
    // Floor binds; a contract price above spot adds nothing.
    assert.deepEqual(imbalance(108_000n, 1_200_000n, 1_000_000n, 1_500n, 250_000n), {
      pay: 27_000n,
      adder: 250_000n,
      imbalancePrice: 250_000n,
    });
    // Spot above the contract price: IP = (2.60 − 2.45) + 0.39.
    assert.deepEqual(imbalance(108_000n, 2_450_000n, 2_600_000n, 1_500n, 250_000n), {
      pay: 58_320n,
      adder: 390_000n,
      imbalancePrice: 540_000n,
    });
    assert.deepEqual(imbalance(1n, 0n, 3_000_000n, 1_500n, 250_000n), {
      pay: 3n,
      adder: 450_000n,
      imbalancePrice: 3_450_000n,
    });
  });

  it('ticks and per-order minimums', () => {
    assert.deepEqual([1, 2, 3, 4].map(tick), [5_000n, 5_000n, 1_000n, 1_000n]);
    assert.deepEqual([0, 1, 2, 3, 4].map(minLots), [1, 10, 5, 1, 1]);
  });
});

describe('parity: collateral (CapacityExchange collateralOf / exposureOf)', () => {
  // SdkParityCollateralTest runs these sequences on the real exchange and asserts the same figures.
  const H = 600_000n; // one H lot in dTok
  const R_G4 = 620_000n;
  const R_G2 = 2_450_000n;

  /** A seller's open totals as the exchange books them: notional at placeAsk, exposure at each fill. */
  const book = () => {
    let filled = 0n; // notional of unsettled positions
    let resting = 0n; // notional of resting primary asks
    let exposure = 0n;
    const required = (kind: number) => collateralRequired(filled + resting, exposure, kind);
    return {
      fill(price: bigint, lots: bigint, reference: bigint): void {
        filled += notional(price, lots, H);
        exposure += fillExposure(lots, H, price, reference);
      },
      rest(price: bigint, lots: bigint): void {
        resting += notional(price, lots, H);
      },
      /** Settlement releases the positions' notional and exposure (the resting asks stay until cancelled). */
      settle(): void {
        filled = 0n;
        exposure = 0n;
      },
      cancel(): void {
        resting = 0n;
      },
      /** [required, open notional, open exposure], as collateralOf and exposureOf report them. */
      state(kind: number): [bigint, bigint, bigint] {
        return [required(kind), filled + resting, exposure];
      },
    };
  };

  it('Local G4 seller: four fills, each rounded up on its own, then the exposure term binds', () => {
    const s = book();
    const local = ProviderKind.Local;
    assert.deepEqual(s.state(local), [0n, 0n, 0n]);
    s.fill(R_G4, 1n, R_G4); // ⌈150,000.6⌉
    assert.deepEqual(s.state(local), [25_000_000n, 372_000n, 150_001n]);
    s.fill(R_G4, 2n, R_G4); // ⌈300,001.2⌉ on its own
    assert.deepEqual(s.state(local), [25_000_000n, 1_116_000n, 450_003n]);
    s.fill(434_000n, 7n, R_G4); // at the 70% floor: (R − P) + A_floor = $0.436
    assert.deepEqual(s.state(local), [25_000_000n, 2_938_800n, 2_281_208n]);
    s.fill(R_G4, 157n, R_G4);
    assert.deepEqual(s.state(local), [25_831_303n, 61_342_800n, 25_831_303n]);
    s.rest(R_G4, 5n);
    assert.deepEqual(s.state(local), [25_831_303n, 63_202_800n, 25_831_303n]);
    s.settle();
    assert.deepEqual(s.state(local), [25_000_000n, 1_860_000n, 0n]);
    s.cancel();
    assert.deepEqual(s.state(local), [0n, 0n, 0n]);
  });

  it('DataCenter G2 seller: the $5,000 minimum, then the 10% rate', () => {
    const s = book();
    s.fill(2_500_000n, 10n, R_G2); // a price above R adds nothing: 15% × $2.45 = $0.3675 binds
    assert.deepEqual(s.state(ProviderKind.DataCenter), [5_000_000_000n, 15_000_000n, 2_205_006n]);
    s.rest(R_G2, 40_000n);
    assert.deepEqual(s.state(ProviderKind.DataCenter), [5_881_500_000n, 58_815_000_000n, 2_205_006n]);
  });

  it('the rate term is floored (a governance rate of 20.01%)', () => {
    const params = { ...DEFAULT_EXCHANGE_PARAMS, collateralBpsLocal: 2_001 };
    const open = notional(619_000n, 337n, H);
    assert.equal(open, 125_161_800n);
    assert.equal(collateralRequired(open, 0n, ProviderKind.Local, params), 25_044_876n);
  });
});

describe('parity: window lengths and term validation', () => {
  const s = 1_800_000_000n;
  const day = 86_400n;
  const cases: readonly [window: number, length: bigint, ok: boolean][] = [
    [DeliveryWindow.H, 3_600n, true],
    [DeliveryWindow.H, 3_599n, false],
    [DeliveryWindow.H, 7_200n, false],
    [DeliveryWindow.H, 0n, false],
    [DeliveryWindow.D, day, true],
    [DeliveryWindow.D, day + 1n, false],
    [DeliveryWindow.W, 7n * day, true],
    [DeliveryWindow.W, 6n * day, false],
    [DeliveryWindow.M, 28n * day, true],
    [DeliveryWindow.M, 31n * day, true],
    [DeliveryWindow.M, 27n * day, false],
    [DeliveryWindow.M, 32n * day, false],
    [DeliveryWindow.M, 30n * day + 1n, false],
    [DeliveryWindow.Q, 89n * day, true],
    [DeliveryWindow.Q, 92n * day, true],
    [DeliveryWindow.Q, 88n * day, false],
    [DeliveryWindow.Q, 93n * day, false],
    [5, 3_600n, false],
  ];

  for (const [window, length, ok] of cases) {
    it(`window ${window}, length ${length}: ${ok ? 'valid' : 'InvalidWindowLength'}`, () => {
      assert.equal(isValidWindowLength(window, s, s + length), ok);
      if (ok) checkWindowLength(window, s, s + length);
      else {
        assert.throws(
          () => checkWindowLength(window, s, s + length),
          (e: unknown) => e instanceof DgtError && e.errorName === 'InvalidWindowLength',
        );
      }
    });
  }

  it('end before start is invalid, not an error', () => {
    assert.equal(isValidWindowLength(DeliveryWindow.H, s, s - 3_600n), false);
  });

  it('validateTerms reports the first failing check in the Solidity order', () => {
    const errorOf = (g: number, r: number, d: number, w: number): string | undefined => {
      try {
        validateTerms(g, r, d, w);
        return undefined;
      } catch (e) {
        assert.ok(e instanceof DgtError);
        return e.errorName;
      }
    };
    assert.equal(errorOf(2, 1, 2, 0), undefined);
    assert.equal(errorOf(0, 9, 9, 9), 'InvalidGrade');
    assert.equal(errorOf(5, 0, 0, 0), 'InvalidGrade');
    assert.equal(errorOf(1, 3, 9, 9), 'InvalidRegion');
    assert.equal(errorOf(1, 2, 4, 9), 'InvalidDataClass');
    assert.equal(errorOf(4, 2, 3, 5), 'InvalidWindow');
  });
});

describe('parity: keys, roles, flags', () => {
  it('DGT index keys = keccak256(abi.encode("DGT", g, r, d))', () => {
    assert.equal(indexKey(1, 0, 2), '0x69932a08381259424504765178e64985ca2dc4086eed86dfae3bfd132b375b2a');
    assert.equal(indexKey(2, 1, 2), '0x26000765decec06dd8511d6613c210abb83475378c1a772852710db9acf122bf');
    assert.equal(indexKey(3, 1, 1), '0x760d2250301caf68e22d16aa2da6d13bc54c30d6215d5581bbf2fc72c5d8ec8f');
    assert.equal(indexKey(4, 1, 0), '0xf2975e4fe751190bf3d30189847828313a5ff7a2903f935faeac65b32c6a2e7e');
    assert.equal(indexKey(2, 1, 3), '0x6f8a3c96549c4625bc040578470e8c7fbfd5fa1a1ab8076305d06287441ca620');
    assert.equal(indexKey(4, 2, 0), '0x81c49cea906d52463099f1b69c600a1094fe2dd0248664c7969cf23b3baa78a9');
  });

  it('slice keys = keccak256(abi.encode("SLICE", instrument))', () => {
    const instrument = instrumentId('PTU.AZURE-OPENAI');
    assert.equal(instrument, '0x0add3a03fc21f21f5a978f26b82ea79d35e0b850ca354b8ebbff27f9c3d8d604');
    assert.equal(sliceIndexKey(instrument), '0x75f0f75a4a685daad9c765eab91913186dae948b26ad455996937276dc0aef13');
  });

  it('AccessControl roles match Roles.sol', () => {
    assert.equal(Roles.DEFAULT_ADMIN_ROLE, `0x${'00'.repeat(32)}`);
    assert.equal(Roles.GOVERNOR_ROLE, '0x7935bd0ae54bc31f548c14dba4d37c5c64b3f8ca900cb468fb8abd54d5894f55');
    assert.equal(Roles.PAUSER_ROLE, '0x65d7a28e3265b37a6474929f336521b332c1681b933f6cb9f3376673440d862a');
    assert.equal(Roles.ATTESTOR_ROLE, '0xa7e0cd0f2772b23ee4c329892293a6bd99d48c306b094d6d008c9a8bb8b731e4');
    assert.equal(Roles.KYB_ROLE, '0x948972a9adfa212778d3dda8f3b5abc21303fe454058be7be970ed30acf64a8f');
    assert.equal(Roles.OPERATOR_ROLE, '0x97667070c54ef182b0f5858b034beac1b6f3089aa2d3188bb1e8929f4fa9b929');
    assert.equal(Roles.LISTER_ROLE, '0xf94103142c1baabe9ac2b5d1487bf783de9e69cfeea9a72f5c9c94afd7877b8c');
    assert.equal(Roles.MINTER_ROLE, '0x9f2df0fed2c77648de5860a4cc508cd0818c85b8b8a1ab4ceeef8d981c8956a6');
    assert.equal(Roles.RECORDER_ROLE, '0xf996da754c790e95d5c7ca3330cfcad529487fe9d1d8edb7afc65076fdf9adb4');
    assert.equal(Roles.LEVY_ROLE, '0x807f6d6808ea4468ba827027b5d98abba217ecc166bc7f3d60971bf475c557c3');
    assert.equal(Roles.COVER_ROLE, '0x5dfb0ce5f9d9086f2cc651c6e54f9939d9a3023f90fcbb0d80f6cbf10a9c0a12');
    assert.equal(Roles.RELAYER_ROLE, '0xe2b7fb3b832174769106daebcfd6d1970523240dda11281102db9363b83b0dc4');
  });

  it('IndexFlags bits match IComputePriceIndex.sol', () => {
    assert.deepEqual(IndexFlag, {
      SUFFICIENT: 1,
      LOW_N: 2,
      LOW_PAIRS: 4,
      PAIR_CONCENTRATION: 8,
      CONTRIBUTOR_CONCENTRATION: 16,
      BUYER_CONCENTRATION: 32,
      OUTLIER_HOLD: 64,
      CARRIED: 128,
      NO_TRADES: 256,
      RELEASED: 512,
    });
  });
});

describe('parity: EIP-712', () => {
  const report: DeliveryReport = {
    seriesId: 7n,
    seller: '0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65',
    deliveredBps: 8_200,
    spotPrice: 2_450_000n,
    servedDTok: 492_000n,
    evidenceHash: keccak256(stringToBytes('evidence')),
  };
  const consent: ConsentMessage = {
    sliceId: 1n,
    seller: '0x8626f6940E2eb28930eFb4CeF49B2d1F2C9C1199',
    buyer: '0x71bE63f3384f5fb98995898A86B02Fb2426c5788',
    approve: true,
    deadline: 1_796_400_000n,
  };
  const execution: ExecutionMessage = { sliceId: 1n, executionHash: keccak256(stringToBytes('execution')) };
  const oracleDomain = deliveryOracleDomain(31337, ORACLE);
  const deskDomain = commitmentDeskDomain(31337, DESK);

  const REPORT_SIGNATURE: Hex =
    '0x8902eb8c87906ce1c5eff8dc6c1029f174fcbd079a7db6f55b1afe1ca890d3481e33b7978e709c1d7fecc93cd5bf36627d5aab6f88302ee6c4a4b584288c130a1b';
  const CONSENT_SIGNATURE: Hex =
    '0xc8fe2469becb8fbee37209dfdbe020b4d2695f6d25dba49478494ee6f7d2134458975b3f815eb371f1e02cfbf21d07cef1a9192d986c4b27b56b68c68f26998b1c';
  const EXECUTION_SIGNATURE: Hex =
    '0x6f70aa72247c219a7363e5e2153419e105a4a4068c301f6b8e2b5d9003184a005cb0282c1f0a3fbeee71a8721388e6e7943f216f3ace14e9484383061235d7b01b';

  it('uses the Hardhat test accounts #1 and #2', () => {
    assert.equal(attestor.address, '0x70997970C51812dc3A010C7d01b50e0d17dc79C8');
    assert.equal(authority.address, '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC');
  });

  it('type hashes match the Solidity type strings', () => {
    assert.equal(DELIVERY_REPORT_TYPEHASH, '0x01fc3ad32b3d409518fd6747350045814bc1c06b182bdac8b62a200c423d2302');
    assert.equal(CONSENT_TYPEHASH, '0x9080b6b667b8ff4b457dc8c59051e075467b344ee63df248ed5b60d75723493d');
    assert.equal(EXECUTION_TYPEHASH, '0x7a44620abde5324eacc47f2c0ca4141c176d55d8da600813d8acc497086f86f1');
  });

  it('DeliveryReport: digest and signature are the ones the Solidity side recovers', async () => {
    assert.equal(report.evidenceHash, '0x97794b46b3afe9245d61058666381907ac8a35b0e3bce564cde9dd0eea648cb6');
    assert.equal(deliveryReportDigest(oracleDomain, report), '0xd6021f40b9f57001888eb2b75b52a1165d71bea9cb34afb9d02fb0f08d54de56');
    assert.equal(await signDeliveryReport(attestor, oracleDomain, report), REPORT_SIGNATURE);
    assert.equal(await recoverDeliveryReportSigner(oracleDomain, report, REPORT_SIGNATURE), attestor.address);
  });

  it('Consent: digest and signature are the ones the Solidity side recovers', async () => {
    assert.equal(consentDigest(deskDomain, consent), '0xf83fdadb64d39ef62a773ac913e1e9ba0dd6e893ea045fde7c1116cea6d56e42');
    assert.equal(await signConsent(authority, deskDomain, consent), CONSENT_SIGNATURE);
    assert.equal(await recoverConsentSigner(deskDomain, consent, CONSENT_SIGNATURE), authority.address);
  });

  it('Execution: digest and signature are the ones the Solidity side recovers', async () => {
    assert.equal(execution.executionHash, '0x42c70f868d5d625fd663d13fd69f1d081d4e533fc195b8fcc7083ef43869d652');
    assert.equal(executionDigest(deskDomain, execution), '0xd8c78cc0534a6790f220ecd730c086d12642a4aadfb0b883b75175ab8fe456a8');
    assert.equal(await signExecution(authority, deskDomain, execution), EXECUTION_SIGNATURE);
    assert.equal(await recoverExecutionSigner(deskDomain, execution, EXECUTION_SIGNATURE), authority.address);
  });
});
