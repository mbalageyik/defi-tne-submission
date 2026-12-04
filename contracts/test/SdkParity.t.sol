// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "./utils/Test.sol";
import {ExchangeFixtures} from "./utils/Fixtures.sol";
import {DGT} from "../contracts/libraries/DGT.sol";
import {Roles} from "../contracts/libraries/Roles.sol";
import {IndexFlags} from "../contracts/interfaces/IComputePriceIndex.sol";
import {ExchangeParams} from "../contracts/interfaces/ICapacityExchange.sol";
import {ProviderKind} from "../contracts/interfaces/IProviderRegistry.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @notice External surface over DGT's internal functions so reverts can be observed.
contract SdkParityHarness {
    function checkWindowLength(uint8 window, uint64 start, uint64 end) external pure {
        DGT.checkWindowLength(window, start, end);
    }

    function validateTerms(uint8 grade, uint8 region, uint8 dataClass, uint8 window) external pure {
        DGT.validateTerms(grade, region, dataClass, window);
    }
}

/// @title SdkParityTest — pins the values @tne/sdk mirrors.
/// @notice packages/sdk/test/parity.test.ts asserts the same literals against the TypeScript implementation,
///         so a change on either side fails one of the two suites. EIP-712 digests are computed here from
///         first principles (EIP-712 domain separator + struct hash), and the signatures were produced by
///         the SDK with the public Hardhat test keys #1 (attestor) and #2 (consent authority).
contract SdkParityTest is Test {
    SdkParityHarness internal h;

    bytes32 internal constant EIP712_DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");

    address internal constant ORACLE = 0x5FbDB2315678afecb367f032d93F642f64180aa3;
    address internal constant DESK = 0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512;
    address internal constant ATTESTOR = 0x70997970C51812dc3A010C7d01b50e0d17dc79C8; // Hardhat #1 (public test key)
    address internal constant AUTHORITY = 0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC; // Hardhat #2 (public test key)

    function setUp() public {
        h = new SdkParityHarness();
    }

    // ── Units and lot math ───────────────────────────────────────────────────────────────────

    function test_units() public pure {
        assertEq(DGT.LOT_DTPM, 10_000, "LOT_DTPM");
        assertEq(DGT.BPS, 10_000, "BPS");
        assertEq(DGT.PRICE_SCALE, 1_000_000, "PRICE_SCALE");
        assertEq(DGT.REGION_COUNT, 3, "REGION_COUNT");
        assertEq(DGT.G1, 1, "G1");
        assertEq(DGT.G4, 4, "G4");
        assertEq(DGT.USE, 0, "USE");
        assertEq(DGT.EUW, 1, "EUW");
        assertEq(DGT.TRC, 2, "TRC");
        assertEq(DGT.D0, 0, "D0");
        assertEq(DGT.D3, 3, "D3");
        assertEq(DGT.W_H, 0, "W_H");
        assertEq(DGT.W_D, 1, "W_D");
        assertEq(DGT.W_W, 2, "W_W");
        assertEq(DGT.W_M, 3, "W_M");
        assertEq(DGT.W_Q, 4, "W_Q");
    }

    function test_lotDTok() public pure {
        assertEq(DGT.lotDTok(0, 1 hours), 600_000, "H");
        assertEq(DGT.lotDTok(0, 1 days), 14_400_000, "D");
        assertEq(DGT.lotDTok(0, 7 days), 100_800_000, "W");
        assertEq(DGT.lotDTok(0, 30 days), 432_000_000, "M 30 d");
        assertEq(DGT.lotDTok(0, 59), 0, "partial minute floors");
        assertEq(DGT.lotDTok(0, 119), 10_000, "one whole minute");
    }

    function test_notionalAndVwap() public pure {
        assertEq(DGT.notional(3_000_000, 1, 600_000), 1_800_000, "H lot at $3.00 = $1.80");
        assertEq(DGT.notional(3_000_000, 1, 14_400_000), 43_200_000, "D lot at $3.00 = $43.20");
        assertEq(DGT.notional(3_000_000, 1, 432_000_000), 1_296_000_000, "M lot at $3.00 = $1,296");
        assertEq(DGT.notional(2_450_000, 7, 600_000), 10_290_000, "7 H lots at $2.45");
        assertEq(DGT.notional(1_234_567, 3, 600_000), 2_222_220, "truncates");
        assertEq(DGT.vwap(1_800_000, 1, 600_000), 3_000_000, "vwap");
        assertEq(DGT.vwap(10_290_000, 7, 600_000), 2_450_000, "vwap 7 lots");
        assertEq(DGT.vwap(2_222_220, 3, 600_000), 1_234_566, "vwap truncates");
        assertEq(DGT.vwap(0, 0, 600_000), 0, "vwap of no lots");
        assertEq(DGT.bps(1_800_000, 600), 108_000, "600 bps");
        assertEq(DGT.bps(1_800_000, 40), 7_200, "40 bps");
        assertEq(DGT.bps(999, 1), 0, "bps truncates");
    }

    function test_imbalance() public pure {
        // Total failure of one H lot at P_k = P_spot = $3.00: A = max(0.45, 0.25) ⇒ pay 0.6 × 0.45 = $0.27.
        _imb(600_000, 3_000_000, 3_000_000, 1_500, 250_000, 270_000, 450_000, 450_000);
        // Floor binds; P_k above spot adds nothing: 18% of an H lot × $0.25.
        _imb(108_000, 1_200_000, 1_000_000, 1_500, 250_000, 27_000, 250_000, 250_000);
        // Spot above contract: IP = (2.60 − 2.45) + 0.39 = 0.54.
        _imb(108_000, 2_450_000, 2_600_000, 1_500, 250_000, 58_320, 390_000, 540_000);
        // Truncation of a 1-dTok shortfall.
        _imb(1, 0, 3_000_000, 1_500, 250_000, 3, 450_000, 3_450_000);
    }

    function _imb(
        uint256 s,
        uint256 pk,
        uint256 spot,
        uint256 alpha,
        uint256 floor_,
        uint256 pay,
        uint256 adder,
        uint256 ip
    ) internal pure {
        (uint256 p, uint256 a, uint256 i) = DGT.imbalance(s, pk, spot, alpha, floor_);
        assertEq(p, pay, "pay");
        assertEq(a, adder, "adder");
        assertEq(i, ip, "imbalance price");
    }

    function test_ticksAndMinLots() public pure {
        assertEq(DGT.tick(1), 5_000, "G1 tick");
        assertEq(DGT.tick(2), 5_000, "G2 tick");
        assertEq(DGT.tick(3), 1_000, "G3 tick");
        assertEq(DGT.tick(4), 1_000, "G4 tick");
        assertEq(DGT.minLots(DGT.W_H), 1, "H min");
        assertEq(DGT.minLots(DGT.W_D), 10, "D min");
        assertEq(DGT.minLots(DGT.W_W), 5, "W min");
        assertEq(DGT.minLots(DGT.W_M), 1, "M min");
        assertEq(DGT.minLots(DGT.W_Q), 1, "Q min");
    }

    function test_windowLengths() public view {
        uint64 s = 1_800_000_000;
        _len(DGT.W_H, s, s + 3_600, true);
        _len(DGT.W_H, s, s + 3_599, false);
        _len(DGT.W_H, s, s + 7_200, false);
        _len(DGT.W_H, s, s, false);
        _len(DGT.W_D, s, s + 86_400, true);
        _len(DGT.W_D, s, s + 86_401, false);
        _len(DGT.W_W, s, s + 604_800, true);
        _len(DGT.W_W, s, s + 518_400, false);
        _len(DGT.W_M, s, s + 28 days, true);
        _len(DGT.W_M, s, s + 31 days, true);
        _len(DGT.W_M, s, s + 27 days, false);
        _len(DGT.W_M, s, s + 32 days, false);
        _len(DGT.W_M, s, s + 30 days + 1, false);
        _len(DGT.W_Q, s, s + 89 days, true);
        _len(DGT.W_Q, s, s + 92 days, true);
        _len(DGT.W_Q, s, s + 88 days, false);
        _len(DGT.W_Q, s, s + 93 days, false);
        _len(5, s, s + 3_600, false);
    }

    function _len(uint8 w, uint64 s, uint64 e, bool ok) internal view {
        bool valid;
        try h.checkWindowLength(w, s, e) {
            valid = true;
        } catch (bytes memory reason) {
            assertEq(bytes4(reason), DGT.InvalidWindowLength.selector, "error selector");
        }
        assertEq(valid, ok, "window length");
    }

    function test_validateTermsOrder() public view {
        _terms(2, 1, 2, 0, bytes4(0));
        _terms(0, 9, 9, 9, DGT.InvalidGrade.selector);
        _terms(5, 0, 0, 0, DGT.InvalidGrade.selector);
        _terms(1, 3, 9, 9, DGT.InvalidRegion.selector);
        _terms(1, 2, 4, 9, DGT.InvalidDataClass.selector);
        _terms(4, 2, 3, 5, DGT.InvalidWindow.selector);
    }

    function _terms(uint8 g, uint8 r, uint8 d, uint8 w, bytes4 expected) internal view {
        bytes4 got;
        try h.validateTerms(g, r, d, w) {} catch (bytes memory reason) {
            got = bytes4(reason);
        }
        assertEq(got, expected, "validateTerms error");
    }

    // ── Keys, roles, flags ───────────────────────────────────────────────────────────────────

    function test_indexKeys() public pure {
        assertEq(DGT.indexKey(1, 0, 2), 0x69932a08381259424504765178e64985ca2dc4086eed86dfae3bfd132b375b2a, "DGT.G1.USE.D2");
        assertEq(DGT.indexKey(2, 1, 2), 0x26000765decec06dd8511d6613c210abb83475378c1a772852710db9acf122bf, "DGT.G2.EUW.D2");
        assertEq(DGT.indexKey(3, 1, 1), 0x760d2250301caf68e22d16aa2da6d13bc54c30d6215d5581bbf2fc72c5d8ec8f, "DGT.G3.EUW.D1");
        assertEq(DGT.indexKey(4, 1, 0), 0xf2975e4fe751190bf3d30189847828313a5ff7a2903f935faeac65b32c6a2e7e, "DGT.G4.EUW.D0");
        assertEq(DGT.indexKey(2, 1, 3), 0x6f8a3c96549c4625bc040578470e8c7fbfd5fa1a1ab8076305d06287441ca620, "DGT.G2.EUW.D3");
        assertEq(DGT.indexKey(4, 2, 0), 0x81c49cea906d52463099f1b69c600a1094fe2dd0248664c7969cf23b3baa78a9, "DGT.G4.TRC.D0");
        bytes32 instrument = keccak256("PTU.AZURE-OPENAI");
        assertEq(instrument, 0x0add3a03fc21f21f5a978f26b82ea79d35e0b850ca354b8ebbff27f9c3d8d604, "instrument id");
        assertEq(
            DGT.sliceIndexKey(instrument),
            0x75f0f75a4a685daad9c765eab91913186dae948b26ad455996937276dc0aef13,
            "SLICE.PTU.AZURE-OPENAI"
        );
    }

    function test_roles() public pure {
        assertEq(Roles.GOVERNOR_ROLE, 0x7935bd0ae54bc31f548c14dba4d37c5c64b3f8ca900cb468fb8abd54d5894f55, "GOVERNOR");
        assertEq(Roles.PAUSER_ROLE, 0x65d7a28e3265b37a6474929f336521b332c1681b933f6cb9f3376673440d862a, "PAUSER");
        assertEq(Roles.ATTESTOR_ROLE, 0xa7e0cd0f2772b23ee4c329892293a6bd99d48c306b094d6d008c9a8bb8b731e4, "ATTESTOR");
        assertEq(Roles.KYB_ROLE, 0x948972a9adfa212778d3dda8f3b5abc21303fe454058be7be970ed30acf64a8f, "KYB");
        assertEq(Roles.OPERATOR_ROLE, 0x97667070c54ef182b0f5858b034beac1b6f3089aa2d3188bb1e8929f4fa9b929, "OPERATOR");
        assertEq(Roles.LISTER_ROLE, 0xf94103142c1baabe9ac2b5d1487bf783de9e69cfeea9a72f5c9c94afd7877b8c, "LISTER");
        assertEq(Roles.MINTER_ROLE, 0x9f2df0fed2c77648de5860a4cc508cd0818c85b8b8a1ab4ceeef8d981c8956a6, "MINTER");
        assertEq(Roles.RECORDER_ROLE, 0xf996da754c790e95d5c7ca3330cfcad529487fe9d1d8edb7afc65076fdf9adb4, "RECORDER");
        assertEq(Roles.LEVY_ROLE, 0x807f6d6808ea4468ba827027b5d98abba217ecc166bc7f3d60971bf475c557c3, "LEVY");
        assertEq(Roles.COVER_ROLE, 0x5dfb0ce5f9d9086f2cc651c6e54f9939d9a3023f90fcbb0d80f6cbf10a9c0a12, "COVER");
        assertEq(Roles.RELAYER_ROLE, 0xe2b7fb3b832174769106daebcfd6d1970523240dda11281102db9363b83b0dc4, "RELAYER");
    }

    function test_indexFlags() public pure {
        assertEq(IndexFlags.SUFFICIENT, 1, "SUFFICIENT");
        assertEq(IndexFlags.LOW_N, 2, "LOW_N");
        assertEq(IndexFlags.LOW_PAIRS, 4, "LOW_PAIRS");
        assertEq(IndexFlags.PAIR_CONCENTRATION, 8, "PAIR_CONCENTRATION");
        assertEq(IndexFlags.CONTRIBUTOR_CONCENTRATION, 16, "CONTRIBUTOR_CONCENTRATION");
        assertEq(IndexFlags.BUYER_CONCENTRATION, 32, "BUYER_CONCENTRATION");
        assertEq(IndexFlags.OUTLIER_HOLD, 64, "OUTLIER_HOLD");
        assertEq(IndexFlags.CARRIED, 128, "CARRIED");
        assertEq(IndexFlags.NO_TRADES, 256, "NO_TRADES");
        assertEq(IndexFlags.RELEASED, 512, "RELEASED");
    }

    // ── EIP-712 ──────────────────────────────────────────────────────────────────────────────

    bytes32 internal constant DELIVERY_REPORT_TYPEHASH = keccak256(
        "DeliveryReport(uint256 seriesId,address seller,uint16 deliveredBps,uint64 spotPrice,uint64 servedDTok,bytes32 evidenceHash)"
    );
    bytes32 internal constant CONSENT_TYPEHASH =
        keccak256("Consent(uint256 sliceId,address seller,address buyer,bool approve,uint64 deadline)");
    bytes32 internal constant EXECUTION_TYPEHASH = keccak256("Execution(uint256 sliceId,bytes32 executionHash)");

    function _domainSeparator(string memory name, uint256 chainId, address verifyingContract)
        internal
        pure
        returns (bytes32)
    {
        return keccak256(
            abi.encode(EIP712_DOMAIN_TYPEHASH, keccak256(bytes(name)), keccak256(bytes("1")), chainId, verifyingContract)
        );
    }

    function _digest(bytes32 domainSeparator, bytes32 structHash) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(hex"1901", domainSeparator, structHash));
    }

    function test_eip712TypeHashes() public pure {
        assertEq(DELIVERY_REPORT_TYPEHASH, 0x01fc3ad32b3d409518fd6747350045814bc1c06b182bdac8b62a200c423d2302, "DeliveryReport");
        assertEq(CONSENT_TYPEHASH, 0x9080b6b667b8ff4b457dc8c59051e075467b344ee63df248ed5b60d75723493d, "Consent");
        assertEq(EXECUTION_TYPEHASH, 0x7a44620abde5324eacc47f2c0ca4141c176d55d8da600813d8acc497086f86f1, "Execution");
    }

    function test_deliveryReportDigestAndSdkSignature() public pure {
        bytes32 evidence = keccak256("evidence");
        assertEq(evidence, 0x97794b46b3afe9245d61058666381907ac8a35b0e3bce564cde9dd0eea648cb6, "evidence hash");
        bytes32 structHash = keccak256(
            abi.encode(
                DELIVERY_REPORT_TYPEHASH,
                uint256(7),
                address(0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65),
                uint16(8_200),
                uint64(2_450_000),
                uint64(492_000),
                evidence
            )
        );
        bytes32 digest = _digest(_domainSeparator("TNE Delivery Oracle", 31337, ORACLE), structHash);
        assertEq(digest, 0xd6021f40b9f57001888eb2b75b52a1165d71bea9cb34afb9d02fb0f08d54de56, "report digest");
        bytes memory sdkSignature =
            hex"8902eb8c87906ce1c5eff8dc6c1029f174fcbd079a7db6f55b1afe1ca890d3481e33b7978e709c1d7fecc93cd5bf36627d5aab6f88302ee6c4a4b584288c130a1b";
        assertEq(ECDSA.recover(digest, sdkSignature), ATTESTOR, "SDK attestor signature recovers on-chain");
    }

    function test_consentDigestAndSdkSignature() public pure {
        bytes32 structHash = keccak256(
            abi.encode(
                CONSENT_TYPEHASH,
                uint256(1),
                address(0x8626f6940E2eb28930eFb4CeF49B2d1F2C9C1199),
                address(0x71bE63f3384f5fb98995898A86B02Fb2426c5788),
                true,
                uint64(1_796_400_000)
            )
        );
        bytes32 digest = _digest(_domainSeparator("TNE Commitment Desk", 31337, DESK), structHash);
        assertEq(digest, 0xf83fdadb64d39ef62a773ac913e1e9ba0dd6e893ea045fde7c1116cea6d56e42, "consent digest");
        bytes memory sdkSignature =
            hex"c8fe2469becb8fbee37209dfdbe020b4d2695f6d25dba49478494ee6f7d2134458975b3f815eb371f1e02cfbf21d07cef1a9192d986c4b27b56b68c68f26998b1c";
        assertEq(ECDSA.recover(digest, sdkSignature), AUTHORITY, "SDK consent signature recovers on-chain");
    }

    function test_executionDigestAndSdkSignature() public pure {
        bytes32 executionHash = keccak256("execution");
        assertEq(executionHash, 0x42c70f868d5d625fd663d13fd69f1d081d4e533fc195b8fcc7083ef43869d652, "execution hash");
        bytes32 structHash = keccak256(abi.encode(EXECUTION_TYPEHASH, uint256(1), executionHash));
        bytes32 digest = _digest(_domainSeparator("TNE Commitment Desk", 31337, DESK), structHash);
        assertEq(digest, 0xd8c78cc0534a6790f220ecd730c086d12642a4aadfb0b883b75175ab8fe456a8, "execution digest");
        bytes memory sdkSignature =
            hex"6f70aa72247c219a7363e5e2153419e105a4a4068c301f6b8e2b5d9003184a005cb0282c1f0a3fbeee71a8721388e6e7943f216f3ace14e9484383061235d7b01b";
        assertEq(ECDSA.recover(digest, sdkSignature), AUTHORITY, "SDK execution signature recovers on-chain");
    }
}

/// @title SdkParityCollateralTest — pins the collateral rule of the deployed CapacityExchange that @tne/sdk
///        mirrors in `collateralRequired` and `fillExposure` (dgt.ts).
/// @notice Runs the real exchange (collateralOf, exposureOf), not a copy of its formulas, so a change to
///         `_requiredOf` or to the exposure `_newFill` adds fails here; packages/sdk/test/parity.test.ts asserts
///         the same literals against the SDK. Rounding is part of the rule: each fill's exposure is rounded up
///         on its own (a seller's open exposure is the sum of them), the rate term is floored.
contract SdkParityCollateralTest is ExchangeFixtures {
    uint64 internal constant R_G4 = 620_000; // $0.62 / M dTok
    uint64 internal constant R_G2 = 2_450_000; // $2.45 / M dTok

    address internal buyer;

    function setUp() public override {
        super.setUp();
        buyer = makeAddr("parity buyer");
        _setReference(DGT.indexKey(DGT.G4, DGT.EUW, DGT.D0), R_G4);
        _setReference(DGT.indexKey(DGT.G2, DGT.EUW, DGT.D2), R_G2);
    }

    function _fill(address seller, uint256 seriesId, uint64 price, uint64 lots) internal {
        _buy(buyer, _placeAsk(seller, seriesId, price, lots), lots);
    }

    function _assertCollateral(address seller, uint256 required, uint256 openNotional, uint256 exposure, string memory what)
        internal
        view
    {
        (, uint256 r, uint256 open) = exchange.collateralOf(seller);
        assertEq(r, required, string.concat(what, ": required"));
        assertEq(open, openNotional, string.concat(what, ": open notional"));
        assertEq(exchange.exposureOf(seller), exposure, string.concat(what, ": open exposure"));
    }

    /// @dev Local G4 seller, A_floor binding: the exposure of four fills beats the $25 minimum and 20% of the
    ///      notional; a resting ask adds notional only; settlement releases the exposure, a cancel the rest.
    function test_collateral_localExposureTerm() public {
        address seller = _newProvider("parity local G4", ProviderKind.Local, DGT.G4, DGT.EUW, DGT.D0);
        uint256 h = _createSeries(DGT.G4, DGT.EUW, DGT.D0, DGT.W_H, _nextHour());
        _depositCollateral(seller, 50 * USD);
        _assertCollateral(seller, 0, 0, 0, "nothing open");

        _fill(seller, h, R_G4, 1); // ⌈600,000 × 250,001 / 1e6⌉ = ⌈150,000.6⌉
        _assertCollateral(seller, 25_000_000, 372_000, 150_001, "one lot");
        _fill(seller, h, R_G4, 2); // ⌈300,001.2⌉, rounded on its own
        _assertCollateral(seller, 25_000_000, 1_116_000, 450_003, "1 + 2 lots");
        _fill(seller, h, 434_000, 7); // at the 70% floor: (R − P) + A_floor = $0.436; ⌈1,831,204.2⌉
        _assertCollateral(seller, 25_000_000, 2_938_800, 2_281_208, "below the reference");
        _fill(seller, h, R_G4, 157); // ⌈23,550,094.2⌉
        _assertCollateral(seller, 25_831_303, 61_342_800, 25_831_303, "the exposure term binds");
        uint256 resting = _placeAsk(seller, h, R_G4, 5);
        _assertCollateral(seller, 25_831_303, 63_202_800, 25_831_303, "a resting ask adds notional only");

        _warpToEnd(h);
        _report(h, seller, 10_000, R_G4);
        exchange.settleSeller(h, seller);
        _assertCollateral(seller, 25_000_000, 1_860_000, 0, "settled: the resting ask is left");
        vm.prank(seller);
        exchange.cancel(resting);
        _assertCollateral(seller, 0, 0, 0, "cancelled");
    }

    /// @dev DataCenter G2 seller, alpha binding (15% × $2.45 = $0.3675): the $5,000 minimum, then the 10% rate.
    function test_collateral_dataCenterMinimumThenRate() public {
        address seller = _newProvider("parity dc G2", ProviderKind.DataCenter, DGT.G2, DGT.EUW, DGT.D2);
        uint256 h = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, _nextHour());
        _depositCollateral(seller, 6_000 * USD);
        _fill(seller, h, 2_500_000, 10); // a price above R adds nothing: 6,000,000 × $0.367501
        _assertCollateral(seller, 5_000_000_000, 15_000_000, 2_205_006, "the minimum binds");
        _placeAsk(seller, h, R_G2, 40_000); // $58,800 resting
        _assertCollateral(seller, 5_881_500_000, 58_815_000_000, 2_205_006, "the rate binds");
    }

    /// @dev The rate term is DGT.bps of the open notional, floored (here at a governance rate of 20.01%).
    function test_collateral_rateTermIsFloored() public {
        ExchangeParams memory p = _defaultExchangeParams();
        p.collateralBpsLocal = 2_001;
        vm.prank(admin);
        exchange.setParams(p);
        address seller = _newProvider("parity local G4 rate", ProviderKind.Local, DGT.G4, DGT.EUW, DGT.D0);
        uint256 h = _createSeries(DGT.G4, DGT.EUW, DGT.D0, DGT.W_H, _nextHour());
        _depositCollateral(seller, 30 * USD);
        _placeAsk(seller, h, 619_000, 337); // $125.1618 × 20.01% = $25.04487618
        _assertCollateral(seller, 25_044_876, 125_161_800, 0, "floored");
    }
}
